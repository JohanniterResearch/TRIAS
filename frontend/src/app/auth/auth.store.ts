import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';

import { GuardRequirement, TokenType, tokenMatchesRequirement } from './auth.rules';

export type { GuardRequirement, TokenType };

// T-11: a responder device (user or QR session) keeps working without the server for this long
// after the session was last confirmed by the server, and is logged out locally afterwards.
export const offlineGraceMs = 12 * 60 * 60 * 1000;

export interface Session {
  token: string;
  refreshToken?: string;
  tokenType: TokenType;
  eventSceneId?: number;
  username?: string;
  requiresPasswordChange?: boolean;
  expired?: boolean;
  savedAt: string;
  // Last time the server confirmed this session (validate-token); login/refresh update savedAt.
  verifiedAt?: string;
}

interface AuthState {
  admin: Session | null;
  responder: Session | null;
}

const storageKey = 'ambulanzsystem.auth.v1';
const emptyState: AuthState = { admin: null, responder: null };

@Injectable({ providedIn: 'root' })
export class AuthStore {
  private readonly state = signal<AuthState>(this.load());
  private readonly identity = signal<object>({});
  readonly sessionIdentity = this.identity.asReadonly();

  readonly adminSession = computed(() => this.state().admin);
  readonly responderSession = computed(() => this.state().responder);
  readonly activeSession = computed(() => this.state().responder ?? this.state().admin);
  readonly bearerToken = computed(() =>
    this.activeSession()?.expired ? null : (this.activeSession()?.token ?? null),
  );
  // Moment the offline grace ends for the active session (T-11), or null without a session.
  readonly offlineDeadline = computed(() => {
    const session = this.activeSession();
    return session && !session.expired && worksOffline(session)
      ? this.graceDeadline(session)
      : null;
  });
  readonly requiresPasswordChange = computed(
    () => this.activeSession()?.requiresPasswordChange === true,
  );
  // T-17: QR sessions may open the Lagebild only when their login code is marked "Leitstelle"
  // (server-signed qr_leitstelle claim). Every other session type keeps its previous access; the
  // server enforces the same rule (LagebildRead policy), this only hides and guards the UI.
  readonly canViewSituationRoom = computed(() => {
    const session = this.activeSession();
    if (!session || session.tokenType !== 'qr') return true;
    return this.jwtPayload(session.token)?.['qr_leitstelle'] === 'true';
  });

  constructor() {
    // Refresh tokens are single-use and the server treats a spent one as theft, revoking every
    // session of the account. So when another tab rotates or ends the session, adopt its state
    // instead of later presenting this tab's stale copy.
    const onStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      const next = this.load();
      const current = this.activeSession();
      const incoming = next.responder ?? next.admin;
      const sameSession =
        !!current &&
        !!incoming &&
        current.tokenType === incoming.tokenType &&
        current.username === incoming.username &&
        current.eventSceneId === incoming.eventSceneId &&
        !!current.expired === !!incoming.expired;
      if (!sameSession) this.identity.set({});
      this.state.set(next);
      // T-11: another tab ended this responder session. Nothing else takes this one off its
      // protected page.
      if (current && worksOffline(current) && !current.expired && incoming?.expired) {
        location.assign('/login');
      }
    };
    window.addEventListener('storage', onStorage);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('storage', onStorage));
  }

  tokenExpiresAt(): number | null {
    const token = this.bearerToken();
    return token ? this.jwtExpiresAt(token) : null;
  }

  eventSceneId(): number | null {
    const session = this.activeSession();
    if (!session || session.expired) return null;
    if (session.eventSceneId !== undefined) return session.eventSceneId;
    const sceneId = this.jwtPayload(session.token)?.['scene_id'];
    return typeof sceneId === 'string' && /^\d+$/.test(sceneId) ? Number(sceneId) : null;
  }

  setAdminSession(session: Omit<Session, 'savedAt'>): void {
    this.save({ admin: this.withSavedAt(session), responder: null });
  }

  setResponderSession(session: Omit<Session, 'savedAt'>): void {
    this.save({ admin: null, responder: this.withSavedAt(session) });
  }

  clear(): void {
    this.save(emptyState);
  }

  markExpired(): void {
    const active = this.activeSession();
    if (!active) {
      return;
    }
    const expired = { ...active, expired: true };
    this.save(
      active.tokenType === 'admin' || active.tokenType === 'leitstelle'
        ? { admin: expired, responder: null }
        : { admin: null, responder: expired },
    );
  }

  refreshTokens(token: string, refreshToken: string): void {
    const active = this.activeSession();
    if (!active) {
      return;
    }

    const refreshed = this.withSavedAt({ ...active, token, refreshToken });
    this.save(
      active.tokenType === 'admin' || active.tokenType === 'leitstelle'
        ? { admin: refreshed, responder: null }
        : { admin: null, responder: refreshed },
      false,
    );
  }

  // Records a successful server confirmation of the active session, extending its offline grace.
  markVerified(): void {
    const active = this.activeSession();
    if (!active || active.expired) {
      return;
    }
    // Another tab may have rotated or ended the session before its storage event reached this
    // one. Writing our copy back would revive it, and a spent refresh token revokes the account.
    const stored = this.load();
    const persisted = stored.responder ?? stored.admin;
    if (
      persisted?.token !== active.token ||
      persisted.refreshToken !== active.refreshToken ||
      persisted.expired
    ) {
      return;
    }
    const verified = { ...persisted, verifiedAt: new Date().toISOString() };
    this.save(
      active.tokenType === 'admin' || active.tokenType === 'leitstelle'
        ? { admin: verified, responder: null }
        : { admin: null, responder: verified },
      false,
    );
  }

  hasPersistedSession(requirement: GuardRequirement): boolean {
    return this.sessionMatches(this.activeSession(), requirement);
  }

  sessionMatches(session: Session | null, requirement: GuardRequirement): boolean {
    if (!session || session.expired) {
      return false;
    }
    // An expired access token alone does not end a responder session while the device may be
    // offline or the server unreachable: it stays usable locally within the 12-hour grace, and
    // the server decides (401 -> refresh or logout) as soon as it can be reached again (T-11).
    if (this.jwtExpired(session.token) && !this.withinOfflineGrace(session)) {
      return false;
    }

    return tokenMatchesRequirement(session.tokenType, requirement);
  }

  private withinOfflineGrace(session: Session): boolean {
    return worksOffline(session) && Date.now() < this.graceDeadline(session);
  }

  private graceDeadline(session: Session): number {
    const confirmed = Math.max(
      Date.parse(session.savedAt) || 0,
      Date.parse(session.verifiedAt ?? '') || 0,
    );
    return confirmed + offlineGraceMs;
  }

  private withSavedAt(session: Omit<Session, 'savedAt'>): Session {
    return { ...session, savedAt: new Date().toISOString() };
  }

  private jwtExpiresAt(token: string): number | null {
    const expiresAt = this.jwtPayload(token)?.['exp'];
    return typeof expiresAt === 'number' ? expiresAt * 1000 : null;
  }

  private jwtPayload(token: string): Record<string, unknown> | null {
    try {
      const encoded = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    } catch {
      return null;
    }
  }

  private jwtExpired(token: string): boolean {
    const expiresAt = this.jwtExpiresAt(token);
    return expiresAt !== null && expiresAt <= Date.now();
  }

  private save(state: AuthState, replaceIdentity = true): void {
    if (replaceIdentity) this.identity.set({});
    this.state.set(state);
    localStorage.setItem(storageKey, JSON.stringify(state));
  }

  private load(): AuthState {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return emptyState;
    }

    try {
      return { ...emptyState, ...JSON.parse(raw) };
    } catch {
      localStorage.removeItem(storageKey);
      return emptyState;
    }
  }
}

// Only responder devices are meant to work without the server (T-11).
function worksOffline(session: Session): boolean {
  return session.tokenType === 'user' || session.tokenType === 'qr';
}
