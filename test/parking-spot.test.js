const assert = require("node:assert/strict");
const { once } = require("node:events");
const { IncomingMessage, ServerResponse } = require("node:http");
const { PassThrough } = require("node:stream");
const test = require("node:test");
const express = require("express");
const { db, User, Car, ParkingSpot } = require("../models");
const router = require("../routes/parking");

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

async function request(method, url) {
  const socket = new PassThrough();
  const req = new IncomingMessage(socket);
  Object.assign(req, { url, method, httpVersionMajor: 1 });
  const res = new ServerResponse(req);
  res.assignSocket(socket);
  const done = once(res, "finish");
  app(req, res);
  await done;
  socket.destroy();
  return res.statusCode;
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
