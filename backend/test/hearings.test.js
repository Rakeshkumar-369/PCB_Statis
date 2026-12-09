'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startServer } = require('./helpers');

function hearingPayload(overrides = {}) {
  return {
    title: 'M/s. Test Industries, Sy.No.1, Test (V), Test District',
    hearingDate: '2026-12-02',
    timeVenue: 'At 10:00 A.M. Near the proposed site',
    lineOfActivity: 'Mining of Road metal',
    regionalOffice: 'Vijayawada',
    status: 'published',
    documents: [{ label: 'English executive summary', url: '/APPCBDOCS/Tenders_Noti/test.pdf' }],
    ...overrides,
  };
}

describe('hearings API', () => {
  let api;
  let cookie;

  before(async () => {
    api = await startServer();
    cookie = await api.login();
  });

  after(() => api.close());

  it('creates a hearing through the CMS and returns the stored record', async () => {
    const res = await api.post('/api/admin/hearings', hearingPayload(), { cookie });

    assert.equal(res.status, 201);
    assert.equal(res.json.title, hearingPayload().title);
    assert.equal(res.json.hearingDate, '2026-12-02');
    assert.equal(res.json.hearingDateText, '02.12.2026', 'stored date is shown as dd.mm.yyyy');
    assert.equal(res.json.status, 'published');
    assert.deepEqual(res.json.documents, hearingPayload().documents);
    assert.ok(res.json.id > 0);
  });

  it('accepts dd.mm.yyyy dates and normalises them to ISO', async () => {
    const res = await api.post(
      '/api/admin/hearings',
      hearingPayload({ title: 'DDMMYYYY date row', hearingDate: '5.3.2027', regionalOffice: 'Guntur' }),
      { cookie }
    );

    assert.equal(res.status, 201);
    assert.equal(res.json.hearingDate, '2027-03-05');
  });

  it('rejects a hearing without a title', async () => {
    const res = await api.post('/api/admin/hearings', hearingPayload({ title: '   ' }), { cookie });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /title is required/i);
  });

  it('rejects an unparseable hearing date', async () => {
    const res = await api.post('/api/admin/hearings', hearingPayload({ hearingDate: 'next tuesday' }), {
      cookie,
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /hearingDate/);
  });

  it('rejects documents whose URL could execute script', async () => {
    const res = await api.post(
      '/api/admin/hearings',
      hearingPayload({ documents: [{ label: 'evil', url: 'javascript:alert(1)' }] }),
      { cookie }
    );

    assert.equal(res.status, 400);
    assert.match(res.json.error, /unsupported document url/i);
  });

  it('rejects a non-array documents field', async () => {
    const res = await api.post('/api/admin/hearings', hearingPayload({ documents: 'nope' }), {
      cookie,
    });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /documents must be an array/i);
  });

  it('publishes new hearings to the public list and the detail route', async () => {
    const created = await api.post(
      '/api/admin/hearings',
      hearingPayload({ title: 'Public visibility check industries' }),
      { cookie }
    );
    assert.equal(created.status, 201);

    const detail = await api.get(`/api/hearings/${created.json.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.id, created.json.id);

    const list = await api.get('/api/hearings?q=public%20visibility%20check');
    assert.equal(list.status, 200);
    assert.equal(list.json.total, 1);
    assert.equal(list.json.items[0].id, created.json.id);
  });

  it('keeps drafts out of the public routes but visible in the CMS', async () => {
    const created = await api.post(
      '/api/admin/hearings',
      hearingPayload({ title: 'Draft hearing not yet published', status: 'draft' }),
      { cookie }
    );
    assert.equal(created.status, 201);
    assert.equal(created.json.status, 'draft');

    const publicDetail = await api.get(`/api/hearings/${created.json.id}`);
    assert.equal(publicDetail.status, 404);

    const publicList = await api.get('/api/hearings?q=draft%20hearing%20not%20yet');
    assert.equal(publicList.json.total, 0);

    const drafts = await api.get('/api/admin/hearings?status=draft', { cookie });
    assert.equal(drafts.status, 200);
    assert.ok(drafts.json.items.some((item) => item.id === created.json.id));
  });

  it('filters by regional office and by date range', async () => {
    const office = await api.get('/api/offices');
    assert.equal(office.status, 200);
    assert.ok(office.json.items.some((item) => item.office === 'Vijayawada'));

    const filtered = await api.get('/api/hearings?office=Guntur');
    assert.equal(filtered.status, 200);
    assert.ok(filtered.json.items.every((item) => item.regionalOffice === 'Guntur'));

    const inRange = await api.get('/api/hearings?from=2027-03-01&to=2027-03-31');
    assert.equal(inRange.status, 200);
    assert.ok(inRange.json.total >= 1);
    assert.ok(inRange.json.items.every((item) => item.hearingDate.startsWith('2027-03-')));
  });

  it('clamps the public page size', async () => {
    const res = await api.get('/api/hearings?limit=99999');
    assert.equal(res.status, 200);
    assert.equal(res.json.limit, 2000);

    const zero = await api.get('/api/hearings?limit=0');
    assert.equal(zero.json.limit, 50, 'an invalid limit falls back to the default');
  });

  it('reports stats', async () => {
    const res = await api.get('/api/stats');
    assert.equal(res.status, 200);
    assert.ok(res.json.total > 0);
    assert.equal(res.json.published + res.json.draft, res.json.total);
    assert.ok(res.json.lastUpdated);
  });

  it('updates a hearing', async () => {
    const created = await api.post(
      '/api/admin/hearings',
      hearingPayload({ title: 'Row to be edited' }),
      { cookie }
    );

    const res = await api.put(
      `/api/admin/hearings/${created.json.id}`,
      hearingPayload({ title: 'Row that was edited', status: 'draft', regionalOffice: 'Tirupati' }),
      { cookie }
    );

    assert.equal(res.status, 200);
    assert.equal(res.json.title, 'Row that was edited');
    assert.equal(res.json.status, 'draft');
    assert.equal(res.json.regionalOffice, 'Tirupati');
  });

  it('returns 404 when updating or deleting a missing hearing', async () => {
    const update = await api.put('/api/admin/hearings/999999', hearingPayload(), { cookie });
    assert.equal(update.status, 404);

    const remove = await api.del('/api/admin/hearings/999999', { cookie });
    assert.equal(remove.status, 404);
  });

  it('deletes a hearing', async () => {
    const created = await api.post(
      '/api/admin/hearings',
      hearingPayload({ title: 'Row to be deleted' }),
      { cookie }
    );

    const removed = await api.del(`/api/admin/hearings/${created.json.id}`, { cookie });
    assert.equal(removed.status, 200);
    assert.equal(removed.json.ok, true);

    const gone = await api.get(`/api/admin/hearings/${created.json.id}`, { cookie });
    assert.equal(gone.status, 404);
  });

  it('requires a session for every admin write', async () => {
    const created = await api.post('/api/admin/hearings', hearingPayload());
    assert.equal(created.status, 401);

    const updated = await api.put('/api/admin/hearings/1', hearingPayload());
    assert.equal(updated.status, 401);

    const removed = await api.del('/api/admin/hearings/1');
    assert.equal(removed.status, 401);
  });

  it('answers 404 for unknown API routes', async () => {
    const res = await api.get('/api/nope');
    assert.equal(res.status, 404);
    assert.match(res.json.error, /unknown api endpoint/i);
  });
});
