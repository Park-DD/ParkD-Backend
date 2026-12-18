// Provision fresh roles externally. No passwords or elevated role creation here.
async function grantRuntime(db, role, maintenance = false) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(role) || ['public','postgres'].includes(role))
    throw Error('Expected a dedicated database role');
  await db.transaction(async transaction => {
    const grant = privileges => db.query('GRANT ' + privileges + ' TO "' + role + '"',{transaction});
    await grant('USAGE ON SCHEMA public');
    if (maintenance) {
      await grant('SELECT, DELETE ON public."AppVisits", public."ParkingReminderDeliveries", public."SignReports"');
      return;
    }
    await grant('SELECT, INSERT, UPDATE, DELETE ON public."Cars", public."ParkingSpots", public."ParkingSigns"');
    await grant('SELECT, INSERT, UPDATE ON public."Users", public."SignReports", public."AppVisits", public."SignImports", public."SignSnapshots", public."SignMappings", public."AdminSettings"');
    await grant('SELECT, INSERT ON public."ParkingReminderDeliveries", public."AdminEvents"');
    await grant('USAGE ON SEQUENCE public."Users_id_seq"');
  });
}

async function runtimeReady({db,syncDatabase}, production = process.env.NODE_ENV === 'production') {
  if (!production) return syncDatabase();
  const [[role]] = await db.query(`SELECT rolsuper OR rolcreatedb OR rolcreaterole OR
    has_schema_privilege(current_user,'public','CREATE') OR EXISTS (
      SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace
      AND relkind='r' AND pg_has_role(current_user,relowner,'MEMBER')
    ) AS elevated FROM pg_roles WHERE rolname=current_user`);
  if (!role || role.elevated) throw Error('Use an unprivileged runtime role');
  await db.query('SELECT rule, provenance FROM public."ParkingSigns" LIMIT 0');
}

module.exports = { grantRuntime, runtimeReady };
