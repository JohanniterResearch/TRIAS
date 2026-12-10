import { DestroyRef, effect, inject, Injectable } from '@angular/core';
import { finalize, Observable, shareReplay, tap, timeout } from 'rxjs';

import { ApiClient, isAuthFailure } from '../api/api-client';
import { AuthStore, offlineGraceMs } from './auth.store';

const refreshLeadTimeMs = 2 * 60 * 1000;
const confirmationTimeoutMs = 30_000;
const confirmationRetryDelayMs = 30_000;
const confirmationRetryMaximumDelayMs = 5 * 60_000;
// The server rejects a token from its expiry on (SessionValidator), so it only accepts one that
// looks expired here while the device clock runs ahead. Ask again until it is rejected.
const expiredTokenRecheckDelayMs = 45_000;

// A device clock set back after the login puts a deadline or token expiry arbitrarily far ahead,
// and setTimeout fires delays above ~24.8 days at once.
const timerDelay = (ms: number) => Math.min(Math.max(0, ms), offlineGraceMs);

@Injectable({ providedIn: 'root' })
export class SessionRefreshService {
  private readonly api = inject(ApiClient);
  private readonly auth = inject(AuthStore);
  private inFlight: {
    ownerRefreshToken: string;
    ownerIdentity: object;
    operation: Observable<void>;
  } | null = null;
  private recheckTimer: number | undefined;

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
        : () => this.confirmSession(ownerIdentity);
      const leadTime = session.refreshToken ? refreshLeadTimeMs : 0;
      const timer = window.setTimeout(action, timerDelay(expiresAt - Date.now() - leadTime));
      onCleanup(() => window.clearTimeout(timer));
    });
    // T-11: logout once the offline grace (12 h since the server last confirmed the session) has
    // passed, even when the device never comes back online. Unsent writes stay in the offline
    // queue (LocalWorkspaceService keeps them) and are sent after the next login.
    effect((onCleanup) => {
      const deadline = this.auth.offlineDeadline();
      if (deadline === null) return;
      const ownerIdentity = this.auth.sessionIdentity();
      const timer = window.setTimeout(
        () => this.confirmAtDeadline(ownerIdentity),
        timerDelay(deadline - Date.now()),
      );
      onCleanup(() => window.clearTimeout(timer));
    });
    const onOnline = () => {
      this.refreshIfNeeded();
      // A session revoked while the device was offline must end as soon as the server is
      // reachable again, not only at the next navigation or token expiry.
      this.confirmSession();
    };
    window.addEventListener('online', onOnline);
    // Unregister with the injector so a destroyed instance (e.g. between unit tests) never reacts.
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('online', onOnline);
      window.clearTimeout(this.recheckTimer);
    });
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
    }
  }

  // T-11: asks the server whether the session still holds, after a reconnect and when a token
  // without refresh (QR) expires. Offline or with the server unreachable the device keeps working
  // within the offline grace; only a 401/403 ends it. Nothing else would ask again for a QR
  // session, so it is re-checked until the server answers.
  private confirmSession(
    ownerIdentity = this.auth.sessionIdentity(),
    retryDelayMs = confirmationRetryDelayMs,
  ): void {
    const session = this.auth.activeSession();
    if (
      !navigator.onLine ||
      !session ||
      session.expired ||
      this.auth.sessionIdentity() !== ownerIdentity
    ) {
      return;
    }
    this.api
      .validateToken()
      .pipe(timeout(confirmationTimeoutMs))
      .subscribe({
        next: () => {
          if (this.auth.sessionIdentity() !== ownerIdentity) return;
          const expiresAt = this.auth.tokenExpiresAt();
          if (!session.refreshToken && expiresAt && expiresAt <= Date.now()) {
            // markVerified() would re-run the expiry timer at once and loop.
            this.confirmLater(ownerIdentity, expiredTokenRecheckDelayMs);
          } else {
            this.auth.markVerified();
          }
        },
        error: (error) => {
          if (this.auth.sessionIdentity() !== ownerIdentity) return;
          if (!isAuthFailure(error)) {
            if (!session.refreshToken) {
              this.confirmLater(
                ownerIdentity,
                retryDelayMs,
                Math.min(retryDelayMs * 2, confirmationRetryMaximumDelayMs),
              );
            }
            return;
          }
          // An expired access token of a refreshable session is renewed instead; a revoked
          // account fails that refresh with 401 as well and is logged out there.
          if (session.refreshToken) this.triggerRefresh(session.refreshToken, ownerIdentity);
          else this.expireSession(ownerIdentity);
        },
      });
  }

  private confirmLater(
    ownerIdentity: object,
    delayMs: number,
    nextRetryDelayMs = confirmationRetryDelayMs,
  ): void {
    window.clearTimeout(this.recheckTimer);
    this.recheckTimer = window.setTimeout(
      () => this.confirmSession(ownerIdentity, nextRetryDelayMs),
      delayMs,
    );
  }

  // T-11: the offline grace has passed. A device that is online (e.g. just woken from sleep) gets
  // one chance to have the server confirm the session; anything but success logs it out, so an
  // unreachable server cannot extend the grace.
  private confirmAtDeadline(ownerIdentity: object): void {
    if (!navigator.onLine) {
      this.expireSession(ownerIdentity);
      return;
    }
    if (this.auth.sessionIdentity() !== ownerIdentity) return;
    const reachedDeadline = this.auth.offlineDeadline();
    // refreshSession() shares a rotation the token timer may have just started; presenting the
    // same refresh token twice would be rejected.
    const confirmation: Observable<unknown> = this.auth.activeSession()?.refreshToken
      ? this.refreshSession()
      : this.api.validateToken().pipe(
          tap(() => {
            if (this.auth.sessionIdentity() === ownerIdentity) this.auth.markVerified();
          }),
        );
    confirmation.pipe(timeout(confirmationTimeoutMs)).subscribe({
      error: () => {
        // Another tab may have confirmed the session in the meantime, which moves the deadline.
        if (this.auth.offlineDeadline() === reachedDeadline) this.expireSession(ownerIdentity);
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
