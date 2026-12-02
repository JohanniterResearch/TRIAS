import { TestBed } from '@angular/core/testing';
import { firstValueFrom, Observable } from 'rxjs';
import { AuthStore } from '../auth/auth.store';
import { SyncStatusService } from '../sync/sync-status.service';
import { PatientWriteJournal } from '../sync/patient-write-journal';
import { ApiClient } from './api-client';

describe('Durable patient write orders', () => {
  let api: ApiClient;
  let saved: any[];
  let journal: any;
  const auth = { activeSession: () => null, bearerToken: () => null };
  beforeEach(() => {
    saved = [];
    journal = {
      put: vi.fn(async (item: any) => {
        saved = [...saved.filter((x) => x.writeId !== item.writeId), structuredClone(item)];
      }),
      remove: vi.fn(async (item: any) => {
        saved = saved.filter((x) => x.writeId !== item.writeId);
      }),
      pending: vi.fn(async (owner: string) => saved.filter((x) => x.owner === owner)),
    };
    TestBed.configureTestingModule({
      providers: [
        ApiClient,
        { provide: AuthStore, useValue: auth },
        { provide: PatientWriteJournal, useValue: journal },
        { provide: SyncStatusService, useValue: { markServerContact: vi.fn() } },
      ],
    });
    api = TestBed.inject(ApiClient);
  });
  it('persists before sending and reuses one key and frozen contents after a lost response', async () => {
    const body = { name: 'initial', correctionReason: 'test' };
    const put = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('response lost'))
      .mockResolvedValueOnce({ data: { name: 'initial' }, response: new Response('{}') });
    (api as any).client.PUT = put;
    let finish!: () => void;
    journal.put.mockImplementationOnce((item: any) => {
      saved.push(structuredClone(item));
      return new Promise<void>((resolve) => (finish = resolve));
    });
    const result = firstValueFrom(api.updateAdminPatient('reference', body));
    expect(put).not.toHaveBeenCalled();
    body.name = 'later UI edit';
    finish();
    await result;
    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[1]).toEqual(put.mock.calls[0]);
    expect(put.mock.calls[0][1].body.name).toBe('initial');
    expect(put.mock.calls[0][1].params.header['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
  });
  it.each(['qr-intake', 'qr-reassign', 'protocol-export'])(
    'never journals or later replays %s, including a pre-update entry',
    async (kind) => {
      const session = vi.spyOn(auth, 'activeSession').mockReturnValue({
        tokenType: 'user',
        username: 'tester',
        token: 'test-token',
      } as any);
      await Promise.resolve();
      const send = vi.fn().mockRejectedValue(new TypeError('offline'));
      (api as any).client.POST = send;
      (api as any).client.GET = send;
      const writeId = crypto.randomUUID();
      const action = (): Observable<unknown> =>
        kind === 'qr-intake'
          ? api.verifyPatientQrCode({ qr_code: 'old', operationSceneId: 4 }, writeId)
          : kind === 'qr-reassign'
            ? api.reassignPatientQrCode(7, { qr_code: 'old' }, writeId)
            : api.exportProtokollPage1(7, writeId);
      await expect(firstValueFrom(action())).rejects.toThrow('offline');
      const firstCall = send.mock.calls[0];
      await expect(firstValueFrom(action())).rejects.toThrow('offline');
      expect(send.mock.calls[2]).toEqual(firstCall);
      expect(journal.put).not.toHaveBeenCalled();
      saved.push({ kind, writeId, target: 7, body: {}, owner: 'user:tester' });
      send.mockClear();
      await (api as any).replayPatientWrites();
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
      expect(send).not.toHaveBeenCalled();
      session.mockRestore();
    },
  );

  it('gives identical independent user actions distinct UUIDs', async () => {
    const post = vi.fn().mockResolvedValue({ data: {}, response: new Response('{}') });
    (api as any).client.POST = post;
    await firstValueFrom(api.assignAdminPatientQrCode('reference', { source: 'new' }));
    await firstValueFrom(api.assignAdminPatientQrCode('reference', { source: 'new' }));
    expect(post.mock.calls[0][1].params.header['Idempotency-Key']).not.toBe(
      post.mock.calls[1][1].params.header['Idempotency-Key'],
    );
  });
  it('resumes a previously persisted order with its original UUID on a new client instance', async () => {
    const intent = {
      writeId: crypto.randomUUID(),
      kind: 'respiration',
      target: 7,
      body: { respiration: true },
      owner: 'user:tester',
    };
    saved.push(structuredClone(intent));
    const session = vi
      .spyOn(auth, 'activeSession')
      .mockReturnValue({ tokenType: 'user', username: 'tester', token: 'test-token' } as any);
    const reloaded = TestBed.runInInjectionContext(() => new ApiClient());
    const post = vi.fn().mockResolvedValue({ data: { id: 7 }, response: new Response('{}') });
    (reloaded as any).client.POST = post;
    await (reloaded as any).replayPatientWrites();
    expect(post).toHaveBeenCalledWith('/api/persons/{id}/respiration', {
      body: intent.body,
      params: { path: { id: 7 }, header: { 'Idempotency-Key': intent.writeId } },
    });
    expect(saved).toEqual([]);
    session.mockRestore();
  });
});
