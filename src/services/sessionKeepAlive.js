import { XmlRpcService } from './api/xmlrpc.js';

/**
 * Session keep-alive service.
 *
 * OpenSubtitles expires a session after a period without requests: 30 days
 * for a login with "Keep me logged in" (LogIn's `remember` option), 24 hours
 * otherwise. XML-RPC `NoOperation` slides that window forward without doing
 * any work.
 *
 * Since 2026-12-01 the server answers `401 Unauthorized` to NoOperation for a
 * token it no longer accepts (expired, logged out elsewhere, password changed).
 * That is the one ping outcome that changes state: it is reported through
 * `onUnauthorized` so the app can drop the token and show the login form.
 * Everything else - network errors, 5xx - is ignored and retried next hour.
 */

/**
 * How often to ping. The API docs recommend every 15 minutes; the shortest
 * server window is 24 hours, so hourly leaves a wide margin while keeping the
 * app near-silent on the network.
 */
export const KEEP_ALIVE_INTERVAL_MS = 60 * 60 * 1000;

/** Give up on a ping well before the next one is due. */
const PING_TIMEOUT_MS = 30 * 1000;

let intervalId = null;
let inFlight = false;
let consecutiveFailures = 0;
// Bumped on every stop so a ping left over from a previous run can tell that it
// no longer owns the in-flight guard.
let generation = 0;

/**
 * Send a single keep-alive ping.
 *
 * Deliberately swallows every failure. A ping is best-effort maintenance; the
 * only verdict it acts on is an explicit `401 Unauthorized` from the server.
 *
 * @param {() => string|null} getToken - Supplies the current session token
 * @param {object} [options]
 * @param {(token: string) => void} [options.onUnauthorized] - Called when the
 *   server rejects the token. Receives the token that was rejected, so the
 *   caller can ignore a verdict about a token it has already replaced.
 * @returns {Promise<boolean>} - True if the server acknowledged the ping
 */
export async function pingOnce(getToken, { onUnauthorized } = {}) {
  const token = getToken();

  if (!token) {
    return false;
  }

  try {
    // Bound the wait. delayedFetch has no timeout of its own, and a socket that
    // never answers would otherwise pin the in-flight guard forever and kill
    // keep-alive silently for the rest of the app session.
    const { status, acknowledged, unauthorized } = await withTimeout(
      XmlRpcService.noOperation(token),
      PING_TIMEOUT_MS
    );

    consecutiveFailures = 0;

    if (acknowledged) {
      console.log('💓 Session keep-alive: session refreshed');
    } else if (unauthorized) {
      console.log('💓 Session keep-alive: server no longer accepts this session');
      try {
        onUnauthorized?.(token);
      } catch (callbackError) {
        console.warn('💓 Session keep-alive: logout handler failed:', callbackError.message);
      }
    } else {
      // Anything else (e.g. 406 for an empty token) is not a verdict on the
      // session; the next GetUserInfo decides authentication state.
      console.log(`💓 Session keep-alive: server replied ${status}`);
    }

    return acknowledged;
  } catch (error) {
    consecutiveFailures += 1;
    console.warn(
      `💓 Session keep-alive ping failed (${consecutiveFailures} in a row): ${error.message}`
    );
    return false;
  }
}

/**
 * Reject if a promise has not settled within the given time.
 * @param {Promise<any>} promise - Promise to bound
 * @param {number} ms - Timeout in milliseconds
 * @returns {Promise<any>}
 */
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);

    // A best-effort keep-alive ping must never be the reason a process stays
    // alive. In the app this is a no-op - browser and webview timers have no
    // unref - but under `node --test` an abandoned ping (see the hung-socket
    // tests) otherwise holds the event loop for the full 30s and then logs
    // into the runner's serialized output stream after the file has reported
    // its plan, which corrupts it: "Unable to deserialize cloned data".
    timer.unref?.();

    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

/**
 * Number of consecutive failed pings (used by tests and debug UI).
 * @returns {number}
 */
export function getConsecutiveFailures() {
  return consecutiveFailures;
}

/**
 * Start pinging on an interval. Restarting cancels any previous timer, so this
 * is safe to call repeatedly (including under React StrictMode double-mount).
 *
 * @param {() => string|null} getToken - Supplies the current session token
 * @param {number} intervalMs - Ping interval, defaults to one hour
 * @param {object} [options]
 * @param {(token: string) => void} [options.onUnauthorized] - See pingOnce
 * @returns {() => void} - Stop function
 */
export function startSessionKeepAlive(
  getToken,
  intervalMs = KEEP_ALIVE_INTERVAL_MS,
  { onUnauthorized } = {}
) {
  stopSessionKeepAlive();

  console.log(`💓 Session keep-alive started (every ${Math.round(intervalMs / 60000)} min)`);

  const myGeneration = generation;

  intervalId = setInterval(() => {
    // Skip if a previous ping is still outstanding - a slow or hung request
    // must not queue up behind itself on a machine waking from sleep.
    if (inFlight) {
      return;
    }

    inFlight = true;
    pingOnce(getToken, {
      onUnauthorized: token => {
        // A ping from a stopped run must not log out the session that
        // replaced it.
        if (generation === myGeneration) onUnauthorized?.(token);
      },
    }).finally(() => {
      // A ping outliving its own start/stop cycle must not clear the guard
      // belonging to whichever run is current now.
      if (generation === myGeneration) {
        inFlight = false;
      }
    });
  }, intervalMs);

  return stopSessionKeepAlive;
}

/**
 * Stop the keep-alive timer if one is running.
 */
export function stopSessionKeepAlive() {
  // Reset the guard as well as the timer. An outstanding ping belongs to the
  // run being torn down; leaving the flag set would gag the next timer that
  // starts, with nothing in the logs to say why.
  generation += 1;
  inFlight = false;
  consecutiveFailures = 0;

  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
    console.log('💓 Session keep-alive stopped');
  }
}

/**
 * Whether a keep-alive timer is currently active (used by tests and debug UI).
 * @returns {boolean}
 */
export function isKeepAliveRunning() {
  return intervalId !== null;
}
