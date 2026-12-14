const assert = require("node:assert/strict");
const test = require("node:test");
const express = require("express");
const { db, Car, User } = require("../models");
const router = require("../routes/parking");
const request = require("../test-support/http-request");

const carId = "00000000-0000-4000-8000-000000000001";
const spotId = "00000000-0000-4000-8000-000000000002";
const app = express();
app.use(express.json());
app.use((req, res, next) => {
  req.clerkUserId = "test-user";
  next();
});
app.use(router);

async function rejected(path, options, expectedFields) {
  const response = await request(app, path, options);
  assert.equal(response.status, 400);
  const { error, details } = await response.json();
  assert.equal(error, "Invalid request body.");
  assert.deepEqual(details.map(issue => issue.field).sort(), [...expectedFields].sort());
  assert.ok(details.every(issue => issue.message.length > 0));
  return details;
}

test("validates all five write routes before accessing parking data", async ({ mock }) => {
  const lookup = mock.method(User, "findOrCreate", async () => assert.fail("Invalid body reached the handler"));
  await rejected("/cars", { method: "POST", body: { make: " ", model: false } }, ["name", "make", "model"]);
  await rejected(`/cars/${carId}`, {
    method: "PATCH", body: { make: "Honda", model: "Civic", name: "  ", extra: true },
  }, ["name", "extra"]);
  await rejected("/parking-state/selected-car", { method: "PATCH", body: {} }, ["carId"]);
  await rejected("/parking-state/selected-car", { method: "PATCH", body: [] }, ["body"]);
  await rejected(`/cars/${carId}/parking/${spotId}`, { method: "PATCH", body: {} }, ["body"]);
  await rejected(`/cars/${carId}/parking/${spotId}`, {
    method: "PATCH", body: { note: 35, reminderEnabled: "false", unknown: 1 },
  }, ["note", "reminderEnabled", "unknown"]);
  const details = await rejected("/parking-state/current", {
    method: "PUT",
    body: { carId, location: { latitude: "40.71", longitude: -181, accuracy: 5 }, surprise: true },
  }, ["location.latitude", "location.longitude", "location.accuracy", "surprise"]);
  assert.deepEqual(details.find(issue => issue.field === "location.accuracy"), {
    field: "location.accuracy",
    message: "Unexpected field.",
  });
  await rejected("/parking-state/current", {
    method: "PUT", body: { carId: "invalid", location: { latitude: 0, longitude: 0 }, signId: false },
  }, ["carId", "signId"]);
  assert.equal(lookup.mock.callCount(), 0);
});

test("preserves normalized car fields and supports clearing the selected car", async ({ mock }) => {
  const user = { id: "owner", async update(values) { Object.assign(this, values); } };
  mock.method(User, "findOrCreate", async () => [user]);
  mock.method(db, "transaction", callback => callback({}));
  const create = mock.method(Car, "create", async fields => ({ id: carId, ...fields }));
  const response = await request(app, "/cars", {
    method: "POST", body: { make: "  Honda ", model: " Civic ", name: "  My   Civic ", color: " " },
  });
  assert.equal(response.status, 201);
  const [fields] = create.mock.calls[0].arguments;
  assert.equal(fields.name, "My Civic");
  assert.equal(fields.make, "Honda");
  assert.equal(fields.model, "Civic");
  assert.equal(fields.color, null);
  assert.equal(user.selectedCarId, carId);

  const cleared = await request(app, "/parking-state/selected-car", { method: "PATCH", body: { carId: null } });
  assert.equal(cleared.status, 200);
  assert.deepEqual(await cleared.json(), { selectedCarId: null });
});

test("updates a car color using JSON", async ({ mock }) => {
  mock.method(User, "findOrCreate", async () => [{ id: "owner" }]);
  mock.method(Car, "findOne", async () => ({ id: carId, async update(data) { Object.assign(this, data); } }));
  const response = await request(app, "/cars/" + carId, {
    method: "PATCH", body: { make: "Honda", model: "Civic", name: "Sky", color: " Blue " },
  });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).car, {
    id: carId, make: "Honda", model: "Civic", name: "Sky", color: "Blue",
  });
});

test("returns a nickname conflict when concurrent saves collide", async ({ mock }) => {
  mock.method(User, "findOrCreate", async () => [{ id: "owner" }]);
  mock.method(db, "transaction", async () => {
    throw Object.assign(new Error("duplicate"), { parent: { constraint: "cars_owner_nickname_unique" } });
  });
  const response = await request(app, "/cars", {
    method: "POST", body: { make: "Honda", model: "Civic", name: "Sky" },
  });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /nickname/);
});
