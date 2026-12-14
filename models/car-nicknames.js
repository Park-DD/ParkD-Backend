const db = require("../db");

const nicknameIndex = "cars_owner_nickname_unique";

// Run once, after legacy Clerk accounts have been merged. Reserve existing names
// before numbering duplicates so a real "Civic 2" never gets displaced.
async function ensureCarNicknames() {
  await db.transaction(async transaction => {
    const query = sql => db.query(sql, { transaction });
    await query('LOCK TABLE "Cars" IN SHARE ROW EXCLUSIVE MODE');
    const [rows] = await query(`SELECT to_regclass('${nicknameIndex}') AS existing`);
    if (rows[0].existing) return;

    await query(`
      UPDATE "Cars"
      SET name = COALESCE(NULLIF(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g')), ''), 'Car')
      WHERE name = '' OR name <> btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'));

      DO $$
      DECLARE
        car record;
        candidate text;
        suffix text;
        counter integer;
      BEGIN
        FOR car IN
          SELECT * FROM (
            SELECT id, "userId", name,
              row_number() OVER (PARTITION BY "userId", lower(name) ORDER BY "createdAt", id) AS position
            FROM "Cars"
          ) ranked WHERE position > 1 ORDER BY position, id
        LOOP
          counter := car.position;
          LOOP
            suffix := ' ' || counter;
            candidate := rtrim(left(car.name, 100 - length(suffix))) || suffix;
            EXIT WHEN NOT EXISTS (
              SELECT 1 FROM "Cars" WHERE "userId" = car."userId" AND lower(name) = lower(candidate)
            );
            counter := counter + 1;
          END LOOP;
          UPDATE "Cars" SET name = candidate WHERE id = car.id;
        END LOOP;
      END $$;

      ALTER TABLE "Cars" ADD CONSTRAINT cars_nickname_required CHECK (name ~ '[^[:space:]]');
      CREATE UNIQUE INDEX ${nicknameIndex} ON "Cars"
        ("userId", lower(btrim(regexp_replace(name, '[[:space:]]+', ' ', 'g'))));
    `);
  });
}

module.exports = { ensureCarNicknames, nicknameIndex };
