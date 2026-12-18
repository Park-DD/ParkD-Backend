require('dotenv').config({quiet:true});

async function migrate() {
  if (!process.env.MIGRATION_DATABASE_URL || !process.env.PARKD_RUNTIME_ROLE)
    throw Error('Migration configuration required');
  process.env.DATABASE_URL = process.env.MIGRATION_DATABASE_URL;
  const { db, syncDatabase } = require('./models');
  try {
    await syncDatabase();
    await require('./database-access').grantRuntime(db,process.env.PARKD_RUNTIME_ROLE);
  } finally { await db.close(); }
}

migrate().catch(() => {
  console.error('Migration failed. Check the owner credential, runtime role and database schema.');
  process.exitCode = 1;
});
