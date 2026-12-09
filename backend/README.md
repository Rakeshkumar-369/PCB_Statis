# Public Hearings CMS — backend

Node backend for the **For Public → Public Hearings** data plus the CMS that edits it.
No dependencies (uses `node:http` and the built-in `node:sqlite`), so there is nothing
to install; Node 22.5+ is required.

## Run the CMS locally

**Requirements:** Node.js 22.5 or newer (`node --version`) and this repository. There is
nothing to `npm install` — the backend uses only Node built-ins.

Open a terminal in the **project root** (the folder that contains `package.json` and
`backend/`), then:

```bash
npm run seed    # only the first time: imports the 1177 rows baked into
                # PublicHearings.html into backend/data/hearings.db
npm start       # starts the server on http://localhost:3000
```

Starting the server creates the admin account and the SQLite file if they do not exist
yet; `backend/data/uploads/` is created when the first document is uploaded.
`npm run seed` is skipped safely once the database already has rows (`npm run reseed`
wipes and re-imports).

On startup the server prints where everything is:

```
APPCB public hearings backend running at http://localhost:3000
  Bound to    127.0.0.1 + [::1]:3000
  Site        http://localhost:3000/index.html
  Hearings    http://localhost:3000/PCBLive/ForPublic/PublicHearings.html
  CMS         http://localhost:3000/PCBLive/cms
  API         http://localhost:3000/api/hearings
```

`ExperimentalWarning: SQLite is an experimental feature` on Node 22/24 is expected and
harmless. Stop the server with `Ctrl+C`. If the port is taken, start on another one with
`PORT=3001 npm start` (bash) or `$env:PORT=3001; npm start` (PowerShell) and use that
port in every URL below.

Leave the terminal running and open these URLs in a browser:

| URL | What |
| --- | --- |
| <http://localhost:3000/PCBLive/cms/> | **the CMS** — sign in with `admin` / `Admin@12345` (also at `/cms/`, which redirects here) |
| <http://localhost:3000/PCBLive/ForPublic/PublicHearings.html> | public page; its rows are fetched from the API |
| <http://localhost:3000/api/hearings> | public read API (JSON) |
| <http://localhost:3000/> | the existing static site |

In the CMS: sign in → hearings are listed under **Hearings**; use **Settings** in the
header to change the admin password and to manage uploaded documents. A sign-in lasts
8 hours; once it expires, sign in again at the same `/PCBLive/cms/` URL.

The backend serves the static site as well as the API so everything stays on one
origin — the site's `Content-Security-Policy: connect-src 'self'` then keeps working.
If the backend is not running (plain IIS / `python -m http.server`), the page still
shows the rows baked into the HTML.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | both loopbacks | bind address; unset listens on `127.0.0.1` **and** `::1` so `http://localhost:3000` works, an explicit value (e.g. `0.0.0.0` to accept remote connections) listens there only |
| `CMS_ADMIN_USER` | `admin` | username created on first start |
| `CMS_ADMIN_PASSWORD` | `Admin@12345` | password created on first start — **change before exposing** |
| `CMS_DB_PATH` | `backend/data/hearings.db` | SQLite file location |
| `CMS_UPLOAD_DIR` | `backend/data/uploads` | where uploaded hearing documents are stored |
| `CMS_COOKIE_SECURE` | unset | set to `1` when served over HTTPS |

The default admin user is only created once. Change the password from the CMS
(**Settings** in the header → *Admin account*, at least 8 characters) — that keeps every
existing hearing. Deleting `backend/data/hearings.db` and re-running
`npm run seed` also resets the account, but wipes anything added since seeding.

## Tests

```bash
npm test
```

Uses the Node built-in test runner (`node:test`) — no dependencies to install.
Each suite spawns the real server on a random port against a throw-away SQLite
file in the OS temp directory, so your `backend/data/hearings.db` is never
touched and no seed is needed. Files live in `backend/test/`.

## API

Public (published hearings only, no auth):

- `GET /api/hearings?q=&office=&from=&to=&limit=&offset=` → `{ items, total, limit, offset, lastUpdated }`
- `GET /api/hearings/:id`
- `GET /api/offices`
- `GET /api/stats`

Authentication:

- `POST /api/auth/login` `{ username, password }` → sets an HttpOnly session cookie
- `POST /api/auth/change-password` `{ currentPassword, newPassword }` (session required) →
  signs the user out everywhere and issues a fresh cookie, so the current browser stays in
- `POST /api/auth/logout`
- `GET /api/auth/me`

CMS (session required):

- `POST /api/admin/uploads?name=<file name>`—raw file bytes as the request body →
  `{ url, name, size }`; `url` is what goes into a hearing's `documents`
- `GET /api/admin/uploads` → `{ items, totalSize }`, where each item is
  `{ name, url, size, modifiedAt, usedBy }` and `usedBy` lists the hearings still linking to it
- `DELETE /api/admin/uploads/:name` → removes the stored file; returns **409** while a
  hearing still uses it, and `?force=1` deletes it anyway
- `GET /api/admin/hearings?q=&status=published|draft&office=&limit=&offset=` → includes drafts
- `POST /api/admin/hearings`
- `PUT /api/admin/hearings/:id`
- `DELETE /api/admin/hearings/:id`

Hearing payload:

```json
{
  "title": "M/s. Example Industries, Sy.No.1, Example (V), Example District",
  "hearingDate": "2026-12-02",
  "timeVenue": "At 10:00 A.M. Near the proposed site",
  "lineOfActivity": "Mining of Road metal",
  "regionalOffice": "Vijayawada",
  "status": "published",
  "documents": [
    { "label": "English executive summary", "url": "/APPCBDOCS/Tenders_Noti/example.pdf" }
  ]
}
```

`hearingDate` accepts `yyyy-mm-dd` or `dd.mm.yyyy`. Document URLs must be site-relative
paths or `http(s)` links — `javascript:` and other schemes are rejected.

### Document uploads

In the CMS, each document row picks a file instead of asking for a URL. The browser
POSTs the file to `/api/admin/uploads?name=…` and keeps the returned `/uploads/…`
path in the hearing. Uploads are limited to 20 MB and to PDF, Word, Excel, PowerPoint,
ZIP, TXT, JPG and PNG; they are stored under `backend/data/uploads/` (git-ignored) and
served from `/uploads/<file>`, so they never mix with the static site's own files.
Existing rows seeded from the HTML keep their site paths and are still linked as before.

The **Settings** page in the CMS header lists every stored file with its size, upload time
and the hearings that use it, and deletes files (with a confirmation when one is still in
use), so the upload folder does not fill up with replaced documents.

## Files

- `server.js` — HTTP server: static site, CMS frontend, uploads, API routing
- `db.js` — schema, queries, date conversion
- `auth.js` — scrypt password hashes, DB-backed sessions, login throttle
- `seed.js` — one-off import of the rows still hard-coded in the public page

The CMS pages themselves are ordinary site files: `../../PCBLive/cms/`
(`index.html`, `app.js`, `styles.css`), and the public-page renderer is
`../../Scripts/public-hearings.js`, loaded by `PublicHearings.html`.
