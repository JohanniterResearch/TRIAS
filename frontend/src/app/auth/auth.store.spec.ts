import { TestBed } from '@angular/core/testing';

import { AuthStore } from './auth.store';

describe('AuthStore session matching', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({});
  });

  it('retains in-memory identity across rotation, replacing it on install, expiry and clear', () => {
    const auth = TestBed.inject(AuthStore);
    const initial = auth.sessionIdentity();
    auth.setResponderSession({ token: 'first', refreshToken: 'first-refresh', tokenType: 'user' });
    const installed = auth.sessionIdentity();
    expect(installed).not.toBe(initial);
    auth.refreshTokens('second', 'second-refresh');
    expect(auth.sessionIdentity()).toBe(installed);
    expect(localStorage.getItem('ambulanzsystem.auth.v1')).not.toContain('identity');
    auth.markExpired();
    const expired = auth.sessionIdentity();
    expect(expired).not.toBe(installed);
    auth.setAdminSession({ token: 'admin', tokenType: 'admin' });
    const replaced = auth.sessionIdentity();
    expect(replaced).not.toBe(expired);
    auth.clear();
    expect(auth.sessionIdentity()).not.toBe(replaced);
  });

  it('adopts tokens rotated in another tab without replacing the session identity', () => {
    vi.stubGlobal('location', { assign: vi.fn() });
    const auth = TestBed.inject(AuthStore);
    auth.setResponderSession({ token: 'first', refreshToken: 'first-refresh', tokenType: 'user' });
    const identity = auth.sessionIdentity();
    const rotated = JSON.parse(localStorage.getItem('ambulanzsystem.auth.v1')!);
    rotated.responder.refreshToken = 'second-refresh';
    localStorage.setItem('ambulanzsystem.auth.v1', JSON.stringify(rotated));

    window.dispatchEvent(new StorageEvent('storage', { key: 'ambulanzsystem.auth.v1' }));

    expect(auth.activeSession()?.refreshToken).toBe('second-refresh');
    expect(auth.sessionIdentity()).toBe(identity);

    const ended = { ...rotated, responder: { ...rotated.responder, expired: true } };
    localStorage.setItem('ambulanzsystem.auth.v1', JSON.stringify(ended));
    window.dispatchEvent(new StorageEvent('storage', { key: 'ambulanzsystem.auth.v1' }));
    expect(auth.activeSession()?.expired).toBe(true);
    expect(auth.sessionIdentity()).not.toBe(identity);
    vi.unstubAllGlobals();
  });

  describe('logout in another tab (T-11)', () => {
    const assign = vi.fn();
    beforeEach(() => {
      assign.mockClear();
      vi.stubGlobal('location', { assign });
    });
    afterEach(() => vi.unstubAllGlobals());

    function changeInOtherTab(change: object): void {
      const stored = JSON.parse(localStorage.getItem('ambulanzsystem.auth.v1')!);
      Object.assign(stored.responder ?? stored.admin, change);
      localStorage.setItem('ambulanzsystem.auth.v1', JSON.stringify(stored));
      window.dispatchEvent(new StorageEvent('storage', { key: 'ambulanzsystem.auth.v1' }));
    }

    it.each(['user', 'qr'] as const)('takes a %s session to the login page', (tokenType) => {
      TestBed.inject(AuthStore).setResponderSession({ token: 'token', tokenType });

      changeInOtherTab({ expired: true });

      expect(assign).toHaveBeenCalledExactlyOnceWith('/login');
    });

    it.each(['admin', 'leitstelle'] as const)('leaves a %s tab where it is', (tokenType) => {
      TestBed.inject(AuthStore).setAdminSession({ token: 'token', tokenType });

      changeInOtherTab({ expired: true });

      expect(assign).not.toHaveBeenCalled();
    });

    it('does not reload when the other tab only rotates the tokens', () => {
      TestBed.inject(AuthStore).setResponderSession({ token: 'token', tokenType: 'user' });

      changeInOtherTab({ refreshToken: 'rotated' });

      expect(assign).not.toHaveBeenCalled();
    });

    it('does not reload a tab whose session had already ended', () => {
      const auth = TestBed.inject(AuthStore);
      auth.setResponderSession({ token: 'token', tokenType: 'user' });
      auth.markExpired();

      changeInOtherTab({ expired: true });

      expect(assign).not.toHaveBeenCalled();
    });
  });

  // T-11: an expired access token is tolerated only within the 12-hour offline grace since the
  // server last confirmed the session; afterwards the unflagged session is rejected.
  it.each(['user', 'qr'] as const)(
    'rejects an unflagged expired %s JWT for responder/QR access once the offline grace has passed',
    (tokenType) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-28T08:00:00Z'));
      const auth = TestBed.inject(AuthStore);
      auth.setResponderSession({
        token: jwtWithExpiry(Date.now() - 1_000),
        tokenType,
      });

      vi.setSystemTime(new Date('2026-11-28T20:00:01Z'));
      expect(auth.hasPersistedSession('responder-or-qr')).toBe(false);
      vi.useRealTimers();
    },
  );

  it('uses the explicit event scene ID saved for a Leitstelle session', () => {
    const auth = TestBed.inject(AuthStore);
    auth.setAdminSession({ token: 'token', tokenType: 'leitstelle', eventSceneId: 4 });

    expect(auth.eventSceneId()).toBe(4);
  });

  it('reads an event scene ID from a legacy saved JWT session', () => {
    const token = jwtWithPayload({ scene_id: '4' });
    localStorage.setItem(
      'ambulanzsystem.auth.v1',
      JSON.stringify({
        admin: { token, tokenType: 'leitstelle', savedAt: '2026-01-01T00:00:00Z' },
        responder: null,
      }),
    );

    expect(TestBed.inject(AuthStore).eventSceneId()).toBe(4);
  });

  describe('offline grace (T-11)', () => {
    afterEach(() => vi.useRealTimers());

    it('keeps a responder session with an expired access token usable for 12 hours', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-28T08:00:00Z'));
      const auth = TestBed.inject(AuthStore);
      auth.setResponderSession({
        token: jwtWithExpiry(Date.now() + 15 * 60_000),
        tokenType: 'user',
      });

      vi.setSystemTime(new Date('2026-11-28T19:59:00Z'));
      expect(auth.hasPersistedSession('responder-or-qr')).toBe(true);

      vi.setSystemTime(new Date('2026-11-28T20:00:01Z'));
      expect(auth.hasPersistedSession('responder-or-qr')).toBe(false);
    });

    it('applies the grace to QR sessions but not to administrative sessions', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-28T08:00:00Z'));
      const auth = TestBed.inject(AuthStore);

      auth.setResponderSession({ token: jwtWithExpiry(Date.now() + 60_000), tokenType: 'qr' });
      vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));
      expect(auth.hasPersistedSession('responder-or-qr')).toBe(true);

      auth.setAdminSession({ token: jwtWithExpiry(Date.now() + 60_000), tokenType: 'admin' });
      vi.setSystemTime(new Date('2026-11-28T12:00:00Z'));
      expect(auth.hasPersistedSession('admin')).toBe(false);
    });

    it('restarts the 12-hour grace whenever the server confirms the session', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-28T08:00:00Z'));
      const auth = TestBed.inject(AuthStore);
      auth.setResponderSession({ token: jwtWithExpiry(Date.now() + 60_000), tokenType: 'qr' });
      expect(auth.offlineDeadline()).toBe(Date.parse('2026-11-28T20:00:00Z'));

      vi.setSystemTime(new Date('2026-11-28T10:00:00Z'));
      auth.markVerified();
      expect(auth.offlineDeadline()).toBe(Date.parse('2026-11-28T22:00:00Z'));
    });

    it.each(['admin', 'leitstelle'] as const)(
      'has no offline deadline for %s sessions',
      (tokenType) => {
        const auth = TestBed.inject(AuthStore);
        auth.setAdminSession({ token: jwtWithPayload({}), refreshToken: 'r', tokenType });
        expect(auth.offlineDeadline()).toBeNull();
      },
    );

    it.each([
      ['rotated the tokens', { refreshToken: 'second-refresh' }],
      ['ended the session', { expired: true }],
    ])('does not overwrite storage after another tab %s', (_case, change) => {
      const auth = TestBed.inject(AuthStore);
      auth.setResponderSession({
        token: 'first',
        refreshToken: 'first-refresh',
        tokenType: 'user',
      });
      const stored = JSON.parse(localStorage.getItem('ambulanzsystem.auth.v1')!);
      Object.assign(stored.responder, change);
      localStorage.setItem('ambulanzsystem.auth.v1', JSON.stringify(stored));

      auth.markVerified();

      expect(JSON.parse(localStorage.getItem('ambulanzsystem.auth.v1')!)).toEqual(stored);
    });

    it('has no deadline once the session is expired', () => {
      const auth = TestBed.inject(AuthStore);
      auth.setResponderSession({ token: jwtWithPayload({}), tokenType: 'user' });
      auth.markExpired();
      expect(auth.offlineDeadline()).toBeNull();
    });
  });
  describe('canViewSituationRoom (T-17)', () => {
    it('allows a QR session only when its token carries the Leitstelle claim', () => {
      const auth = TestBed.inject(AuthStore);

      auth.setResponderSession({
        token: jwtWithPayload({ qr_leitstelle: 'true' }),
        tokenType: 'qr',
      });
      expect(auth.canViewSituationRoom()).toBe(true);

      auth.setResponderSession({ token: jwtWithPayload({}), tokenType: 'qr' });
      expect(auth.canViewSituationRoom()).toBe(false);
    });

    it('keeps the previous access for user, Leitstelle and admin sessions', () => {
      const auth = TestBed.inject(AuthStore);

      auth.setResponderSession({ token: jwtWithPayload({}), tokenType: 'user' });
      expect(auth.canViewSituationRoom()).toBe(true);

      auth.setAdminSession({ token: jwtWithPayload({}), tokenType: 'leitstelle' });
      expect(auth.canViewSituationRoom()).toBe(true);

      auth.setAdminSession({ token: jwtWithPayload({}), tokenType: 'admin' });
      expect(auth.canViewSituationRoom()).toBe(true);
    });
  });
});

function jwtWithExpiry(expiresAt: number): string {
  return jwtWithPayload({ exp: Math.floor(expiresAt / 1_000) });
}

function jwtWithPayload(payload: object): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `header.${encoded}.signature`;
}
