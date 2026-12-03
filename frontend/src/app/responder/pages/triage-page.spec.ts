import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';

import { ApiClient, ApiRequestError } from '../../api/api-client';
import { OfflineQueueService } from '../../sync/offline-queue.service';
import { SyncStatusService } from '../../sync/sync-status.service';
import { ResponderStateStore } from '../services/responder-state';
import { TriageDraftStore } from '../services/triage-draft-store';
import { TriagePage } from './triage-page';

describe('triage flag edits', () => {
  const patient = signal<any>(null);
  const blockedItems = signal<any[]>([]);
  const queuedWriteIds = signal<ReadonlySet<string>>(new Set());
  const patientResults = new Subject<any>();
  const api = { updateTriage: vi.fn(), updatePatientLocation: vi.fn() };
  const queue = {
    pendingTriage: vi.fn(),
    queueTriage: vi.fn(),
    queueLocation: vi.fn(),
    flush: vi.fn().mockResolvedValue(undefined),
    patientResults: patientResults.asObservable(),
    blockedItems,
    queuedWriteIds,
  };

  beforeEach(() => {
    localStorage.clear();
    history.replaceState({}, '');
    vi.clearAllMocks();
    blockedItems.set([]);
    queuedWriteIds.set(new Set());
    patient.set({
      id: 7,
      atmung: true,
      blutung: true,
      radialispuls: null,
      transport: false,
      dringend: null,
      kontaminiert: false,
    });
    queue.pendingTriage.mockResolvedValue([]);
    queue.queueTriage.mockResolvedValue(undefined);
    queue.queueLocation.mockResolvedValue(undefined);
    api.updateTriage.mockImplementation((_id, body) => of({ ...patient(), ...body }));
    TestBed.configureTestingModule({
      providers: [
        { provide: ApiClient, useValue: api },
        { provide: Router, useValue: {} },
        {
          provide: ResponderStateStore,
          useValue: { patient, setPatient: (value: any) => patient.set(value) },
        },
        { provide: OfflineQueueService, useValue: queue },
      ],
    });
  });

  async function page(): Promise<any> {
    const instance = TestBed.runInInjectionContext(() => new TriagePage());
    TestBed.tick();
    await Promise.resolve();
    return instance;
  }

  it('initializes server true and unknown flags and ignores acknowledged stale drafts', async () => {
    TestBed.inject(TriageDraftStore).merge(7, {
      respiration: false,
      blutung: false,
      radialispuls: false,
    });
    const instance = await page();
    expect(instance.flagsForm.getRawValue()).toEqual({
      respiration: true,
      blutung: true,
      radialispuls: null,
      transport: false,
      dringend: null,
      kontaminiert: false,
    });
  });

  it('submits only the changed checkbox and its edit timestamp', async () => {
    const instance = await page();
    instance.flagsForm.controls.transport.setValue(true);
    instance.saveFlags('transport');
    expect(queue.queueTriage).toHaveBeenCalledWith(
      7,
      { transport: true, clientUpdatedAt: expect.any(String) },
      expect.any(String),
    );
  });

  it('starts the queue dispatcher after durable capture instead of calling the API directly', async () => {
    const instance = await page();
    api.updateTriage.mockReturnValue(
      throwError(() => new ApiRequestError(503, { message: 'Server temporarily unavailable' })),
    );
    instance.flagsForm.controls.transport.setValue(true);
    instance.saveFlags('transport');
    await Promise.resolve();
    expect(queue.flush).toHaveBeenCalledWith(true);
    expect(api.updateTriage).not.toHaveBeenCalled();
  });

  it('queues provisional-patient edits without sending an invalid negative patient id', async () => {
    patient.set({ ...patient(), id: -7 });
    const instance = await page();
    instance.save({ transport: true });
    expect(api.updateTriage).not.toHaveBeenCalled();
    expect(queue.queueTriage).toHaveBeenCalledWith(
      -7,
      { transport: true, clientUpdatedAt: expect.any(String) },
      expect.any(String),
    );
  });

  it('overlays only pending writes in order on current patient data', async () => {
    queue.pendingTriage.mockResolvedValue([
      { respiration: false, transport: true },
      { respiration: true },
    ]);
    const instance = await page();
    expect(instance.flagsForm.getRawValue()).toMatchObject({
      respiration: true,
      transport: true,
      blutung: true,
      radialispuls: null,
    });
    expect(queue.pendingTriage).toHaveBeenCalledWith(7);
  });

  it('does not restore a slow pending-intent read over a checkbox just edited', async () => {
    let complete!: (value: object[]) => void;
    queue.pendingTriage.mockReturnValue(new Promise((resolve) => (complete = resolve)));
    const instance = await page();
    api.updateTriage.mockReturnValue(throwError(() => new TypeError('offline')));
    instance.flagsForm.controls.transport.setValue(true);
    instance.saveFlags('transport');
    complete([{ transport: false }]);
    await Promise.resolve();
    expect(instance.flagsForm.controls.transport.value).toBe(true);
  });

  it('removes acknowledged intent from the open form after the authoritative conflict response is cached', async () => {
    const sync = TestBed.inject(SyncStatusService);
    const acknowledgedAt = new Date('2026-09-08T00:00:00Z');
    sync.setPending(1, acknowledgedAt.toISOString());
    sync.markQueueFlushed(acknowledgedAt);
    queue.pendingTriage.mockResolvedValue([{ transport: true }]);
    const instance = await page();
    expect(instance.flagsForm.controls.transport.value).toBe(true);
    patient.set({ ...patient(), transport: false });
    TestBed.tick();
    await Promise.resolve();
    expect(instance.flagsForm.controls.transport.value).toBe(true);
    queue.pendingTriage.mockResolvedValue([]);
    sync.markQueueFlushed(acknowledgedAt);
    sync.setPending(0, null);
    TestBed.tick();
    await Promise.resolve();
    expect(instance.flagsForm.controls.transport.value).toBe(false);
  });

  it('preserves another device updates while a local checkbox is queued offline', async () => {
    const instance = await page();
    api.updateTriage.mockReturnValue(throwError(() => new TypeError('offline')));
    instance.flagsForm.controls.transport.setValue(true);
    instance.saveFlags('transport');
    expect(queue.queueTriage).toHaveBeenCalledWith(
      7,
      { transport: true, clientUpdatedAt: expect.any(String) },
      expect.any(String),
    );
    queue.pendingTriage.mockResolvedValue([{ transport: true }]);
    patient.set({ ...patient(), atmung: false, blutung: null });
    TestBed.tick();
    await Promise.resolve();
    expect(instance.flagsForm.getRawValue()).toMatchObject({
      respiration: false,
      blutung: null,
      transport: true,
    });
  });

  it('keeps the first attempt ID and order on failure and gives an edited order a new ID', async () => {
    const instance = await page();
    api.updateTriage.mockReturnValue(throwError(() => new TypeError('response lost')));
    const body = { transport: true };
    instance.save(body);
    const first = queue.queueTriage.mock.calls[0];
    expect(first[2]).toMatch(/^[0-9a-f-]{36}$/);
    expect(queue.queueTriage.mock.calls[0]).toEqual(first);
    body.transport = false;
    expect(first[1].transport).toBe(true);
    instance.save(body);
    const second = queue.queueTriage.mock.calls[1];
    expect(second[2]).not.toBe(first[2]);
    expect(second[1].transport).toBe(false);
    expect(queue.queueTriage.mock.calls[1]).toEqual(second);
  });

  it('queues a manual location whose response was lost with the ID of the online attempt', async () => {
    const instance = await page();
    api.updatePatientLocation.mockReturnValue(throwError(() => new TypeError('response lost')));
    instance.locationForm.patchValue({ lat: 48.2, lng: 16.3 });
    instance.saveManualLocation();
    const online = queue.queueLocation.mock.calls[0];
    expect(online[2]).toMatch(/^[0-9a-f-]{36}$/);
    expect(queue.queueLocation.mock.calls[0]).toEqual(online);
    instance.saveManualLocation();
    expect(queue.queueLocation.mock.calls[1][2]).not.toBe(online[2]);
  });
  it.each(['triage', 'location'])(
    'does not dispatch %s until local storage commits and reports failures',
    async (kind) => {
      const instance = await page();
      const persist = kind === 'triage' ? queue.queueTriage : queue.queueLocation;
      let reject!: (error: Error) => void;
      persist.mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
      );
      const submit =
        kind === 'triage'
          ? () => instance.save({ transport: true })
          : () => {
              instance.locationForm.patchValue({ lat: 48.2, lng: 16.3 });
              return instance.saveManualLocation();
            };
      const saving = submit();
      expect(queue.flush).not.toHaveBeenCalled();
      reject(new Error('IndexedDB transaction aborted'));
      await saving;
      expect(queue.flush).not.toHaveBeenCalled();
      expect(instance.error()).toContain('nicht dauerhaft gespeichert');
      await submit();
      expect(queue.flush).toHaveBeenCalledWith(true);
    },
  );

  it('transitions triage and location status messages from pending to saved on acknowledgement', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const triageWriteId = queue.queueTriage.mock.calls[0][2];
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: triageWriteId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'rot' },
    });
    expect(instance.message()).toBe('Gespeichert.');

    instance.locationForm.patchValue({ lat: 48.2, lng: 16.3 });
    await instance.saveManualLocation();
    const locationWriteId = queue.queueLocation.mock.calls[0][2];
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: locationWriteId,
      type: 'location',
      superseded: false,
      patient: { ...patient(), latitudePatient: 48.2, longitudePatient: 16.3 },
    });
    expect(instance.message()).toBe('Position gespeichert.');
  });

  it('keeps pending status when an older write is acknowledged after a newer edit', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const firstWriteId = queue.queueTriage.mock.calls[0][2];
    await instance.save({ triageColor: 'gelb' });
    const secondWriteId = queue.queueTriage.mock.calls[1][2];

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: firstWriteId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'rot' },
    });
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: secondWriteId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'gelb' },
    });
    expect(instance.message()).toBe('Gespeichert.');
  });

  it('clears the saved banner on field conflict rejection', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const conflictWriteId = queue.queueTriage.mock.calls[0][2];
    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: conflictWriteId,
      type: 'triage',
      superseded: false,
      patient: {
        ...patient(),
        fieldResults: [{ field: 'triageColor', outcome: 'rejected' }],
      },
    });
    expect(instance.message()).toBe('');
  });

  it('matches blocked items by writeId so an older blocked triage edit does not fail a newer edit', async () => {
    blockedItems.set([
      {
        id: 'triage:7:old',
        writeId: 'old-blocked-write',
        type: 'triage',
        patientId: 7,
        errorStatus: 400,
        lastError: 'Alte Triage abgelehnt.',
        createdAt: new Date().toISOString(),
      },
    ]);
    const instance = await page();

    await instance.save({ triageColor: 'gelb' });
    TestBed.tick();
    const newWriteId = queue.queueTriage.mock.calls[0][2];
    expect(instance.error()).toBe('');
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: newWriteId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'gelb' },
    });
    expect(instance.message()).toBe('Gespeichert.');
    expect(instance.error()).toBe('');
  });

  it('reactively reports a deferred rejection that arrives after flush returns', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    TestBed.tick();
    const writeId = queue.queueTriage.mock.calls[0][2];
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');
    expect(instance.error()).toBe('');

    blockedItems.set([
      {
        id: `triage:7:${writeId}`,
        writeId,
        type: 'triage',
        patientId: 7,
        errorStatus: 403,
        lastError: 'Einsatz abgeschlossen.',
        createdAt: new Date().toISOString(),
      },
    ]);
    TestBed.tick();
    expect(instance.message()).toBe('');
    expect(instance.error()).toBe('Einsatz abgeschlossen.');
  });

  it('clears the blocked error and shows saved status when a retried write succeeds', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const writeId = queue.queueTriage.mock.calls[0][2];
    queuedWriteIds.set(new Set([writeId]));
    blockedItems.set([
      {
        id: `triage:7:${writeId}`,
        writeId,
        type: 'triage',
        patientId: 7,
        errorStatus: 403,
        lastError: 'Einsatz vorübergehend gesperrt.',
        createdAt: new Date().toISOString(),
      },
    ]);
    TestBed.tick();
    expect(instance.error()).toBe('Einsatz vorübergehend gesperrt.');
    expect(instance.message()).toBe('');

    blockedItems.set([]);
    TestBed.tick();
    expect(instance.error()).toBe('');
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'rot' },
    });
    queuedWriteIds.set(new Set());
    TestBed.tick();
    expect(instance.error()).toBe('');
    expect(instance.message()).toBe('Gespeichert.');
  });

  it('clears the rejection error when a blocked write is discarded', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const writeId = queue.queueTriage.mock.calls[0][2];
    queuedWriteIds.set(new Set([writeId]));
    blockedItems.set([
      {
        id: `triage:7:${writeId}`,
        writeId,
        type: 'triage',
        patientId: 7,
        errorStatus: 400,
        lastError: 'Ungültiger Wert.',
        createdAt: new Date().toISOString(),
      },
    ]);
    TestBed.tick();
    expect(instance.error()).toBe('Ungültiger Wert.');

    queuedWriteIds.set(new Set());
    blockedItems.set([]);
    TestBed.tick();
    expect(instance.error()).toBe('');
    expect(instance.message()).toBe('');
  });

  it('keeps tracking a write after local persistence fails so automatic recovery clears the error', async () => {
    const instance = await page();
    queue.queueTriage.mockRejectedValueOnce(new Error('IndexedDB transaction aborted'));

    await instance.save({ triageColor: 'rot' });
    const writeId = queue.queueTriage.mock.calls[0][2];
    expect(instance.error()).toContain('nicht dauerhaft gespeichert');
    expect(instance.message()).toBe('');

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'rot' },
    });
    expect(instance.error()).toBe('');
    expect(instance.message()).toBe('Gespeichert.');
  });

  it('preserves location validation errors when an in-flight triage acknowledgement arrives', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const triageWriteId = queue.queueTriage.mock.calls[0][2];

    await instance.saveManualLocation();
    expect(instance.locationValidationError()).toBe('Latitude und Longitude sind erforderlich.');

    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: triageWriteId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'rot' },
    });
    expect(instance.message()).toBe('Gespeichert.');
    expect(instance.locationValidationError()).toBe('Latitude und Longitude sind erforderlich.');

    instance.locationForm.patchValue({ lat: 48.2, lng: 16.3 });
    expect(instance.locationValidationError()).toBe('');
  });

  it('clears the previous saved banner immediately when a new save starts', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const firstWriteId = queue.queueTriage.mock.calls[0][2];
    patientResults.next({
      patientId: 7,
      sourcePatientId: 7,
      writeId: firstWriteId,
      type: 'triage',
      superseded: false,
      patient: { ...patient(), triageColor: 'rot' },
    });
    expect(instance.message()).toBe('Gespeichert.');

    let resolveSecond!: () => void;
    queue.queueTriage.mockReturnValueOnce(
      new Promise<void>((resolve) => (resolveSecond = resolve)),
    );
    const second = instance.save({ triageColor: 'gelb' });
    expect(instance.message()).toBe('');

    resolveSecond();
    await second;
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');
  });

  it.each(['triage', 'location'])(
    'ignores an earlier %s persistence error after a newer edit starts',
    async (kind) => {
      const instance = await page();
      const persist = kind === 'triage' ? queue.queueTriage : queue.queueLocation;
      let rejectFirst!: (error: Error) => void;
      persist.mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          rejectFirst = fail;
        }),
      );
      const submit =
        kind === 'triage'
          ? (color: string) => instance.save({ triageColor: color })
          : () => {
              instance.locationForm.patchValue({ lat: 48.2, lng: 16.3 });
              return instance.saveManualLocation();
            };

      const first = submit('rot');
      const second = submit('gelb');
      await second;
      const secondWriteId = persist.mock.calls[1][2];

      patientResults.next({
        patientId: 7,
        sourcePatientId: 7,
        writeId: secondWriteId,
        type: kind,
        superseded: false,
        patient: { ...patient(), triageColor: 'gelb' },
      });
      const expectedSaved = kind === 'location' ? 'Position gespeichert.' : 'Gespeichert.';
      expect(instance.message()).toBe(expectedSaved);

      rejectFirst(new Error('IndexedDB transaction aborted'));
      await first;
      expect(instance.error()).toBe('');
      expect(instance.message()).toBe(expectedSaved);
    },
  );

  it('clears the local-save retry error once a recovered write appears in the durable queue', async () => {
    const instance = await page();
    queue.queueTriage.mockRejectedValueOnce(new Error('IndexedDB transaction aborted'));

    await instance.save({ triageColor: 'rot' });
    const writeId = queue.queueTriage.mock.calls[0][2];
    expect(instance.error()).toContain('nicht dauerhaft');

    queuedWriteIds.set(new Set([writeId]));
    TestBed.tick();
    expect(instance.error()).toBe('');
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');
  });

  it('clears pending status without implying server acceptance when a dependent write is discarded', async () => {
    patient.set({ ...patient(), id: -7 });
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    const writeId = queue.queueTriage.mock.calls[0][2];
    queuedWriteIds.set(new Set([writeId]));
    TestBed.tick();
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');

    queuedWriteIds.set(new Set());
    TestBed.tick();
    expect(instance.message()).toBe('');
    expect(instance.error()).toBe('');
  });

  it('keeps pending status when a write has not yet been observed in queuedWriteIds', async () => {
    const instance = await page();

    await instance.save({ triageColor: 'rot' });
    TestBed.tick();
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');
    expect(instance.error()).toBe('');
  });

  it.each(['triage', 'location'])(
    'does not report a flush failure as a local %s persistence error',
    async (kind) => {
      const instance = await page();
      const persist = kind === 'triage' ? queue.queueTriage : queue.queueLocation;
      queue.flush.mockRejectedValueOnce(new Error('queue read failed'));
      const submit =
        kind === 'triage'
          ? () => instance.save({ triageColor: 'rot' })
          : () => {
              instance.locationForm.patchValue({ lat: 48.2, lng: 16.3 });
              return instance.saveManualLocation();
            };

      await submit();
      expect(instance.error()).toBe('');
      expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');
      expect(persist).toHaveBeenCalledTimes(1);
    },
  );

  it('does not overwrite durable status when capture rejects after a snapshot already confirmed the write', async () => {
    const instance = await page();
    let rejectCapture!: (error: Error) => void;
    queue.queueTriage.mockReturnValueOnce(
      new Promise<void>((_resolve, fail) => {
        rejectCapture = fail;
      }),
    );

    const saving = instance.save({ triageColor: 'rot' });
    const writeId = queue.queueTriage.mock.calls[0][2];
    queuedWriteIds.set(new Set([writeId]));
    TestBed.tick();
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');

    rejectCapture(new Error('unexpected post-snapshot rejection'));
    await saving;
    expect(instance.error()).toBe('');
    expect(instance.message()).toBe('Lokal gespeichert, Sync ausstehend.');
  });

  it('keeps flag restore errors separate from active write queue status', async () => {
    queue.pendingTriage.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    const instance = await page();

    await vi.waitFor(() => expect(instance.restoreError()).toContain('Lokale Triage-Änderungen'));

    await instance.save({ triageColor: 'rot' });
    const writeId = queue.queueTriage.mock.calls[0][2];
    queuedWriteIds.set(new Set([writeId]));
    TestBed.tick();
    expect(instance.restoreError()).toContain('Lokale Triage-Änderungen');
    expect(instance.error()).toBe('');
  });

  it('ignores an older failed pendingTriage read after a newer restore succeeds', async () => {
    let rejectOlder!: (error: Error) => void;
    queue.pendingTriage
      .mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          rejectOlder = fail;
        }),
      )
      .mockResolvedValueOnce([{ transport: true }]);

    const instance = await page();
    TestBed.inject(SyncStatusService).setPending(1, '2026-01-01T00:00:00Z');
    TestBed.tick();
    await Promise.resolve();
    expect(instance.flagsForm.controls.transport.value).toBe(true);
    expect(instance.restoreError()).toBe('');

    rejectOlder(new Error('stale read failed'));
    await Promise.resolve();
    expect(instance.restoreError()).toBe('');
    expect(instance.flagsForm.controls.transport.value).toBe(true);
  });

  it('ignores an in-flight failed restore from a previous patient and clears prior restore errors on patient switch', async () => {
    let rejectPatient7!: (error: Error) => void;
    queue.pendingTriage
      .mockRejectedValueOnce(new Error('initial patient 7 failure'))
      .mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          rejectPatient7 = fail;
        }),
      )
      .mockResolvedValueOnce([]);

    const instance = await page();
    await vi.waitFor(() => expect(instance.restoreError()).toContain('Lokale Triage-Änderungen'));

    TestBed.inject(SyncStatusService).setPending(1, '2026-01-01T00:00:00Z');
    TestBed.tick();

    patient.set({ ...patient(), id: 8 });
    TestBed.tick();
    expect(instance.restoreError()).toBe('');

    rejectPatient7(new Error('old patient failed'));
    await Promise.resolve();
    expect(instance.restoreError()).toBe('');
  });
});
