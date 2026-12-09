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
  });

  it.each(['user', 'qr'] as const)(
    'rejects an unflagged expired %s JWT for responder/QR access',
    (tokenType) => {
      const auth = TestBed.inject(AuthStore);
      auth.setResponderSession({
        token: jwtWithExpiry(Date.now() - 1_000),
        tokenType,
      });

      expect(auth.hasPersistedSession('responder-or-qr')).toBe(false);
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
