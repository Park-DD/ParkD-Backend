const { Client } = require('pg');

function policy(env) {
  const days = (key, fallback) => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isInteger(value) || value < 30 || value > 3650) throw Error('Invalid retention days');
    return value;
  };
  return {
    visits:days('PARKD_VISIT_DAYS',30),
    deliveries:days('PARKD_DELIVERY_DAYS',90),
    reports:days('PARKD_CLOSED_REPORT_DAYS',90),
  };
}

async function prune(client, env = process.env) {
  const days = policy(env);
  const apply = env.PARKD_RETENTION_APPLY === '1';
  const counts = {apply};
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL statement_timeout = '30s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('parkd-retention'))");
    // Never expire an active spot or its reminder preference based on age.
    for (const [name,table,filter] of [
      ['visits','AppVisits',`day <= (now() AT TIME ZONE 'UTC')::date - $1::int`],
      ['deliveries','ParkingReminderDeliveries',`"createdAt" < now() - make_interval(days => $1)`],
      ['reports','SignReports',`status IN ('approved','dismissed') AND "updatedAt" < now() - make_interval(days => $1)`],
    ]) {
      const target = ' FROM public."' + table + '" WHERE ' + filter;
      const result = await client.query((apply ? 'DELETE' : 'SELECT count(*)') + target,[days[name]]);
      counts[name] = apply ? result.rowCount : Number(result.rows[0].count);
    }
    await client.query('COMMIT');
    return counts;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function run() {
  if (!process.env.RETENTION_DATABASE_URL) throw Error('Missing maintenance configuration');
  const client = new Client({connectionString:process.env.RETENTION_DATABASE_URL});
  await client.connect();
  try { console.log(await prune(client)); } finally { await client.end(); }
}

if (require.main === module) run().catch(() => {
  console.error('Retention run failed. Check the maintenance connection, grants and policy.');
  process.exitCode = 1;
});
module.exports = { policy, prune };
