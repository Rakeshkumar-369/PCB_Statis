'use strict';

/**
 * CMS authentication: scrypt password hashes, database-backed sessions stored
 * in an HttpOnly cookie, plus a small in-memory throttle for failed logins.
 */

const crypto = require('node:crypto');
const { db } = require('./db');

const SESSION_COOKIE = 'cms_session';
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 200;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours
const MAX_ATTEMPTS = 6;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

/** ip -> { count, firstAttempt } */
const failedAttempts = new Map();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [scheme, salt, hash] = String(stored || '').split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;

  const expected = Buffer.from(hash, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function ensureAdminUser() {
  const username = process.env.CMS_ADMIN_USER || 'admin';
  const password = process.env.CMS_ADMIN_PASSWORD || 'Admin@12345';

  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) return { username, created: false };

  db.prepare(
    'INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)'
  ).run(username, hashPassword(password), new Date().toISOString());

  return { username, created: true };
}

/**
 * Replaces a user's password after checking the current one.
 * Returns `{ ok: true }` or `{ ok: false, reason }` so the route can answer
 * with the right status without throwing around error objects.
 */
function changePassword(username, currentPassword, newPassword) {
  const user = db
    .prepare('SELECT username, password_hash FROM users WHERE username = ?')
    .get(String(username || ''));

  if (!user) return { ok: false, reason: 'not-found' };
  if (!verifyPassword(String(currentPassword || ''), user.password_hash)) {
    return { ok: false, reason: 'wrong-password' };
  }

  const next = String(newPassword || '');
  if (next.length < MIN_PASSWORD_LENGTH) return { ok: false, reason: 'too-short' };
  if (next.length > MAX_PASSWORD_LENGTH) return { ok: false, reason: 'too-long' };

  // Hashing re-verifies, so an unchanged password is caught even with a new salt.
  if (verifyPassword(next, user.password_hash)) return { ok: false, reason: 'unchanged' };

  db.prepare('UPDATE users SET password_hash = ? WHERE username = ?').run(
    hashPassword(next),
    user.username
  );

  return { ok: true };
}

/** Signs a user out everywhere (used after a password change). */
function destroyUserSessions(username) {
  db.prepare('DELETE FROM sessions WHERE username = ?').run(String(username || ''));
}

function authenticate(username, password) {
  const user = db
    .prepare('SELECT username, password_hash FROM users WHERE username = ?')
    .get(String(username || '').trim());

  if (!user) return null;
  if (!verifyPassword(String(password || ''), user.password_hash)) return null;
  return user.username;
}

function createSession(username) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date().toISOString());
  db.prepare('INSERT INTO sessions (token, username, expires_at) VALUES (?, ?, ?)').run(
    token,
    username,
    expiresAt
  );

  return { token, expiresAt, maxAgeSeconds: Math.floor(SESSION_TTL_MS / 1000) };
}

function getSession(token) {
  if (!token) return null;
  const row = db
    .prepare('SELECT username, expires_at FROM sessions WHERE token = ?')
    .get(token);

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return { username: row.username, expiresAt: row.expires_at };
}

function destroySession(token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;

  for (const part of String(header).split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function sessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  return getSession(cookies[SESSION_COOKIE]);
}

function sessionCookie(token, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (process.env.CMS_COOKIE_SECURE === '1') parts.push('Secure');
  return parts.join('; ');
}

function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

function throttleKey(req) {
  return req.socket.remoteAddress || 'unknown';
}

function isThrottled(req) {
  const entry = failedAttempts.get(throttleKey(req));
  if (!entry) return false;
  if (Date.now() - entry.firstAttempt > ATTEMPT_WINDOW_MS) {
    failedAttempts.delete(throttleKey(req));
    return false;
  }
  return entry.count >= MAX_ATTEMPTS;
}

function recordFailure(req) {
  const key = throttleKey(req);
  const entry = failedAttempts.get(key);

  if (!entry || Date.now() - entry.firstAttempt > ATTEMPT_WINDOW_MS) {
    failedAttempts.set(key, { count: 1, firstAttempt: Date.now() });
    return;
  }
  entry.count += 1;
}

function clearFailures(req) {
  failedAttempts.delete(throttleKey(req));
}

module.exports = {
  SESSION_COOKIE,
  MIN_PASSWORD_LENGTH,
  hashPassword,
  verifyPassword,
  ensureAdminUser,
  authenticate,
  changePassword,
  destroyUserSessions,
  createSession,
  getSession,
  destroySession,
  parseCookies,
  sessionFromRequest,
  sessionCookie,
  clearSessionCookie,
  isThrottled,
  recordFailure,
  clearFailures,
};
