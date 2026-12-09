'use strict';

/**
 * SQLite access layer for the Public Hearings CMS.
 *
 * Uses the SQLite driver built into Node (node:sqlite), so the project keeps
 * its "no build system, no dependencies" shape: nothing to `npm install`.
 */

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = process.env.CMS_DB_PATH
  ? path.resolve(process.env.CMS_DB_PATH)
  : path.join(DATA_DIR, 'hearings.db');

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new DatabaseSync(DB_FILE);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS hearings (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    title            TEXT NOT NULL,
    hearing_date     TEXT,
    hearing_date_raw TEXT,
    time_venue       TEXT NOT NULL DEFAULT '',
    line_of_activity TEXT NOT NULL DEFAULT '',
    regional_office  TEXT NOT NULL DEFAULT '',
    documents        TEXT NOT NULL DEFAULT '[]',
    status           TEXT NOT NULL DEFAULT 'published'
                     CHECK (status IN ('published', 'draft')),
    created_at       TEXT NOT NULL,
    updated_at       TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_hearings_date   ON hearings (hearing_date DESC);
  CREATE INDEX IF NOT EXISTS idx_hearings_office ON hearings (regional_office);
  CREATE INDEX IF NOT EXISTS idx_hearings_status ON hearings (status);

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    username   TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
`);

/** dd.mm.yyyy -> ISO date (yyyy-mm-dd). Returns null when unparseable. */
function toIsoDate(value) {
  if (!value) return null;
  const trimmed = String(value).trim();
  const match = trimmed.match(/^(\d{1,2})[.\-/](\d{1,2})[.\-/](\d{4})$/);
  if (match) {
    const [, d, m, y] = match;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return null;
}

/** ISO date -> dd.mm.yyyy, the format used across the site. */
function toDisplayDate(iso) {
  if (!iso) return '';
  const match = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return String(iso);
  const [, y, m, d] = match;
  return `${d}.${m}.${y}`;
}

function parseDocuments(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((doc) => doc && typeof doc.url === 'string' && doc.url.trim() !== '')
      .map((doc) => ({
        label: typeof doc.label === 'string' ? doc.label : '',
        url: doc.url,
      }));
  } catch {
    return [];
  }
}

/** Maps a database row to the JSON shape returned by the API. */
function mapHearing(row) {
  return {
    id: row.id,
    title: row.title,
    hearingDate: row.hearing_date,
    hearingDateText: toDisplayDate(row.hearing_date) || row.hearing_date_raw || '',
    timeVenue: row.time_venue,
    lineOfActivity: row.line_of_activity,
    regionalOffice: row.regional_office,
    documents: parseDocuments(row.documents),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function buildFilters(options = {}) {
  const where = [];
  const params = [];

  if (options.publishedOnly) {
    where.push("status = 'published'");
  } else if (options.status) {
    where.push('status = ?');
    params.push(options.status);
  }

  if (options.office) {
    where.push('regional_office = ? COLLATE NOCASE');
    params.push(options.office);
  }

  if (options.from) {
    where.push('hearing_date >= ?');
    params.push(options.from);
  }

  if (options.to) {
    where.push('hearing_date <= ?');
    params.push(options.to);
  }

  if (options.q) {
    const like = `%${options.q.toLowerCase()}%`;
    where.push(`(
      lower(title) LIKE ? OR lower(time_venue) LIKE ? OR
      lower(line_of_activity) LIKE ? OR lower(regional_office) LIKE ?
    )`);
    params.push(like, like, like, like);
  }

  return { clause: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

function listHearings(options = {}) {
  const limit = Math.min(Math.max(parseInt(options.limit, 10) || 50, 1), 2000);
  const offset = Math.max(parseInt(options.offset, 10) || 0, 0);
  const { clause, params } = buildFilters(options);

  const rows = db
    .prepare(
      `SELECT * FROM hearings ${clause}
       ORDER BY hearing_date IS NULL, hearing_date DESC, id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  const { total } = db
    .prepare(`SELECT COUNT(*) AS total FROM hearings ${clause}`)
    .get(...params);

  return { items: rows.map(mapHearing), total, limit, offset };
}

function getHearing(id) {
  const row = db.prepare('SELECT * FROM hearings WHERE id = ?').get(Number(id));
  return row ? mapHearing(row) : null;
}

function createHearing(input) {
  const now = new Date().toISOString();
  const hearingDate = toIsoDate(input.hearingDate) || toIsoDate(input.hearingDateText);
  const info = db
    .prepare(
      `INSERT INTO hearings
         (title, hearing_date, hearing_date_raw, time_venue, line_of_activity,
          regional_office, documents, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.title.trim(),
      hearingDate,
      hearingDate ? null : (input.hearingDateText || input.hearingDate || '') || null,
      (input.timeVenue || '').trim(),
      (input.lineOfActivity || '').trim(),
      (input.regionalOffice || '').trim(),
      JSON.stringify(input.documents || []),
      input.status === 'draft' ? 'draft' : 'published',
      now,
      now
    );

  return getHearing(info.lastInsertRowid);
}

function updateHearing(id, input) {
  const existing = getHearing(id);
  if (!existing) return null;

  const hearingDate = toIsoDate(input.hearingDate) || toIsoDate(input.hearingDateText);
  db.prepare(
    `UPDATE hearings SET
       title = ?, hearing_date = ?, hearing_date_raw = ?, time_venue = ?,
       line_of_activity = ?, regional_office = ?, documents = ?, status = ?,
       updated_at = ?
     WHERE id = ?`
  ).run(
    input.title.trim(),
    hearingDate,
    hearingDate ? null : (input.hearingDateText || input.hearingDate || '') || null,
    (input.timeVenue || '').trim(),
    (input.lineOfActivity || '').trim(),
    (input.regionalOffice || '').trim(),
    JSON.stringify(input.documents || []),
    input.status === 'draft' ? 'draft' : 'published',
    new Date().toISOString(),
    Number(id)
  );

  return getHearing(id);
}

function deleteHearing(id) {
  const info = db.prepare('DELETE FROM hearings WHERE id = ?').run(Number(id));
  return info.changes > 0;
}

function clearHearings() {
  db.exec('DELETE FROM hearings;');
}

function insertMany(records) {
  const now = new Date().toISOString();
  const stmt = db.prepare(
    `INSERT INTO hearings
       (title, hearing_date, hearing_date_raw, time_venue, line_of_activity,
        regional_office, documents, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'published', ?, ?)`
  );

  db.exec('BEGIN');
  try {
    for (const record of records) {
      stmt.run(
        record.title,
        record.hearingDate,
        record.hearingDateRaw || null,
        record.timeVenue || '',
        record.lineOfActivity || '',
        record.regionalOffice || '',
        JSON.stringify(record.documents || []),
        now,
        now
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function listOffices() {
  return db
    .prepare(
      `SELECT regional_office AS office, COUNT(*) AS count
       FROM hearings
       WHERE status = 'published' AND regional_office <> ''
       GROUP BY regional_office COLLATE NOCASE
       ORDER BY regional_office COLLATE NOCASE`
    )
    .all()
    .map((row) => ({ office: row.office, count: row.count }));
}

/**
 * Maps every document URL to the hearings that mention it, so the uploads
 * manager can say whether a stored file is still in use.
 * Returns a Map<url, Array<{ id, title, status }>>.
 */
function documentUsage() {
  const rows = db.prepare('SELECT id, title, status, documents FROM hearings').all();
  const usage = new Map();

  for (const row of rows) {
    for (const doc of parseDocuments(row.documents)) {
      const hearings = usage.get(doc.url) || [];
      hearings.push({ id: row.id, title: row.title, status: row.status });
      usage.set(doc.url, hearings);
    }
  }

  return usage;
}

function stats() {
  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published,
         SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft,
         MAX(updated_at) AS lastUpdated
       FROM hearings`
    )
    .get();

  return {
    total: row.total || 0,
    published: row.published || 0,
    draft: row.draft || 0,
    lastUpdated: row.lastUpdated || null,
  };
}

module.exports = {
  db,
  DB_FILE,
  toIsoDate,
  toDisplayDate,
  listHearings,
  getHearing,
  createHearing,
  updateHearing,
  deleteHearing,
  clearHearings,
  insertMany,
  listOffices,
  documentUsage,
  stats,
};
