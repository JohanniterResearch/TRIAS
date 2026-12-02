import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, Router } from '@angular/router';
import { BehaviorSubject, of, Subject, throwError } from 'rxjs';

import { ApiClient } from '../../api/api-client';
import { AuthStore } from '../../auth/auth.store';
import { ResponderStateStore } from '../../responder/services/responder-state';
import { OfflineQueueService } from '../../sync/offline-queue.service';
import { ProtokollDraftStore } from '../services/protokoll-draft-store';
import { AmbulanzprotokollPage } from './ambulanzprotokoll-page';

describe('AmbulanzprotokollPage route reuse', () => {
  it('passes the same export key on explicit retry and starts a new action after success', async () => {
    const exportProtokollPage1 = vi
      .fn()
      .mockReturnValue(throwError(() => new TypeError('offline')));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { paramMap: new BehaviorSubject(convertToParamMap({ patientId: '1' })) },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        {
          provide: ApiClient,
          useValue: { getProtokollPage1: () => of(record('A')), exportProtokollPage1 },
        },
        {
          provide: ProtokollDraftStore,
          useValue: { get: () => Promise.resolve(null), put: vi.fn() },
        },
        { provide: OfflineQueueService, useValue: queue() },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
      ],
    });
    const page: any = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage());
    await tick();
    page.downloadExport();
    page.downloadExport();
    expect(exportProtokollPage1.mock.calls[1][1]).toBe(exportProtokollPage1.mock.calls[0][1]);
    expect(exportProtokollPage1.mock.calls[0][1]).toMatch(/^[0-9a-f-]{36}$/);
    URL.createObjectURL = vi.fn().mockReturnValue('blob:test');
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    exportProtokollPage1.mockReturnValue(of({}));
    page.downloadExport();
    page.downloadExport();
    expect(exportProtokollPage1.mock.calls[3][1]).not.toBe(exportProtokollPage1.mock.calls[2][1]);
    page.ngOnDestroy();
  });

  it('restores the signature when its canvas is recreated', async () => {
    history.replaceState({}, '');
    TestBed.configureTestingModule({
      imports: [AmbulanzprotokollPage],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            paramMap: new BehaviorSubject(convertToParamMap({ patientId: '1' })),
          },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        {
          provide: ApiClient,
          useValue: { getProtokollPage1: () => new Subject<any>() },
        },
        { provide: ProtokollDraftStore, useValue: { get: () => Promise.resolve(null) } },
        { provide: OfflineQueueService, useValue: queue() },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
        { provide: AuthStore, useValue: { activeSession: () => null } },
      ],
    });
    TestBed.overrideComponent(AmbulanzprotokollPage, {
      set: {
        imports: [],
        template: '@if (selectedZone()?.id === "signature") { <canvas #signatureCanvas></canvas> }',
      },
    });

    const fixture = TestBed.createComponent(AmbulanzprotokollPage);
    const page = fixture.componentInstance as any;
    const restoreSignature = vi.spyOn(page, 'restoreSignature');
    page.selectedZone.set({ id: 'signature' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('canvas')).not.toBeNull();
    const callsAfterCreate = restoreSignature.mock.calls.length;

    page.selectedZone.set(null);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('canvas')).toBeNull();

    page.selectedZone.set({ id: 'signature' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('canvas')).not.toBeNull();
    expect(restoreSignature.mock.calls.length).toBeGreaterThan(callsAfterCreate);
    fixture.destroy();
  });

  it('resets and loads the new patient when only the route parameter changes', async () => {
    history.replaceState({}, '');
    const params = new BehaviorSubject(convertToParamMap({ patientId: '1' }));
    const records = new Map([
      [1, new Subject<any>()],
      [2, new Subject<any>()],
    ]);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: { paramMap: convertToParamMap({ patientId: '1' }) },
            paramMap: params,
          },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        {
          provide: ApiClient,
          useValue: {
            getProtokollPage1: (id: number) => records.get(id)!,
            saveProtokollPage1: vi.fn(),
          },
        },
        {
          provide: ProtokollDraftStore,
          useValue: { get: () => Promise.resolve(null), put: vi.fn() },
        },
        {
          provide: OfflineQueueService,
          useValue: queue(),
        },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
      ],
    });
    const page = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage());
    await tick();

    expect((page as any).displayOption('manuell')).toBe('manuell');
    expect((page as any).displayOption('maschinell')).toBe('maschinell');
    expect((page as any).displayOption('m')).toBe('männlich');

    (page as any).selectedZone.set(
      (page as any).editableZones.find((zone: any) => zone.id === 'patient_block'),
    );
    expect((page as any).fieldVisible(2, 8)).toBe(true);
    expect((page as any).fieldVisible(2, 18)).toBe(false);
    (page as any).selectedZone.set(
      (page as any).editableZones.find((zone: any) => zone.id === 'anamnese_bodymap'),
    );
    expect((page as any).fieldVisible(58, 29)).toBe(true);

    params.next(convertToParamMap({ patientId: '2' }));
    await tick();
    records.get(2)!.next(record('B'));
    records.get(1)!.next(record('A'));

    expect((page as any).patientId()).toBe(2);
    expect((page as any).form().patient.vorname).toBe('B');
  });

  it('keeps pending intent ahead of an older acknowledgement with a later server timestamp', async () => {
    const offline = queue();
    offline.pendingProtocol.mockResolvedValue({
      ...record('Pending'),
      patientId: 1,
      writeId: 'pending',
    });
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { paramMap: new BehaviorSubject(convertToParamMap({ patientId: '1' })) },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        {
          provide: ApiClient,
          useValue: {
            getProtokollPage1: () =>
              of({ ...record('Acknowledged'), updatedAt: '2026-01-01T12:00:00Z' }),
          },
        },
        {
          provide: ProtokollDraftStore,
          useValue: {
            get: () =>
              Promise.resolve({ ...record('Acknowledged'), updatedAt: '2026-01-01T12:00:00Z' }),
          },
        },
        { provide: OfflineQueueService, useValue: offline },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
      ],
    });
    const page = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage());
    await tick();
    expect((page as any).form().patient.vorname).toBe('Pending');
    page.ngOnDestroy();
  });

  it('displays matching queue acknowledgements and ignores superseded results', async () => {
    const offline = queue();
    const params = new BehaviorSubject(convertToParamMap({ patientId: '1' }));
    TestBed.configureTestingModule({
      providers: [
        { provide: ActivatedRoute, useValue: { paramMap: params } },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        {
          provide: ApiClient,
          useValue: {
            getProtokollPage1: () => new Subject<any>(),
            saveProtokollPage1: () => of({ ...record('A'), warnings: ['Server-only warning.'] }),
          },
        },
        {
          provide: ProtokollDraftStore,
          useValue: { get: () => Promise.resolve(null), put: () => Promise.resolve() },
        },
        {
          provide: OfflineQueueService,
          useValue: offline,
        },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
        { provide: AuthStore, useValue: { activeSession: () => ({ tokenType: 'leitstelle' }) } },
      ],
    });
    const page = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage());
    await tick();

    (page as any).save('finalized');
    await tick();
    offline.protocolSaved.next({
      patientId: 1,
      writeId: 'superseded',
      record: { ...record('A'), warnings: ['Wrong'] },
    });
    expect((page as any).warnings()).not.toContain('Wrong');
    offline.protocolSaved.next({
      patientId: 1,
      writeId: 'write-1',
      record: {
        ...record('A'),
        status: 'finalized',
        finalizedAt: '2026-01-01T12:00:00Z',
        warnings: ['Server-only warning.'],
      },
    });
    expect((page as any).warnings()).toContain('Server-only warning.');
    expect((page as any).status()).toBe('finalized');
    expect((page as any).finalizedAt()).toBe('2026-01-01T12:00:00Z');
    expect(offline.flush).toHaveBeenCalledWith(true);

    // A finalized protocol is read-only until a correction with a reason is started.
    (page as any).setValue('patient.vorname', 'Ignored');
    expect(offline.queueProtocol).toHaveBeenCalledTimes(1);
    expect((page as any).locked()).toBe(true);

    vi.spyOn(window, 'prompt').mockReturnValue('Name falsch erfasst');
    (page as any).startCorrection();
    (page as any).setValue('patient.vorname', 'Newest');
    expect(offline.queueProtocol).toHaveBeenLastCalledWith(
      1,
      expect.objectContaining({
        status: 'finalized',
        correctionReason: 'Name falsch erfasst',
        formState: expect.objectContaining({
          patient: expect.objectContaining({ vorname: 'Newest' }),
        }),
      }),
      expect.anything(),
    );
    page.ngOnDestroy();
    await tick();
    expect(offline.queueProtocol).toHaveBeenCalledTimes(2);
  });
});

describe('AmbulanzprotokollPage finalized lock', () => {
  it('offers QR sessions no correction and ignores their edits', async () => {
    const offline = queue();
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { paramMap: new BehaviorSubject(convertToParamMap({ patientId: '1' })) },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        {
          provide: ApiClient,
          useValue: {
            getProtokollPage1: () =>
              of({ ...record('Final'), status: 'finalized', updatedAt: '2026-01-01T12:00:00Z' }),
          },
        },
        {
          provide: ProtokollDraftStore,
          useValue: { get: () => Promise.resolve(null), put: () => Promise.resolve() },
        },
        { provide: OfflineQueueService, useValue: offline },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
        { provide: AuthStore, useValue: { activeSession: () => ({ tokenType: 'qr' }) } },
      ],
    });
    const page = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage());
    await tick();

    expect((page as any).locked()).toBe(true);
    expect((page as any).canCorrect()).toBe(false);
    (page as any).setValue('patient.vorname', 'Changed');
    (page as any).save('draft');
    expect(offline.queueProtocol).not.toHaveBeenCalled();
    expect((page as any).form().patient.vorname).toBe('Final');
  });
});

describe('AmbulanzprotokollPage legacy queue acknowledgement', () => {
  it.each([false, true])(
    'correlates the loaded legacy snapshot and protects newer edits (newer=%s)',
    async (newer) => {
      const offline = queue();
      offline.pendingProtocol.mockResolvedValue({
        ...record('Legacy'),
        patientId: 1,
        legacyIdentity: 'exact-loaded-snapshot',
      });
      let persistNew!: (writeId: string) => void;
      offline.queueProtocol.mockReturnValue(
        new Promise<string>((resolve) => {
          persistNew = resolve;
        }),
      );
      TestBed.configureTestingModule({
        providers: [
          {
            provide: ActivatedRoute,
            useValue: { paramMap: new BehaviorSubject(convertToParamMap({ patientId: '1' })) },
          },
          { provide: Router, useValue: { navigateByUrl: vi.fn() } },
          { provide: ApiClient, useValue: { getProtokollPage1: () => new Subject<any>() } },
          { provide: ProtokollDraftStore, useValue: { get: () => Promise.resolve(null) } },
          { provide: OfflineQueueService, useValue: offline },
          { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
        ],
      });
      const page = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage()) as any;
      await tick();
      expect(page.currentWriteId).toBeUndefined();
      expect(page.form().patient.vorname).toBe('Legacy');
      const confirmation = {
        patientId: 1,
        sourcePatientId: 1,
        writeId: 'persisted-uuid',
        legacyIdentity: 'exact-loaded-snapshot',
        record: {
          ...record('Legacy'),
          status: 'finalized',
          finalizedAt: '2026-11-01T12:00:00Z',
          warnings: ['Confirmed server warning'],
        },
      };
      // Missing currentWriteId alone must never authorize an unrelated acknowledgement.
      offline.protocolSaved.next({ ...confirmation, legacyIdentity: 'other-snapshot' });
      expect(page.status()).toBe('draft');
      expect(page.warnings()).toEqual([]);
      if (newer) page.setValue('patient.vorname', 'Newer edit');
      const saveState = page.saveState();
      offline.protocolSaved.next(confirmation);
      if (newer) {
        // Reject the old result even while the new UUID has not yet returned from persistence.
        expect(page.currentWriteId).toBeUndefined();
        expect(page.form().patient.vorname).toBe('Newer edit');
        expect(page.status()).toBe('draft');
        expect(page.finalizedAt()).toBeNull();
        expect(page.warnings()).toEqual([]);
        expect(page.saveState()).toBe(saveState);
        persistNew('newer-uuid');
        await tick();
        offline.protocolSaved.next(confirmation);
        expect(page.currentWriteId).toBe('newer-uuid');
        expect(page.status()).toBe('draft');
        expect(page.warnings()).toEqual([]);
      } else {
        expect(page.currentWriteId).toBe('persisted-uuid');
        expect(page.status()).toBe('finalized');
        expect(page.finalizedAt()).toBe('2026-11-01T12:00:00Z');
        expect(page.warnings()).toEqual(['Confirmed server warning']);
        expect(page.saveState()).toMatch(/^server /);
      }
      page.ngOnDestroy();
    },
  );
  it('applies rejected server fields individually and preserves a newer local edit, even an edit back to the same value', async () => {
    const offline = queue();
    let counter = 0;
    offline.queueProtocol.mockImplementation(() => Promise.resolve('order-' + ++counter));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { paramMap: new BehaviorSubject(convertToParamMap({ patientId: '1' })) },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        { provide: ApiClient, useValue: { getProtokollPage1: () => of(record('Alt')) } },
        {
          provide: ProtokollDraftStore,
          useValue: { get: () => Promise.resolve(null), put: vi.fn() },
        },
        { provide: OfflineQueueService, useValue: offline },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
      ],
    });
    const page: any = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage());
    await tick();
    page.setValue('patient.vorname', 'Alt');
    await tick();
    page.setValue('patient.familienname', 'Neu');
    await tick();
    const results = ['patient.vorname', 'patient.familienname'].map((field) => ({
      field,
      outcome: 'rejected',
      conflictReason: 'older_edit',
      serverValue: 'Server',
    }));
    offline.protocolResults.next({
      patientId: 1,
      sourcePatientId: 1,
      writeId: 'order-1',
      record: { ...record('Server'), fieldResults: results },
    });
    expect(page.form().patient.vorname).toBe('Server');
    expect(page.form().patient.familienname).toBe('Neu');
    page.setValue('patient.vorname', 'Andere');
    await tick();
    page.setValue('patient.vorname', 'Server');
    await tick();
    offline.protocolResults.next({
      patientId: 1,
      sourcePatientId: 1,
      writeId: 'order-3',
      record: {
        ...record('Veraltet'),
        fieldResults: [{ field: 'patient.vorname', outcome: 'rejected', serverValue: 'Veraltet' }],
      },
    });
    expect(page.form().patient.vorname).toBe('Server');
    page.ngOnDestroy();
  });
  it('reconciles a conflict received while the pending draft is still loading after reload', async () => {
    const offline = queue();
    let finish!: (value: any) => void;
    offline.pendingProtocol.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const result = {
      patientId: 1,
      sourcePatientId: 1,
      writeId: 'reloaded',
      record: {
        ...record('Server'),
        fieldResults: [{ field: 'patient.vorname', outcome: 'rejected', serverValue: 'Server' }],
      },
    };
    let received: any;
    (offline as any).protocolResult = () => received;
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ActivatedRoute,
          useValue: { paramMap: new BehaviorSubject(convertToParamMap({ patientId: '1' })) },
        },
        { provide: Router, useValue: { navigateByUrl: vi.fn() } },
        { provide: ApiClient, useValue: { getProtokollPage1: () => of(record('Server')) } },
        {
          provide: ProtokollDraftStore,
          useValue: { get: () => Promise.resolve(record('Alt')), put: vi.fn() },
        },
        { provide: OfflineQueueService, useValue: offline },
        { provide: ResponderStateStore, useValue: { patient: () => null, scene: () => null } },
      ],
    });
    const page: any = TestBed.runInInjectionContext(() => new AmbulanzprotokollPage());
    await tick();
    received = result;
    offline.protocolResults.next(result); // Response arrives before pending.writeId is loaded.
    finish({ ...record('Alt'), patientId: 1, writeId: 'reloaded' });
    await tick();
    expect(page.form().patient.vorname).toBe('Server');
    page.ngOnDestroy();
  });
});

function record(name: string): any {
  return {
    status: 'draft',
    finalizedAt: null,
    updatedAt: '2026-01-01T10:00:00Z',
    formState: { patient: { vorname: name } },
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve));
}

function queue() {
  return {
    queueProtocol: vi.fn().mockResolvedValue('write-1'),
    whenReady: () => Promise.resolve(),
    pendingProtocol: vi.fn().mockResolvedValue(null),
    protocolSaved: new Subject<any>(),
    protocolResults: new Subject<any>(),
    flush: vi.fn().mockResolvedValue(undefined),
  };
}
