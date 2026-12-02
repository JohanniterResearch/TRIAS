import { computed, Injectable, signal } from '@angular/core';

import { GuardRequirement, TokenType, tokenMatchesRequirement } from './auth.rules';

export type { GuardRequirement, TokenType };

export interface Session {
  token: string;
  refreshToken?: string;
  tokenType: TokenType;
  eventSceneId?: number;
  username?: string;
  requiresPasswordChange?: boolean;
  expired?: boolean;
  savedAt: string;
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
    window.addEventListener('storage', (event) => {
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
    });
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

  hasPersistedSession(requirement: GuardRequirement): boolean {
    return this.sessionMatches(this.activeSession(), requirement);
  }

  sessionMatches(session: Session | null, requirement: GuardRequirement): boolean {
    if (!session || session.expired || this.jwtExpired(session.token)) {
      return false;
    }

    return tokenMatchesRequirement(session.tokenType, requirement);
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
