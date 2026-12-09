'use strict';

/**
 * The failed-login throttle is per remote address and per process, so it gets
 * its own server instance: every request here comes from 127.0.0.1 and a
 * tripped throttle would fail the other suites.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startServer } = require('./helpers');

describe('login throttle', () => {
  let api;

  before(async () => {
    api = await startServer();
  });

  after(() => api.close());

  it('locks out an address after six failed attempts', async () => {
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const res = await api.post('/api/auth/login', {
        username: api.adminUser,
        password: `wrong-${attempt}`,
      });
      assert.equal(res.status, 401, `attempt ${attempt} should be rejected`);
    }

    const blocked = await api.post('/api/auth/login', {
      username: api.adminUser,
      password: api.adminPassword,
    });
    assert.equal(blocked.status, 429);
    assert.match(blocked.json.error, /too many failed attempts/i);

    // The throttle is in-memory only, so it resets with the process; do not
    // assert on a successful login below — it must stay blocked for the TTL.
    const stillBlocked = await api.post('/api/auth/login', {
      username: api.adminUser,
      password: api.adminPassword,
    });
    assert.equal(stillBlocked.status, 429);
  });
});
