/**
 * Single-flight session probe shared by all panels.
 *
 * The app mounts many authenticated panels at once. Probing `/api/auth/me`
 * from each of them produced a burst of 401s for signed-out visitors.
 * This module coalesces concurrent probes into one request, caches the
 * outcome for a short window, and re-probes on `vow:session-changed`.
 *
 * A `401` from `/api/auth/me` means "no session" and is a normal signed-out
 * state, not an error — callers use `hasSession()` to gate their fetches,
 * or `fetchSessionData()` when they need the current user payload.
 */

const PROBE_TTL_MS = 15000;

export type SessionData = {
  signedIn: boolean;
  user: unknown;
  verificationRequired?: boolean;
};

let cached: (SessionData & { checkedAt: number }) | null = null;
let inFlight: Promise<SessionData> | null = null;
let generation = 0;

function invalidate(): void {
  generation += 1;
  cached = null;
  inFlight = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('vow:session-changed', invalidate);
}

/**
 * Returns the current session payload. Concurrent calls share a single
 * request; results are cached for PROBE_TTL_MS (or until the next
 * `vow:session-changed` event). Pass `force` to bypass the cache.
 */
export async function fetchSessionData(force = false): Promise<SessionData> {
  if (force) {
    // A forced probe supersedes any cached/in-flight result.
    generation += 1;
    cached = null;
    inFlight = null;
  }
  if (!force && cached && Date.now() - cached.checkedAt < PROBE_TTL_MS) {
    return { signedIn: cached.signedIn, user: cached.user, verificationRequired: cached.verificationRequired };
  }
  if (!force && inFlight) return inFlight;

  const gen = generation;
  const probe = (async (): Promise<SessionData> => {
    try {
      const response = await fetch('/api/auth/me', { credentials: 'include' });
      if (!response.ok) {
        // 401 = signed out (expected); 403 = verification required.
        if (response.status === 403) {
          const data: unknown = await response.json().catch(() => null);
          const result: SessionData = {
            signedIn: false,
            user: null,
            verificationRequired: (data as { error?: unknown } | null)?.error === 'email_verification_required',
          };
          if (gen === generation) cached = { ...result, checkedAt: Date.now() };
          return result;
        }
        const result: SessionData = { signedIn: false, user: null };
        if (gen === generation) cached = { ...result, checkedAt: Date.now() };
        return result;
      }
      const data: unknown = await response.json().catch(() => null);
      const user = (data as { user?: unknown } | null)?.user ?? null;
      // The server returns 200 only for an authenticated session; the body
      // always carries `user` in that case, but treat any 200 as signed in.
      const result: SessionData = { signedIn: true, user };
      if (gen === generation) cached = { ...result, checkedAt: Date.now() };
      return result;
    } catch {
      // Network failure: treat as signed out for gating purposes, but do
      // not cache so the next interaction retries.
      return { signedIn: false, user: null };
    } finally {
      if (gen === generation) inFlight = null;
    }
  })();

  inFlight = probe;
  return probe;
}

/** Shortcut for gating authenticated fetches. */
export async function hasSession(force = false): Promise<boolean> {
  return (await fetchSessionData(force)).signedIn;
}

/** Test hook: forget the cached session state. */
export function __resetSessionProbeForTests(): void {
  generation += 1;
  cached = null;
  inFlight = null;
}
