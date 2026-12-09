'use strict';

/**
 * Imports the public hearings currently hard-coded in
 * PCBLive/ForPublic/PublicHearings.html into SQLite.
 *
 * The static page keeps those rows as a no-JavaScript fallback, and the CMS
 * becomes the source of truth once this import has run.
 *
 *   node server/seed.js           # import when the table is empty
 *   node server/seed.js --force   # wipe and re-import
 */

const fs = require('node:fs');
const path = require('node:path');
const { clearHearings, insertMany, stats, DB_FILE, toIsoDate } = require('./db');
const { ensureAdminUser } = require('./auth');

const PAGE = path.join(__dirname, '..', 'PCBLive', 'ForPublic', 'PublicHearings.html');

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '\u2019',
  lsquo: '\u2018',
  ldquo: '\u201c',
  rdquo: '\u201d',
  ndash: '\u2013',
  mdash: '\u2014',
};

function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const code = entity[1].toLowerCase() === 'x'
        ? parseInt(entity.slice(2), 16)
        : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const decoded = ENTITIES[entity.toLowerCase()];
    return decoded === undefined ? match : decoded;
  });
}

/** Strips tags, decodes entities and collapses whitespace. */
function text(html) {
  return decodeEntities(String(html).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function documentsFromCell(html) {
  const documents = [];
  const anchor = /<a\b[^>]*href="([^"]+)"[^>]*>/gi;
  let match;

  while ((match = anchor.exec(html)) !== null) {
    const url = decodeEntities(match[1]).trim();
    if (!url) continue;
    documents.push({ label: labelFromUrl(url), url });
  }
  return documents;
}

/** "English_executive_summary_X.pdf" -> "English executive summary X" */
function labelFromUrl(url) {
  let file = url.split('/').pop() || '';
  try {
    file = decodeURIComponent(file);
  } catch {
    /* keep the raw name when it is not valid percent-encoding */
  }
  return file
    .replace(/\.pdf$/i, '')
    .replace(/[_+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePage(html) {
  const tbodyStart = html.indexOf('<tbody>');
  const tbodyEnd = html.indexOf('</tbody>');
  if (tbodyStart === -1 || tbodyEnd === -1) {
    throw new Error('Could not find the <tbody> of #tblPublicHearings');
  }

  const body = html.slice(tbodyStart + '<tbody>'.length, tbodyEnd);
  const rows = body.split(/<tr\b/i).slice(1);
  const records = [];
  let skipped = 0;

  for (const row of rows) {
    const cells = [];
    const cell = /<td\b[^>]*>([\s\S]*?)<\/td>/gi;
    let match;
    while ((match = cell.exec(row)) !== null) cells.push(match[1]);

    if (cells.length < 6) {
      skipped += 1;
      continue;
    }

    const title = text(cells[1]);
    if (!title) {
      skipped += 1;
      continue;
    }

    const rawDate = text(cells[2]);
    const isoDate = toIsoDate((rawDate.match(/\d{1,2}[.\-/]\d{1,2}[.\-/]\d{4}/) || [''])[0]);

    records.push({
      title,
      hearingDate: isoDate,
      hearingDateRaw: isoDate ? null : rawDate || null,
      timeVenue: text(cells[3]),
      lineOfActivity: text(cells[4]),
      regionalOffice: text(cells[5]),
      documents: documentsFromCell(String(cells[6] || '')),
    });
  }

  return { records, skipped };
}

function main() {
  const force = process.argv.includes('--force');
  const before = stats();

  if (before.total > 0 && !force) {
    console.log(
      `Database already holds ${before.total} hearings (${DB_FILE}).\n` +
        'Re-run with --force to wipe and re-import from the HTML page.'
    );
    ensureAdminUser();
    return;
  }

  if (!fs.existsSync(PAGE)) {
    throw new Error(`Static page not found: ${PAGE}`);
  }

  const { records, skipped } = parsePage(fs.readFileSync(PAGE, 'utf8'));
  if (records.length === 0) {
    throw new Error('No hearing rows parsed - aborting so the database is not emptied.');
  }

  if (force) clearHearings();
  insertMany(records);

  const admin = ensureAdminUser();
  const after = stats();

  console.log(`Imported ${records.length} hearings from ${path.basename(PAGE)}.`);
  if (skipped) console.log(`Skipped ${skipped} unparseable row(s).`);
  console.log(`Rows in database: ${after.total} (published ${after.published}).`);
  console.log(`Database file: ${DB_FILE}`);
  if (admin.created) {
    console.log(`\nAdmin user created: ${admin.username}`);
    console.log('Password: set via CMS_ADMIN_PASSWORD, otherwise the default Admin@12345.');
    console.log('Change it before exposing the CMS.');
  }
}

try {
  main();
} catch (error) {
  console.error(`Seed failed: ${error.message}`);
  process.exitCode = 1;
}
