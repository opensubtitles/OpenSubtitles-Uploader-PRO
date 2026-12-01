/**
 * Where the session token lives between launches.
 *
 * Desktop (Tauri): the OS keychain - macOS Keychain, Windows Credential
 * Manager, Linux Secret Service - through the `secure_token_*` commands in
 * src-tauri/src/main.rs. A remembered token is a 30-day bearer credential, so
 * it does not belong in the webview's localStorage, which is a plain file on
 * disk.
 *
 * Web build, tests, or a desktop with no usable keychain (a Linux box without a
 * Secret Service daemon): localStorage, as before.
 *
 * The rest of the app reads the token synchronously (`detectSession`,
 * `SessionManager.getStoredSessionId`), while the keychain is only reachable
 * through async IPC. So the token is loaded once by `initSecureTokenStore()`
 * and served from memory afterwards; writes update memory immediately and
 * reach the keychain asynchronously.
 *
 * A token can also be held for this run only (`persist: false`) - that is what
 * an unticked "Keep me logged in" means: logged in now, logged out after quit.
 */

import { safeSetItem } from './storageQuota.js';

/** localStorage key used by the web build and by installs before 1.12. */
export const TOKEN_STORAGE_KEY = 'opensubtitles_token';

const Backend = {
  KEYCHAIN: 'keychain',
  LOCAL_STORAGE: 'localStorage',
};

let backend = Backend.LOCAL_STORAGE;
let cachedToken = null;
let initPromise = null;
let initialized = false;

const isTauriRuntime = () =>
  typeof window !== 'undefined' && window !== null && window.__TAURI_INTERNALS__ !== undefined;

const invokeCommand = async (command, args) => {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(command, args);
};

const readLocal = () => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
};

const removeLocal = () => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Nothing to clean up if storage itself is unavailable.
  }
};

/**
 * Load the stored token. Idempotent and safe to await from several places; the
 * keychain is queried once per app run.
 *
 * Also migrates a token left in localStorage by an older version into the
 * keychain, and deletes the plaintext copy once the keychain holds it.
 *
 * @returns {Promise<void>}
 */
export const initSecureTokenStore = () => {
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    // A token stored while init was still running (a login racing app start)
    // is newer than anything on disk, so it wins over what init loads.
    const adopt = loaded => {
      if (cachedToken === null) cachedToken = loaded;
    };

    if (!isTauriRuntime()) {
      backend = Backend.LOCAL_STORAGE;
      adopt(readLocal());
      initialized = true;
      return;
    }

    try {
      const fromKeychain = await invokeCommand('secure_token_get');
      backend = Backend.KEYCHAIN;

      const legacy = readLocal();
      if (fromKeychain) {
        adopt(fromKeychain);
        // A stale plaintext copy must not outlive the move to the keychain.
        if (legacy) removeLocal();
      } else if (legacy) {
        await invokeCommand('secure_token_set', { token: legacy });
        removeLocal();
        adopt(legacy);
        console.log('🔐 Moved stored session from local storage to the system keychain');
      }
    } catch (error) {
      // No keychain (e.g. Linux without a Secret Service daemon). Staying logged
      // in through localStorage beats forcing a login on every launch.
      backend = Backend.LOCAL_STORAGE;
      adopt(readLocal());
      console.warn(
        `🔐 System keychain unavailable (${error?.message || error}) - using local storage`
      );
    }

    initialized = true;
  })();

  return initPromise;
};

/**
 * Current token, or null. Synchronous; call after `initSecureTokenStore()`.
 * Before init it falls back to localStorage, which is what every caller saw
 * before the keychain existed.
 *
 * @returns {string|null}
 */
export const getStoredToken = () => {
  if (!initialized) {
    return cachedToken ?? readLocal();
  }

  if (backend === Backend.LOCAL_STORAGE && cachedToken === null) {
    // Keep picking up tokens written straight to localStorage (web build and
    // tests do this) rather than freezing whatever was there at init.
    return readLocal();
  }

  return cachedToken;
};

/**
 * Store the token.
 *
 * @param {string} token
 * @param {object} [options]
 * @param {boolean} [options.persist=true] - false keeps it for this run only
 *   and removes any copy saved by an earlier login.
 * @returns {boolean} false only when the token could not be kept at all.
 */
export const storeToken = (token, { persist = true } = {}) => {
  if (!token) {
    return false;
  }

  cachedToken = token;

  if (!persist) {
    // Memory only. Drop anything an earlier "keep me logged in" left behind.
    removeLocal();
    if (backend === Backend.KEYCHAIN) {
      invokeCommand('secure_token_delete').catch(error =>
        console.warn('🔐 Could not remove saved session from keychain:', error?.message || error)
      );
    }
    return true;
  }

  if (backend === Backend.KEYCHAIN) {
    invokeCommand('secure_token_set', { token }).catch(error => {
      // The session is valid for this run regardless; it just won't survive a
      // restart. Do not fall back to plaintext once the user has a keychain.
      console.warn(
        '🔐 Could not save session to keychain - you will need to log in again next launch:',
        error?.message || error
      );
    });
    return true;
  }

  return safeSetItem(TOKEN_STORAGE_KEY, token, { label: 'session token' });
};

/**
 * Forget the token everywhere: memory, keychain, and any plaintext copy.
 *
 * @returns {Promise<void>}
 */
export const clearStoredToken = async () => {
  // Know which backend holds the token before deleting it; a no-op after the
  // first call.
  await initSecureTokenStore();
  cachedToken = null;
  removeLocal();

  if (backend === Backend.KEYCHAIN) {
    try {
      await invokeCommand('secure_token_delete');
    } catch (error) {
      console.warn('🔐 Could not remove saved session from keychain:', error?.message || error);
    }
  }
};

/** Which store is in use - for the debug panel. */
export const getTokenStoreBackend = () => backend;

/** Test hook: forget all module state. */
export const __resetSecureTokenStoreForTests = () => {
  backend = Backend.LOCAL_STORAGE;
  cachedToken = null;
  initPromise = null;
  initialized = false;
};
