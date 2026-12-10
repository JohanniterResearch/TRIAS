import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';

import { ApiClient, ApiRequestError } from '../api/api-client';
import { ProtokollDraftStore } from '../protokoll/services/protokoll-draft-store';
import { ResponderStateStore } from '../responder/services/responder-state';
import { TriageDraftStore } from '../responder/services/triage-draft-store';
import { OfflineQueueService, sameQueueWrite } from './offline-queue.service';
import { SyncStatusService } from './sync-status.service';

describe('OfflineQueueService', () => {
  let api: Record<
    | 'updateTriage'
    | 'saveProtokollPage1'
    | 'updatePatientLocation'
    | 'toggleBodyPart'
    | 'getHealth',
    ReturnType<typeof vi.fn>
  >;
  let sync: {
    setPending: ReturnType<typeof vi.fn>;
    markQueueFlushed: ReturnType<typeof vi.fn>;
    serverReachable: ReturnType<typeof vi.fn>;
    queueReady: ReturnType<typeof signal<boolean>>;
    lastQueueError: ReturnType<typeof signal<string | null>>;
  };
  let service: OfflineQueueService;

  beforeEach(() => {
    vi.spyOn(OfflineQueueService.prototype as any, 'refreshStatus').mockResolvedValue(undefined);
    vi.spyOn(OfflineQueueService.prototype as any, 'reconcileMappings').mockResolvedValue(
      undefined,
    );
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    api = {
      updateTriage: vi.fn(),
      saveProtokollPage1: vi.fn(),
      updatePatientLocation: vi.fn(),
      toggleBodyPart: vi.fn(),
      getHealth: vi.fn().mockReturnValue(of({ status: 'healthy' })),
    };
    const queueReady = signal(true);
    const lastQueueError = signal<string | null>(null);
    sync = {
      setPending: vi.fn((_count, _oldestAt, _failedCount = 0, lastError: string | null = null) => {
        queueReady.set(true);
        lastQueueError.set(lastError);
      }),
      markQueueFlushed: vi.fn(),
      serverReachable: vi.fn().mockReturnValue(true),
      queueReady,
      lastQueueError,
    };
    TestBed.configureTestingModule({
      providers: [
        OfflineQueueService,
        { provide: ApiClient, useValue: api },
        {
          provide: ResponderStateStore,
          useValue: { patient: () => null, replacePatient: vi.fn() },
        },
        { provide: TriageDraftStore, useValue: { rekey: vi.fn() } },
        {
          provide: ProtokollDraftStore,
          useValue: { rekey: vi.fn(), put: vi.fn().mockResolvedValue(undefined) },
        },
        { provide: SyncStatusService, useValue: sync },
      ],
    });
    service = TestBed.inject(OfflineQueueService);
  });

  it('preserves a rejected legacy body order verbatim and blocks automatic retries', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const body = { idpatient: 7, bodyPartId: 'bauch_vorne' as const, isClicked: true };
    const original = {
      id: 'body-part:7:bauch_vorne',
      type: 'body-part',
      patientId: 7,
      body,
      writeId: 'old-order-uuid',
      createdAt: '2026-01-01T00:00:00Z',
    };
    let stored: any = structuredClone(original);
    vi.spyOn(service as any, 'items').mockImplementation(async () => [stored]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    vi.spyOn(service as any, 'replaceIfCurrent').mockImplementation(
      async (_item: any, next: any) => {
        stored = next;
        return true;
      },
    );
    const remove = vi.spyOn(service as any, 'deleteIfCurrent');
    api.toggleBodyPart.mockReturnValue(
      throwError(
        () =>
          new ApiRequestError(400, {
            error: 'Alte Körperregion: keine automatische Zuordnung freigegeben.',
          }),
      ),
    );
    await service.flush(true);
    await service.flush(true);
    expect(api.toggleBodyPart).toHaveBeenCalledOnce();
    expect(api.toggleBodyPart).toHaveBeenCalledWith(body, original.writeId);
    expect(stored).toMatchObject({ ...original, state: 'blocked', errorStatus: 400 });
    expect(remove).not.toHaveBeenCalled();
  });

  it.each(['triage', 'location', 'body-part', 'manual-patient'])(
    'durably upgrades legacy %s identity without inventing an edit time',
    async (type) => {
      let stored: any = {
        id: 'legacy',
        type,
        patientId: 7,
        createdAt: '2026-01-01T00:00:00Z',
        body: {},
      };
      (service as any).withStore = vi.fn(async (_name: string, _mode: string, work: any) =>
        work({
          get: () => successfulRequest(structuredClone(stored)),
          put: (item: any) => {
            stored = structuredClone(item);
            return successfulRequest(item);
          },
        }),
      );
      const first = await (service as any).ensureQueueWriteId(structuredClone(stored));
      expect(first.writeId).toMatch(/^[0-9a-f-]{36}$/);
      expect(stored.writeId).toBe(first.writeId);
      expect(first.body).not.toHaveProperty('clientUpdatedAt');
      if (type === 'manual-patient') expect(first.body.clientGeneratedId).toBe(first.writeId);
      const retry = await (service as any).ensureQueueWriteId(structuredClone(stored));
      expect(retry).toEqual(first);
    },
  );

  it('uses one intentional replacement key for full protocol snapshots', async () => {
    const added: any[] = [];
    vi.spyOn(service as any, 'add').mockImplementation((item: any) => added.push(item));

    await service.queueProtocol(7, { status: 'draft', formState: { version: 1 } } as any);
    await service.queueProtocol(7, { status: 'draft', formState: { version: 2 } } as any);

    expect(added[0].id).toBe('protocol:7');
    expect(added[1].id).toBe('protocol:7');
    expect(added[1].body.formState).toEqual({ version: 2 });
    expect(added[0].writeId).not.toBe(added[1].writeId);
  });

  it('blocks logout from edit capture through failed persistence and retries the snapshot', async () => {
    let fail!: (error: Error) => void;
    const add = vi
      .spyOn(service as any, 'add')
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => (fail = reject)));
    const writing = service.queueProtocol(7, { status: 'draft', formState: { version: 1 } } as any);
    expect((service as any).localWrites()).toBe(1);
    await Promise.resolve();
    fail(new Error('quota'));
    await expect(writing).rejects.toThrow('quota');
    expect((service as any).localWrites()).toBe(1);
    await expect(service.clear()).rejects.toThrow('Lokale Speicherung');
    expect((await service.pendingProtocol(7))?.formState).toEqual({ version: 1 });
    add.mockResolvedValue(undefined);
    vi.spyOn(service as any, 'items').mockResolvedValue([]);
    await service.flush();
    expect(add).toHaveBeenCalledTimes(2);
    expect((service as any).localWrites()).toBe(0);
  });

  it('persists before starting the root transmission delay', async () => {
    vi.useFakeTimers();
    let complete!: () => void;
    vi.spyOn(service as any, 'add').mockImplementation(
      () => new Promise<void>((resolve) => (complete = resolve)),
    );
    const flush = vi.spyOn(service, 'flush').mockResolvedValue(undefined);
    const writing = service.queueProtocol(7, { status: 'draft', formState: {} } as any);
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(800);
    expect(flush).not.toHaveBeenCalled();
    complete();
    await writing;
    await vi.advanceTimersByTimeAsync(799);
    expect(flush).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(flush).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });

  it('does not treat a newer replacement as the in-flight protocol write', () => {
    const inFlight = { ...triage('protocol:7', 7), type: 'protocol', writeId: 'v1' } as any;
    const replacement = {
      ...inFlight,
      writeId: 'v2',
      body: { status: 'draft', formState: { version: 2 } },
    };

    expect(sameQueueWrite(replacement, inFlight)).toBe(false);
    expect(sameQueueWrite(inFlight, inFlight)).toBe(true);
  });

  it('retains provisional route identity while replay uses the reconciled patient ID', async () => {
    const item = {
      ...triage('protocol:-7', -7),
      type: 'protocol',
      writeId: 'v1',
      body: { status: 'draft', formState: {} },
    };
    vi.spyOn(service as any, 'items').mockResolvedValue([item]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    api.saveProtokollPage1.mockReturnValue(of({ patientId: 7, warnings: [] }));
    expect(await service.pendingProtocol(-7)).toMatchObject({ patientId: -7, writeId: 'v1' });
    expect(await (service as any).replay(item)).toMatchObject({
      patientId: 7,
      sourcePatientId: -7,
      writeId: 'v1',
    });
    expect(api.saveProtokollPage1).toHaveBeenCalledWith(7, item.body, 'v1');
  });

  it('retries a protocol with the original key and immutable body after a lost response', async () => {
    let persisted: any;
    vi.spyOn(service as any, 'add').mockImplementation(async (item: any) => {
      persisted = structuredClone(item);
    });
    const body = {
      status: 'finalized' as const,
      formState: { patient: { vorname: 'Original' } },
      clientUpdatedAt: '2026-01-01T10:00:00Z',
    };
    const original = structuredClone(body);
    const writeId = await service.queueProtocol(7, body as any);
    body.formState.patient.vorname = 'Changed';
    vi.spyOn(service as any, 'items').mockImplementation(async () => [structuredClone(persisted)]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    vi.spyOn(service as any, 'replaceIfCurrent').mockImplementation(
      async (_old: any, next: any) => {
        persisted = structuredClone(next);
        return true;
      },
    );
    vi.spyOn(service as any, 'withStore').mockImplementation(
      async (_store: any, _mode: any, work: any) =>
        work({ get: () => successfulRequest(structuredClone(persisted)) }),
    );
    const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(true);
    api.saveProtokollPage1
      .mockReturnValueOnce(throwError(() => new TypeError('response lost')))
      .mockReturnValueOnce(of({ ...original, patientId: 7, warnings: [] }));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await service.flush(true);
    expect(remove).not.toHaveBeenCalled();
    expect(persisted).toMatchObject({ writeId, body: original, state: 'retrying' });
    await service.retry(persisted.id);
    expect(api.saveProtokollPage1).toHaveBeenNthCalledWith(1, 7, original, writeId);
    expect(api.saveProtokollPage1).toHaveBeenNthCalledWith(2, 7, original, writeId);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('commits a legacy protocol key before transmission and reuses a concurrently assigned key', async () => {
    const item = {
      ...triage('protocol:7', 7),
      writeId: undefined,
      type: 'protocol',
      body: { status: 'draft', formState: {} },
    };
    let stored: any = structuredClone(item);
    let committed = false;
    let finishCommit!: () => void;
    const commit = new Promise<void>((resolve) => {
      finishCommit = resolve;
    });
    vi.spyOn(service as any, 'items').mockImplementation(async () => [structuredClone(stored)]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    vi.spyOn(service as any, 'withStore').mockImplementation(
      async (_store: any, mode: any, work: any) => {
        const result = await work({
          get: () => successfulRequest(structuredClone(stored)),
          put: (next: any) => {
            stored = structuredClone(next);
            return successfulRequest(undefined);
          },
        });
        if (mode === 'readwrite') {
          await commit;
          committed = true;
        }
        return result;
      },
    );
    vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(true);
    api.saveProtokollPage1.mockImplementation(() => {
      expect(committed).toBe(true);
      return of({ patientId: 7, warnings: [] });
    });
    const loaded = await service.pendingProtocol(7);
    expect(loaded?.writeId).toBeUndefined();
    expect(loaded?.legacyIdentity).toBe(JSON.stringify([item.id, item.createdAt, item.body]));
    const acknowledgements: any[] = [];
    service.protocolSaved.subscribe((result) => acknowledgements.push(result));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const flushing = service.flush(true);
    await vi.waitFor(() => expect(stored.writeId).toBeDefined());
    expect(api.saveProtokollPage1).not.toHaveBeenCalled();
    finishCommit();
    await flushing;
    expect(api.saveProtokollPage1).toHaveBeenCalledWith(7, item.body, stored.writeId);
    expect(acknowledgements).toEqual([
      expect.objectContaining({ writeId: stored.writeId, legacyIdentity: loaded?.legacyIdentity }),
    ]);
    expect(await (service as any).ensureProtocolWriteId(item)).toMatchObject({
      writeId: stored.writeId,
    });
  });

  it('does not send a legacy protocol when persisting its key fails or a newer snapshot replaced it', async () => {
    const item = {
      ...triage('protocol:7', 7),
      writeId: undefined,
      type: 'protocol',
      body: { status: 'draft', formState: {} },
    };
    vi.spyOn(service as any, 'items').mockResolvedValue([item]);
    const store = vi
      .spyOn(service as any, 'withStore')
      .mockRejectedValue(new Error('transaction aborted'));
    const failure = vi.spyOn(service as any, 'recordFailure').mockResolvedValue(false);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await service.flush(true);
    expect(api.saveProtokollPage1).not.toHaveBeenCalled();
    expect(failure).toHaveBeenCalledOnce();
    store.mockImplementation(async (_store: any, _mode: any, work: any) =>
      work({
        get: () =>
          successfulRequest({
            ...item,
            writeId: 'newer',
            body: { status: 'finalized', formState: {} },
          }),
      }),
    );
    await service.flush(true);
    expect(api.saveProtokollPage1).not.toHaveBeenCalled();
  });

  it('keeps disjoint triage intents as separate queue events', async () => {
    const added: any[] = [];
    vi.spyOn(service as any, 'add').mockImplementation((item: any) => added.push(item));

    await service.queueTriage(7, { triageColor: 'rot' } as any);
    await service.queueTriage(7, { dringend: true } as any);

    expect(added).toHaveLength(2);
    expect(added[0].id).not.toBe(added[1].id);
    expect(added[0].writeId).not.toBe(added[1].writeId);
  });

  it('replays a persisted triage order with its original writeId and payload after a failure', async () => {
    const writeId = crypto.randomUUID();
    const body = { transport: true, clientUpdatedAt: '2026-01-01T10:00:00Z' };
    let persisted: any;
    vi.spyOn(service as any, 'add').mockImplementation(async (item: any) => {
      persisted = structuredClone(item);
      expect(item.body).not.toBe(body);
    });
    await service.queueTriage(7, body, writeId);
    body.transport = false;
    const original = { transport: true, clientUpdatedAt: '2026-01-01T10:00:00Z' };
    vi.spyOn(service as any, 'items').mockImplementation(async () => [structuredClone(persisted)]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    vi.spyOn(service as any, 'replaceIfCurrent').mockImplementation(
      async (_old: any, next: any) => {
        persisted = structuredClone(next);
        return true;
      },
    );
    const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(true);
    api.updateTriage
      .mockReturnValueOnce(throwError(() => new TypeError('response lost')))
      .mockReturnValueOnce(of({ id: 7 }));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await service.flush();
    expect(remove).not.toHaveBeenCalled();
    expect(persisted).toMatchObject({ writeId, body: original, state: 'retrying' });
    await service.retry(persisted.id);
    expect(api.updateTriage).toHaveBeenNthCalledWith(1, 7, original, writeId);
    expect(api.updateTriage).toHaveBeenNthCalledWith(2, 7, original, writeId);
    expect(remove).toHaveBeenCalledOnce();
  });

  it.each([7, 99])(
    'persists the authoritative triage acknowledgement only for matching active patient %i before dropping intent',
    async (activePatientId) => {
      const responder = new ResponderStateStore();
      responder.setPatient({ id: activePatientId, transport: true, atmung: true } as any);
      (service as any).responderState = responder;
      const merged = { id: 7, transport: false, atmung: null, blutung: true };
      const item = { ...triage('transport', 7), body: { transport: true } };
      vi.spyOn(service as any, 'items').mockResolvedValue([item]);
      vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
      api.updateTriage.mockReturnValue(of(merged));
      let acknowledgedAtDeletion: unknown;
      const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockImplementation(async () => {
        acknowledgedAtDeletion = new ResponderStateStore().patient();
        return true;
      });
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      await service.flush();
      expect(remove).toHaveBeenCalledWith(item);
      expect(acknowledgedAtDeletion).toEqual(
        activePatientId === 7 ? merged : { id: 99, transport: true, atmung: true },
      );
    },
  );

  it('continues with an unrelated item after a permanent failure', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const items = [triage('first', 1), triage('second', 2)];
    vi.spyOn(service as any, 'items').mockResolvedValue(items);
    vi.spyOn(service as any, 'realPatientId').mockImplementation((...args: unknown[]) =>
      Promise.resolve(Number(args[0])),
    );
    (service as any).replaceIfCurrent = vi.fn().mockResolvedValue(true);
    const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(undefined);
    api.updateTriage
      .mockReturnValueOnce(throwError(() => new ApiRequestError(400, {})))
      .mockReturnValueOnce(of({}));

    await service.flush();

    expect(api.updateTriage).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'second' }));
    expect((service as any).replaceIfCurrent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'first' }),
      expect.objectContaining({
        id: 'first',
        state: 'blocked',
        attemptCount: 1,
        lastError: 'HTTP 400',
      }),
    );
  });

  it('defers only writes that still depend on a provisional patient mapping', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.spyOn(service as any, 'items').mockResolvedValue([
      triage('dependent', -1),
      triage('ready', 2),
    ]);
    vi.spyOn(service as any, 'realPatientId').mockImplementation((...args: unknown[]) =>
      Promise.resolve(Number(args[0])),
    );
    (service as any).replaceIfCurrent = vi.fn().mockResolvedValue(true);
    const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(undefined);
    api.updateTriage.mockReturnValue(of({}));

    await service.flush();

    expect(api.updateTriage).toHaveBeenCalledOnce();
    expect(api.updateTriage).toHaveBeenCalledWith(2, expect.anything(), expect.any(String));
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'ready' }));
    expect((service as any).replaceIfCurrent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'dependent' }),
      expect.objectContaining({
        id: 'dependent',
        state: 'retrying',
        lastError: 'Patientenzuordnung ausstehend',
      }),
    );
  });

  it('reads pending triage intent in edit order and resolves provisional IDs', async () => {
    vi.spyOn(service as any, 'items').mockResolvedValue([
      {
        ...triage('late-network-failure', -7),
        body: { dringend: true, clientUpdatedAt: '2026-01-01T10:00:00Z' },
      },
      {
        ...triage('early-network-failure', 7),
        body: { transport: true, clientUpdatedAt: '2026-01-01T09:00:00Z' },
      },
      triage('other-patient', 8),
    ]);
    vi.spyOn(service as any, 'realPatientId').mockImplementation((id: any) =>
      Promise.resolve(Math.abs(id)),
    );
    expect(await service.pendingTriage(7)).toEqual([
      { transport: true, clientUpdatedAt: '2026-01-01T09:00:00Z' },
      { dringend: true, clientUpdatedAt: '2026-01-01T10:00:00Z' },
    ]);
  });

  it('pauses protected replay on an authentication failure', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.spyOn(service as any, 'items').mockResolvedValue([triage('auth', 1), triage('later', 2)]);
    vi.spyOn(service as any, 'realPatientId').mockImplementation((...args: unknown[]) =>
      Promise.resolve(Number(args[0])),
    );
    (service as any).replaceIfCurrent = vi.fn().mockResolvedValue(true);
    vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(undefined);
    api.updateTriage.mockReturnValue(throwError(() => new ApiRequestError(401, {})));

    await service.flush();

    expect(api.updateTriage).toHaveBeenCalledOnce();
    expect((service as any).replaceIfCurrent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'auth' }),
      expect.objectContaining({ state: 'blocked', errorStatus: 401 }),
    );
  });

  it('blocks only the rejected item on 403 and keeps replaying later writes', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.spyOn(service as any, 'items').mockResolvedValue([triage('closed', 1), triage('later', 2)]);
    vi.spyOn(service as any, 'realPatientId').mockImplementation((...args: unknown[]) =>
      Promise.resolve(Number(args[0])),
    );
    (service as any).replaceIfCurrent = vi.fn().mockResolvedValue(true);
    const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(true);
    api.updateTriage
      .mockReturnValueOnce(throwError(() => new ApiRequestError(403, {})))
      .mockReturnValueOnce(of({}));

    await service.flush();

    expect(api.updateTriage).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith(expect.objectContaining({ id: 'later' }));
    expect((service as any).replaceIfCurrent).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'closed' }),
      expect.objectContaining({ state: 'blocked', errorStatus: 403 }),
    );
  });

  it('does not automatically retry a 403-blocked item', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.spyOn(service as any, 'items').mockResolvedValue([
      { ...triage('closed', 1), state: 'blocked', errorStatus: 403 },
    ]);

    await service.flush();

    expect(api.updateTriage).not.toHaveBeenCalled();
  });

  it('exposes writeId on blockedItems during status refresh', async () => {
    (
      (OfflineQueueService.prototype as any).refreshStatus as ReturnType<typeof vi.fn>
    ).mockRestore();
    vi.spyOn(service as any, 'items').mockResolvedValue([
      {
        ...triage('closed', 1),
        writeId: 'write-blocked-1',
        state: 'blocked',
        errorStatus: 403,
        lastError: 'Einsatz abgeschlossen.',
      },
    ]);

    await (service as any).refreshStatus();

    expect(service.blockedItems()).toEqual([
      expect.objectContaining({
        id: 'closed',
        writeId: 'write-blocked-1',
        type: 'triage',
        patientId: 1,
        errorStatus: 403,
        lastError: 'Einsatz abgeschlossen.',
      }),
    ]);
    expect(service.queuedWriteIds().has('write-blocked-1')).toBe(true);
  });

  it('publishes only the most recently started status refresh', async () => {
    (
      (OfflineQueueService.prototype as any).refreshStatus as ReturnType<typeof vi.fn>
    ).mockRestore();
    let resolveOlder!: (items: any[]) => void;
    let resolveNewer!: (items: any[]) => void;
    vi.spyOn(service as any, 'items')
      .mockReturnValueOnce(new Promise((resolve) => (resolveOlder = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (resolveNewer = resolve)));

    const older = (service as any).refreshStatus();
    const newer = (service as any).refreshStatus();

    const blockedItem = {
      ...triage('item-1', 1),
      writeId: 'w-1',
      state: 'blocked',
      errorStatus: 403,
      lastError: 'Abgelehnt.',
    };
    const pendingItem = {
      ...triage('item-1', 1),
      writeId: 'w-1',
      state: 'pending',
    };

    resolveNewer([blockedItem]);
    await newer;
    resolveOlder([pendingItem]);
    await older;

    expect(service.blockedItems()).toEqual([
      expect.objectContaining({
        id: 'item-1',
        writeId: 'w-1',
        errorStatus: 403,
        lastError: 'Abgelehnt.',
      }),
    ]);
    expect(service.queuedWriteIds().has('w-1')).toBe(true);
    expect(sync.setPending).toHaveBeenLastCalledWith(1, '2026-01-01T00:00:00Z', 1, 'Abgelehnt.');
  });

  it('resolves clinical save and publishes queuedWriteIds when body-part patient lookup fails during status refresh', async () => {
    (
      (OfflineQueueService.prototype as any).refreshStatus as ReturnType<typeof vi.fn>
    ).mockRestore();
    const stored: any[] = [
      {
        id: 'body-part:-3:kopf_vorne',
        type: 'body-part',
        patientId: -3,
        writeId: 'w-body-part',
        body: { idpatient: -3, bodyPartId: 'kopf_vorne', isClicked: true },
        createdAt: '2026-01-01T00:00:00Z',
      },
    ];
    vi.spyOn(service as any, 'withStore').mockImplementation(
      async (_name: unknown, _mode: unknown, work: any) =>
        work({
          put: (item: any) => {
            stored.push(structuredClone(item));
            return successfulRequest(undefined);
          },
          getAll: () => successfulRequest(structuredClone(stored)),
        }),
    );
    vi.spyOn(service as any, 'realPatientId').mockRejectedValue(new Error('mapStore read failed'));

    await expect(
      service.queueTriage(7, { triageColor: 'rot' } as any, 'w-committed'),
    ).resolves.toBeUndefined();

    expect(service.localWrites()).toBe(0);
    expect(service.queuedWriteIds().has('w-committed')).toBe(true);
    expect(sync.queueReady()).toBe(false);
    expect(sync.lastQueueError()).toBe('Lokale Warteschlange konnte nicht gelesen werden.');
  });

  it('resolves clinical save and reports queue error when reading queue items fails during status refresh', async () => {
    (
      (OfflineQueueService.prototype as any).refreshStatus as ReturnType<typeof vi.fn>
    ).mockRestore();
    vi.spyOn(service as any, 'withStore').mockImplementation(
      async (_name: unknown, _mode: unknown, work: any) =>
        work({
          put: () => successfulRequest(undefined),
        }),
    );
    vi.spyOn(service as any, 'items').mockRejectedValue(new Error('queue read failed'));

    await expect(
      service.queueLocation(7, { lat: 48.2, lng: 16.3, source: 'manual' } as any, 'w-loc'),
    ).resolves.toBeUndefined();

    expect(service.localWrites()).toBe(0);
    expect(sync.queueReady()).toBe(false);
    expect(sync.lastQueueError()).toBe('Lokale Warteschlange konnte nicht gelesen werden.');
  });

  it('treats 429 as transient instead of blocking', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.spyOn(service as any, 'items').mockResolvedValue([triage('limited', 1)]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(1);
    (service as any).replaceIfCurrent = vi.fn().mockResolvedValue(true);
    api.updateTriage.mockReturnValue(throwError(() => new ApiRequestError(429, {})));

    await service.flush();

    const replacement = (service as any).replaceIfCurrent.mock.calls[0][1];
    expect(replacement.state).toBe('retrying');
    expect(replacement.nextAttemptAt).not.toBeNull();
  });

  it('discards a blocked patient with its dependents only after export', async () => {
    const manual = {
      id: 'manual',
      type: 'manual-patient',
      provisionalId: -5,
      body: {},
      createdAt: '2026-01-01T00:00:00Z',
      state: 'blocked',
      errorStatus: 403,
    };
    vi.spyOn(service as any, 'items').mockResolvedValue([
      manual,
      triage('dependent', -5),
      triage('unrelated', 9),
    ]);
    const deleted: string[] = [];
    (service as any).withStore = vi.fn(async (_name: string, _mode: string, work: any) =>
      work({
        delete: (id: string) => {
          deleted.push(id);
          const req: any = {};
          queueMicrotask(() => req.onsuccess?.());
          return req;
        },
      }),
    );

    await expect(service.discard('manual')).rejects.toThrow('zuerst als Datei sichern');
    const blob = await service.exportBlocked('manual');
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.readAsText(blob);
    });
    const exported = JSON.parse(text);
    expect(exported.items.map((item: any) => item.id)).toEqual(['manual', 'dependent']);

    await service.discard('manual');

    expect(deleted).toEqual(['manual', 'dependent']);
  });

  it('replays queued location and body-part writes against the real patient ID', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    vi.spyOn(service as any, 'items').mockResolvedValue([
      {
        ...triage('location', -3),
        type: 'location',
        writeId: 'location-write',
        body: { lat: 48.2, lng: 16.3 },
      },
      {
        ...triage('body', -3),
        type: 'body-part',
        writeId: 'body-write',
        body: { idpatient: -3, bodyPartId: 'kopf_vorne', isClicked: true },
      },
    ]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(9);
    const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(true);
    api.updatePatientLocation.mockReturnValue(of({ id: 9 }));
    api.toggleBodyPart.mockReturnValue(of({}));

    await service.flush();

    expect(api.updatePatientLocation).toHaveBeenCalledWith(
      9,
      { lat: 48.2, lng: 16.3 },
      'location-write',
    );
    expect(api.toggleBodyPart).toHaveBeenCalledWith(
      {
        idpatient: 9,
        bodyPartId: 'kopf_vorne' as const,
        isClicked: true,
      },
      'body-write',
    );
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('keeps the online writeId of a queued location order and assigns one otherwise', async () => {
    const added: any[] = [];
    vi.spyOn(service as any, 'add').mockImplementation((item: any) => added.push(item));
    const body = { lat: 48.2, lng: 16.3 };

    await service.queueLocation(7, body, 'online-write');
    await service.queueLocation(7, body);

    expect(added[0].writeId).toBe('online-write');
    expect(added[1].writeId).toEqual(expect.any(String));
    expect(added[1].writeId).not.toBe('online-write');
  });

  it('keeps the online writeId of a queued body-part order and assigns one otherwise', async () => {
    const added: any[] = [];
    vi.spyOn(service as any, 'add').mockImplementation((item: any) => added.push(item));
    const body = { idpatient: 7, bodyPartId: 'kopf_vorne', isClicked: true } as const;

    await service.queueBodyPart(7, body, 'online-write');
    await service.queueBodyPart(7, body);

    expect(added[0].writeId).toBe('online-write');
    expect(added[1].writeId).toEqual(expect.any(String));
    expect(added[1].writeId).not.toBe('online-write');
    expect(added[0].body).not.toHaveProperty('clientUpdatedAt');
  });

  it('preserves the body-part click time and key through persistence and retry', async () => {
    const writeId = crypto.randomUUID();
    const body = {
      idpatient: 7,
      bodyPartId: 'kopf_vorne' as const,
      isClicked: true,
      clientUpdatedAt: '2026-11-01T10:00:00.000Z',
    };
    const original = structuredClone(body);
    let persisted: any;
    vi.spyOn(service as any, 'add').mockImplementation(async (item: any) => {
      persisted = structuredClone(item);
    });
    await service.queueBodyPart(7, body, writeId);
    body.clientUpdatedAt = '2026-11-01T11:00:00.000Z';
    body.isClicked = false;
    vi.spyOn(service as any, 'items').mockImplementation(async () => [structuredClone(persisted)]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    vi.spyOn(service as any, 'replaceIfCurrent').mockImplementation(
      async (_old: any, next: any) => {
        persisted = structuredClone(next);
        return true;
      },
    );
    const remove = vi.spyOn(service as any, 'deleteIfCurrent').mockResolvedValue(true);
    api.toggleBodyPart
      .mockReturnValueOnce(throwError(() => new TypeError('response lost')))
      .mockReturnValueOnce(of({}));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await service.flush();
    expect(remove).not.toHaveBeenCalled();
    expect(persisted).toMatchObject({ writeId, body: original, state: 'retrying' });
    await service.retry(persisted.id);
    expect(api.toggleBodyPart).toHaveBeenNthCalledWith(1, original, writeId);
    expect(api.toggleBodyPart).toHaveBeenNthCalledWith(2, original, writeId);
    expect(remove).toHaveBeenCalledOnce();
  });

  it('marks queue flush time only after a persisted queue deletion', async () => {
    (service as any).withStore = vi.fn().mockResolvedValue(true);

    await (service as any).deleteIfCurrent(triage('done', 1));

    expect(sync.markQueueFlushed).toHaveBeenCalledOnce();
  });

  it('finishes rejected body-part orders and exposes their region result without retry', async () => {
    const item = {
      id: 'body-part:7:kopf_vorne',
      patientId: 7,
      type: 'body-part',
      writeId: 'old',
      createdAt: '2026-11-01T10:00:00Z',
      body: { idpatient: 7, bodyPartId: 'kopf_vorne', isClicked: true },
    };
    let stored: any = item;
    vi.spyOn(service as any, 'items').mockImplementation(async () =>
      stored ? [structuredClone(stored)] : [],
    );
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    vi.spyOn(service as any, 'deleteIfCurrent').mockImplementation(async (expected: any) => {
      if (!sameQueueWrite(stored, expected)) return false;
      stored = undefined;
      return true;
    });
    const record = {
      idpatient: 7,
      bodyParts: { kopf_vorne: 0 },
      writeResult: {
        outcome: 'rejected',
        conflictReason: 'older_edit',
        bodyPartId: 'kopf_vorne',
        serverValue: 0,
      },
    };
    api.toggleBodyPart.mockReturnValue(of(record));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    await service.flush();
    expect(stored).toBeUndefined();
    expect(service.bodyPartResults()).toEqual([
      expect.objectContaining({ writeId: 'old', region: 'kopf_vorne', record }),
    ]);
    await service.flush();
    expect(api.toggleBodyPart).toHaveBeenCalledOnce();
  });

  it('does not delete a newer body-part UUID and marks the old rejection as superseded', async () => {
    const original = {
      id: 'body-part:7:kopf_vorne',
      patientId: 7,
      type: 'body-part',
      writeId: 'old',
      createdAt: '2026-11-01T10:00:00Z',
      body: { idpatient: 7, bodyPartId: 'kopf_vorne', isClicked: true },
    };
    let stored: any = original;
    vi.spyOn(service as any, 'items').mockImplementation(async () => [structuredClone(stored)]);
    vi.spyOn(service as any, 'realPatientId').mockResolvedValue(7);
    // Exercise the real atomic deleteIfCurrent / UUID check using asynchronous IDB requests.
    (service as any).withStore = vi.fn(async (_name: string, _mode: string, work: any) =>
      work({
        get: () => {
          const req: any = { result: structuredClone(stored) };
          queueMicrotask(() => req.onsuccess?.());
          return req;
        },
        delete: () => {
          stored = undefined;
          const req: any = {};
          queueMicrotask(() => req.onsuccess?.());
          return req;
        },
      }),
    );
    const response = new Subject<any>();
    api.toggleBodyPart.mockReturnValue(response);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const flushing = service.flush();
    await vi.waitFor(() => expect(api.toggleBodyPart).toHaveBeenCalledOnce());
    const newer = { ...original, writeId: 'new', body: { ...original.body, isClicked: false } };
    stored = structuredClone(newer);
    response.next({
      idpatient: 7,
      bodyParts: { kopf_vorne: 1 },
      writeResult: {
        outcome: 'rejected',
        conflictReason: 'older_edit',
        bodyPartId: 'kopf_vorne',
        serverValue: 1,
      },
    });
    response.complete();
    await flushing;
    expect(stored).toEqual(newer);
    expect(service.bodyPartResults()).toEqual([
      expect.objectContaining({ writeId: 'old', superseded: true }),
    ]);
    expect(sync.markQueueFlushed).not.toHaveBeenCalled();
  });

  it('probes health when server is unreachable and online', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    sync.serverReachable.mockReturnValue(false);
    vi.spyOn(service as any, 'items').mockResolvedValue([]);

    await service.flush();

    expect(api.getHealth).toHaveBeenCalledOnce();
  });

  it('does not probe health when server is already reachable and queue is empty', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    sync.serverReachable.mockReturnValue(true);
    vi.spyOn(service as any, 'items').mockResolvedValue([]);

    await service.flush();

    expect(api.getHealth).not.toHaveBeenCalled();
  });

  it('handles health check failures gracefully during flush', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    sync.serverReachable.mockReturnValue(false);
    api.getHealth.mockReturnValue(throwError(() => new Error('still down')));
    vi.spyOn(service as any, 'items').mockResolvedValue([]);

    await expect(service.flush()).resolves.toBeUndefined();
    expect(api.getHealth).toHaveBeenCalledOnce();
  });
});

describe('clinical acknowledgements during local persistence', () => {
  it.each(['triage', 'location'] as const)(
    'does not cache a late %s response over a successor whose transaction is unfinished',
    async (kind) => {
      vi.spyOn(OfflineQueueService.prototype as any, 'refreshStatus').mockResolvedValue(undefined);
      vi.spyOn(OfflineQueueService.prototype as any, 'reconcileMappings').mockResolvedValue(
        undefined,
      );
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const api = { updateTriage: vi.fn(), updatePatientLocation: vi.fn() };
      const state = { patient: () => null, replacePatient: vi.fn() };
      TestBed.configureTestingModule({
        providers: [
          OfflineQueueService,
          { provide: ApiClient, useValue: api },
          { provide: ResponderStateStore, useValue: state },
          {
            provide: SyncStatusService,
            useValue: { markQueueFlushed: vi.fn(), serverReachable: vi.fn().mockReturnValue(true) },
          },
        ],
      });
      const service = TestBed.inject(OfflineQueueService);
      const stored = new Map<string, any>();
      vi.spyOn(service as any, 'items').mockImplementation(async () => [...stored.values()]);
      vi.spyOn(service as any, 'deleteIfCurrent').mockImplementation(async (item: any) => {
        if (!sameQueueWrite(stored.get(item.id), item)) return false;
        stored.delete(item.id);
        return true;
      });
      let commit!: () => void;
      const gate = new Promise<void>((resolve) => {
        commit = resolve;
      });
      vi.spyOn(service as any, 'add').mockImplementation(async (item: any) => {
        if (item.writeId === 'new') await gate;
        stored.set(item.id, structuredClone(item));
      });
      const capture = (key: string) =>
        kind === 'triage'
          ? service.queueTriage(7, { transport: key === 'old' }, key)
          : service.queueLocation(7, { lat: key === 'old' ? 48.2 : 48.3, lng: 16.3 }, key);
      await capture('old');
      const reply = new Subject<any>();
      const call = kind === 'triage' ? api.updateTriage : api.updatePatientLocation;
      call
        .mockReturnValueOnce(reply)
        .mockReturnValue(of({ id: 7, transport: false, latitudePatient: 48.3 }));
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      const flushing = service.flush(true);
      await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
      const newer = capture('new');
      reply.next({ id: 7, transport: true, latitudePatient: 48.2 });
      reply.complete();
      await flushing;
      expect(state.replacePatient).toHaveBeenLastCalledWith(
        7,
        expect.objectContaining(
          kind === 'triage' ? { transport: false } : { latitudePatient: 48.3 },
        ),
      );
      expect(service.localWrites()).toBe(1);
      commit();
      await newer;
      await service.flush(true);
      expect(state.replacePatient).toHaveBeenCalledTimes(2);
      expect(state.replacePatient).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ transport: false, latitudePatient: 48.3 }),
      );
      expect(stored.size).toBe(0);
    },
  );
});

function triage(id: string, patientId: number): any {
  return {
    id,
    type: 'triage',
    patientId,
    writeId: crypto.randomUUID(),
    body: {},
    createdAt: '2026-01-01T00:00:00Z',
  };
}

function successfulRequest(result: any): any {
  const req: any = { result };
  queueMicrotask(() => req.onsuccess?.());
  return req;
}
