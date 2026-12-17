const operations = require('./operations');
const { ensureCarNicknames } = require("./car-nicknames");
const db = require("../db");
const User = require("./User");
const Car = require("./Car");
const ParkingSign = require("./ParkingSign");
const ParkingSpot = require("./ParkingSpot");
const ParkingReminderDelivery = require("./ParkingReminderDelivery");
const reconcileClerkUsers = require("./reconcile-clerk-users");

// Users own cars; each car has one current spot, and a spot may optionally reference a sign.
User.hasMany(Car, {
  foreignKey: { name: "userId", allowNull: false },
  onDelete: "CASCADE",
});
Car.belongsTo(User, { foreignKey: { name: "userId", allowNull: false } });
Car.hasOne(ParkingSpot, {
  foreignKey: { name: "carId", allowNull: false },
  onDelete: "CASCADE",
});
ParkingSpot.belongsTo(Car, { foreignKey: { name: "carId", allowNull: false } });
ParkingReminderDelivery.belongsTo(Car, {
  foreignKey: { name: "carId", allowNull: false },
  onDelete: "CASCADE",
});
ParkingSign.hasMany(ParkingSpot, {
  foreignKey: { name: "parkingSignId", allowNull: true },
});
ParkingSpot.belongsTo(ParkingSign, {
  foreignKey: { name: "parkingSignId", allowNull: true },
  as: "sign",
});

async function syncDatabase() {
  const queryInterface = db.getQueryInterface();
  const tableName = User.getTableName();
  const tables = await queryInterface.showAllTables();

  // Apply small compatibility changes before Sequelize syncs the current model definitions.
  if (tables.includes(tableName)) {
    await db.transaction(transaction => reconcileClerkUsers(transaction, { carsExist: tables.includes(Car.getTableName()) }));
    const columns = await queryInterface.describeTable(tableName);

    for (const columnName of ["name", "email", "password"]) {
      if (columns[columnName] && !columns[columnName].allowNull) {
        await queryInterface.changeColumn(tableName, columnName, {
          type: User.rawAttributes[columnName].type,
          allowNull: true,
        });
      }
    }
  }

  const carTableName = Car.getTableName();
  if (tables.includes(carTableName)) {
    const columns = await queryInterface.describeTable(carTableName);
    if (!columns.name) {
      await queryInterface.addColumn(carTableName, "name", {
        type: Car.rawAttributes.name.type,
        allowNull: true,
      });
    }

    await Car.update(
      {
        name: db.literal(
          'COALESCE(NULLIF(TRIM("name"), \'\'), TRIM("make" || \' \' || "model"))',
        ),
      },
      { where: db.literal('"name" IS NULL OR TRIM("name") = \'\'') },
    );
    await queryInterface.changeColumn(carTableName, "name", {
      type: Car.rawAttributes.name.type,
      allowNull: false,
    });
  }

  const parkingSignTableName = ParkingSign.getTableName();
  if (tables.includes(parkingSignTableName)) {
    const columns = await queryInterface.describeTable(parkingSignTableName);
    for (const field of ['borough', 'flag', 'rule', 'provenance']) {
      if (!columns[field]) {
        await queryInterface.addColumn(parkingSignTableName, field, {
          type: ParkingSign.rawAttributes[field].type,
          allowNull: true,
        });
      }
    }
    if (!columns.sideOfStreet) {
      await queryInterface.addColumn(parkingSignTableName, "sideOfStreet", {
        type: ParkingSign.rawAttributes.sideOfStreet.type,
        allowNull: true,
      });
    }

    const indexes = await queryInterface.showIndex(parkingSignTableName);
    if (
      !indexes.some((index) => index.name === "parking_sign_coordinates_idx")
    ) {
      await queryInterface.addIndex(parkingSignTableName, ["signX", "signY"], {
        name: "parking_sign_coordinates_idx",
      });
    }
    if (
      !indexes.some((index) => index.name === "parking_sign_y_idx")
    ) {
      await queryInterface.addIndex(parkingSignTableName, ["signY"], {
        name: "parking_sign_y_idx",
      });
    }
  }

  const parkingSpotTableName = ParkingSpot.getTableName();
  if (tables.includes(parkingSpotTableName)) {
    const columns = await queryInterface.describeTable(parkingSpotTableName);
    if (!columns.note) {
      await queryInterface.addColumn(parkingSpotTableName, "note", { type: ParkingSpot.rawAttributes.note.type });
    }
    if (!columns.reminderEnabled) {
      await queryInterface.addColumn(parkingSpotTableName, "reminderEnabled", {
        type: ParkingSpot.rawAttributes.reminderEnabled.type,
        allowNull: false,
        defaultValue: false,
      });
    }
  }

  await db.sync();
  // Resolve nickname collisions after the user merge, which can bring two cars under one owner.
  await ensureCarNicknames();
}

module.exports = { ...operations, db, User, Car, ParkingSign, ParkingSpot, ParkingReminderDelivery, syncDatabase };
