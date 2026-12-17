const express = require("express");
const { nicknameIndex } = require("../models/car-nicknames");
const { Op } = require("sequelize");
const { db, User, Car, ParkingSign, ParkingSpot } = require("../models");
const { getRestrictionType, publicRule } = require("../parking-sign-classification");
const { getReminderDeadline } = require("../parking-reminder-rules");
const { emailRemindersConfigured } = require("../parking-reminder-email");
const validateBody = require("../validate-body");
const { uuid, carBody, selectedCarBody, parkingDetailsBody, currentParkingBody } = require("./parking-body-schemas");

const router = express.Router();
const searchRadiusMeters = 120;
const newestParkingFirst = [["parkedAt", "DESC"], ["id", "DESC"]];

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireNumber(value, name, minimum, maximum) {
  const number = Number(value);
  if (value === undefined || value === null || value === "" || !Number.isFinite(number) || number < minimum || number > maximum) {
    throw new ApiError(400, `${name} must be a number between ${minimum} and ${maximum}.`);
  }
  return number;
}

function requireUuid(value, name) {
  if (!uuid.safeParse(value).success) {
    throw new ApiError(400, `${name} is invalid.`);
  }
  return value;
}

const validateCarBody = validateBody(carBody);

function getStreetLabel(sign) {
  const intersection = [sign.fromStreet, sign.toStreet].filter(Boolean).join(" & ");
  return [sign.street, intersection].filter(Boolean).join(" near ");
}

function getDistanceMeters([lon, lat], [otherLon, otherLat]) {
  const rad = Math.PI / 180;
  const h = Math.sin((otherLat - lat) * rad / 2) ** 2 +
    Math.cos(lat * rad) * Math.cos(otherLat * rad) * Math.sin((otherLon - lon) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function groupNearbySigns(signs, origin) {
  // CSV rows sharing a coordinate are panels on one physical sign location.
  const groups = new Map();
  for (const sign of signs) {
    const key = `${sign.longitude},${sign.latitude}`;
    let group = groups.get(key);
    if (!group) {
      const distanceMeters = getDistanceMeters(origin, [sign.longitude, sign.latitude]);
      if (distanceMeters > searchRadiusMeters) {
        continue;
      }
      group = {
        id: sign.id,
        street: getStreetLabel(sign) || "Nearby street sign",
        sideOfStreet: sign.sideOfStreet,
        latitude: sign.latitude,
        longitude: sign.longitude,
        distanceMeters,
        signs: [],
      };
      groups.set(key, group);
    }
    group.signs.push({
      id: sign.sourceId,
      code: sign.signCode,
      description: sign.description,
      ...publicRule(sign),
    });
  }

  return [...groups.values()]
    .map(group => {
      const signsInGroup = group.signs.filter(sign => sign.description || sign.code);
      return {
        ...group,
        type: getRestrictionType(signsInGroup),
        signs: signsInGroup,
      };
    })
    .sort((first, second) => first.distanceMeters - second.distanceMeters);
}

async function getNearbySignsFromDatabase(x, y) {
  const dy = searchRadiusMeters / 110000;
  const dx = dy / Math.max(0.001, Math.cos(y * Math.PI / 180));
  const cachedSigns = await ParkingSign.findAll({
    where: {
      sourceId: { [Op.like]: "csv:%" },
      longitude: { [Op.between]: [x - dx, x + dx] },
      latitude: { [Op.between]: [y - dy, y + dy] },
    },
    attributes: [
      "id",
      "sourceId",
      "street",
      "fromStreet",
      "toStreet",
      "sideOfStreet",
      "signCode",
      "description", "rule", "provenance", "flag",
      "signX",
      "signY",
      "latitude",
      "longitude",
    ],
  });

  return groupNearbySigns(cachedSigns, [x, y]);
}

async function getOrCreateUser(clerkUserId, transaction) {
  const [user] = await User.findOrCreate({
    where: { clerkUserId },
    defaults: {},
    transaction,
  });
  return user;
}

async function serializeSignGroup(sign, transaction) {
  const matching = await ParkingSign.findAll({
    where: { longitude: sign.longitude, latitude: sign.latitude, sideOfStreet: sign.sideOfStreet },
    order: [["sourceId", "ASC"]],
    transaction,
  });
  const group = matching.length ? matching : [sign];
  const signs = group
    .filter(record => record.description || record.signCode)
    .map(record => ({
      id: record.sourceId,
      code: record.signCode,
      description: record.description,
      ...publicRule(record),
    }));
  return {
    id: sign.id,
    street: getStreetLabel(sign) || "Nearby street sign",
    sideOfStreet: sign.sideOfStreet,
    latitude: sign.latitude,
    longitude: sign.longitude,
    type: getRestrictionType(signs),
    signs,
    reminder: { ...getReminderDeadline(sign, group), emailAvailable: emailRemindersConfigured() },
  };
}

async function getCurrentParkingState(user) {
  const cars = await Car.findAll({
    where: { userId: user.id },
    order: [["createdAt", "ASC"]],
  });
  const selectedCarExists = cars.some(car => car.id === user.selectedCarId);
  const selectedCarId = selectedCarExists ? user.selectedCarId : null;

  const parkingByCar = new Map();
  if (cars.length > 0) {
    // Keep only the newest active spot per car if legacy rows contain duplicates.
    const spots = await ParkingSpot.findAll({
      where: { carId: { [Op.in]: cars.map(car => car.id) } },
      include: [{ model: ParkingSign, as: "sign" }],
      order: newestParkingFirst,
    });

    for (const spot of spots) {
      if (!parkingByCar.has(spot.carId)) {
        parkingByCar.set(spot.carId, {
          id: spot.id,
          carId: spot.carId,
          parkedAt: spot.parkedAt.toISOString(),
          note: spot.note,
          reminderEnabled: spot.reminderEnabled,
          location: { latitude: spot.latitude, longitude: spot.longitude },
          sign: spot.sign ? await serializeSignGroup(spot.sign) : null,
        });
      }
    }
  }

  // Insertion order follows the newest-first query. The most recent spot can belong to
  // a different car than the one selected for the next parking action.
  const activeParking = parkingByCar.values().next().value || null;

  return {
    cars: cars.map(car => ({
      id: car.id,
      name: car.name,
      make: car.make,
      model: car.model,
      color: car.color || "",
      parking: parkingByCar.get(car.id) || null,
    })),
    selectedCarId,
    activeParking,
  };
}

router.get("/parking-state", async (req, res) => {
  const user = await getOrCreateUser(req.clerkUserId);
  res.status(200).json(await getCurrentParkingState(user));
});

router.post("/cars", validateCarBody, async (req, res) => {
  const user = await getOrCreateUser(req.clerkUserId);
  const car = await db.transaction(async transaction => {
    const createdCar = await Car.create({ ...req.body, userId: user.id }, { transaction });
    await user.update({ selectedCarId: createdCar.id }, { transaction });
    return createdCar;
  });
  res.status(201).json({
    car: {
      id: car.id,
      name: car.name,
      make: car.make,
      model: car.model,
      color: car.color || "",
    },
  });
});

router.patch("/cars/:carId", (req, res, next) => {
  requireUuid(req.params.carId, "carId");
  next();
}, validateCarBody, async (req, res) => {
  const { carId } = req.params;
  const user = await getOrCreateUser(req.clerkUserId);
  const car = await Car.findOne({ where: { id: carId, userId: user.id } });
  if (!car) {
    throw new ApiError(404, "Car not found.");
  }
  await car.update(req.body);

  res.status(200).json({
    car: {
      id: car.id,
      name: car.name,
      make: car.make,
      model: car.model,
      color: car.color || "",
    },
  });
});

router.delete("/cars/:carId", async (req, res) => {
  const carId = requireUuid(req.params.carId, "carId");
  const user = await getOrCreateUser(req.clerkUserId);

  await db.transaction(async transaction => {
    const car = await Car.findOne({
      where: { id: carId, userId: user.id },
      transaction,
    });
    if (!car) {
      throw new ApiError(404, "Car not found.");
    }

    await car.destroy({ transaction });
    if (user.selectedCarId === car.id) {
      await user.update({ selectedCarId: null }, { transaction });
    }
  });

  res.status(204).end();
});

router.patch("/parking-state/selected-car", validateBody(selectedCarBody), async (req, res) => {
  const { carId } = req.body;
  const user = await getOrCreateUser(req.clerkUserId);
  if (carId !== null) {
    const car = await Car.findOne({ where: { id: carId, userId: user.id } });
    if (!car) {
      throw new ApiError(404, "Car not found.");
    }
  }
  await user.update({ selectedCarId: carId });
  res.status(200).json({ selectedCarId: carId });
});

// The spot ID identifies the version the client saw. Re-read it under the car lock so a
// late edit or delete cannot change a replacement spot saved by another device.
async function withCurrentParkingSpot(req, change) {
  const carId = requireUuid(req.params.carId, "carId");
  const spotId = requireUuid(req.params.spotId, "spotId");
  const user = await getOrCreateUser(req.clerkUserId);

  return db.transaction(async transaction => {
    const car = await Car.findOne({ where: { id: carId, userId: user.id }, lock: true, transaction });
    if (!car) {
      throw new ApiError(404, "Car not found.");
    }

    const currentSpot = await ParkingSpot.findOne({ where: { carId }, order: newestParkingFirst, transaction });
    if (currentSpot && currentSpot.id !== spotId.toLowerCase()) {
      throw new ApiError(409, "This car has a newer parking spot. Check the current pin and try again.");
    }
    return change(currentSpot, car.id, transaction);
  });
}

router.delete("/cars/:carId/parking/:spotId", async (req, res) => {
  await withCurrentParkingSpot(req, async (spot, carId, transaction) => {
    // Clear legacy duplicate rows too so an older pin cannot reappear after a move.
    if (spot) {
      await ParkingSpot.destroy({ where: { carId }, transaction });
    }
  });
  res.status(204).end();
});

router.patch("/cars/:carId/parking/:spotId", validateBody(parkingDetailsBody), async (req, res) => {
  const update = req.body;
  await withCurrentParkingSpot(req, async (spot, carId, transaction) => {
    if (!spot) {
      throw new ApiError(404, "Parking spot not found.");
    }
    if (update.reminderEnabled) {
      const sign = spot.parkingSignId ? await ParkingSign.findByPk(spot.parkingSignId, { transaction }) : null;
      const details = sign ? await serializeSignGroup(sign, transaction) : null;
      if (!details?.reminder.emailAvailable || details.reminder.status === "unavailable") {
        throw new ApiError(400, "Reminder unavailable for this sign.");
      }
    }
    await spot.update(update, { transaction });
  });
  res.status(200).json(update);
});

router.put("/parking-state/current", validateBody(currentParkingBody), async (req, res) => {
  const { carId, location: { latitude, longitude }, signId, note, reminderEnabled: wantsReminder } = req.body;
  const user = await getOrCreateUser(req.clerkUserId);
  // Serialize spot saves and clears for this car on the same row lock.
  const { spot, reminder } = await db.transaction(async transaction => {
    const car = await Car.findOne({ where: { id: carId, userId: user.id }, lock: true, transaction });
    if (!car) {
      throw new ApiError(404, "Car not found.");
    }
    const sign = signId
      ? await ParkingSign.findByPk(signId, { transaction })
      : null;
    if (signId && !sign) {
      throw new ApiError(404, "Parking sign not found. Search for nearby signs again.");
    }
    const reminder = sign ? (await serializeSignGroup(sign, transaction)).reminder : null;
    const reminderEnabled = Boolean(wantsReminder && reminder?.emailAvailable && reminder.status !== "unavailable");

    await ParkingSpot.destroy({
      where: { carId },
      transaction,
    });
    const spot = await ParkingSpot.create({
      carId,
      latitude,
      longitude,
      parkedAt: new Date(),
      parkingSignId: sign ? sign.id : null,
      note,
      reminderEnabled,
    }, { transaction });
    return { spot, reminder };
  });

  res.status(200).json({
    status: "saved", id: spot.id, parkedAt: spot.parkedAt.toISOString(),
    note: spot.note, reminderEnabled: spot.reminderEnabled, reminder,
  });
});

router.get("/parking-signs/nearby", async (req, res) => {
  const latitude = requireNumber(req.query.latitude, "latitude", -90, 90);
  const longitude = requireNumber(req.query.longitude, "longitude", -180, 180);
  res
    .status(200)
    .set("X-Data-Source", "postgres")
    .json(await getNearbySignsFromDatabase(longitude, latitude));
});

router.use((error, req, res, next) => {
  if (error.parent?.constraint === nicknameIndex) {
    return res.status(409).json({ error: "You already have a car with that nickname. Choose another." });
  }
  return next(error);
});

module.exports = router;
