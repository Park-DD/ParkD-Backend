require('dotenv').config({quiet:true});

async function migrate() {
  if (!process.env.MIGRATION_DATABASE_URL || !process.env.PARKD_RUNTIME_ROLE)
    throw Error('Migration configuration required');
  const maintenance = process.env.PARKD_RETENTION_ROLE;
  if (maintenance === process.env.PARKD_RUNTIME_ROLE) throw Error('Separate retention role required');
  process.env.DATABASE_URL = process.env.MIGRATION_DATABASE_URL;
  const { db, syncDatabase } = require('./models');
  try {
    await syncDatabase();
    const { grantRuntime } = require('./database-access');
    await grantRuntime(db,process.env.PARKD_RUNTIME_ROLE);
    if (maintenance) await grantRuntime(db,maintenance,true);
  } finally { await db.close(); }
}

migrate().catch(() => {
  console.error('Migration failed. Check the owner credential, runtime role and database schema.');
  process.exitCode = 1;
});
