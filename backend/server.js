'use strict';

/**
 * Public Hearings backend.
 *
 * Serves three things from one origin (so the site's
 * `Content-Security-Policy: connect-src 'self'` keeps working):
 *
 *   /                      the existing static site (index.html, PCBLive/...)
 *   /api/...               JSON API for public hearings
 *   /PCBLive/cms/          the CMS, kept inside the site's own PCBLive folder
 *
 * Zero dependencies: node:http + node:sqlite only.
 */

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const db = require('./db');
const auth = require('./auth');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const ROOT = path.join(__dirname, '..');
const CMS_DIR = path.join(ROOT, 'PCBLive', 'cms');
const CMS_URL = '/PCBLive/cms/';
const MAX_BODY_BYTES = 512 * 1024;

// Documents uploaded through the CMS live outside the static site so they are
// never committed; they are served from /uploads/... below.
const UPLOAD_DIR = process.env.CMS_UPLOAD_DIR || path.join(__dirname, 'data', 'uploads');
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const ALLOWED_UPLOAD_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.zip',
  '.txt',
  '.jpg',
  '.jpeg',
  '.png',
]);

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.pdf': 'application/pdf',
  '.axd': 'application/javascript; charset=utf-8',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain; charset=utf-8',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.zip': 'application/zip',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    'frame-src \'self\' https://www.youtube.com https://www.youtube-nocookie.com',
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; '),
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res, status, message, details) {
  sendJson(res, status, { error: message, ...(details ? { details } : {}) });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { status: 400 }));
      }
    });

    req.on('error', reject);
  });
}

/** Reads a raw (non-JSON) request body, e.g. an uploaded file. */
function readBinaryBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(
          Object.assign(
            new Error(`File is too large (max ${Math.round(maxBytes / (1024 * 1024))} MB)`),
            { status: 413 }
          )
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * Builds a safe, unique filename on disk while keeping the original stem so the
 * downloaded file still means something to the person who opens it.
 */
function storedUploadName(originalName, ext) {
  const stem = path
    .basename(String(originalName || 'document'))
    .slice(0, 120)
    .replace(/\.[^.]*$/, '')
    .normalize('NFKD')
    .replace(/[^\w .-]+/g, '')
    .replace(/\s+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 70);

  const unique = `${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
  return `${stem || 'document'}-${unique}${ext}`;
}

/** A stored file may only be addressed by its bare name inside UPLOAD_DIR. */
function isSafeUploadName(name) {
  return Boolean(name) && path.basename(name) === name && !name.startsWith('.');
}

function uploadUrl(name) {
  return '/uploads/' + encodeURIComponent(name);
}

/**
 * Lists the stored uploads together with the hearings that still link to them,
 * for the CMS settings page.
 */
async function listUploads() {
  let entries;
  try {
    entries = await fs.promises.readdir(UPLOAD_DIR, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { items: [], totalSize: 0 };
    throw error;
  }

  const usage = db.documentUsage();
  const items = [];

  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue;

    const stat = await fs.promises.stat(path.join(UPLOAD_DIR, entry.name));
    const url = uploadUrl(entry.name);

    items.push({
      name: entry.name,
      url,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      usedBy: usage.get(url) || [],
    });
  }

  items.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return { items, totalSize: items.reduce((sum, item) => sum + item.size, 0) };
}

/** Rejects document URLs that could execute script or leave the site. */
function isAllowedDocumentUrl(url) {
  if (typeof url !== 'string') return false;
  const value = url.trim();
  if (!value) return false;
  if (/^https?:\/\//i.test(value)) return true;
  if (value.startsWith('//')) return false;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return false; // javascript:, data:, ...
  return true; // site-relative path
}

function normalizeDocuments(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    throw Object.assign(new Error('documents must be an array'), { status: 400 });
  }

  return input
    .filter((doc) => doc && typeof doc.url === 'string' && doc.url.trim() !== '')
    .map((doc) => ({
      label: typeof doc.label === 'string' ? doc.label.trim() : '',
      url: doc.url.trim(),
    }))
    .map((doc) => {
      if (!isAllowedDocumentUrl(doc.url)) {
        throw Object.assign(
          new Error(`Unsupported document URL: ${doc.url}. Use a site path or an http(s) link.`),
          { status: 400 }
        );
      }
      return doc;
    });
}

function validateHearing(input) {
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) {
    throw Object.assign(new Error('title is required'), { status: 400 });
  }
  if (title.length > 2000) {
    throw Object.assign(new Error('title is too long (max 2000 characters)'), { status: 400 });
  }

  const status = input.status === 'draft' ? 'draft' : 'published';
  const dateInput = input.hearingDate || input.hearingDateText || '';
  if (dateInput && !db.toIsoDate(dateInput)) {
    throw Object.assign(
      new Error('hearingDate must be a date in the form yyyy-mm-dd or dd.mm.yyyy'),
      { status: 400 }
    );
  }

  return {
    title,
    hearingDate: dateInput ? db.toIsoDate(dateInput) : null,
    hearingDateText: dateInput,
    timeVenue: typeof input.timeVenue === 'string' ? input.timeVenue : '',
    lineOfActivity: typeof input.lineOfActivity === 'string' ? input.lineOfActivity : '',
    regionalOffice: typeof input.regionalOffice === 'string' ? input.regionalOffice : '',
    documents: normalizeDocuments(input.documents),
    status,
  };
}

function requireUser(req, res) {
  const session = auth.sessionFromRequest(req);
  if (!session) {
    sendError(res, 401, 'Authentication required');
    return null;
  }
  return session;
}

/* ------------------------------------------------------------------ */
/* static file serving                                                 */
/* ------------------------------------------------------------------ */

function resolveStaticPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  if (decoded.includes('\0')) return null;

  // The backend's own source and database are never served.
  if (/^\/backend(\/|$)/i.test(decoded)) return null;

  let target = decoded === '/' ? '/index.html' : decoded;
  if (target.endsWith('/')) target += 'index.html';

  const absolute = path.join(ROOT, path.normalize(target).replace(/^([/\\])+/, ''));
  if (!absolute.startsWith(ROOT + path.sep)) return null;

  return absolute;
}

function resolveCmsPath(pathname) {
  let relative;

  try {
    relative = decodeURIComponent(pathname.slice(CMS_URL.length - 1));
  } catch {
    return null;
  }

  if (relative === '' || relative === '/') return path.join(CMS_DIR, 'index.html');

  const absolute = path.join(CMS_DIR, path.normalize(relative).replace(/^([/\\])+/, ''));
  return absolute.startsWith(CMS_DIR + path.sep) ? absolute : null;
}

function serveStatic(req, res, pathname) {
  // Trailing slash matters: without it the CMS page resolves app.js/styles.css
  // against "/PCBLive/" instead of "/PCBLive/cms/".
  if (pathname === '/cms' || pathname.startsWith('/cms/')) {
    const rest = pathname.slice('/cms/'.length);
    res.writeHead(301, { ...SECURITY_HEADERS, Location: CMS_URL + rest });
    return res.end();
  }

  if (pathname === '/PCBLive/cms') {
    res.writeHead(301, { ...SECURITY_HEADERS, Location: CMS_URL });
    return res.end();
  }

  const isCms = pathname.startsWith(CMS_URL);
  const filePath = isCms ? resolveCmsPath(pathname) : resolveStaticPath(pathname);

  if (!filePath) return sendError(res, 404, 'Not found');

  fs.stat(filePath, (statError, stat) => {
    if (statError || !stat.isFile()) return sendError(res, 404, 'Not found');

    const ext = path.extname(filePath).toLowerCase();
    const isCmsShell = isCms;

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': isCmsShell ? 'no-store' : 'public, max-age=300',
    });

    if (req.method === 'HEAD') return res.end();

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/* uploaded documents                                                  */
/* ------------------------------------------------------------------ */

function serveUpload(req, res, pathname) {
  let name;
  try {
    name = decodeURIComponent(pathname.slice('/uploads/'.length));
  } catch {
    return sendError(res, 404, 'Not found');
  }

  if (!name || path.basename(name) !== name || name.startsWith('.')) {
    return sendError(res, 404, 'Not found');
  }

  const filePath = path.join(UPLOAD_DIR, name);

  fs.stat(filePath, (statError, stat) => {
    if (statError || !stat.isFile()) return sendError(res, 404, 'Not found');

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Content-Disposition': `inline; filename="${name.replace(/"/g, '')}"`,
      'Cache-Control': 'public, max-age=3600',
    });

    if (req.method === 'HEAD') return res.end();

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => res.destroy());
    stream.pipe(res);
  });
}

/* ------------------------------------------------------------------ */
/* API routes                                                          */
/* ------------------------------------------------------------------ */

async function handleApi(req, res, url) {
  const { pathname } = url;
  const params = url.searchParams;
  const method = req.method;

  /* ---- auth ---- */

  if (pathname === '/api/auth/login' && method === 'POST') {
    if (auth.isThrottled(req)) {
      return sendError(res, 429, 'Too many failed attempts. Try again in a few minutes.');
    }

    const body = await readJsonBody(req);
    const username = auth.authenticate(body.username, body.password);

    if (!username) {
      auth.recordFailure(req);
      return sendError(res, 401, 'Invalid username or password');
    }

    auth.clearFailures(req);
    const session = auth.createSession(username);
    res.setHeader('Set-Cookie', auth.sessionCookie(session.token, session.maxAgeSeconds));
    return sendJson(res, 200, { username, expiresAt: session.expiresAt });
  }

  if (pathname === '/api/auth/change-password' && method === 'POST') {
    const session = requireUser(req, res);
    if (!session) return;

    const body = await readJsonBody(req);
    const result = auth.changePassword(session.username, body.currentPassword, body.newPassword);

    if (!result.ok) {
      const messages = {
        'wrong-password': 'Current password is incorrect',
        'too-short': `New password must be at least ${auth.MIN_PASSWORD_LENGTH} characters`,
        'too-long': 'New password is too long',
        unchanged: 'New password must be different from the current password',
        'not-found': 'Account not found',
      };
      return sendError(
        res,
        result.reason === 'not-found' ? 404 : 400,
        messages[result.reason] || 'Could not change the password'
      );
    }

    // Every existing session is dropped; this browser immediately gets a new one
    // so the person who changed the password stays signed in.
    auth.destroyUserSessions(session.username);
    const fresh = auth.createSession(session.username);
    res.setHeader('Set-Cookie', auth.sessionCookie(fresh.token, fresh.maxAgeSeconds));

    return sendJson(res, 200, { ok: true, username: session.username, expiresAt: fresh.expiresAt });
  }

  if (pathname === '/api/auth/logout' && method === 'POST') {
    const cookies = auth.parseCookies(req.headers.cookie);
    auth.destroySession(cookies[auth.SESSION_COOKIE]);
    res.setHeader('Set-Cookie', auth.clearSessionCookie());
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/auth/me' && method === 'GET') {
    const session = auth.sessionFromRequest(req);
    if (!session) return sendError(res, 401, 'Authentication required');
    return sendJson(res, 200, session);
  }

  /* ---- public reads ---- */

  if (pathname === '/api/hearings' && method === 'GET') {
    const result = db.listHearings({
      q: params.get('q') || '',
      office: params.get('office') || '',
      from: params.get('from') || '',
      to: params.get('to') || '',
      limit: params.get('limit') || 50,
      offset: params.get('offset') || 0,
      publishedOnly: true,
    });
    return sendJson(res, 200, { ...result, lastUpdated: db.stats().lastUpdated });
  }

  const publicSingle = pathname.match(/^\/api\/hearings\/(\d+)$/);
  if (publicSingle && method === 'GET') {
    const hearing = db.getHearing(publicSingle[1]);
    if (!hearing || hearing.status !== 'published') return sendError(res, 404, 'Not found');
    return sendJson(res, 200, hearing);
  }

  if (pathname === '/api/offices' && method === 'GET') {
    return sendJson(res, 200, { items: db.listOffices() });
  }

  if (pathname === '/api/stats' && method === 'GET') {
    return sendJson(res, 200, db.stats());
  }

  /* ---- CMS (authenticated) ---- */

  if (pathname === '/api/admin/uploads' && method === 'POST') {
    if (!requireUser(req, res)) return;

    const originalName = String(params.get('name') || req.headers['x-filename'] || '').trim();
    const ext = path.extname(originalName).toLowerCase();

    if (!ALLOWED_UPLOAD_EXTENSIONS.has(ext)) {
      return sendError(
        res,
        400,
        'Unsupported file type. Allowed: PDF, Word, Excel, PowerPoint, ZIP, TXT, JPG, PNG.'
      );
    }

    const body = await readBinaryBody(req, MAX_UPLOAD_BYTES);
    if (body.length === 0) return sendError(res, 400, 'The uploaded file is empty');

    const storedName = storedUploadName(originalName, ext);
    await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
    await fs.promises.writeFile(path.join(UPLOAD_DIR, storedName), body);

    return sendJson(res, 201, {
      url: '/uploads/' + encodeURIComponent(storedName),
      name: path.basename(originalName),
      size: body.length,
    });
  }

  if (pathname === '/api/admin/uploads' && method === 'GET') {
    if (!requireUser(req, res)) return;
    return sendJson(res, 200, await listUploads());
  }

  const uploadSingle = pathname.match(/^\/api\/admin\/uploads\/(.+)$/);
  if (uploadSingle) {
    if (!requireUser(req, res)) return;
    if (method !== 'DELETE') return sendError(res, 405, 'Method not allowed');

    let name;
    try {
      name = decodeURIComponent(uploadSingle[1]);
    } catch {
      return sendError(res, 400, 'Invalid file name');
    }

    if (!isSafeUploadName(name)) return sendError(res, 400, 'Invalid file name');

    const url = uploadUrl(name);
    const usedBy = db.documentUsage().get(url) || [];

    // A file that is still published somewhere is only removed on an explicit
    // second confirmation, so a stray click cannot break a live hearing page.
    if (usedBy.length > 0 && params.get('force') !== '1') {
      return sendError(
        res,
        409,
        `This file is still attached to ${usedBy.length} hearing${usedBy.length === 1 ? '' : 's'}. ` +
          'Remove it from them first, or confirm to delete it anyway.'
      );
    }

    try {
      await fs.promises.unlink(path.join(UPLOAD_DIR, name));
    } catch (error) {
      if (error.code === 'ENOENT') return sendError(res, 404, 'File not found');
      throw error;
    }

    return sendJson(res, 200, { ok: true, name, detachedFrom: usedBy.length });
  }

  if (pathname === '/api/admin/hearings') {
    if (!requireUser(req, res)) return;

    if (method === 'GET') {
      const result = db.listHearings({
        q: params.get('q') || '',
        office: params.get('office') || '',
        status: params.get('status') || '',
        from: params.get('from') || '',
        to: params.get('to') || '',
        limit: params.get('limit') || 25,
        offset: params.get('offset') || 0,
      });
      return sendJson(res, 200, { ...result, stats: db.stats() });
    }

    if (method === 'POST') {
      const body = await readJsonBody(req);
      const hearing = db.createHearing(validateHearing(body));
      return sendJson(res, 201, hearing);
    }

    return sendError(res, 405, 'Method not allowed');
  }

  const adminSingle = pathname.match(/^\/api\/admin\/hearings\/(\d+)$/);
  if (adminSingle) {
    if (!requireUser(req, res)) return;

    if (method === 'GET') {
      const hearing = db.getHearing(adminSingle[1]);
      return hearing ? sendJson(res, 200, hearing) : sendError(res, 404, 'Not found');
    }

    if (method === 'PUT' || method === 'PATCH') {
      const body = await readJsonBody(req);
      const updated = db.updateHearing(adminSingle[1], validateHearing(body));
      return updated ? sendJson(res, 200, updated) : sendError(res, 404, 'Not found');
    }

    if (method === 'DELETE') {
      return db.deleteHearing(adminSingle[1])
        ? sendJson(res, 200, { ok: true })
        : sendError(res, 404, 'Not found');
    }

    return sendError(res, 405, 'Method not allowed');
  }

  return sendError(res, 404, 'Unknown API endpoint');
}

/* ------------------------------------------------------------------ */
/* server                                                              */
/* ------------------------------------------------------------------ */

function requestListener(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname.startsWith('/api/')) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...SECURITY_HEADERS, Allow: 'GET, POST, PUT, DELETE' });
      return res.end();
    }
    handleApi(req, res, url).catch((error) => {
      if (res.headersSent) return res.destroy();
      const status = error.status || 500;
      if (status === 500) console.error('[api]', error);
      sendError(res, status, status === 500 ? 'Internal server error' : error.message);
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendError(res, 405, 'Method not allowed');
  }

  if (url.pathname === '/uploads/' || url.pathname.startsWith('/uploads/')) {
    return serveUpload(req, res, url.pathname);
  }

  serveStatic(req, res, url.pathname);
}

const admin = auth.ensureAdminUser();

/**
 * "localhost" resolves to the IPv6 loopback (::1) before 127.0.0.1 on Windows,
 * so with the IPv4 address alone http://localhost:3000 is refused. When HOST is
 * not set we therefore listen on both loopback addresses; an explicit HOST
 * (including a deployment's 0.0.0.0) still gets exactly one listener.
 */
const BIND_HOSTS = process.env.HOST ? [HOST] : ['127.0.0.1', '::1'];
const PUBLIC_HOST = HOST === '0.0.0.0' || !process.env.HOST ? 'localhost' : HOST;

const servers = [];
const boundHosts = [];
let pending = BIND_HOSTS.length;

function announceReady() {
  if (pending > 0) return;

  if (boundHosts.length === 0) {
    console.error(`Could not listen on port ${PORT}.`);
    process.exit(1);
  }

  const base = `http://${PUBLIC_HOST}:${PORT}`;
  const { total, published, draft } = db.stats();

  console.log(`APPCB public hearings backend running at ${base}`);
  console.log(`  Bound to    ${boundHosts.join(' + ')}:${PORT}`);
  console.log(`  Site        ${base}/index.html`);
  console.log(`  Hearings    ${base}/PCBLive/ForPublic/PublicHearings.html`);
  console.log(`  CMS         ${base}${CMS_URL.slice(0, -1)}`);
  console.log(`  API         ${base}/api/hearings`);
  console.log(`  Database    ${db.DB_FILE}`);
  console.log(`  Records     ${total} total (${published} published, ${draft} draft)`);
  console.log(`  Admin user  ${admin.username}${admin.created ? ' (created just now)' : ''}`);
  if (total === 0) {
    console.log('\nNo hearings in the database yet - run: npm run seed');
  }
}

function listenOn(host) {
  const listener = http.createServer(requestListener);

  // Startup only: once listening, errors behave exactly as they did before.
  function onStartupError(error) {
    listener.removeListener('error', onStartupError);

    if (error.code === 'EADDRINUSE') {
      console.error(`\nPort ${PORT} is already in use on ${host}.`);
      console.error('Stop the process holding it, or use another port:');
      console.error(`  bash        PORT=3001 npm start`);
      console.error(`  PowerShell  $env:PORT=3001; npm start`);
      process.exit(1);
    }

    // No IPv6 on this machine: keep the IPv4 loopback and carry on.
    if (error.code === 'EADDRNOTAVAIL' || error.code === 'EAFNOSUPPORT') {
      console.warn(`[server] IPv6 loopback unavailable, skipping ${host}`);
      pending -= 1;
      announceReady();
      return;
    }

    console.error(`[server] cannot listen on ${host}:${PORT} - ${error.message}`);
    process.exit(1);
  }

  listener.on('error', onStartupError);

  listener.listen(PORT, host, () => {
    listener.removeListener('error', onStartupError);
    boundHosts.push(host === '::1' ? '[::1]' : host);
    pending -= 1;
    announceReady();
  });

  servers.push(listener);
}

for (const host of BIND_HOSTS) listenOn(host);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    let open = servers.filter((listener) => listener.listening).length;
    if (open === 0) process.exit(0);

    for (const listener of servers) {
      if (!listener.listening) continue;
      listener.close(() => {
        open -= 1;
        if (open === 0) process.exit(0);
      });
    }
  });
}
