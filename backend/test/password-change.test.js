'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startServer } = require('./helpers');

const NEW_PASSWORD = 'BrandNewPassword!2027';

describe('change password', () => {
  let api;

  before(async () => {
    api = await startServer();
  });

  after(() => api.close());

  it('requires a signed-in session', async () => {
    const res = await api.post('/api/auth/change-password', {
      currentPassword: api.adminPassword,
      newPassword: NEW_PASSWORD,
    });
    assert.equal(res.status, 401);
  });

  it('rejects a wrong current password', async () => {
    const cookie = await api.login();
    const res = await api.post(
      '/api/auth/change-password',
      { currentPassword: 'not-my-password', newPassword: NEW_PASSWORD },
      { cookie }
    );

    assert.equal(res.status, 400);
    assert.match(res.json.error, /current password is incorrect/i);
  });

  it('rejects a new password that is too short', async () => {
    const cookie = await api.login();
    const res = await api.post(
      '/api/auth/change-password',
      { currentPassword: api.adminPassword, newPassword: 'short' },
      { cookie }
    );

    assert.equal(res.status, 400);
    assert.match(res.json.error, /at least 8 characters/i);
  });

  it('rejects reusing the current password', async () => {
    const cookie = await api.login();
    const res = await api.post(
      '/api/auth/change-password',
      { currentPassword: api.adminPassword, newPassword: api.adminPassword },
      { cookie }
    );

    assert.equal(res.status, 400);
    assert.match(res.json.error, /different from the current password/i);
  });

  it('changes the password, rotates the session and keeps this browser signed in', async () => {
    const currentCookie = await api.login();
    const otherCookie = await api.login();

    const res = await api.post(
      '/api/auth/change-password',
      { currentPassword: api.adminPassword, newPassword: NEW_PASSWORD },
      { cookie: currentCookie }
    );

    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.username, api.adminUser);

    const freshCookie = res.setCookies.map((value) => value.split(';')[0]).join('; ');
    assert.ok(freshCookie.startsWith('cms_session='), 'a new session cookie is issued');

    // The new cookie works.
    const me = await api.get('/api/auth/me', { cookie: freshCookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.username, api.adminUser);

    // Sessions held elsewhere are gone.
    const other = await api.get('/api/auth/me', { cookie: otherCookie });
    assert.equal(other.status, 401);

    // The old password no longer signs in; the new one does.
    const oldLogin = await api.post('/api/auth/login', {
      username: api.adminUser,
      password: api.adminPassword,
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await api.post('/api/auth/login', {
      username: api.adminUser,
      password: NEW_PASSWORD,
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.json.username, api.adminUser);
  });
});
