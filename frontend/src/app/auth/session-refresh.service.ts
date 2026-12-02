import { DestroyRef, effect, inject, Injectable } from '@angular/core';
import { finalize, Observable, shareReplay } from 'rxjs';

import { ApiClient, isAuthFailure } from '../api/api-client';
import { AuthStore } from './auth.store';

const refreshLeadTimeMs = 2 * 60 * 1000;

@Injectable({ providedIn: 'root' })
export class SessionRefreshService {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthStore);
  private inFlight: {
    ownerRefreshToken: string;
    ownerIdentity: object;
    operation: Observable<void>;
  } | null = null;

  constructor() {
    effect((onCleanup) => {
      const session = this.auth.activeSession();
      const expiresAt = this.auth.tokenExpiresAt();
      if (!session || session.expired || !expiresAt) {
        return;
      }

      const ownerIdentity = this.auth.sessionIdentity();
      const action = session.refreshToken
        ? () => this.triggerRefresh(session.refreshToken, ownerIdentity)
        : () => this.confirmTokenOnlyExpiry(ownerIdentity);
      const leadTime = session.refreshToken ? refreshLeadTimeMs : 0;
      const timer = window.setTimeout(action, Math.max(0, expiresAt - Date.now() - leadTime));
      onCleanup(() => window.clearTimeout(timer));
    });
    // T-11: hard local logout once the offline grace (12 h since the server last confirmed the
    // session) has passed, even when the device never comes back online. Unsent writes stay in
    // the offline queue (LocalWorkspaceService keeps them) and are sent after the next login.
    effect((onCleanup) => {
      const deadline = this.auth.offlineDeadline();
      if (deadline === null) return;
      const ownerIdentity = this.auth.sessionIdentity();
      const timer = window.setTimeout(
        () => this.expireSession(ownerIdentity),
        Math.max(0, deadline - Date.now()),
      );
      onCleanup(() => window.clearTimeout(timer));
    });
    const onOnline = () => {
      this.refreshIfNeeded();
      this.revalidateAfterReconnect();
    };
    window.addEventListener('online', onOnline);
    // Unregister with the injector so a destroyed instance (e.g. between unit tests) never reacts.
    inject(DestroyRef).onDestroy(() => window.removeEventListener('online', onOnline));
  }

  refreshSession(): Observable<void> {
    const ownerRefreshToken = this.auth.activeSession()?.refreshToken;
    const ownerIdentity = this.auth.sessionIdentity();
    if (!ownerRefreshToken) {
      return this.api.refreshSession();
    }
    if (
      this.inFlight?.ownerRefreshToken === ownerRefreshToken &&
      this.inFlight.ownerIdentity === ownerIdentity
    ) {
      return this.inFlight.operation;
    }

    const operation = this.api.refreshSession().pipe(
      finalize(() => {
        if (this.inFlight?.operation === operation) {
          this.inFlight = null;
        }
      }),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
    this.inFlight = { ownerRefreshToken, ownerIdentity, operation };
    return operation;
  }

  private refreshIfNeeded(): void {
    const expiresAt = this.auth.tokenExpiresAt();
    const session = this.auth.activeSession();
    if (expiresAt && session?.refreshToken && expiresAt - Date.now() <= refreshLeadTimeMs) {
      this.triggerRefresh();
    } else if (expiresAt && session && !session.refreshToken && expiresAt <= Date.now()) {
      this.confirmTokenOnlyExpiry();
    }
  }

  // T-11: a session revoked while the device was offline must end as soon as the server is
  // reachable again, not only at the next navigation or token expiry.
  private revalidateAfterReconnect(ownerIdentity = this.auth.sessionIdentity()): void {
    const session = this.auth.activeSession();
    if (!session || session.expired) return;
    this.api.validateToken().subscribe({
      next: () => {
        if (this.auth.sessionIdentity() === ownerIdentity) this.auth.markVerified();
      },
      error: (error) => {
        if (this.auth.sessionIdentity() !== ownerIdentity || !isAuthFailure(error)) return;
        // An expired access token of a refreshable session is renewed instead; a revoked account
        // fails that refresh with 401 as well and is logged out there.
        if (session.refreshToken) this.triggerRefresh(session.refreshToken, ownerIdentity);
        else this.expireSession(ownerIdentity);
      },
    });
  }

  // A token without refresh (QR) reached its expiry. Offline or with the server unreachable the
  // device keeps working within the offline grace; only a server answer of 401/403 ends it.
  private confirmTokenOnlyExpiry(ownerIdentity = this.auth.sessionIdentity()): void {
    if (!navigator.onLine) return;
    this.api.validateToken().subscribe({
      next: () => undefined,
      error: (error) => {
        if (isAuthFailure(error)) this.expireSession(ownerIdentity);
      },
    });
  }

  private triggerRefresh(
    ownerRefreshToken = this.auth.activeSession()?.refreshToken,
    ownerIdentity = this.auth.sessionIdentity(),
  ): void {
    if (
      !navigator.onLine ||
      !ownerRefreshToken ||
      this.auth.sessionIdentity() !== ownerIdentity ||
      this.auth.activeSession()?.refreshToken !== ownerRefreshToken
    ) {
      return;
    }
    this.refreshSession().subscribe({
      error: (error) => {
        if (
          this.auth.sessionIdentity() !== ownerIdentity ||
          this.auth.activeSession()?.refreshToken !== ownerRefreshToken
        ) {
          return;
        }
        if (isAuthFailure(error)) {
          this.expireSession();
        } else {
          window.setTimeout(() => this.triggerRefresh(ownerRefreshToken, ownerIdentity), 30_000);
        }
      },
    });
  }

  private expireSession(ownerIdentity = this.auth.sessionIdentity()): void {
    if (this.auth.sessionIdentity() !== ownerIdentity) return;
    const session = this.auth.activeSession();
    this.auth.markExpired();
    location.assign(
      session?.tokenType === 'admin' || session?.tokenType === 'leitstelle'
        ? '/admin/login'
        : '/login',
    );
  }
}
