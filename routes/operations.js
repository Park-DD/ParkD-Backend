const express = require('express');
const { z } = require('zod');
const { Op } = require('sequelize');
const { emailRemindersConfigured } = require('../parking-reminder-email');
const { clearTiles } = require('./parkingSignTiles');
const { rollback } = require('../sign-history');

const text = n => z.string().trim().min(1).max(n);
const reason = text(300);
const uuid = z.string().uuid();
const category = z.enum(['Incorrect rule', 'Missing sign', 'Removed sign', 'Wrong location', 'Conflicting rules', 'Outdated sign']);
const location = { latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) };
const reportBody = z.union([
  z.strictObject({ signId: uuid, category, note: text(500) }),
  z.strictObject({ ...location, category: z.literal('Missing sign'), note: text(500) }),
]);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

function parse(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) fail(400, 'Check the required fields and try again.');
  return result.data;
}

const since = days => new Date(Date.now() - days * 86400000);
const page = req => ({ limit: 30, offset: parse(z.coerce.number().int().min(0).max(1000000), req.query.offset ?? 0) });
const newest = [['createdAt', 'DESC'], ['id', 'DESC']];

module.exports = function operations({ models, users }) {
  const { db, Car, ParkingSign, ParkingSpot, ParkingReminderDelivery, User,
    Report, Event, Visit, Import, Setting, visit } = models;
  const router = express.Router();

  const audit = (req, action, target, reason, transaction, details) =>
    Event.create({ actor: req.clerkUserId, action, target, reason, details }, { transaction });

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.clerkUserId) return res.sendStatus(401);
    next();
  });

  router.post('/map-load', async (req, res) => { await visit(req.clerkUserId, true); res.sendStatus(204); });

  router.post('/reports', async (req, res) => {
    const data = parse(reportBody, req.body);
    if ((await Setting.findByPk('reports'))?.enabled === false) fail(409, 'Reports are temporarily paused.');
    const reporter = req.clerkUserId;
    const sign = data.signId && await ParkingSign.findByPk(data.signId);
    if (data.signId && !sign) fail(404, 'This sign is no longer available.');
    await db.transaction(async transaction => {
      // Serialize submissions by reporter so concurrent requests see each other's count and open reports.
      await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', { bind: [reporter], transaction });
      const where = { reporter, createdAt: { [Op.gt]: since(1) } };
      if (await Report.count({ where, transaction }) >= 20) fail(429, 'Daily report limit reached.');
      if (sign && await Report.findOne({ where: { reporter, signId: sign.id, status: 'open', category: data.category }, transaction }))
        fail(409, 'You already have an open report for this issue.');
      await Report.create({ ...data, reporter, ...(sign && {
        street: sign.street, latitude: sign.latitude, longitude: sign.longitude,
      }) }, { transaction });
    });
    res.status(201).json({ submitted: true });
  });

  router.use('/admin', async (req, res, next) => {
    const user = await users.getUser(req.clerkUserId);
    if (user.banned || user.publicMetadata?.role !== 'admin') fail(403, 'Admin access required.');
    next();
  });

  router.get('/admin/overview', async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const month = { day: { [Op.gte]: since(29).toISOString().slice(0, 10) } };
    const [registered, daily, monthly, cars, parked, signs, sent, open, latest, loads, reporting, failed, errors, recent, lastImport] =
      await Promise.all([
        users.getUserList({ limit: 1 }).catch(() => null), Visit.count({ where: { day: today } }),
        Visit.count({ where: month, distinct: true, col: 'actor' }), Car.count(),
        ParkingSpot.count({ distinct: true, col: 'carId' }), ParkingSign.count(),
        ParkingReminderDelivery.count(), Report.count({ where: { status: 'open' } }),
        ParkingSign.max('updatedAt'), Visit.sum('mapLoads', { where: month }), Setting.findByPk('reports'),
        db.query(`SELECT COALESCE(sum((details->>'count')::int),0)::int AS count FROM "AdminEvents"
          WHERE action='reminder.failed' AND "createdAt" >= now() - interval '24 hours'`, { type: 'SELECT' }),
        Event.findAll({ where: { action: { [Op.in]: ['api.error','reminder.failed','import.failed'] } }, order: newest, limit: 10 }),
        Visit.findAll({ attributes: ['day', [db.fn('COUNT', db.col('actor')), 'count']], where: month, group: ['day'], order: [['day','ASC']] }),
        Import.max('createdAt', { where: { rolledBackAt: null } }),
      ]);
    res.json({ today, lastImport, registered: registered?.totalCount ?? null, daily, monthly, cars, parked, signs, sent, open, latest,
      loads: loads || 0, reporting: reporting?.enabled !== false, failed: failed[0].count, errors, recent,
      email: emailRemindersConfigured(), uptime: Math.floor(process.uptime()) });
  });

  router.patch('/admin/settings', async (req, res) => {
    const { enabled, reason } = parse(z.strictObject({ enabled: z.boolean(), reason: text(300) }), req.body);
    await db.transaction(async transaction => {
      await Setting.upsert({ key: 'reports', enabled }, { transaction });
      await audit(req, enabled ? 'reports.enabled' : 'reports.paused', 'reports', reason, transaction);
    });
    res.sendStatus(204);
  });

  router.get('/admin/reports', async (req, res) => {
    const status = parse(z.enum(['open','approved','dismissed']), req.query.status || 'open');
    res.json(await Report.findAll({ where: { status }, attributes: { exclude: ['reporter'] }, order: newest, ...page(req) }));
  });

  router.patch('/admin/reports/:id', async (req, res) => {
    const id = parse(uuid, req.params.id);
    const data = parse(z.strictObject({ status: z.enum(['approved','dismissed']), reason }), req.body);
    await db.transaction(async transaction => {
      const [changed] = await Report.update({ status: data.status, resolution: data.reason },
        { where: { id, status: 'open' }, transaction });
      if (!changed) fail(409, 'Report already reviewed or unavailable.');
      await audit(req, 'report.' + data.status, id, data.reason, transaction);
    });
    res.sendStatus(204);
  });

  router.get('/admin/events', async (req, res) => res.json(await Event.findAll({ order: newest, ...page(req) })));

  router.get('/admin/history', async (req, res) => res.json(await Import.findAll({ order: newest, ...page(req) })));

  router.post('/admin/history/:id/rollback', async (req, res) => {
    const data = parse(z.strictObject({ reason }), req.body);
    await rollback(models, parse(uuid, req.params.id), req.clerkUserId, data.reason);
    clearTiles();
    res.sendStatus(204);
  });

  router.get('/admin/signs', async (req, res) => {
    const q = parse(z.string().trim().max(255), req.query.q ?? '');
    const where = {};
    if (q) {
      const match = { [Op.iLike]: '%' + q.replace(/[\\%_]/g, '\\$&') + '%' };
      where[Op.or] = ['street','fromStreet','toStreet','sourceId','signCode','borough'].map(key => ({ [key]: match }));
      if (uuid.safeParse(q).success) where[Op.or].push({ id: q });
    }
    if (req.query.flagged === 'true') where.flag = { [Op.ne]: null };
    if (req.query.bounds) {
      if (typeof req.query.bounds !== 'string') fail(400, 'Invalid bounds.');
      const [west,south,east,north] = parse(z.tuple(Array(4).fill(z.coerce.number().finite())), req.query.bounds.split(','));
      where.longitude = { [Op.between]: [west,east] };
      where.latitude = { [Op.between]: [south,north] };
    }
    res.json(await ParkingSign.findAll({ where, order: [['street','ASC'],['id','ASC']], ...page(req) }));
  });

  router.patch('/admin/signs/:id', async (req, res) => {
    const id = parse(uuid, req.params.id);
    const { version, reason: why, ...fields } = parse(z.strictObject({
      street: text(255), borough: z.string().trim().max(80).nullable(), signCode: z.string().trim().max(255),
      description: text(2000), flag: z.enum(['Outdated','Conflicting','Removed','Review']).nullable(),
      version: z.string().datetime(), reason, ...location,
    }), req.body);
    const [w,s,e,n] = require('../sign-profiles/nyc.json').bounds;
    await db.transaction(async transaction => {
      const sign = await ParkingSign.findByPk(id, { transaction, lock: true });
      if (!sign) fail(404, 'Sign not found.');
      if (sign.updatedAt.toISOString() !== version) fail(409, 'Sign changed. Refresh before editing.');
      const geographic = sign.sourceId?.startsWith('csv:us:');
      if (!geographic && (fields.longitude < w || fields.longitude > e || fields.latitude < s || fields.latitude > n))
        fail(400, 'Choose a point within the NYC dataset.');
      const before = sign.toJSON();
      if (sign.latitude !== fields.latitude || sign.longitude !== fields.longitude) {
        [fields.signX, fields.signY] = geographic ? [fields.longitude, fields.latitude] : require('proj4')('EPSG:4326', require('../sign-profiles/nyc.json').crs,
          [fields.longitude, fields.latitude]);
      }
      if (sign.provenance && (sign.description !== fields.description || sign.signCode !== fields.signCode)) {
        fields.rule = null;
        fields.provenance = { ...sign.provenance, method: 'edited' };
      }
      await sign.update(fields, { transaction });
      await audit(req, 'sign.updated', id, why, transaction, { before, after: sign.toJSON() });
    });
    clearTiles();
    res.sendStatus(204);
  });

  router.get('/admin/users', async (req, res) => {
    const query = parse(z.string().trim().max(128), req.query.q ?? '');
    const result = await users.getUserList({ ...page(req), ...(query && { query }) });
    const local = await User.findAll({ where: { clerkUserId: result.data.map(u => u.id) }, attributes: ['id','clerkUserId'] });
    const counts = await Car.findAll({ where: { userId: local.map(u => u.id) }, attributes: ['userId',
      [db.fn('COUNT', db.col('id')), 'count']], group: ['userId'], raw: true });
    res.json(result.data.map(u => ({
      id: u.id, name: [u.firstName,u.lastName].filter(Boolean).join(' ') || u.username || u.id,
      email: u.emailAddresses.find(a => a.id === u.primaryEmailAddressId)?.emailAddress,
      createdAt: u.createdAt, admin: u.publicMetadata?.role === 'admin', banned: u.banned,
      self: req.clerkUserId === u.id,
      cars: Number(counts.find(c => c.userId === local.find(l => l.clerkUserId === u.id)?.id)?.count || 0),
    })));
  });

  router.patch('/admin/users/:id', async (req, res) => {
    const id = parse(z.string().regex(/^user_[a-zA-Z0-9]+$/), req.params.id);
    const { action, reason: why } = parse(z.strictObject({ action: z.enum(['promote','demote','suspend','restore']), reason }), req.body);
    if (id === req.clerkUserId) fail(403, 'You cannot change your own access.');
    const target = await users.getUser(id);
    const admin = target.publicMetadata?.role === 'admin';
    if (admin && action !== 'demote') fail(409, 'Remove admin access before changing this account.');
    if (!admin && action === 'demote') fail(409, 'This user is not an admin.');
    if (target.banned && action === 'promote') fail(409, 'Restore the account first.');
    // Clerk changes cannot join the database transaction. If only the request event exists,
    // check the account in Clerk before retrying.
    await audit(req, 'user.' + action + '.requested', id, why);
    if (action === 'suspend') await users.banUser(id);
    if (action === 'restore') await users.unbanUser(id);
    if (['promote','demote'].includes(action))
      await users.updateUserMetadata(id, { publicMetadata: { role: action === 'promote' ? 'admin' : null } });
    await audit(req, 'user.' + action + '.completed', id, why);
    res.sendStatus(204);
  });

  return router;
};
module.exports.reportBody = reportBody;
