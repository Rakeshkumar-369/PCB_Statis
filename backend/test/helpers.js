'use strict';

/**
 * Shared helpers for the API tests.
 *
 * The server starts listening as soon as it is required, and reads its
 * configuration from the environment at load time. Rather than restructure it
 * for tests, each suite spawns the real `backend/server.js` on a random port
 * with a throw-away SQLite file, then talks to it over HTTP.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = path.join(__dirname, '..', '..');
const SERVER_ENTRY = path.join(ROOT, 'backend', 'server.js');

const ADMIN_USER = 'testadmin';
const ADMIN_PASSWORD = 'TestPassword!234';

/** Asks the OS for a free TCP port. */
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function tempDbPath() {
  return path.join(os.tmpdir(), `appcb-hearings-test-${crypto.randomUUID()}.db`);
}

async function waitForReady(baseUrl, child, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}`);
    }

    try {
      const res = await fetch(`${baseUrl}/api/stats`);
      if (res.ok) return;
    } catch {
      // not listening yet
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`Server did not become ready within ${timeoutMs}ms`);
}

function removeDbFiles(dbPath) {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.rmSync(dbPath + suffix, { force: true });
    } catch {
      // best effort
    }
  }
}

/**
 * Starts a server instance with an empty database.
 * Returns a small client with `get`/`post`/`put`/`del` and `close`.
 */
async function startServer() {
  const port = await freePort();
  const dbPath = tempDbPath();
  const uploadDir = path.join(os.tmpdir(), `appcb-uploads-test-${crypto.randomUUID()}`);
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      CMS_DB_PATH: dbPath,
      CMS_UPLOAD_DIR: uploadDir,
      CMS_ADMIN_USER: ADMIN_USER,
      CMS_ADMIN_PASSWORD: ADMIN_PASSWORD,
      CMS_COOKIE_SECURE: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(chunk.toString()));
  child.stdout.resume();

  try {
    await waitForReady(baseUrl, child);
  } catch (error) {
    child.kill();
    removeDbFiles(dbPath);
    fs.rmSync(uploadDir, { recursive: true, force: true });
    throw new Error(`${error.message}\nserver stderr:\n${stderr.join('')}`);
  }

  async function request(method, pathname, { body, cookie, headers = {} } = {}) {
    const res = await fetch(baseUrl + pathname, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookie ? { cookie } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      redirect: 'manual',
    });

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }

    const setCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean);

    return { status: res.status, headers: res.headers, json, text, setCookies };
  }

  return {
    baseUrl,
    adminUser: ADMIN_USER,
    adminPassword: ADMIN_PASSWORD,
    get: (pathname, options) => request('GET', pathname, options),
    post: (pathname, body, options = {}) => request('POST', pathname, { ...options, body }),
    put: (pathname, body, options = {}) => request('PUT', pathname, { ...options, body }),
    del: (pathname, options) => request('DELETE', pathname, options),

    /** POSTs raw bytes to the upload endpoint (the CMS sends the File as-is). */
    async upload(name, bytes, { cookie, contentType = 'application/octet-stream' } = {}) {
      const res = await fetch(
        `${baseUrl}/api/admin/uploads?name=${encodeURIComponent(name)}`,
        {
          method: 'POST',
          headers: { 'content-type': contentType, ...(cookie ? { cookie } : {}) },
          body: bytes,
        }
      );

      const text = await res.text();
      let json = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        json = null;
      }

      return { status: res.status, headers: res.headers, json, text };
    },

    /** Signs in and returns the `cms_session=...` cookie pair. */
    async login() {
      const res = await request('POST', '/api/auth/login', {
        body: { username: ADMIN_USER, password: ADMIN_PASSWORD },
      });
      if (res.status !== 200) {
        throw new Error(`Login failed with status ${res.status}: ${res.text}`);
      }
      const cookie = res.setCookies.map((value) => value.split(';')[0]).join('; ');
      if (!cookie) throw new Error('Login succeeded without a session cookie');
      return cookie;
    },

    uploadDir,

    close() {
      child.kill();
      removeDbFiles(dbPath);
      fs.rmSync(uploadDir, { recursive: true, force: true });
    },
  };
}

module.exports = { startServer, ADMIN_USER, ADMIN_PASSWORD };
