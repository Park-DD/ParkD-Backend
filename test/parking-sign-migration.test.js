const test = require('node:test');
const assert = require('node:assert/strict');

process.env.DATABASE_URL = 'postgres://localhost/unused';
const { db, ParkingSign, syncDatabase } = require('../models');

test('startup upgrades existing parking signs once and preserves existing columns', async t => {
  const table = ParkingSign.getTableName();
  const columns = { sideOfStreet: {} };
  const added = [];
  const queryInterface = db.getQueryInterface();
  const methods = {
    showAllTables: async () => [table],
    describeTable: async () => columns,
    showIndex: async () => [
      { name: 'parking_sign_coordinates_idx' },
      { name: 'parking_sign_y_idx' },
    ],
    async addColumn(name, field, definition) {
      assert.equal(name, table);
      assert.equal(definition.type, ParkingSign.rawAttributes[field].type);
      assert.equal(definition.allowNull, true);
      columns[field] = definition;
      added.push(field);
    },
  };
  for (const [name, method] of Object.entries(methods)) {
    t.mock.method(queryInterface, name, method);
  }
  t.mock.method(db, 'sync', async () => {});
  t.mock.method(db, 'transaction', async () => {});
  await syncDatabase();
  await syncDatabase();
  assert.deepEqual(added, ['borough', 'flag', 'rule', 'provenance']);
});
