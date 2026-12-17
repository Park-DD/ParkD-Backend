const assert = require("node:assert/strict");
const test = require("node:test");
const { db, Car, ParkingSpot, ParkingSign, ParkingReminderDelivery } = require("../models");
const { runParkingReminders } = require("../parking-reminder-worker");

test("sends one reminder per car and deadline, retries errors, and skips moved cars", async ({ mock }) => {
  const monday = new Date("2026-12-14T01:00:00Z");
  const tuesday = new Date("2026-12-15T01:00:00Z");
  const sign = {
    sideOfStreet: "N", signX: 1, signY: 2,
    description: "NO PARKING (SANITATION BROOM SYMBOL) MONDAY & TUESDAY 8-11AM",
  };
  const active = { reminderEnabled: true, sign };
  const spots = new Map([["civic", active], ["corolla", active], ["moved", null], ["opted-out", { sign }]]);
  const delivered = new Set();
  const lock = {};
  mock.method(db, "transaction", callback => callback(lock));
  const candidates = mock.method(ParkingSpot, "findAll", async () => [...spots.keys()].map(carId => ({ carId })));
  mock.method(Car, "findByPk", async (id, options) => {
    assert.deepEqual(options, { transaction: lock, lock: true });
    return { name: id };
  });
  mock.method(ParkingSpot, "findOne", async ({ where }) => spots.get(where.carId));
  mock.method(ParkingSign, "findAll", async () => [sign]);
  mock.method(ParkingReminderDelivery, "findOne", async ({ where }) => delivered.has(JSON.stringify(where)));
  mock.method(ParkingReminderDelivery, "create", async key => delivered.add(JSON.stringify(key)));
  const attempts = [];
  let failCorolla = true;
  const delivery = {
    getAddress: async () => "owner@example.test",
    send: async data => {
      attempts.push([data.carId, data.deadline.date, data.deadline.time]);
      if (data.carId === "corolla" && failCorolla) throw new Error("Temporary failure");
    },
  };

  assert.deepEqual(await runParkingReminders(new Date("2026-12-13T23:59:00Z"), delivery), { sent: 0, failed: 0 });
  assert.equal(candidates.mock.callCount(), 0);
  assert.deepEqual(await runParkingReminders(monday, delivery), { sent: 1, failed: 1 });
  failCorolla = false;
  assert.deepEqual(await runParkingReminders(monday, delivery), { sent: 1, failed: 0 });
  assert.deepEqual(await runParkingReminders(monday, delivery), { sent: 0, failed: 0 });
  spots.delete("corolla");
  assert.deepEqual(await runParkingReminders(tuesday, delivery), { sent: 1, failed: 0 });
  sign.provenance = { method:'edited' };
  assert.deepEqual(await runParkingReminders(tuesday, delivery), { sent:0, failed:0 });
  sign.rule = { type:'street_cleaning', days:[2], startMinutes:600, endMinutes:660, timezone:'America/New_York' };
  active.reminderEnabled = false;
  assert.deepEqual(await runParkingReminders(tuesday, delivery), { sent:0, failed:0 });
  active.reminderEnabled = true;
  assert.deepEqual(await runParkingReminders(tuesday, delivery), { sent:1, failed:0 });
  assert.deepEqual(await runParkingReminders(tuesday, delivery), { sent:0, failed:0 });
  assert.deepEqual(attempts, [
    ["civic", "2026-12-14", "8:00 AM"],
    ["corolla", "2026-12-14", "8:00 AM"],
    ["corolla", "2026-12-14", "8:00 AM"],
    ["civic", "2026-12-15", "8:00 AM"],
    ["civic", "2026-12-15", "10:00 AM"],
  ]);
});
