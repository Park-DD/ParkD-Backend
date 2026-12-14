const assert = require("node:assert/strict");
const test = require("node:test");
const express = require("express");
const { db, User, Car, ParkingSign, ParkingSpot } = require("../models");
const router = require("../routes/parking");
const httpRequest = require("../test-support/http-request");

const carId = "00000000-0000-4000-8000-000000000001";
const otherCarId = "00000000-0000-4000-8000-000000000002";
const oldSpotId = "00000000-0000-4000-8000-000000000003";
const newestSpotId = "00000000-0000-4000-8000-000000000004";

const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.clerkUserId = "test-user";
  next();
});
app.use(router);
app.use((error, req, res, next) => {
  res.status(error.status || 500).json({ error: error.message });
});

async function request(method, url, body) {
  return (await httpRequest(app, url, { method, body })).status;
}

test("clears only the named car's current spot, protects newer spots, and permits retries", async ({ mock }) => {
  const user = { id: "owner", selectedCarId: carId };
  const transaction = {};
  const spots = new Map([
    [carId, [{ id: newestSpotId }, { id: oldSpotId }]],
    [otherCarId, [{ id: oldSpotId }]],
  ]);
  mock.method(User, "findOrCreate", async () => [user]);
  mock.method(db, "transaction", callback => callback(transaction));
  mock.method(Car, "findOne", async options => {
    assert.equal(options.where.userId, user.id);
    assert.equal(options.lock, true);
    assert.equal(options.transaction, transaction);
    return options.where.id === carId ? { id: carId } : null;
  });
  mock.method(ParkingSpot, "findOne", async options => spots.get(options.where.carId)?.[0]);
  const destroy = mock.method(ParkingSpot, "destroy", async ({ where }) => spots.delete(where.carId));
  const url = spotId => `/cars/${carId}/parking/${spotId}`;

  assert.equal(await request("DELETE", url("invalid")), 400);
  assert.equal(await request("DELETE", `/cars/${otherCarId}/parking/${oldSpotId}`), 404);
  assert.equal(await request("DELETE", url(oldSpotId)), 409);
  assert.equal(destroy.mock.callCount(), 0);
  assert.equal(await request("DELETE", url(newestSpotId)), 204);
  assert.equal(await request("DELETE", url(newestSpotId)), 204);
  assert.equal(destroy.mock.callCount(), 1);
  assert.deepEqual(spots.get(otherCarId), [{ id: oldSpotId }]);
  assert.equal(user.selectedCarId, carId);
});

test("trims, removes and validates notes on the current spot", async ({ mock }) => {
  const transaction = {};
  const noteUpdates = [];
  const spot = {
    id: newestSpotId,
    async update(values, options) {
      assert.deepEqual(options, { transaction });
      noteUpdates.push(values.note);
    },
  };
  mock.method(User, "findOrCreate", async () => [{ id: "owner" }]);
  mock.method(db, "transaction", callback => callback(transaction));
  mock.method(Car, "findOne", async () => ({ id: carId }));
  mock.method(ParkingSpot, "findOne", async () => spot);
  const url = `/cars/${carId}/parking/${newestSpotId}`;
  assert.equal(await request("PATCH", url, { note: "  Level 3  " }), 200);
  assert.equal(await request("PATCH", url, { note: null }), 200);
  assert.equal(await request("PATCH", url, { note: "x".repeat(241) }), 400);
  assert.equal(await request("PATCH", url, {}), 400);
  assert.equal(await request("PATCH", `/cars/${carId}/parking/${oldSpotId}`, { note: "Old" }), 409);
  assert.deepEqual(noteUpdates, ["Level 3", null]);
});

test("checks the next day on a late save and persists opt-in only for supported signs", async ({ mock }) => {
  mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-14T01:20:00Z") });
  const oldKey = process.env.RESEND_API_KEY;
  const oldSender = process.env.PARKING_REMINDER_FROM;
  process.env.RESEND_API_KEY = "test-only";
  process.env.PARKING_REMINDER_FROM = "sender@example.test";
  const sign = {
    id: oldSpotId, sideOfStreet: "N", signX: 1, signY: 2, latitude: 40, longitude: -74,
    description: "NO PARKING (SANITATION BROOM SYMBOL) MONDAY 8:30-11AM",
  };
  const transaction = {};
  mock.method(User, "findOrCreate", async () => [{ id: "owner" }]);
  mock.method(db, "transaction", callback => callback(transaction));
  mock.method(Car, "findOne", async () => ({ id: carId }));
  mock.method(ParkingSign, "findByPk", async () => sign);
  mock.method(ParkingSign, "findAll", async () => [sign]);
  mock.method(ParkingSpot, "destroy", async () => {});
  mock.method(ParkingSpot, "create", async data => ({ id: newestSpotId, ...data }));
  const parking = { carId, location: { latitude: 40, longitude: -74 }, signId: sign.id, reminderEnabled: true };
  try {
    const response = await httpRequest(app, "/parking-state/current", { method: "PUT", body: parking });
    assert.equal(response.status, 200);
    const saved = await response.json();
    assert.equal(saved.reminderEnabled, true);
    assert.deepEqual(saved.reminder, {
      status: "upcoming", date: "2026-12-14", time: "8:30 AM", afterSeven: true, emailAvailable: true,
    });

    sign.description = "NO PARKING ANYTIME";
    const unsupported = await httpRequest(app, "/parking-state/current", { method: "PUT", body: parking });
    assert.equal(unsupported.status, 200);
    assert.equal((await unsupported.json()).reminderEnabled, false);
  } finally {
    if (oldKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = oldKey;
    if (oldSender === undefined) delete process.env.PARKING_REMINDER_FROM;
    else process.env.PARKING_REMINDER_FROM = oldSender;
  }
});
