const { Op } = require("sequelize");
const db = require("../db");
const User = require("./User");
const Car = require("./Car");

async function reconcileClerkUsers(transaction, { carsExist }) {
  const queryInterface = db.getQueryInterface();
  const userTable = User.getTableName();
  const quoteTable = table => queryInterface.queryGenerator.quoteTable(table);
  const tablesToLock = carsExist ? [userTable, Car.getTableName()] : [userTable];

  // Keep concurrent requests from creating users or assigning cars during the merge.
  await db.query(`LOCK TABLE ${tablesToLock.map(quoteTable).join(", ")} IN SHARE ROW EXCLUSIVE MODE`, { transaction });
  const columns = await queryInterface.describeTable(userTable, { transaction });
  for (const name of ["clerkUserId", "selectedCarId"]) {
    if (!columns[name]) {
      await queryInterface.addColumn(userTable, name, {
        type: User.rawAttributes[name].type,
        allowNull: true,
      }, { transaction });
    }
  }

  const [indexes] = await db.query(`
    SELECT 1
      FROM pg_index AS idx
      JOIN pg_attribute AS attr ON attr.attrelid = idx.indrelid AND attr.attnum = idx.indkey[0]
     WHERE idx.indrelid = CAST(:table AS regclass)
       AND attr.attname = 'clerkUserId'
       AND idx.indisunique AND idx.indisvalid
       AND idx.indnkeyatts = 1 AND idx.indpred IS NULL
  `, { replacements: { table: quoteTable(userTable) }, transaction });
  if (indexes.length) {
    return;
  }

  const profileFields = ["name", "email", "password"].filter(name => columns[name]);
  const users = await User.findAll({
    attributes: ["id", "clerkUserId", "selectedCarId", ...profileFields],
    where: { clerkUserId: { [Op.ne]: null } },
    order: [["updatedAt", "DESC"], ["id", "ASC"]],
    raw: true,
    transaction,
  });
  const usersByClerkId = new Map();
  for (const user of users) {
    if (!user.clerkUserId.trim()) continue;
    const accounts = usersByClerkId.get(user.clerkUserId) ?? [];
    accounts.push(user);
    usersByClerkId.set(user.clerkUserId, accounts);
  }

  for (const accounts of usersByClerkId.values()) {
    if (accounts.length < 2) continue;

    const cars = carsExist ? await Car.findAll({
      attributes: ["id", "userId"],
      where: { userId: accounts.map(account => account.id) },
      raw: true,
      transaction,
    }) : [];
    const carOwners = new Map(cars.map(car => [car.id, car.userId]));
    const selectedAccount = accounts.find(account => carOwners.get(account.selectedCarId) === account.id);
    const keeper = selectedAccount ?? accounts[0];
    const duplicateIds = accounts.filter(account => account.id !== keeper.id).map(account => account.id);
    const updates = { selectedCarId: selectedAccount?.selectedCarId ?? null };
    for (const name of profileFields) {
      const value = keeper[name] ?? accounts.find(account => account[name] != null)?.[name];
      if (value != null) updates[name] = value;
    }

    if (carsExist) {
      // Change ownership without changing car IDs or any parking records linked to them.
      await Car.update({ userId: keeper.id }, { where: { userId: duplicateIds }, silent: true, transaction });
    }
    await User.destroy({ where: { id: duplicateIds }, transaction });
    await User.update(updates, { where: { id: keeper.id }, silent: true, validate: false, transaction });
  }

  await queryInterface.addConstraint(userTable, {
    fields: ["clerkUserId"],
    type: "unique",
    name: "users_clerk_user_id_unique",
    transaction,
  });
}

module.exports = reconcileClerkUsers;
