// Keep before-images only for rows touched by the import. PostgreSQL serializes
// writers while allowing readers to use the previous committed dataset.
async function publishTracked(models, actor, publish, approvals = []) {
  const { db, Import, Event } = models;
  return db.transaction(async transaction => {
    const query = (sql, bind) => db.query(sql, { transaction, bind });
    await query('LOCK TABLE "ParkingSigns" IN SHARE ROW EXCLUSIVE MODE');
    const run = await Import.create({ actor, count: 0 }, { transaction });
    const written = await publish(transaction, async rows => {
      await query(`INSERT INTO "SignSnapshots" ("importId","sourceId",previous)
        SELECT $1, src, to_jsonb(s) FROM unnest($2::text[]) src
        LEFT JOIN "ParkingSigns" s ON s."sourceId"=src ON CONFLICT DO NOTHING`,
      [run.id, rows.map(row => row.sourceId)]);
    });
    const [, count] = await query(`UPDATE "SignSnapshots" h SET digest=md5(to_jsonb(s)::text)
      FROM "ParkingSigns" s WHERE h."importId"=$1 AND h."sourceId"=s."sourceId"`, [run.id]);
    if (!count.rowCount || count.rowCount !== written) {
      throw new Error('Import history does not match the number of published signs.');
    }
    await run.update({ count: count.rowCount }, { transaction });
    await Event.create({ actor, action: 'import.published', target: run.id,
      details: { count: run.count, approvals } }, { transaction });
    return run;
  });
}

// Only the latest active import can be reversed. Its snapshots assume that later imports
// have already been undone, and the digest check protects subsequent manual edits.
async function rollback(models, id, actor, reason) {
  const { db, Import, Event } = models;
  const conflict = message => { throw Object.assign(new Error(message), { status: 409 }); };
  await db.transaction(async transaction => {
    await db.query('LOCK TABLE "ParkingSigns" IN SHARE ROW EXCLUSIVE MODE', { transaction });
    await db.query('LOCK TABLE "ParkingSpots" IN SHARE ROW EXCLUSIVE MODE', { transaction });
    const run = await Import.findOne({ where: { rolledBackAt: null }, order: [['createdAt','DESC']], transaction });
    if (!run || run.id !== id) conflict('Only the latest active import can be rolled back.');
    const query = sql => db.query(sql, { transaction, bind: [id] });
    // An inserted sign has no previous row to restore. Deleting it would break any spot
    // linked since publication, so reject the whole rollback if one such link exists.
    const [[check]] = await query(`SELECT count(*) AS total,
      bool_or(s.id IS NULL OR h.digest IS DISTINCT FROM md5(to_jsonb(s)::text)
        AND (s.rule IS NOT NULL OR s.provenance IS NOT NULL OR
          h.digest IS DISTINCT FROM md5((to_jsonb(s) - 'rule' - 'provenance')::text))) AS changed,
      bool_or(h.previous IS NULL AND EXISTS (SELECT 1 FROM "ParkingSpots" p WHERE p."parkingSignId"=s.id)) AS linked
      FROM "SignSnapshots" h LEFT JOIN "ParkingSigns" s USING ("sourceId") WHERE h."importId"=$1`);
    if (!run.count || Number(check.total) !== run.count || check.changed) conflict('Snapshot incomplete or signs changed after import.');
    if (check.linked) conflict('A saved parking spot uses a sign added by this import.');
    await query(`DELETE FROM "ParkingSigns" s USING "SignSnapshots" h
      WHERE h."importId"=$1 AND h.previous IS NULL AND s."sourceId"=h."sourceId"`);
    const columns = ['street','fromStreet','toStreet','sideOfStreet','borough','signCode','description',
      'rule','provenance','signX','signY','latitude','longitude','updatedAt'].map(k => '"' + k + '"').join(',');
    await query(`UPDATE "ParkingSigns" s SET (${columns}) =
      (SELECT ${columns} FROM jsonb_populate_record(NULL::"ParkingSigns", h.previous))
      FROM "SignSnapshots" h WHERE h."importId"=$1 AND h.previous IS NOT NULL AND s."sourceId"=h."sourceId"`);
    await run.update({ rolledBackAt: new Date() }, { transaction });
    await Event.create({ actor, action: 'import.rolled-back', target: id, reason }, { transaction });
  });
}

module.exports = { publishTracked, rollback };
