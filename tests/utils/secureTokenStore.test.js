import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert';

globalThis.localStorage = {
  _data: new Map(),
  getItem(key) {
    return this._data.has(key) ? this._data.get(key) : null;
  },
  setItem(key, value) {
    this._data.set(key, String(value));
  },
  removeItem(key) {
    this._data.delete(key);
  },
  get length() {
    return this._data.size;
  },
  key(i) {
    return [...this._data.keys()][i] ?? null;
  },
  clear() {
    this._data.clear();
  },
};
globalThis.window = { location: { search: '', href: 'tauri://localhost' } };

console.log = () => {};
console.warn = () => {};

const {
  initSecureTokenStore,
  getStoredToken,
  storeToken,
  clearStoredToken,
  getTokenStoreBackend,
  TOKEN_STORAGE_KEY,
  __resetSecureTokenStoreForTests,
} = await import('../../src/utils/secureTokenStore.js');

/** Fake keychain behind Tauri's IPC entry point, as @tauri-apps/api/core calls it. */
const installFakeKeychain = ({ failAll = false } = {}) => {
  const keychain = { value: null, calls: [] };
  globalThis.window.__TAURI_INTERNALS__ = {
    transformCallback: () => 0,
    invoke: async (cmd, args) => {
      keychain.calls.push(cmd);
      if (failAll) throw new Error('no secret service');
      if (cmd === 'secure_token_get') return keychain.value;
      if (cmd === 'secure_token_set') {
        keychain.value = args.token;
        return null;
      }
      if (cmd === 'secure_token_delete') {
        keychain.value = null;
        return null;
      }
      throw new Error(`unexpected command ${cmd}`);
    },
  };
  return keychain;
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe('secureTokenStore', () => {
  beforeEach(() => {
    __resetSecureTokenStoreForTests();
    localStorage.clear();
    delete globalThis.window.__TAURI_INTERNALS__;
  });

  describe('web build (no Tauri)', () => {
    test('uses localStorage', async () => {
      await initSecureTokenStore();
      assert.strictEqual(getTokenStoreBackend(), 'localStorage');

      storeToken('tok-web');
      assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), 'tok-web');
      assert.strictEqual(getStoredToken(), 'tok-web');

      await clearStoredToken();
      assert.strictEqual(getStoredToken(), null);
      assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), null);
    });

    test('persist:false keeps the token in memory only and removes an old copy', async () => {
      localStorage.setItem(TOKEN_STORAGE_KEY, 'old');
      await initSecureTokenStore();

      storeToken('session-only', { persist: false });
      assert.strictEqual(getStoredToken(), 'session-only');
      assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), null);
    });
  });

  describe('desktop with keychain', () => {
    test('loads the token from the keychain', async () => {
      const keychain = installFakeKeychain();
      keychain.value = 'tok-keychain';

      await initSecureTokenStore();

      assert.strictEqual(getTokenStoreBackend(), 'keychain');
      assert.strictEqual(getStoredToken(), 'tok-keychain');
    });

    test('migrates a plaintext token into the keychain and deletes it', async () => {
      const keychain = installFakeKeychain();
      localStorage.setItem(TOKEN_STORAGE_KEY, 'tok-legacy');

      await initSecureTokenStore();

      assert.strictEqual(keychain.value, 'tok-legacy');
      assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), null);
      assert.strictEqual(getStoredToken(), 'tok-legacy');
    });

    test('keychain copy wins and a stale plaintext copy is removed', async () => {
      const keychain = installFakeKeychain();
      keychain.value = 'tok-keychain';
      localStorage.setItem(TOKEN_STORAGE_KEY, 'tok-stale');

      await initSecureTokenStore();

      assert.strictEqual(getStoredToken(), 'tok-keychain');
      assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), null);
    });

    test('stores in the keychain, never in localStorage', async () => {
      const keychain = installFakeKeychain();
      await initSecureTokenStore();

      storeToken('tok-new');
      await flush();

      assert.strictEqual(keychain.value, 'tok-new');
      assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), null);
      assert.strictEqual(getStoredToken(), 'tok-new');
    });

    test('persist:false deletes a remembered token from the keychain', async () => {
      const keychain = installFakeKeychain();
      keychain.value = 'tok-remembered';
      await initSecureTokenStore();

      storeToken('tok-this-run', { persist: false });
      await flush();

      assert.strictEqual(keychain.value, null);
      assert.strictEqual(getStoredToken(), 'tok-this-run');
    });

    test('clear removes it from the keychain', async () => {
      const keychain = installFakeKeychain();
      keychain.value = 'tok';
      await initSecureTokenStore();

      await clearStoredToken();

      assert.strictEqual(keychain.value, null);
      assert.strictEqual(getStoredToken(), null);
    });

    test('init queries the keychain once', async () => {
      const keychain = installFakeKeychain();
      await Promise.all([initSecureTokenStore(), initSecureTokenStore()]);
      await initSecureTokenStore();

      assert.strictEqual(keychain.calls.filter(c => c === 'secure_token_get').length, 1);
    });
  });

  describe('desktop without a usable keychain', () => {
    test('falls back to localStorage instead of losing the session', async () => {
      installFakeKeychain({ failAll: true });
      localStorage.setItem(TOKEN_STORAGE_KEY, 'tok-legacy');

      await initSecureTokenStore();

      assert.strictEqual(getTokenStoreBackend(), 'localStorage');
      assert.strictEqual(getStoredToken(), 'tok-legacy');

      storeToken('tok-fallback');
      assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), 'tok-fallback');
    });
  });
});
