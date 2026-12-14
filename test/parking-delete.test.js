const assert = require("node:assert/strict");
const express = require("express");
const test = require("node:test");
const { db, User, Car } = require("../models");
const router = require("../routes/parking");

const carId = "00000000-0000-4000-8000-000000000001";

test("deletes only an owned car and clears it as the selected car", async () => {
  const originalFindOrCreate = User.findOrCreate;
  const originalFindOne = Car.findOne;
  const originalTransaction = db.transaction;
  const user = {
    id: "user-record",
    selectedCarId: carId,
    update: async values => {
      Object.assign(user, values);
    },
  };
  const car = {
    id: carId,
    imageKey: null,
    destroyCalled: false,
    async destroy() {
      car.destroyCalled = true;
    },
  };
  let shouldFindCar = true;
  let queryOptions;
  const transaction = {};

  User.findOrCreate = async () => [user];
  Car.findOne = async options => {
    queryOptions = options;
    return shouldFindCar ? car : null;
  };
  db.transaction = callback => callback(transaction);

  const app = express();
  app.use((req, res, next) => {
    req.clerkUserId = "clerk-user";
    next();
  });
  app.use(router);
  app.use((error, req, res, next) => {
    res.status(error.status || 500).json({ error: error.message });
  });
  const server = app.listen(0);

  try {
    await new Promise(resolve => server.once("listening", resolve));
    const url = `http://127.0.0.1:${server.address().port}/cars/${carId}`;
    const response = await fetch(url, { method: "DELETE" });

    assert.equal(response.status, 204);
    assert.equal(car.destroyCalled, true);
    assert.equal(user.selectedCarId, null);
    assert.deepEqual(queryOptions.where, { id: carId, userId: user.id });
    assert.equal(queryOptions.transaction, transaction);

    shouldFindCar = false;
    const notOwnedResponse = await fetch(url, { method: "DELETE" });
    assert.equal(notOwnedResponse.status, 404);
  } finally {
    User.findOrCreate = originalFindOrCreate;
    Car.findOne = originalFindOne;
    db.transaction = originalTransaction;
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
