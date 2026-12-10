import { Component, effect, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';

import { BodyRegionMap } from '../../shared/body-region-map';
import {
  bodyRegionsFor,
  bodyRegionLabel,
  bodyRegionView,
  isBodyRegionKey,
  type BodyRegionKey,
} from '../../shared/body-regions';
import { apiErrorMessage, ApiClient } from '../../api/api-client';
import { MyAccess } from '../../auth/components/my-access';
import { BodyPartResponse, OfflineQueueService } from '../../sync/offline-queue.service';
import { ResponderStateStore } from '../services/responder-state';

@Component({
  selector: 'app-body-map-page',
  imports: [MyAccess, RouterLink, BodyRegionMap],
  template: `
    <section class="responder-page">
      <app-my-access />
      <h1>Körperkarte</h1>

      @if (!state.patient()) {
        <p class="form-error" role="alert" aria-live="assertive">Kein Patient ausgewählt.</p>
        <a routerLink="/scan-patient">Patient aufnehmen</a>
      } @else {
        @if (error()) {
          <p class="form-error" role="alert" aria-live="assertive">{{ error() }}</p>
        }
        @for (message of conflictMessages(); track message) {
          <p class="form-error" role="alert" aria-live="assertive">{{ message }}</p>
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
  protected readonly conflictMessages = signal<string[]>([]);
  private readonly conflicts = new Map<string, string>();
  private readonly completedWrites = new Set<string>();
  private readonly supersededLocalWrites = new Set<string>();

  private readonly api = inject(ApiClient);
  private readonly offlineQueue = inject(OfflineQueueService);
  private readonly route = inject(ActivatedRoute);
  private readonly latestIntent = new Map<
    string,
    { isClicked: boolean; generation: number; writeId: string }
  >();
  private confirmedBodyParts: Record<string, number> = {};
  private intentGeneration = 0;
  private bodyPartsRevision = 0;

  constructor() {
    effect(() => {
      const patientId = this.state.patient()?.id;
      for (const result of this.offlineQueue.bodyPartResults()) {
        if (
          (result.patientId === patientId || result.sourcePatientId === patientId) &&
          !this.completedWrites.has(result.writeId)
        ) {
          this.applyWriteResult(result.region, result.writeId, result.record, result.superseded);
        }
      }
      // Restore persisted optimistic values after reload and react to queue replacement/removal.
      this.updateDisplay();
    });
    this.load();
  }

  private async queueIntent(intent: {
    patientId: number;
    region: BodyRegionKey;
    isClicked: boolean;
    writeId: string;
    clientUpdatedAt: string;
  }): Promise<void> {
    this.error.set('');
    try {
      await this.offlineQueue.queueBodyPart(
        intent.patientId,
        {
          idpatient: intent.patientId,
          bodyPartId: intent.region,
          isClicked: intent.isClicked,
          clientUpdatedAt: intent.clientUpdatedAt,
        },
        intent.writeId,
      );
      await this.offlineQueue.flush(true);
    } catch {
      this.error.set(
        'Körpermarkierung konnte nicht dauerhaft gespeichert werden. Bitte erneut versuchen.',
      );
    }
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
    // A fresh click supersedes older local intents even if they remain queued/in flight.
    // Their acknowledgement may explain a conflict, but cannot restore their display.
    const previous = this.latestIntent.get(region);
    if (previous) this.supersededLocalWrites.add(previous.writeId);
    for (const pending of this.pendingForPatient()) {
      if (pending.body.bodyPartId === region && pending.writeId)
        this.supersededLocalWrites.add(pending.writeId);
    }
    const generation = ++this.intentGeneration;
    const writeId = crypto.randomUUID();
    this.latestIntent.set(region, { isClicked, generation, writeId });
    this.updateDisplay();
    void this.queueIntent({
      patientId: patient.id,
      region,
      isClicked,
      writeId,
      clientUpdatedAt: new Date().toISOString(),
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

  private pendingForPatient() {
    const patientId = this.state.patient()?.id;
    return this.offlineQueue
      .bodyPartPending()
      .filter((item) => item.patientId === patientId || item.sourcePatientId === patientId);
  }

  private applyWriteResult(
    region: string,
    writeId: string,
    record: BodyPartResponse,
    superseded = false,
  ): void {
    const local = this.latestIntent.get(region);
    const newerLocal =
      superseded ||
      this.supersededLocalWrites.has(writeId) ||
      (local && local.writeId !== writeId) ||
      this.pendingForPatient().some(
        (item) =>
          item.body.bodyPartId === region &&
          item.writeId !== writeId &&
          !this.supersededLocalWrites.has(item.writeId ?? '') &&
          !this.completedWrites.has(item.writeId ?? ''),
      );
    this.completedWrites.add(writeId);
    this.bodyPartsRevision++;
    if (local?.writeId === writeId) this.latestIntent.delete(region);
    if (!newerLocal) {
      this.error.set('');
      const value = record.writeResult?.serverValue ?? record.bodyParts[region];
      this.confirmedBodyParts = { ...this.confirmedBodyParts, [region]: value };
    }
    if (
      record.writeResult?.outcome === 'rejected' &&
      record.writeResult.conflictReason === 'older_edit'
    ) {
      const side = bodyRegionView(region) === 'back' ? 'hinten' : 'vorne';
      this.conflicts.set(
        region,
        `${this.label(region)} (${side}): Deine Änderung wurde nicht übernommen, weil bereits eine neuere Änderung vorliegt.`,
      );
    } else if (!newerLocal) {
      this.conflicts.delete(region);
    }
    this.conflictMessages.set([...this.conflicts.values()]);
    this.updateDisplay();
  }

  private updateDisplay(): void {
    const queued = Object.fromEntries(
      this.pendingForPatient()
        .filter(
          (item) =>
            !this.completedWrites.has(item.writeId ?? '') &&
            !this.supersededLocalWrites.has(item.writeId ?? ''),
        )
        .map((item) => [item.body.bodyPartId, item.body.isClicked ? 1 : 0]),
    );
    const pending = Object.fromEntries(
      [...this.latestIntent].map(([region, intent]) => [region, intent.isClicked ? 1 : 0]),
    );
    this.bodyParts.set({ ...this.confirmedBodyParts, ...queued, ...pending });
  }
}
