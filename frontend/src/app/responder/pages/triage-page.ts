import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { DecimalPipe } from '@angular/common';
import {
  AfterViewInit,
  Component,
  ElementRef,
  effect,
  inject,
  OnDestroy,
  signal,
  viewChild,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import * as L from 'leaflet';

import type { components } from '../../api/openapi-types';
import { DEFAULT_MAP_CENTER, osmMap } from '../../shared/osm-map';
import { TRIAGE_COLORS, type TriageColor } from '../../shared/triage';
import { MyAccess } from '../../auth/components/my-access';
import { OfflineQueueService } from '../../sync/offline-queue.service';
import { SyncStatusService } from '../../sync/sync-status.service';
import { ResponderStateStore } from '../services/responder-state';
import { TriageDraftStore } from '../services/triage-draft-store';

@Component({
  selector: 'app-triage-page',
  imports: [DecimalPipe, MyAccess, ReactiveFormsModule, RouterLink],
  template: `
    <section class="responder-page">
      <app-my-access />
      <h1>Triage erfassen</h1>

      @if (!state.patient()) {
        <p class="form-error" role="alert" aria-live="assertive">Kein Patient ausgewählt.</p>
        <a routerLink="/scan-patient">Patient aufnehmen</a>
      } @else {
        @if (state.patient()?.copiedFromPatientId; as originalId) {
          <p class="copy-notice" role="status">
            <span class="copy-badge">Kopie</span> Verweis auf Original-Patient {{ originalId }}
          </p>
        }
        @if (message()) {
          <p class="status-message" role="status" aria-live="polite">{{ message() }}</p>
        }
        @if (error()) {
          <p class="form-error" role="alert" aria-live="assertive">{{ error() }}</p>
        }
        @if (restoreError()) {
          <p class="form-error" role="alert" aria-live="assertive">{{ restoreError() }}</p>
        }

        <div class="triage-colors">
          @for (color of colors; track color.value) {
            <button
              type="button"
              [class]="color.value"
              (click)="save({ triageColor: color.value })"
            >
              {{ color.label }}
            </button>
          }
        </div>

        <form [formGroup]="flagsForm" class="flag-grid">
          @for (flag of flags; track flag.name) {
            <label>
              <input
                type="checkbox"
                [formControlName]="flag.name"
                (change)="saveFlags(flag.name)"
              />
              {{ flag.label }}
            </label>
          }
        </form>

        <form [formGroup]="locationForm" (ngSubmit)="saveManualLocation()" class="auth-form">
          <h2>Position korrigieren</h2>
          @if (state.patient()?.locationAccuracyMeters; as accuracy) {
            <p [class.form-error]="accuracy > 10">
              GPS Genauigkeit: {{ accuracy | number: '1.0-0' }} m
              @if (accuracy > 10) {
                <span> · unzuverlässig, bitte korrigieren</span>
              }
            </p>
          }
          <label>
            Latitude
            <input formControlName="lat" type="number" step="any" />
          </label>
          <label>
            Longitude
            <input formControlName="lng" type="number" step="any" />
          </label>
          <label>
            Innenbereich
            <input formControlName="indoorLocation" placeholder="Zelt, Sektor, Raum" />
          </label>
          <p>Indoor-GPS kann ungenau sein; Sektor/Zelt/Raum ergänzen.</p>
          <div
            #locationMap
            class="location-correction-map"
            aria-label="Position auf Karte korrigieren"
          ></div>
          @if (locationValidationError()) {
            <p class="form-error" role="alert" aria-live="assertive">
              {{ locationValidationError() }}
            </p>
          }
          <button type="submit">Position speichern</button>
        </form>

        <div class="row-actions">
          <a routerLink="/body/front">Körper vorne markieren</a>
          <a routerLink="/body/back">Körper hinten markieren</a>
          <a
            [routerLink]="['/ambulanzprotokoll', state.patient()?.id]"
            [state]="{ returnTo: '/triage' }"
            >Ambulanzprotokoll</a
          >
        </div>
        @if (pendingProtocol()) {
          <div class="row-actions">
            <button type="button" (click)="continueToProtocol()">
              Weiter zum Ambulanzprotokoll
            </button>
            <button type="button" (click)="pendingProtocol.set(false)">Überspringen</button>
          </div>
        }
      }
    </section>
  `,
})
export class TriagePage implements AfterViewInit, OnDestroy {
  protected readonly state = inject(ResponderStateStore);
  protected readonly message = signal('');
  protected readonly error = signal('');
  protected readonly restoreError = signal('');
  protected readonly locationValidationError = signal('');
  protected readonly pendingProtocol = signal(history.state.pendingProtocol === true);
  protected readonly flagsForm = inject(FormBuilder).nonNullable.group({
    respiration: [null as boolean | null],
    blutung: [null as boolean | null],
    radialispuls: [null as boolean | null],
    transport: [null as boolean | null],
    dringend: [null as boolean | null],
    kontaminiert: [null as boolean | null],
  });
  protected readonly locationForm = inject(FormBuilder).nonNullable.group({
    lat: [null as number | null],
    lng: [null as number | null],
    indoorLocation: [''],
  });
  protected readonly colors = TRIAGE_COLORS;
  protected readonly flags = [
    { name: 'respiration', label: 'Atmung' },
    { name: 'blutung', label: 'Blutung' },
    { name: 'radialispuls', label: 'Radialispuls' },
    { name: 'transport', label: 'Transport' },
    { name: 'dringend', label: 'Dringend' },
    { name: 'kontaminiert', label: 'Kontaminiert' },
  ] as const;

  private readonly router = inject(Router);
  private readonly drafts = inject(TriageDraftStore);
  private readonly offlineQueue = inject(OfflineQueueService);
  private readonly syncStatus = inject(SyncStatusService);
  private readonly locationMap = viewChild<ElementRef<HTMLDivElement>>('locationMap');
  private map: L.Map | null = null;
  private marker: L.CircleMarker | null = null;
  private flagsRevision = 0;
  private restoreRevision = 0;
  private restoredPatientId: number | null = null;
  private locationRevision = 0;
  private readonly locationVersions = new Map<string, number>();
  private readonly lastWrite = signal<{ writeId: string; type: 'triage' | 'location' } | null>(
    null,
  );
  // writeId of the active write once a queue snapshot has shown it durably stored.
  private seenWriteId: string | null = null;
  private flagsEdited = false;

  constructor() {
    this.locationForm.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.locationRevision++;
      this.locationValidationError.set('');
    });
    this.offlineQueue.patientResults?.pipe(takeUntilDestroyed()).subscribe((result) => {
      if (!result.superseded && result.writeId === this.lastWrite()?.writeId) {
        const rejected =
          result.patient.fieldResults?.some((r) => r.outcome === 'rejected') === true;
        this.seenWriteId = null;
        this.lastWrite.set(null);
        this.error.set('');
        this.message.set(
          rejected ? '' : result.type === 'location' ? 'Position gespeichert.' : 'Gespeichert.',
        );
      }
      if (
        result.superseded ||
        (result.patientId !== this.state.patient()?.id &&
          result.sourcePatientId !== this.state.patient()?.id)
      )
        return;
      if (result.type !== 'location') return;
      const version = this.locationVersions.get(result.writeId) ?? 0;
      this.locationVersions.delete(result.writeId);
      if (version !== this.locationRevision) return;
      if (
        !result.patient.fieldResults?.some(
          (r) => r.field === 'location' && r.outcome === 'rejected',
        )
      )
        return;
      this.locationForm.patchValue(
        {
          lat: result.patient.latitudePatient ?? null,
          lng: result.patient.longitudePatient ?? null,
          indoorLocation: result.patient.indoorLocation ?? '',
        },
        { emitEvent: false },
      );
      if (
        result.patient.latitudePatient != null &&
        result.patient.longitudePatient != null &&
        this.map
      )
        this.setMarker(result.patient.latitudePatient, result.patient.longitudePatient);
    });
    effect(() => {
      const active = this.lastWrite();
      const blockedItems = this.offlineQueue.blockedItems?.() ?? [];
      const queuedWriteIds = this.offlineQueue.queuedWriteIds?.() ?? new Set<string>();
      if (!active) return;
      const blocked = blockedItems.find((item) => item.writeId === active.writeId);
      if (blocked) {
        this.seenWriteId = active.writeId;
        this.message.set('');
        this.error.set(
          blocked.lastError ??
            (active.type === 'location'
              ? 'Position konnte nicht gespeichert werden.'
              : 'Triage konnte nicht gespeichert werden.'),
        );
        return;
      }
      if (queuedWriteIds.has(active.writeId)) {
        // Durable and awaiting the server; also clears a capture failure the queue recovered from.
        this.seenWriteId = active.writeId;
        this.error.set('');
        this.message.set('Lokal gespeichert, Sync ausstehend.');
        return;
      }
      if (this.seenWriteId === active.writeId) {
        // Left the queue without an acknowledgement (discarded alone or with its registration).
        this.seenWriteId = null;
        this.locationVersions.delete(active.writeId);
        this.lastWrite.set(null);
        this.message.set('');
        this.error.set('');
      }
    });
    effect(() => {
      this.syncStatus.lastSuccessfulQueueFlush();
      this.syncStatus.pendingCount();
      const patient = this.state.patient();
      if (!patient) {
        ++this.restoreRevision;
        this.restoredPatientId = null;
        this.restoreError.set('');
        return;
      }
      if (this.restoredPatientId !== null && this.restoredPatientId !== patient.id) {
        this.restoreError.set('');
      }
      this.restoredPatientId = patient.id;
      void this.restoreFlags(patient);
    });
    const patient = this.state.patient();
    if (!patient) {
      return;
    }
    const draft = this.drafts.get(patient.id);
    this.locationForm.patchValue(draft, { emitEvent: false });
  }

  ngAfterViewInit(): void {
    const element = this.locationMap()?.nativeElement;
    if (!element) {
      return;
    }
    const patient = this.state.patient();
    const lat = patient?.latitudePatient ?? DEFAULT_MAP_CENTER[0];
    const lng = patient?.longitudePatient ?? DEFAULT_MAP_CENTER[1];
    this.map = osmMap(element, [lat, lng], patient?.latitudePatient == null ? 13 : 17);
    if (patient?.latitudePatient != null && patient.longitudePatient != null) {
      this.setMarker(patient.latitudePatient, patient.longitudePatient);
      this.locationForm.patchValue(
        {
          lat: patient.latitudePatient,
          lng: patient.longitudePatient,
          indoorLocation: patient.indoorLocation ?? '',
        },
        { emitEvent: false },
      );
    }
    this.map.on('click', ({ latlng }: L.LeafletMouseEvent) => {
      this.locationForm.patchValue({ lat: latlng.lat, lng: latlng.lng });
      this.setMarker(latlng.lat, latlng.lng);
    });
  }

  ngOnDestroy(): void {
    this.map?.remove();
  }

  protected saveFlags(flag: (typeof this.flags)[number]['name']): void {
    // A tap supersedes any restore still in flight; otherwise the restore can reset the box.
    this.flagsEdited = true;
    this.flagsRevision++;
    this.save({ [flag]: this.flagsForm.controls[flag].value });
  }

  private async restoreFlags(patient: components['schemas']['Patient']): Promise<void> {
    const revision = ++this.flagsRevision;
    const readId = ++this.restoreRevision;
    const server = {
      respiration: patient.atmung ?? null,
      blutung: patient.blutung ?? null,
      radialispuls: patient.radialispuls ?? null,
      transport: patient.transport ?? null,
      dringend: patient.dringend ?? null,
      kontaminiert: patient.kontaminiert ?? null,
    };
    // Show server values at once on first load; after a user edit, only apply them together
    // with the queued intents so an unsynced tap is never shown as reverted.
    if (!this.flagsEdited) this.flagsForm.patchValue(server);
    try {
      const pending = await this.offlineQueue.pendingTriage(patient.id);
      if (readId !== this.restoreRevision || this.state.patient()?.id !== patient.id) return;
      this.restoreError.set('');
      if (revision !== this.flagsRevision) return;
      this.flagsForm.patchValue(server);
      for (const intent of pending) this.flagsForm.patchValue(intent);
    } catch {
      if (readId !== this.restoreRevision || this.state.patient()?.id !== patient.id) return;
      this.restoreError.set('Lokale Triage-Änderungen konnten nicht geladen werden.');
    }
  }

  /** True while writeId is the active write and no queue snapshot or ack has reported on it. */
  private isUnconfirmed(writeId: string): boolean {
    return this.lastWrite()?.writeId === writeId && this.seenWriteId !== writeId;
  }

  protected async save(body: object): Promise<void> {
    const patient = this.state.patient();
    if (!patient) {
      return;
    }

    const queuedBody = { ...structuredClone(body), clientUpdatedAt: new Date().toISOString() };
    const writeId = crypto.randomUUID();
    this.seenWriteId = null;
    this.lastWrite.set({ writeId, type: 'triage' });
    ++this.flagsRevision;
    this.message.set('');
    this.error.set('');
    try {
      await this.offlineQueue.queueTriage(patient.id, queuedBody, writeId);
    } catch {
      // Guard against a concurrent snapshot or acknowledgement that arrived before rejection.
      if (this.isUnconfirmed(writeId)) {
        this.message.set('');
        this.error.set('Triage konnte nicht dauerhaft gespeichert werden. Bitte erneut versuchen.');
      }
      return;
    }
    if (this.isUnconfirmed(writeId)) this.message.set('Lokal gespeichert, Sync ausstehend.');
    // The capture is durable; a dispatcher failure (possibly for another write) must not ask for a
    // resubmission. The queue's own status refresh reports send problems.
    await this.offlineQueue.flush(true).catch(() => undefined);
  }

  protected async saveManualLocation(): Promise<void> {
    const patient = this.state.patient();
    const raw = this.locationForm.getRawValue();
    if (!patient || raw.lat === null || raw.lng === null) {
      this.locationValidationError.set('Latitude und Longitude sind erforderlich.');
      return;
    }

    const body = {
      lat: Number(raw.lat),
      lng: Number(raw.lng),
      source: 'manual' as const,
      indoorLocation: raw.indoorLocation || undefined,
      clientUpdatedAt: new Date().toISOString(),
    };
    const writeId = crypto.randomUUID();
    this.seenWriteId = null;
    this.lastWrite.set({ writeId, type: 'location' });
    this.locationValidationError.set('');
    this.message.set('');
    this.error.set('');
    this.locationVersions.set(writeId, this.locationRevision);
    try {
      await this.offlineQueue.queueLocation(patient.id, body, writeId);
    } catch {
      // Guard against a concurrent snapshot or acknowledgement that arrived before rejection.
      if (this.isUnconfirmed(writeId)) {
        this.message.set('');
        this.error.set(
          'Position konnte nicht dauerhaft gespeichert werden. Bitte erneut versuchen.',
        );
      }
      return;
    }
    if (this.isUnconfirmed(writeId)) this.message.set('Lokal gespeichert, Sync ausstehend.');
    // The capture is durable; a dispatcher failure (possibly for another write) must not ask for a
    // resubmission. The queue's own status refresh reports send problems.
    await this.offlineQueue.flush(true).catch(() => undefined);
  }

  protected continueToProtocol(): void {
    const patientId = this.state.patient()?.id;
    if (patientId) {
      this.router.navigate(['/ambulanzprotokoll', patientId], { state: { returnTo: '/triage' } });
    }
  }

  private setMarker(lat: number, lng: number): void {
    this.marker?.remove();
    this.marker = L.circleMarker([lat, lng], {
      radius: 9,
      color: '#102033',
      fillColor: '#d32f2f',
      fillOpacity: 0.9,
    }).addTo(this.map!);
  }
}
