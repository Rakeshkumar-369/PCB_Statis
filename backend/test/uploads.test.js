'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startServer } = require('./helpers');

const FILE_BYTES = Buffer.from('%PDF-1.4\npublic hearing document\n');

describe('document uploads', () => {
  let api;
  let cookie;

  before(async () => {
    api = await startServer();
    cookie = await api.login();
  });

  after(() => api.close());

  it('requires an authenticated CMS session', async () => {
    const res = await api.upload('notice.pdf', FILE_BYTES);

    assert.equal(res.status, 401);
    assert.match(res.json.error, /authentication/i);
  });

  it('rejects unsupported file types', async () => {
    const res = await api.upload('malware.exe', FILE_BYTES, { cookie });

    assert.equal(res.status, 400);
    assert.match(res.json.error, /unsupported file type/i);
  });

  it('rejects a file with no name', async () => {
    const res = await api.upload('', FILE_BYTES, { cookie });

    assert.equal(res.status, 400);
  });

  it('rejects an empty file', async () => {
    const res = await api.upload('empty.pdf', Buffer.alloc(0), { cookie });

    assert.equal(res.status, 400);
    assert.match(res.json.error, /empty/i);
  });

  it('stores the file and serves it back from /uploads/', async () => {
    const res = await api.upload('English executive summary.pdf', FILE_BYTES, {
      cookie,
      contentType: 'application/pdf',
    });

    assert.equal(res.status, 201);
    assert.match(res.json.url, /^\/uploads\/.+\.pdf$/);
    assert.equal(res.json.name, 'English executive summary.pdf');
    assert.equal(res.json.size, FILE_BYTES.length);

    const download = await api.get(res.json.url);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/pdf');
    assert.equal(download.text, FILE_BYTES.toString('utf8'));
  });

  it('keeps path traversal out of the stored name', async () => {
    const res = await api.upload('../../etc/passwd.pdf', FILE_BYTES, { cookie });

    assert.equal(res.status, 201);
    assert.match(res.json.url, /^\/uploads\/passwd-[a-z0-9-]+\.pdf$/);
    assert.equal(res.json.name, 'passwd.pdf');

    const blocked = await api.get('/uploads/%2e%2e%2fserver.js');
    assert.equal(blocked.status, 404);
  });

  it('serves uploaded documents to the public hearings page', async () => {
    const stored = await api.upload('hearing-notice.pdf', FILE_BYTES, { cookie });
    assert.equal(stored.status, 201);

    const created = await api.post(
      '/api/admin/hearings',
      {
        title: 'M/s. Upload Test Industries, Test (V)',
        hearingDate: '2027-01-20',
        status: 'published',
        documents: [
          { label: 'Hearing notice', url: stored.json.url },
          { label: 'Minutes', url: '/APPCBDOCS/Tenders_Noti/minutes.pdf' },
        ],
      },
      { cookie }
    );
    assert.equal(created.status, 201);

    const publicList = await api.get('/api/hearings?limit=100');
    const hearing = publicList.json.items.find((item) => item.id === created.json.id);

    assert.ok(hearing, 'the published hearing is visible publicly');
    assert.deepEqual(hearing.documents, created.json.documents);
    assert.equal((await api.get(hearing.documents[0].url)).status, 200);
  });

  it('accepts the document URL when saving a hearing after upload', async () => {
    const stored = await api.upload('minutes.zip', Buffer.from('PK\u0003\u0004zip'), { cookie });
    assert.equal(stored.status, 201);

    const updated = await api.put(
      '/api/admin/hearings/999999',
      { title: 'Missing hearing', documents: [{ label: 'ZIP', url: stored.json.url }] },
      { cookie }
    );
    assert.equal(updated.status, 404, 'unknown hearing is still a 404');
  });
});
