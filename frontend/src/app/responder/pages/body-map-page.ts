import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { EMPTY, Subject, catchError, concatMap, from, tap } from 'rxjs';

import { BodyRegionMap } from '../../shared/body-region-map';
import {
  bodyRegionsFor,
  bodyRegionLabel,
  isBodyRegionKey,
  type BodyRegionKey,
} from '../../shared/body-regions';
import { apiErrorMessage, ApiClient, isRetryableFailure } from '../../api/api-client';
import { MyAccess } from '../../auth/components/my-access';
import { OfflineQueueService } from '../../sync/offline-queue.service';
import { ResponderStateStore } from '../services/responder-state';

@Component({
  selector: 'app-body-map-page',
  imports: [MyAccess, RouterLink, BodyRegionMap],
  template: `
    <section class="responder-page">
      <app-my-access />
      <p class="eyebrow">Körperkarte</p>
      <h1>{{ view() === 'front' ? 'Vorne' : 'Hinten' }}</h1>

      @if (!state.patient()) {
        <p class="form-error" role="alert" aria-live="assertive">Kein Patient ausgewählt.</p>
        <a routerLink="/scan-patient">Patient aufnehmen</a>
      } @else {
        @if (error()) {
          <p class="form-error" role="alert" aria-live="assertive">{{ error() }}</p>
        }

        <app-body-region-map [parts]="bodyParts()" [view]="view()" (selected)="toggle($event)" />

        @if (markedLabels().length) {
          <p><strong>Markiert:</strong> {{ markedLabels().join(', ') }}</p>
        }

        <div class="row-actions">
          <a routerLink="/triage">Zurück zur Triage</a>
          <a [routerLink]="view() === 'front' ? '/body/back' : '/body/front'">Ansicht wechseln</a>
        </div>
      }
    </section>
  `,
})
export class BodyMapPage {
  protected readonly state = inject(ResponderStateStore);
  protected readonly bodyParts = signal<Record<string, number>>({});
  protected readonly error = signal('');

  private readonly api = inject(ApiClient);
  private readonly offlineQueue = inject(OfflineQueueService);
  private readonly route = inject(ActivatedRoute);
  private readonly intents = new Subject<{
    patientId: number;
    region: BodyRegionKey;
    isClicked: boolean;
    generation: number;
    writeId: string;
  }>();
  private readonly latestIntent = new Map<string, { isClicked: boolean; generation: number }>();
  private confirmedBodyParts: Record<string, number> = {};
  private intentGeneration = 0;
  private bodyPartsRevision = 0;

  constructor() {
    this.intents
      .pipe(
        concatMap((intent) =>
          intent.patientId < 0
            ? this.queueIntent(intent)
            : this.api
                .toggleBodyPart(
                  {
                    idpatient: intent.patientId,
                    bodyPartId: intent.region,
                    isClicked: intent.isClicked,
                  },
                  intent.writeId,
                )
                .pipe(
                  tap((body) => {
                    if (this.latestIntent.get(intent.region)?.generation === intent.generation) {
                      this.latestIntent.delete(intent.region);
                    }
                    this.bodyPartsRevision++;
                    this.applyServerBody(body.bodyParts);
                  }),
                  catchError((error: unknown) => {
                    if (isRetryableFailure(error)) return this.queueIntent(intent);
                    const revision = ++this.bodyPartsRevision;
                    if (this.latestIntent.get(intent.region)?.generation === intent.generation) {
                      this.latestIntent.delete(intent.region);
                      this.updateDisplay();
                    }
                    this.error.set(
                      apiErrorMessage(error, 'Körpermarkierung konnte nicht gespeichert werden.'),
                    );
                    return this.api.getBodyParts(intent.patientId).pipe(
                      tap((body) => {
                        if (this.bodyPartsRevision === revision) {
                          this.applyServerBody(body.bodyParts);
                        }
                      }),
                      catchError(() => EMPTY),
                    );
                  }),
                ),
        ),
      )
      .subscribe();
    this.load();
  }

  // Offline (or no server answer): keep the optimistic mark and replay it later. The toggle is an
  // absolute value per region, so a queued newer intent simply replaces an older one.
  // The online attempt's writeId is reused so a request that did reach the server is not reapplied.
  private queueIntent(intent: {
    patientId: number;
    region: BodyRegionKey;
    isClicked: boolean;
    writeId: string;
  }) {
    return from(
      this.offlineQueue.queueBodyPart(
        intent.patientId,
        {
          idpatient: intent.patientId,
          bodyPartId: intent.region,
          isClicked: intent.isClicked,
        },
        intent.writeId,
      ),
    ).pipe(
      catchError(() => {
        this.error.set('Lokale Sync-Warteschlange konnte nicht gespeichert werden.');
        return EMPTY;
      }),
    );
  }

  protected view(): 'front' | 'back' {
    return this.route.snapshot.routeConfig?.path === 'body/back' ? 'back' : 'front';
  }

  protected regionList(): string[] {
    return bodyRegionsFor(this.view()).map((region) => region.id);
  }

  protected isMarked(region: string): boolean {
    return Boolean(this.bodyParts()[region]);
  }

  protected toggle(region: string): void {
    const patient = this.state.patient();
    if (!patient || !isBodyRegionKey(region)) {
      return;
    }

    const isClicked = !this.isMarked(region);
    const generation = ++this.intentGeneration;
    this.latestIntent.set(region, { isClicked, generation });
    this.updateDisplay();
    this.intents.next({
      patientId: patient.id,
      region,
      isClicked,
      generation,
      writeId: crypto.randomUUID(),
    });
  }

  protected label(region: string): string {
    return bodyRegionLabel(region);
  }

  protected markedLabels(): string[] {
    return this.regionList()
      .filter((region) => this.isMarked(region))
      .map((region) => this.label(region));
  }

  private load(): void {
    const patient = this.state.patient();
    if (!patient) {
      return;
    }

    const revision = this.bodyPartsRevision;
    this.api.getBodyParts(patient.id).subscribe({
      next: (body) => {
        if (this.bodyPartsRevision === revision) {
          this.applyServerBody(body.bodyParts);
        }
      },
      error: (error: unknown) => {
        if (this.bodyPartsRevision !== revision) {
          return;
        }
        this.confirmedBodyParts = {};
        this.updateDisplay();
        this.error.set(apiErrorMessage(error, 'Körperkarte konnte nicht geladen werden.'));
      },
    });
  }

  private applyServerBody(bodyParts: Record<string, number>): void {
    this.confirmedBodyParts = bodyParts;
    this.updateDisplay();
  }

  private updateDisplay(): void {
    const pending = Object.fromEntries(
      [...this.latestIntent].map(([region, intent]) => [region, intent.isClicked ? 1 : 0]),
    );
    this.bodyParts.set({ ...this.confirmedBodyParts, ...pending });
  }
}
