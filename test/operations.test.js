const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('../test-support/http-request');
const { randomUUID } = require('node:crypto');
if (process.env.PARKD_TEST_LOCAL) require('dotenv').config({ quiet: true });
process.env.DATABASE_URL ||= 'postgres://localhost/unused';
const operations = require('../routes/operations');

function client(models, users) {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.factorAges = [0,0]; req.clerkUserId = req.headers.actor; next(); });
  app.use(operations({ models, users }));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  return (path, actor = 'user_Admin', body, method = body ? 'PATCH' : 'GET') =>
    request(app, path, { method, body, headers: actor ? { actor } : {} });
}
const users = {
  getUser: async id => ({ id, publicMetadata: { role: id === 'user_Admin' ? 'admin' : 'member' } }),
  getUserList: async () => ({ totalCount: 1, data: [{ id: 'user_Admin', emailAddresses: [], publicMetadata: { role: 'admin' } }] }),
};

test('admin pages reject anonymous and ordinary users and block self-modification', async () => {
  const api = client({}, users);
  assert.equal((await api('/admin/users', null)).status, 401);
  for (const route of ['events','overview','history','users','signs','reports']) {
    assert.equal((await api('/admin/' + route, 'user_Reader')).status, 403);
  }
  assert.equal((await api('/admin/users/user_Admin', 'user_Admin', { action: 'demote', reason: 'test' })).status, 403);
});

test('reports reject spoofed coordinates, reporter identities and missing notes', () => {
  const data = { signId: randomUUID(), category: 'Incorrect rule', note: 'Different hours' };
  for (const extra of [{ latitude: 41 }, { reporter: 'admin' }, { note: ' ' }, { status: 'approved' }])
    assert.equal(operations.reportBody.safeParse({ ...data, ...extra }).success, false);
  assert.ok(operations.reportBody.safeParse(data).success);
});

test('isolated PostgreSQL operations and reversible import', { skip: !process.env.PARKD_TEST_LOCAL }, async t => {
  const url = new URL(process.env.DATABASE_URL);
  assert.ok(['localhost','127.0.0.1'].includes(url.hostname));
  const schema = 'ops_test_' + randomUUID().replaceAll('-', '');
  const models = require('../models');
  const { db, ParkingSign, ParkingSpot, User, Car, Report, Event } = models;
  const { publishTracked, rollback } = require('../sign-history');
  const api = client(models, users);
  db.addHook('afterConnect', async connection => { await connection.query('SET search_path TO ' + schema); });
  await db.query('CREATE SCHEMA ' + schema);
  t.after(async () => {
    try { await db.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await db.close(); }
  });
  const [[{ active }]] = await db.query('SELECT current_schema() AS active');
  assert.equal(active, schema);
  for (const model of [User,Car,ParkingSign,ParkingSpot,models.ParkingReminderDelivery,Report,Event,models.Visit,models.Import,models.Snapshot,models.Setting])
    await db.getQueryInterface().createTable(model.tableName, model.rawAttributes);
  const user = await User.create({ clerkUserId: 'user_Admin' });
  const car = await Car.create({ userId: user.id, name: 'Test', make: 'Make', model: 'Model' });
  const sample = { street: 'Test Ave', signX: 1, signY: 2, longitude: -73.98, latitude: 40.75, sourceId: 'csv:test', description: 'Old rule' };
  const sign = await ParkingSign.create(sample);
  const issue = { signId: sign.id, category: 'Incorrect rule', note: 'Updated hours' };
  assert.equal((await api('/reports', 'user_Reader', issue, 'POST')).status, 201);
  assert.equal((await api('/reports', 'user_Reader', issue, 'POST')).status, 409);
  const [report] = await (await api('/admin/reports')).json();
  assert.ok(!('reporter' in report));
  assert.equal((await api('/admin/reports/' + report.id, undefined, { reason: 'Checked', status: 'approved' })).status, 204);
  assert.equal((await api('/admin/reports/' + report.id, undefined, { reason: 'Again', status: 'dismissed' })).status, 409);
  await models.visit('user_Admin', true);
  const overview = await (await api('/admin/overview')).json();
  assert.equal(overview.daily, 1, JSON.stringify(overview));
  assert.equal(overview.monthly, 1);
  const [account] = await (await api('/admin/users')).json();
  assert.equal(account.cars, 1);
  assert.ok(!('parking' in account));
  const edit = { street: sample.street, borough: 'Manhattan', description: 'New hours', flag: 'Review',
    signCode: 'A', longitude: -73.99, latitude: sample.latitude, version: sign.updatedAt.toISOString(), reason: 'Checked photo' };
  assert.equal((await api('/admin/signs/' + sign.id, undefined, edit)).status, 204);
  assert.equal((await api('/admin/signs/' + sign.id, undefined, edit)).status, 409);
  const results = await (await api('/admin/signs?q=Manhattan&bounds=-74,40,-73,41')).json();
  assert.equal(results[0].id, sign.id);
  const control = enabled => api('/admin/settings', undefined, { enabled, reason: 'Check reports' });
  assert.equal((await control(false)).status, 204);
  const missing = { category: 'Missing sign', note: 'At junction', latitude: 40.7, longitude: -74 };
  assert.equal((await api('/reports', 'user_Reader', missing, 'POST')).status, 409);
  assert.equal((await control(true)).status, 204);
  assert.equal((await api('/reports', 'user_Reader', missing, 'POST')).status, 201);
  const fs = require('node:fs');
  const file = require('node:path').join(require('node:os').tmpdir(), randomUUID() + '.csv');
  fs.writeFileSync(file, [
    'legacy_source_id,street,source_x,source_y,longitude,latitude,description',
    'csv:test,Test Ave,1,2,-73.98,40.75,Imported',
    'csv:new,Test Ave,1,2,-73.98,40.75,Old rule',
  ].join('\n'));
  t.after(() => fs.unlinkSync(file));
  const publishFile = (tx, capture) => require('../import-parking-signs').publish(file, models, tx, capture);
  await assert.rejects(publishTracked(models, 'user_Admin', tx => publishFile(tx, async () => {})), /history does not match/);
  assert.equal(await ParkingSign.count(), 1);
  const run = await publishTracked(models, 'user_Admin', publishFile);
  assert.equal(run.count, 2);
  const added = await ParkingSign.findOne({ where: { sourceId: 'csv:new' } });
  const spot = await ParkingSpot.create({ carId: car.id, parkingSignId: added.id, latitude: 0, longitude: 0, parkedAt: new Date() });
  await assert.rejects(rollback(models, run.id, 'user_Admin', 'Test'), /saved parking spot/);
  await spot.destroy();
  await rollback(models, run.id, 'user_Admin', 'Test');
  assert.equal(await ParkingSign.count(), 1);
  assert.equal((await sign.reload()).description, 'New hours');
  assert.equal(await Event.count({ where: { action: 'import.rolled-back' } }), 1);
  const newer = await publishTracked(models, 'user_Admin', publishFile);
  await sign.update({ description: 'Manual edit' });
  await assert.rejects(rollback(models, newer.id, 'user_Admin', 'Test'), /changed after import/);
  assert.equal((await sign.reload()).description, 'Manual edit');
});

test('Clerk access changes require a reason, preserve other metadata and record the outcome', async () => {
  const events = [];
  const actions = [];
  const api = client({ Event: { create: async event => events.push(event) } }, {
    ...users,
    updateUserMetadata: async (id, patch) => actions.push([id, patch]),
    banUser: async id => actions.push(['ban', id]),
  });
  const url = '/admin/users/user_Other';
  assert.equal((await api(url, undefined, { action: 'promote' })).status, 400);
  assert.equal((await api(url, 'user_Reader', { action: 'suspend', reason: 'Test' })).status, 403);
  assert.equal(actions.length, 0);
  assert.equal((await api(url, undefined, { action: 'promote', reason: 'Reviewer' })).status, 204);
  assert.deepEqual(actions[0], ['user_Other', { publicMetadata: { role: 'admin' } }]);
  assert.deepEqual(events.map(event => event.action), ['user.promote.requested', 'user.promote.completed']);
  assert.equal((await api(url, undefined, { action: 'suspend', reason: 'Test' })).status, 204);
  assert.deepEqual(actions[1], ['ban', 'user_Other']);
});
