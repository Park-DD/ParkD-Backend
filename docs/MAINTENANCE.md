# Maintaining the ParkD API

Start with [local configuration](../README.md#configuration). For a city upload, use the [import guide](IMPORTS.md). This guide explains which code owns a decision and which tests protect it.

## Follow a request

[app.js](../app.js) checks environment variables, registers middleware, runs database setup and starts the HTTP listener. The listener starts the reminder worker when configured. A successful `GET /health` confirms that the server responds. The handler does not query PostgreSQL, Clerk or the email provider.

| Access | Route owner | Boundary |
| --- | --- | --- |
| Public | [Sign tiles and details](../routes/parkingSignTiles.js) | Mounted before the authenticated API. The detail handler passes the reserved name `nearby` to the next router. |
| Signed in | [Cars and spots](../routes/parking.js) | Clerk supplies the user ID. A car ID must belong to that local account. |
| Signed in | [Reports and visits](../routes/operations.js) | A user can report a public sign or explicitly share a missing-sign point. |
| Admin | [Operations](../routes/operations.js) | Clerk public metadata must grant admin access and the account must be active. |
| Admin and job owner | [Imports](../routes/adminImports.js) | Separate router with its own role check and a per-job owner check. |

Keep new public sign responses free of private parking data. A public sign ID can be linked from multiple private spots. Avoid adding account fields to the public response when changing the shared sign model.

## Data and concurrency

### Account setup

[Database startup](../models/index.js) applies compatibility changes before Sequelize sync. [Clerk reconciliation](../models/reconcile-clerk-users.js) merges duplicate local accounts while preserving car ownership. [Nickname cleanup](../models/car-nicknames.js) runs afterward because a merge can bring duplicate car names into the same account. The database enforces uniqueness even when two clients submit simultaneously.

When adding a required column, account for existing rows and upgrade order. Test both an empty schema and one with legacy rows. Startup uses locks and index creation, so plan for write delays on large tables. Avoid destructive synchronization on a populated database.

### Saving, editing and clearing a spot

1. The client sends the car ID and coordinates to `PUT /api/parking-state/current`. A sign link is optional.
2. The handler verifies ownership under a car row lock, resolves the optional sign, checks reminder eligibility and replaces the old spot in a transaction.
3. The new spot has a new ID. Edits and clears carry both the car ID and the specific spot ID the user saw.
4. A stale request receives 409 if a newer spot exists. Reload parking state before offering another action. Clearing an already empty spot returns 204. Editing one returns 404.

The selected car is the driver's choice for a parking action. `activeParking` is the most recently parked spot across the account. A driver can select a second car without moving the first.

### Coordinates and signs

Use named `latitude` and `longitude` fields at the HTTP boundary and `[longitude, latitude]` in GeoJSON. The database stores decimal degrees in both geographic columns. Legacy NYC rows keep projected feet in `signX` and `signY`. New US imports store degrees there. Compare the geographic columns when querying across cities.

The public tile endpoint uses a 12-meter buffer and groups panels at a single position. Details narrow the group by side of street. The authenticated nearby endpoint first queries a bounding box and then checks a 120-meter radius. Map colors come from [classification](../parking-sign-classification.js). They cannot represent every time window or permit exception.

After publication, a sign edit or a rollback, the API clears its in-process tile cache. Browser responses can remain fresh for 60 seconds. Test with a known point at zoom 16–20 and compare the public detail response with the source row.

## Operations endpoints

Paths are relative to `/api`. Lists use 30 records per page and an `offset`. The operations UI asks for a reason of up to 300 characters for changes to settings, reports, signs, accounts and history.

| Endpoint | Behavior |
| --- | --- |
| `POST /map-load` | Records a client-reported map start for the UTC day. |
| `POST /reports` | Requires a category and note up to 500 characters. Use a sign UUID or a latitude/longitude pair for a missing sign. |
| `GET /admin/overview` | Supplies the overview, health, notifications and settings pages. |
| `PATCH /admin/settings` | Changes whether users can submit new reports. |
| `GET /admin/reports`, `PATCH /admin/reports/:id` | Filter by `open`, `approved` or `dismissed`. Only open reports can be resolved. |
| `GET /admin/signs`, `PATCH /admin/signs/:id` | Search with `q`, `bounds` or `flagged`. Send the last `updatedAt` as `version` when editing. |
| `GET /admin/users`, `PATCH /admin/users/:id` | Find Clerk accounts and change access using `promote`, `demote`, `suspend` or `restore`. |
| `GET /admin/history`, `POST /admin/history/:id/rollback` | Review batches and reverse the latest eligible one. |
| `GET /admin/events` | Inspect recorded events and reasons. |

The report handler serializes submissions per reporter, caps submissions at 20 in a rolling day and rejects duplicate open reports for the same sign and category. Reviewing a report changes its status. Edit the sign separately to change what drivers see.

Account actions write a requested event, call Clerk and then write a completed event. If only the requested event appears, check Clerk before retrying. A network interruption can leave the external change successful even when the API did not return success.

## Reminder troubleshooting

[Rules](../parking-reminder-rules.js) distinguish three results. `unavailable` means ParkD cannot determine the schedule. `none` means no supported deadline applies tomorrow. `upcoming` includes a New York date and time. The calendar currently covers 2026 and 2027. Review it before adding another year. New city imports do not enable reminders.

If a driver expects an email, check the current spot, sign side, parsed schedule, suspension date and opt-in. Then check worker mode, the verified primary email and [provider configuration](../README.md#street-cleaning-reminders). The embedded worker runs a pass at startup and every minute when enabled. A separate scheduler must run `npm run reminders:run` when the embedded worker is disabled.

The [worker](../parking-reminder-worker.js) locks the car and rechecks the current spot. It records delivery after a successful send. [The email client](../parking-reminder-email.js) derives a stable provider key from car and deadline so retries after an interrupted commit use the same key. Keep email addresses, coordinates, tokens and raw CSV rows out of logs.

## Verification by change

| Change | Focused command from the API directory |
| --- | --- |
| CSV detection, approval and exclusions | `node --test test/admin-imports.test.js test/stage-signs.test.js` |
| Map coordinates and rendering | `node --test test/parking-sign-tiles.test.js test/parking-sign-classification.test.js` |
| Ownership, stale spots and validation | `node --test test/parking-delete.test.js test/parking-spot.test.js test/request-validation.test.js` |
| Reminder eligibility and retries | `node --test test/parking-reminder-rules.test.js test/parking-reminder-worker.test.js` |

Run `npm test` for the whole suite. The PostgreSQL tests are opt-in. In PowerShell, with `DATABASE_URL` pointing to a local development database whose role can create schemas, run the following in the backend directory.

```powershell
$env:PARKD_TEST_LOCAL = '1'
try {
  node --test test/city-publication.test.js test/operations.test.js
} finally {
  Remove-Item Env:PARKD_TEST_LOCAL
}
```

The tests use randomly named schemas and drop those schemas afterward. They cover publication, tile invalidation, nearby search, updates, rollback and administrative conflicts. They simulate identity and avoid sending real email.
