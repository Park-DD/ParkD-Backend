// Operational records intentionally exclude car locations, session tokens and email addresses.
const { DataTypes: T } = require('sequelize');
const db = require('../db');
const uuid = () => ({ type: T.UUID, primaryKey: true, defaultValue: T.UUIDV4 });
const Report = db.define('SignReport', {
  id: uuid(), reporter: T.STRING, signId: T.UUID, category: T.STRING,
  street: T.STRING, latitude: T.DOUBLE, longitude: T.DOUBLE, note: T.TEXT,
  status: { type: T.STRING, defaultValue: 'open' }, resolution: T.TEXT,
}, { indexes: [{ fields: ['status', 'createdAt'] }, { fields: ['reporter', 'createdAt'] }] });
const Event = db.define('AdminEvent', {
  id: uuid(), actor: T.STRING, action: T.STRING, target: T.STRING, reason: T.TEXT, details: T.JSONB,
}, { updatedAt: false, indexes: [{ fields: ['createdAt'] }] });
const Visit = db.define('AppVisit', {
  actor: { type: T.STRING, primaryKey: true }, day: { type: T.DATEONLY, primaryKey: true },
  mapLoads: { type: T.INTEGER, defaultValue: 0 },
}, { timestamps: false });
const Import = db.define('SignImport', {
  id: uuid(), actor: T.STRING, count: T.INTEGER, rolledBackAt: T.DATE,
});
const Snapshot = db.define('SignSnapshot', {
  importId: { type: T.UUID, primaryKey: true }, sourceId: { type: T.STRING, primaryKey: true },
  previous: T.JSONB, digest: T.STRING,
}, { timestamps: false });
const SignMapping = db.define('SignMapping', {
  key: { type: T.STRING, primaryKey: true }, profile: { type: T.JSONB, allowNull: false },
});
const Setting = db.define('AdminSetting', {
  key: { type: T.STRING, primaryKey: true }, enabled: T.BOOLEAN,
});
const day = () => new Date().toISOString().slice(0, 10);

async function visit(actor, map = false) {
  await db.query('INSERT INTO "AppVisits" (actor, day, "mapLoads") VALUES ($1,$2,$3) ON CONFLICT (actor, day) DO ' +
    (map ? 'UPDATE SET "mapLoads" = "AppVisits"."mapLoads" + 1' : 'NOTHING'), { bind: [actor, day(), map ? 1 : 0] });
}

function incident(action, target, count = 1) {
  return Event.create({ actor: 'system', action, target, details: { count } }).catch(() => {});
}

module.exports = { Report, Event, Visit, Import, Snapshot, Setting, SignMapping, visit, incident };
