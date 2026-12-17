const { Op } = require("sequelize");
const { db, User, Car, ParkingSign, ParkingSpot, ParkingReminderDelivery } = require("./models");
const { clerkClient } = require("@clerk/express");
const { getReminderDeadline, reminderWindow } = require("./parking-reminder-rules");
const { emailRemindersConfigured, sendParkingReminder } = require("./parking-reminder-email");

async function verifiedAddress(car) {
  const user = await User.findByPk(car.userId);
  if (!user?.clerkUserId) {
    return null;
  }
  const account = await clerkClient.users.getUser(user.clerkUserId);
  const primary = account.emailAddresses.find(email => email.id === account.primaryEmailAddressId);
  return primary?.verification?.status === "verified" ? primary.emailAddress : null;
}

async function deliverForCar(carId, now, getAddress, send) {
  return db.transaction(async transaction => {
    // The same car row is locked by save, move and reminder preference updates.
    const car = await Car.findByPk(carId, { transaction, lock: true });
    if (!car) return false;
    const spot = await ParkingSpot.findOne({
      where: { carId },
      include: [{ model: ParkingSign, as: "sign" }],
      order: [["parkedAt", "DESC"], ["id", "DESC"]],
      transaction,
    });
    if (!spot?.reminderEnabled || !spot.sign) return false;

    const panels = await ParkingSign.findAll({
      where: { signX: spot.sign.signX, signY: spot.sign.signY, sideOfStreet: spot.sign.sideOfStreet },
      transaction,
      lock: transaction.LOCK?.SHARE,
    });
    // A concurrent sign correction may have moved the linked panel since
    // the spot read. Re-evaluate on the next pass instead of using stale text.
    if (spot.sign.id && !panels.some(panel => panel.id === spot.sign.id)) return false;
    const deadline = getReminderDeadline(spot.sign, panels.length ? panels : [spot.sign], now);
    if (deadline.status !== "upcoming") return false;

    const key = { carId, deadline: `${deadline.date} ${deadline.time}` };
    if (await ParkingReminderDelivery.findOne({ where: key, transaction })) return false;
    const address = await getAddress(car);
    if (!address) return false;
    await send({ carId, carName: car.name || `${car.make} ${car.model}`, address, deadline });
    await ParkingReminderDelivery.create(key, { transaction });
    return true;
  });
}

async function runParkingReminders(now = new Date(), { getAddress = verifiedAddress, send = sendParkingReminder } = {}) {
  const result = { sent: 0, failed: 0 };
  if (!reminderWindow(now).afterSeven) return result;
  const candidates = await ParkingSpot.findAll({
    attributes: ["carId"],
    where: { reminderEnabled: true, parkingSignId: { [Op.ne]: null } },
    group: ["carId"],
    raw: true,
  });
  for (const { carId } of candidates) {
    try {
      if (await deliverForCar(carId, now, getAddress, send)) result.sent += 1;
    } catch {
      result.failed += 1;
    }
  }
  return result;
}

async function reportParkingReminders() {
  const { sent, failed } = await runParkingReminders();
  if (failed) await require('./models/operations').incident('reminder.failed', 'delivery attempts', failed);
  if (sent || failed) console.info(`[ParkD reminders] ${sent} sent, ${failed} failed.`);
  return failed;
}

function startParkingReminderWorker() {
  if (!emailRemindersConfigured() || process.env.PARKING_REMINDER_EXTERNAL_WORKER === "1") {
    return () => {};
  }
  let running = false;

  async function tick() {
    if (running) return;
    running = true;
    try {
      await reportParkingReminders();
    } catch {
      console.error("[ParkD reminders] Worker pass failed.");
    } finally {
      running = false;
    }
  }

  const interval = setInterval(tick, 60_000);
  interval.unref();
  void tick();
  return () => clearInterval(interval);
}

if (require.main === module) {
  (async () => {
    if (!emailRemindersConfigured()) throw new Error("Email reminders are not configured.");
    if (await reportParkingReminders()) process.exitCode = 1;
  })().catch(() => {
    console.error("[ParkD reminders] Worker failed. Check the database and reminder email configuration.");
    process.exitCode = 1;
  }).finally(() => db.close());
}

module.exports = { runParkingReminders, startParkingReminderWorker };
