import { test, describe, beforeEach, afterEach } from 'node:test';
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
globalThis.document = { cookie: '' };
globalThis.window = { location: { search: '', href: 'tauri://localhost' } };
globalThis.navigator = globalThis.navigator || { userAgent: 'node' };

console.log = () => {};
console.warn = () => {};
console.error = () => {};

const { XmlRpcService } = await import('../../src/services/api/xmlrpc.js');
const { default: authService } = await import('../../src/services/authService.js');
const { getStoredToken, __resetSecureTokenStoreForTests, TOKEN_STORAGE_KEY } = await import(
  '../../src/utils/secureTokenStore.js'
);
const { getSessionLifetimeDays, SESSION_LIFETIME_KEY } = await import(
  '../../src/utils/authStorage.js'
);

const originalCall = XmlRpcService.xmlrpcCall;
const originalGetUserInfo = XmlRpcService.getUserInfo;

const USER = { IDUser: '1', UserNickName: 'tester', UserRank: 'trusted' };

describe('XML-RPC struct parameters', () => {
  test('a plain object becomes a <struct> with int members', () => {
    assert.strictEqual(
      XmlRpcService.serializeXmlRpcValue({ remember: 1 }),
      '<value><struct><member><name>remember</name><value><int>1</int></value></member></struct></value>'
    );
  });

  test('strings are escaped and integers stay ints', () => {
    assert.strictEqual(
      XmlRpcService.serializeXmlRpcValue('a<b'),
      '<value><string>a&lt;b</string></value>'
    );
    assert.strictEqual(XmlRpcService.serializeXmlRpcValue(7), '<value><int>7</int></value>');
  });
});

describe('LogIn with "Keep me logged in"', () => {
  let calls;

  beforeEach(async () => {
    localStorage.clear();
    __resetSecureTokenStoreForTests();
    await authService.clearAuthData();
    calls = [];
    XmlRpcService.getUserInfo = async () => USER;
  });

  afterEach(() => {
    XmlRpcService.xmlrpcCall = originalCall;
    XmlRpcService.getUserInfo = originalGetUserInfo;
  });

  const answerLogin = extra => {
    XmlRpcService.xmlrpcCall = async (method, params) => {
      calls.push({ method, params });
      return { status: '200 OK', token: 'tok-123', data: USER, ...extra };
    };
  };

  test('sends {remember: 1} as the 5th param and keeps the token across restarts', async () => {
    answerLogin({ session_lifetime: '2592000', session_expires: '2026-12-31T07:12:59Z' });

    const result = await authService.login('tester', 'md5', 'en', { remember: true });

    assert.strictEqual(result.success, true);
    assert.strictEqual(calls[0].method, 'LogIn');
    assert.strictEqual(calls[0].params.length, 5);
    assert.deepStrictEqual(calls[0].params[4], { remember: 1 });
    assert.strictEqual(result.sessionLifetime, 2592000);
    assert.strictEqual(localStorage.getItem(SESSION_LIFETIME_KEY), '2592000');
    assert.strictEqual(getSessionLifetimeDays(), 30);
    // Web/test backend persists to localStorage; desktop uses the keychain.
    assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), 'tok-123');
  });

  test('without the checkbox: 4 params, token kept for this run only', async () => {
    answerLogin({});

    const result = await authService.login('tester', 'md5', 'en', { remember: false });

    assert.strictEqual(result.success, true);
    assert.strictEqual(calls[0].params.length, 4);
    assert.strictEqual(result.sessionLifetime, null);
    assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), null);
    assert.strictEqual(getStoredToken(), 'tok-123');
  });

  test('anonymous login never asks to be remembered', async () => {
    answerLogin({});

    await authService.login('', '', 'en', { remember: true });

    assert.strictEqual(calls[0].params.length, 4);
  });

  test('wrong password: no token stored', async () => {
    XmlRpcService.xmlrpcCall = async () => ({ status: '401 Unauthorized' });

    const result = await authService.login('tester', 'bad', 'en', { remember: true });

    assert.strictEqual(result.success, false);
    assert.strictEqual(getStoredToken(), null);
  });
});

describe('restoring a stored session', () => {
  beforeEach(async () => {
    localStorage.clear();
    __resetSecureTokenStoreForTests();
    await authService.clearAuthData();
  });

  test('no local 30-day cutoff - the server decides', async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, 'tok-old');
    localStorage.setItem('opensubtitles_user_data', JSON.stringify(USER));
    localStorage.setItem('opensubtitles_login_time', String(Date.now() - 45 * 24 * 60 * 60 * 1000));

    assert.strictEqual(await authService.restoreAuthFromStorage(), true);
    assert.strictEqual(authService.getToken(), 'tok-old');
  });

  test('clearAuthData removes the stored token', async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, 'tok-old');
    localStorage.setItem('opensubtitles_user_data', JSON.stringify(USER));
    await authService.restoreAuthFromStorage();

    await authService.clearAuthData();

    assert.strictEqual(getStoredToken(), null);
    assert.strictEqual(localStorage.getItem(TOKEN_STORAGE_KEY), null);
  });
});
