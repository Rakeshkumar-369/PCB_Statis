'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startServer } = require('./helpers');

describe('auth API', () => {
  let api;

  before(async () => {
    api = await startServer();
  });

  after(() => api.close());

  it('rejects an unauthenticated /api/auth/me', async () => {
    const res = await api.get('/api/auth/me');
    assert.equal(res.status, 401);
    assert.match(res.json.error, /authentication required/i);
  });

  it('rejects an unauthenticated CMS request', async () => {
    const res = await api.get('/api/admin/hearings');
    assert.equal(res.status, 401);
  });

  it('rejects a wrong password', async () => {
    const res = await api.post('/api/auth/login', {
      username: api.adminUser,
      password: 'definitely-not-the-password',
    });
    assert.equal(res.status, 401);
    assert.equal(res.json.error, 'Invalid username or password');
    assert.equal(res.setCookies.length, 0);
  });

  it('rejects an unknown username', async () => {
    const res = await api.post('/api/auth/login', {
      username: 'nobody',
      password: api.adminPassword,
    });
    assert.equal(res.status, 401);
  });

  it('rejects a malformed JSON body', async () => {
    const res = await api.post('/api/auth/login', '{not json');
    assert.equal(res.status, 400);
    assert.match(res.json.error, /invalid json/i);
  });

  it('signs in with the configured admin user and sets a hardened cookie', async () => {
    const res = await api.post('/api/auth/login', {
      username: api.adminUser,
      password: api.adminPassword,
    });

    assert.equal(res.status, 200);
    assert.equal(res.json.username, api.adminUser);
    assert.ok(Date.parse(res.json.expiresAt) > Date.now());

    const cookie = res.setCookies.find((value) => value.startsWith('cms_session='));
    assert.ok(cookie, 'expected a cms_session cookie');
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    assert.match(cookie, /Path=\//);
    assert.match(cookie, /Max-Age=28800/);
    assert.doesNotMatch(cookie, /Secure/);
  });

  it('returns the session from /api/auth/me when the cookie is valid', async () => {
    const cookie = await api.login();
    const res = await api.get('/api/auth/me', { cookie });

    assert.equal(res.status, 200);
    assert.equal(res.json.username, api.adminUser);
    assert.ok(res.json.expiresAt);
  });

  it('ignores an unknown session token', async () => {
    const res = await api.get('/api/auth/me', { cookie: 'cms_session=0'.repeat(64) });
    assert.equal(res.status, 401);
  });

  it('logout destroys the session', async () => {
    const cookie = await api.login();

    const logout = await api.post('/api/auth/logout', undefined, { cookie });
    assert.equal(logout.status, 200);
    assert.equal(logout.json.ok, true);
    assert.ok(logout.setCookies.some((value) => /Max-Age=0/.test(value)));

    // The same token no longer resolves to a session.
    const me = await api.get('/api/auth/me', { cookie });
    assert.equal(me.status, 401);
  });

  it('lets a signed-in user read the CMS listing', async () => {
    const cookie = await api.login();
    const res = await api.get('/api/admin/hearings', { cookie });

    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.json.items));
    assert.equal(typeof res.json.total, 'number');
    assert.equal(typeof res.json.stats.total, 'number');
  });
});
