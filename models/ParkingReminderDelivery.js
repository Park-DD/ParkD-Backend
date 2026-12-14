const { DataTypes } = require("sequelize");
const db = require("../db");

module.exports = db.define("ParkingReminderDelivery", {
  carId: { type: DataTypes.UUID, primaryKey: true },
  deadline: { type: DataTypes.STRING(32), primaryKey: true },
}, { updatedAt: false });
