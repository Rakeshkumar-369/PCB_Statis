'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startServer } = require('./helpers');

const FILE_BYTES = Buffer.from('%PDF-1.4\nsettings page test\n');

describe('uploaded file management', () => {
  let api;
  let cookie;

  before(async () => {
    api = await startServer();
    cookie = await api.login();
  });

  after(() => api.close());

  it('requires an authenticated CMS session to list files', async () => {
    const res = await api.get('/api/admin/uploads');

    assert.equal(res.status, 401);
    assert.match(res.json.error, /authentication/i);
  });

  it('starts empty', async () => {
    const res = await api.get('/api/admin/uploads', { cookie });

    assert.equal(res.status, 200);
    assert.deepEqual(res.json.items, []);
    assert.equal(res.json.totalSize, 0);
  });

  it('lists uploaded files with size, url and no usage', async () => {
    await api.upload('first notice.pdf', FILE_BYTES, { cookie });
    await api.upload('second notice.txt', Buffer.from('plain text'), { cookie });

    const res = await api.get('/api/admin/uploads', { cookie });

    assert.equal(res.status, 200);
    assert.equal(res.json.items.length, 2);
    assert.equal(res.json.totalSize, FILE_BYTES.length + 'plain text'.length);

    const notice = res.json.items.find((item) => /first-notice/.test(item.name));
    assert.ok(notice, 'the stored name keeps a readable stem');
    assert.match(notice.url, /^\/uploads\//);
    assert.equal(notice.size, FILE_BYTES.length);
    assert.deepEqual(notice.usedBy, []);
    assert.ok(Date.parse(notice.modifiedAt), 'modifiedAt is a timestamp');
  });

  it('reports which hearings still use a file', async () => {
    const stored = await api.upload('attached.pdf', FILE_BYTES, { cookie });
    assert.equal(stored.status, 201);

    const created = await api.post(
      '/api/admin/hearings',
      {
        title: 'M/s. Settings Test Industries, Test (V)',
        hearingDate: '2027-03-11',
        status: 'published',
        documents: [{ label: 'Notice', url: stored.json.url }],
      },
      { cookie }
    );
    assert.equal(created.status, 201);

    const res = await api.get('/api/admin/uploads', { cookie });
    const file = res.json.items.find((item) => item.url === stored.json.url);

    assert.equal(file.usedBy.length, 1);
    assert.equal(file.usedBy[0].id, created.json.id);
    assert.equal(file.usedBy[0].status, 'published');
    assert.match(file.usedBy[0].title, /Settings Test Industries/);
  });

  it('refuses to delete a file that is still attached to a hearing', async () => {
    const res = await api.get('/api/admin/uploads', { cookie });
    const attached = res.json.items.find((item) => item.usedBy.length > 0);
    assert.ok(attached, 'the previous test left an attached file');

    const removed = await api.del('/api/admin/uploads/' + encodeURIComponent(attached.name), {
      cookie,
    });

    assert.equal(removed.status, 409);
    assert.match(removed.json.error, /still attached/i);

    assert.equal((await api.get(attached.url)).status, 200, 'the file is untouched');
  });

  it('deletes a file that nothing references', async () => {
    const res = await api.get('/api/admin/uploads', { cookie });
    const unused = res.json.items.find((item) => item.usedBy.length === 0);
    assert.ok(unused);

    const removed = await api.del('/api/admin/uploads/' + encodeURIComponent(unused.name), {
      cookie,
    });

    assert.equal(removed.status, 200);
    assert.equal(removed.json.name, unused.name);
    assert.equal((await api.get(unused.url)).status, 404);
  });

  it('deletes anyway when the caller confirms with force=1', async () => {
    const res = await api.get('/api/admin/uploads', { cookie });
    const attached = res.json.items.find((item) => item.usedBy.length > 0);
    assert.ok(attached);

    const removed = await api.del(
      '/api/admin/uploads/' + encodeURIComponent(attached.name) + '?force=1',
      { cookie }
    );

    assert.equal(removed.status, 200);
    assert.equal(removed.json.detachedFrom, 1);
    assert.equal((await api.get(attached.url)).status, 404);
  });

  it('returns 404 for a file that does not exist', async () => {
    const res = await api.del('/api/admin/uploads/missing-document.pdf', { cookie });

    assert.equal(res.status, 404);
    assert.match(res.json.error, /not found/i);
  });

  it('rejects names that escape the upload folder', async () => {
    const res = await api.del('/api/admin/uploads/%2e%2e%2fserver.js', { cookie });

    assert.equal(res.status, 400);
    assert.match(res.json.error, /invalid file name/i);
  });

  it('requires a session to delete a file', async () => {
    const res = await api.del('/api/admin/uploads/anything.pdf');

    assert.equal(res.status, 401);
  });
});
