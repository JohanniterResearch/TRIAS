import { TestBed } from '@angular/core/testing';
import { of, Subject, throwError } from 'rxjs';

import { ApiClient, ApiRequestError } from '../api/api-client';
import { AuthStore } from './auth.store';
import { SessionRefreshService } from './session-refresh.service';

describe('SessionRefreshService', () => {
  it('shares one in-flight token rotation with all callers', () => {
    const identity = {};
    const response = new Subject<void>();
    const api = { refreshSession: vi.fn(() => response.asObservable()) };
    TestBed.configureTestingModule({
      providers: [
        SessionRefreshService,
        { provide: ApiClient, useValue: api },
        {
          provide: AuthStore,
          useValue: {
            activeSession: () => ({ refreshToken: 'refresh-a', tokenType: 'user' }),
            tokenExpiresAt: () => null,
            offlineDeadline: () => null,
            sessionIdentity: () => identity,
            markExpired: vi.fn(),
          },
        },
      ],
    });
    const service = TestBed.inject(SessionRefreshService);

    const first = service.refreshSession().subscribe();
    const second = service.refreshSession().subscribe();

    expect(api.refreshSession).toHaveBeenCalledOnce();
    response.next();
    response.complete();
    first.unsubscribe();
    second.unsubscribe();
  });

  it('starts an independent refresh when the active session changes', () => {
    const identity = {};
    const firstResponse = new Subject<void>();
    const secondResponse = new Subject<void>();
    const api = {
      refreshSession: vi
        .fn()
        .mockReturnValueOnce(firstResponse.asObservable())
        .mockReturnValueOnce(secondResponse.asObservable()),
    };
    let session = { refreshToken: 'refresh-a', tokenType: 'user' };
    TestBed.configureTestingModule({
      providers: [
        SessionRefreshService,
        { provide: ApiClient, useValue: api },
        {
          provide: AuthStore,
          useValue: {
            activeSession: () => session,
            tokenExpiresAt: () => null,
            offlineDeadline: () => null,
            sessionIdentity: () => identity,
            markExpired: vi.fn(),
          },
        },
      ],
    });
    const service = TestBed.inject(SessionRefreshService);

    service.refreshSession().subscribe({ error: () => undefined });
    session = { refreshToken: 'refresh-b', tokenType: 'user' };
    service.refreshSession().subscribe();

    expect(api.refreshSession).toHaveBeenCalledTimes(2);
    firstResponse.error(new Error('refresh-a failed'));
    service.refreshSession().subscribe();
    expect(api.refreshSession).toHaveBeenCalledTimes(2);
    secondResponse.complete();
  });

  it('ignores token-only expiry owned by an earlier session', () => {
    const auth = {
      activeSession: () => ({ tokenType: 'qr' }),
      tokenExpiresAt: () => null,
      offlineDeadline: () => null,
      sessionIdentity: () => currentIdentity,
      markExpired: vi.fn(),
    };
    let currentIdentity = {};
    const previousIdentity = currentIdentity;
    TestBed.configureTestingModule({
      providers: [
        SessionRefreshService,
        { provide: ApiClient, useValue: {} },
        { provide: AuthStore, useValue: auth },
      ],
    });
    const service = TestBed.inject(SessionRefreshService);
    currentIdentity = {};
    (service as any).expireSession(previousIdentity);
    expect(auth.markExpired).not.toHaveBeenCalled();
  });

  it('does not expire or redirect a replacement session after a stale refresh 401', () => {
    const identity = {};
    const response = new Subject<void>();
    const api = { refreshSession: vi.fn(() => response.asObservable()) };
    let session = { refreshToken: 'refresh-a', tokenType: 'user' };
    const auth = {
      activeSession: () => session,
      tokenExpiresAt: () => null,
      offlineDeadline: () => null,
      sessionIdentity: () => identity,
      markExpired: vi.fn(),
    };
    const assign = vi.fn();
    vi.stubGlobal('location', { assign });
    TestBed.configureTestingModule({
      providers: [
        SessionRefreshService,
        { provide: ApiClient, useValue: api },
        { provide: AuthStore, useValue: auth },
      ],
    });
    const service = TestBed.inject(SessionRefreshService);

    (service as any).triggerRefresh();
    session = { refreshToken: 'refresh-b', tokenType: 'user' };
    response.error(new ApiRequestError(401, null));

    expect(auth.markExpired).not.toHaveBeenCalled();
    expect(session).toEqual({ refreshToken: 'refresh-b', tokenType: 'user' });
    expect(assign).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  describe('offline grace (T-11)', () => {
    function setup(session: object, api: object, deadline: number | null = null) {
      const identity = {};
      const auth = {
        activeSession: () => session,
        tokenExpiresAt: (): number | null => null,
        offlineDeadline: () => deadline,
        sessionIdentity: () => identity,
        markExpired: vi.fn(),
        markVerified: vi.fn(),
      };
      const assign = vi.fn();
      vi.stubGlobal('location', { assign });
      TestBed.configureTestingModule({
        providers: [
          SessionRefreshService,
          { provide: ApiClient, useValue: api },
          { provide: AuthStore, useValue: auth },
        ],
      });
      return { service: TestBed.inject(SessionRefreshService), auth, assign };
    }

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it('logs out locally when the 12-hour grace ends, even offline', () => {
      vi.useFakeTimers();
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const { auth, assign } = setup(
        { tokenType: 'user', refreshToken: 'r' },
        {},
        Date.now() + 1000,
      );
      TestBed.tick();

      vi.advanceTimersByTime(999);
      expect(auth.markExpired).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(auth.markExpired).toHaveBeenCalledOnce();
      expect(assign).toHaveBeenCalledWith('/login');
    });

    // setTimeout fires a delay above ~24.8 days immediately, which a device clock that was set
    // back after the login would produce.
    const ninetyDays = 90 * 24 * 60 * 60 * 1000;

    it('does not log out at once when the device clock was set back', () => {
      vi.useFakeTimers();
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const { auth } = setup({ tokenType: 'user' }, {}, Date.now() + ninetyDays);
      TestBed.tick();

      vi.advanceTimersByTime(1000);
      expect(auth.markExpired).not.toHaveBeenCalled();
      vi.advanceTimersByTime(12 * 60 * 60 * 1000);
      expect(auth.markExpired).toHaveBeenCalledOnce();
    });

    it('does not check a token early when its expiry is beyond the timer range', () => {
      vi.useFakeTimers();
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
      const api = { validateToken: vi.fn(() => of({ valid: true, role: 'qr' })) };
      const { auth } = setup({ tokenType: 'qr' }, api);
      const expiresAt = Date.now() + ninetyDays;
      auth.tokenExpiresAt = () => expiresAt;
      TestBed.tick();

      vi.advanceTimersByTime(1000);

      expect(api.validateToken).not.toHaveBeenCalled();
    });

    it('keeps an expired QR token working while offline instead of logging out', () => {
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
      const api = { validateToken: vi.fn() };
      const { service, auth } = setup({ tokenType: 'qr' }, api);

      (service as any).confirmSession();

      expect(api.validateToken).not.toHaveBeenCalled();
      expect(auth.markExpired).not.toHaveBeenCalled();
    });

    it('logs out a revoked QR session as soon as the device is back online', () => {
      const api = { validateToken: vi.fn(() => throwError(() => new ApiRequestError(401, null))) };
      const { service, auth, assign } = setup({ tokenType: 'qr' }, api);

      (service as any).confirmSession();

      expect(auth.markExpired).toHaveBeenCalledOnce();
      expect(assign).toHaveBeenCalledWith('/login');
    });

    it('stays logged in when the server is still unreachable after reconnecting', () => {
      const api = { validateToken: vi.fn(() => throwError(() => new TypeError('network'))) };
      const { service, auth } = setup({ tokenType: 'qr' }, api);

      (service as any).confirmSession();

      expect(auth.markExpired).not.toHaveBeenCalled();
    });

    it('renews a refreshable session after reconnecting and extends its grace on success', () => {
      const api = {
        validateToken: vi.fn(() => of({ valid: true, role: 'user' })),
        refreshSession: vi.fn(),
      };
      const { service, auth } = setup({ tokenType: 'user', refreshToken: 'r' }, api);

      (service as any).confirmSession();

      expect(auth.markVerified).toHaveBeenCalledOnce();
      expect(auth.markExpired).not.toHaveBeenCalled();
    });

    const twelveHours = 12 * 60 * 60 * 1000;
    const online = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const rejected = () => throwError(() => new ApiRequestError(401, null));
    const unreachable = () => throwError(() => new TypeError('network'));

    function reachDeadline(session: object, api: object) {
      vi.useFakeTimers();
      online();
      const context = setup(session, api);
      const state = { deadline: Date.now() + 1000 };
      context.auth.offlineDeadline = () => state.deadline;
      TestBed.tick();
      return { ...context, state };
    }

    it('keeps the session when the server confirms it at the deadline', () => {
      const api = { refreshSession: vi.fn(() => of(undefined)) };
      const { auth } = reachDeadline({ tokenType: 'user', refreshToken: 'r' }, api);

      vi.advanceTimersByTime(1000);

      expect(api.refreshSession).toHaveBeenCalledOnce();
      expect(auth.markExpired).not.toHaveBeenCalled();
    });

    it.each([
      ['rejects the session', new ApiRequestError(401, null)],
      ['answers with a server error', new ApiRequestError(502, null)],
      ['cannot be reached', new TypeError('network')],
    ])('logs out at the deadline when the server %s', (_case, error) => {
      const api = { refreshSession: vi.fn(() => throwError(() => error)) };
      const { auth, assign } = reachDeadline({ tokenType: 'user', refreshToken: 'r' }, api);

      vi.advanceTimersByTime(1000);

      expect(api.refreshSession).toHaveBeenCalledOnce();
      expect(auth.markExpired).toHaveBeenCalled();
      expect(assign).toHaveBeenCalledWith('/login');
    });

    it('logs out when the confirmation at the deadline never answers', () => {
      const api = { refreshSession: vi.fn(() => new Subject<void>()) };
      const { auth } = reachDeadline({ tokenType: 'user', refreshToken: 'r' }, api);

      vi.advanceTimersByTime(1000 + 29_999);
      expect(auth.markExpired).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);

      expect(auth.markExpired).toHaveBeenCalledOnce();
    });

    it('stays logged in when another tab confirmed the session while this one failed', () => {
      const response = new Subject<void>();
      const api = { refreshSession: vi.fn(() => response) };
      const { auth, state } = reachDeadline({ tokenType: 'user', refreshToken: 'r' }, api);

      vi.advanceTimersByTime(1000);
      state.deadline = Date.now() + twelveHours;
      response.error(new Error('active session changed while refresh was in flight'));

      expect(auth.markExpired).not.toHaveBeenCalled();
    });

    it('rotates once when the token refresh and the deadline are due together', () => {
      vi.useFakeTimers();
      online();
      const response = new Subject<void>();
      const api = { refreshSession: vi.fn(() => response) };
      const { auth } = setup({ tokenType: 'user', refreshToken: 'r' }, api, Date.now() - 1);
      auth.tokenExpiresAt = () => Date.now() - 1;
      TestBed.tick();

      vi.advanceTimersByTime(0);

      expect(api.refreshSession).toHaveBeenCalledOnce();
      expect(auth.markExpired).not.toHaveBeenCalled();
    });

    it('extends a QR session the server still accepts at the deadline', () => {
      const api = { validateToken: vi.fn(() => of({ valid: true, role: 'qr' })) };
      const { auth } = reachDeadline({ tokenType: 'qr' }, api);

      vi.advanceTimersByTime(1000);

      expect(auth.markVerified).toHaveBeenCalledOnce();
      expect(auth.markExpired).not.toHaveBeenCalled();
    });

    function expireQrToken(api: object) {
      vi.useFakeTimers();
      online();
      const context = setup({ tokenType: 'qr' }, api);
      const expiresAt = Date.now();
      context.auth.tokenExpiresAt = () => expiresAt;
      TestBed.tick();
      vi.advanceTimersByTime(0);
      return context;
    }

    it('keeps asking, without a loop, while the device clock runs ahead of the server', () => {
      const api = {
        validateToken: vi
          .fn()
          .mockReturnValueOnce(of({ valid: true, role: 'qr' }))
          .mockImplementation(rejected),
      };
      const { auth } = expireQrToken(api);
      expect(auth.markExpired).not.toHaveBeenCalled();
      expect(auth.markVerified).not.toHaveBeenCalled();

      vi.advanceTimersByTime(45_000);

      expect(api.validateToken).toHaveBeenCalledTimes(2);
      expect(auth.markExpired).toHaveBeenCalledOnce();
    });

    it('retries with backoff while the server cannot confirm an expired QR token', () => {
      const api = {
        validateToken: vi
          .fn()
          .mockImplementationOnce(unreachable)
          .mockImplementationOnce(unreachable)
          .mockImplementation(rejected),
      };
      const { auth } = expireQrToken(api);

      vi.advanceTimersByTime(30_000);
      expect(api.validateToken).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(59_999);
      expect(api.validateToken).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(1);

      expect(auth.markExpired).toHaveBeenCalledOnce();
    });

    it('drops a pending QR check when the service is destroyed', () => {
      const api = { validateToken: vi.fn(unreachable) };
      expireQrToken(api);

      TestBed.resetTestingModule();
      vi.advanceTimersByTime(30_000);

      expect(api.validateToken).toHaveBeenCalledOnce();
    });

    it('checks an expired QR session once per reconnect', () => {
      online();
      const api = { validateToken: vi.fn(() => of({ valid: true, role: 'qr' })) };
      const { auth } = setup({ tokenType: 'qr' }, api);
      auth.tokenExpiresAt = () => Date.now() - 1;

      window.dispatchEvent(new Event('online'));

      expect(api.validateToken).toHaveBeenCalledOnce();
    });
  });
});
