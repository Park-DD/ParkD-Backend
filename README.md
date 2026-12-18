# ParkD parking API

The Express API is the source of truth for parking data. It verifies Clerk session tokens and associates each record with the authenticated Clerk user.

## Start here

| Goal | Guide |
| --- | --- |
| Run the API against a development database | [Configuration](#configuration) |
| Preview a CSV, publish a city or recover from an import error | [Parking sign imports](docs/IMPORTS.md) |
| Trace a request, troubleshoot a reminder or review permissions | [API maintenance](docs/MAINTENANCE.md) |
| Check request bodies and public sign endpoints | [API reference](#api) |
| Run focused tests, including isolated PostgreSQL checks | [Verification by change](docs/MAINTENANCE.md#verification-by-change) |

## Project structure

- `app.js` configures Express, Clerk authentication, public sign routes, and startup.
- `request-logging.js` decides which completed requests appear in the API terminal.
- `routes/parking.js` implements authenticated car and parking operations.
- `routes/parkingSignTiles.js` serves public vector tiles and parking-sign details.
- `models/` defines the Sequelize tables, relationships, and compatibility sync.
- `routes/adminImports.js` manages admin uploads, preview jobs and approval.
- `sign-profiles.js` matches source columns. `detect-city.js` estimates a US place for unfamiliar exports.
- `stage-signs.js` validates rows. `import-parking-signs.js` writes accepted signs. `sign-history.js` captures rollback data.
- `routes/operations.js` handles reports, dashboard queries, account actions and sign edits.
- `parking-sign-classification.js` categorizes sign panels for map styling.
- `test/` contains the Node test suite.

The backend directory has its own `.gitignore`. Keep `.env`, `node_modules/`, and local uploads out of commits.

## Configuration

Copy `.env.example` to `.env` and set these required values:

- `DATABASE_URL`: PostgreSQL connection string used to store parking data.
- `CLERK_PUBLISHABLE_KEY`: publishable key for the same Clerk application used by Expo.
- `CLERK_SECRET_KEY`: server-only key used to verify Clerk sessions. Never put it in the Expo app.
- `PORT` (optional): HTTP port; defaults to `3000`.

On startup, a single line lists the names of any missing settings. The app adds the parking tables and updates the existing `Users` table for Clerk-linked accounts. If an older database has multiple user rows for the same Clerk ID, startup consolidates them in one transaction and enforces one row per Clerk ID. Cars keep their IDs and parking spots.

Run the API from this directory:

```bash
npm install
npm run dev
```

Run the test suite with:

```bash
npm test
```

Set `EXPO_PUBLIC_API_BASE_URL` in the Expo app to a URL the device can reach. Use the computer's LAN IP for physical-device development.

## Reading the API logs

| Output | Meaning |
| --- | --- |
| `[API] Listening on port 3000.` | The database setup finished and Express is ready. |
| `[HTTP] 204 3.2ms` | A request finished. The fields are HTTP status and elapsed time. |
| `[HTTP] 401 …` | Check that the frontend and backend use the same Clerk application and that the user has a current session. |
| `[HTTP] 5xx …` on stderr | The backend returned a server error. Check which request failed in the client's Network panel. |
| `[nodemon]` | Development watcher startup, file changes, or a process restart. |

Panning or zooming can fetch several parking-sign tiles at once. Successful tile responses (including `304` cache revalidations), successful health checks, and successful browser preflights are quiet by default. Their `4xx` and `5xx` responses still appear. To see every completed request during a tile or connectivity investigation, restart the backend with:

```bash
LOG_HTTP_REQUESTS=all npm run dev
```

You can also set `LOG_HTTP_REQUESTS=all` in your local `.env` and restart. Keep the frontend and API in separate terminals so bundler and request output stay easy to follow. Check connectivity with `curl -i http://localhost:3000/health`. On a phone, test the same endpoint using the computer's LAN address.

Sequelize SQL output and dotenv startup tips are quiet by default. The CSV importer reports its own progress and totals when run explicitly. Use a short, actionable message for a distinct app failure. The request log already covers a rejected request, so route handlers only need an additional line when a separate operation fails, such as uploaded-file cleanup. Keep URLs, headers, request and response bodies, raw exceptions, credentials, IDs, and coordinates out of app logs.

## Import parking signs

For the dashboard workflow, see [Publishing parking signs](docs/IMPORTS.md). The commands below run the CLI from the backend directory.

Preview any UTF-8 parking sign CSV from the Backend directory. Use a new output directory each run.

```bash
npm run import:parking-signs -- /path/to/signs.csv --preview --out ./preview
```

ParkD matches the full header set and delimiter against JSON profiles in `sign-profiles/`. Header order can change. NYC, Austin, Seattle and San Francisco profiles are included. A new or ambiguous format writes `./preview.mapping.json` and stops before importing. Review suggested fields and fill in missing information once per source. Keep the original CSV unchanged.

- Set country (two-letter code), region, city, dataset, IANA timezone, and geographic bounds in west, south, east, north order. Use a unique dataset name per source.
- Map `columns` from ParkD field names to exact source headers. Use x for longitude or easting and y for latitude or northing. Specify `EPSG:4326` for WGS84 degrees or the source's verified proj4 definition for projected coordinates. Set decimal to a period or comma. Delimiters supported are comma, semicolon, tab and pipe. Geometry-only feeds need point extraction first.
- Map sign_code or description, preferably both. Other fields are optional. Remove incorrect guesses. Use filters such as `{"Status":["Active"]}` to allow exact trimmed source values. Missing mapped IDs and unusable coordinates go to excluded.csv.
- Keep reviewOnly true until the source is verified. Austin is a mixed inventory. Review asset and QA fields before treating any row as a parking sign. Unmapped categories stay UNKNOWN. Only assign a category to a code after verifying all its uses, for example `"categories":{"ABC":"NO_STANDING"}`. See sign-profiles.js for allowed values. Category alone never activates reminders.
- Save the reviewed file in sign-profiles/ for automatic recognition or pass it explicitly, especially when different cities share a layout. Headers alone cannot identify a jurisdiction with certainty.

```bash
npm run import:parking-signs -- /path/to/signs.csv --profile ./preview.mapping.json --preview --out ./reviewed
```

Check report.json, profile.json, signs.csv, catalog.csv and excluded.csv. Ignore partial output after errors. Source row numbers count logical records including the header, skipping blank lines. Fingerprints identify exact source content within a jurisdiction and dataset, not a permanent asset across edits. Preserve the original file for unmapped fields. Treat output as untrusted text when opening in spreadsheet software.

The CLI only publishes the built-in NYC profile. Use the admin dashboard to publish additional US sources. For live NYC import omit `--preview` as below. This also creates a timestamped preview alongside the CSV unless you specify `--out`.

```bash
npm run import:parking-signs -- /path/to/Parking_Regulation_Locations_and_Signs.csv
```

The importer streams the CSV, imports current records with valid coordinates, converts NYC Long Island State Plane coordinates to latitude/longitude, and can be safely rerun to update rows. Each sign record is keyed separately because the CSV's `order_number` is shared by multiple signs. Sign tiles and details query PostgreSQL only; no live NYC data API request is made.

The former `seed` command was removed because it force-dropped and recreated every table. Use a disposable test database for development experiments; never run destructive synchronization against production data.

## Street-cleaning reminders

Set `RESEND_API_KEY` and `PARKING_REMINDER_FROM` to a verified Resend sender, then restart the API. A continuously running API starts the reminder worker automatically. On a host that sleeps or runs workers separately, set `PARKING_REMINDER_EXTERNAL_WORKER=1` and schedule `npm run reminders:run` every minute from this directory after the API has created the reminder tables.

The worker uses New York time and starts checking at 7 p.m. local time, including during daylight saving time. It revisits active spots until midnight so cars parked later and transient delivery failures are picked up on a subsequent pass. The save response evaluates tomorrow's restriction immediately. Email goes only to the verified primary Clerk address for a car that opted in, with one email per car and deadline. Clearing or replacing a spot removes it from future checks.

The reminder parser supports simple NYC alternate-side street-cleaning schedules with explicit weekdays and single same-day time windows. It uses the linked side of the street and skips the scheduled [NYC DOT suspensions](https://www.nyc.gov/html/dot/html/motorist/alternate-side-parking.shtml) for 2026 and 2027. Set `NYC_ASP_EXTRA_SUSPENSIONS` to comma-separated New York dates to suppress additional weather or emergency suspensions. This setting must be maintained from NYC311 updates. The feature cannot determine whether a user may lawfully park under every posted rule.

## Data model

- A `User` has many `Car` records. The Clerk user ID is stored as `clerkUserId`.
- A `Car` has at most one current `ParkingSpot`.
- A `ParkingSpot` stores coordinates, parking time, an optional note and a reminder preference. A spot can omit `parkingSignId`.
- `ParkingSign` rows store imported sign records and their geographic coordinates and side of street. A parking spot can reference one sign row; nearby panels at that same location are returned together.

## API

User-specific `/api` endpoints require a valid Clerk bearer token. Published sign data is available without a token.

Write endpoints validate their request bodies and reject unknown fields, including fields inside `location`. Schema errors return `400` with an `error` summary and a `details` array. Each entry has a `field` path and a `message`.

```json
{
  "error": "Invalid request body.",
  "details": [{ "field": "location.latitude", "message": "Latitude must be a number." }]
}
```

- `GET /api/parking-state` returns a user's cars, selected car, and current parking.
- `POST /api/cars` creates a car and selects it. Send required fields `name`, `make`, `model` and optional `color` as JSON. Each field has a 100-character limit. The nickname must be unique per account, ignoring case and repeated spaces. Startup numbers duplicate legacy nicknames in creation order.
- `PATCH /api/cars/:carId` updates an owned car's name, make, model and color using the same JSON fields as `POST /api/cars`.
- `DELETE /api/cars/:carId` deletes an owned car and its current parking spot.
- `DELETE /api/cars/:carId/parking/:spotId` clears the current spot for an owned car. It returns `204` if no spot remains and `409` if the car has a newer spot.
- `PATCH /api/cars/:carId/parking/:spotId` updates the current spot's optional `note` (up to 240 characters) or `reminderEnabled` preference. Use `null` to remove the note.

- `PATCH /api/parking-state/selected-car` sets `carId` to an owned car's UUID or `null` to clear the selection.
- `PUT /api/parking-state/current` replaces the current spot for the specified car. Required fields are `carId` and `location` with numeric `latitude` and `longitude`. Optional fields are `signId`, `note`, and the boolean `reminderEnabled`. The sign and note may be `null`.
- `GET /api/parking-signs/tiles/:z/:x/:y.pbf` returns a cacheable Mapbox Vector Tile for zoom levels 16–20. Tile bounds are queried against the imported PostgreSQL coordinates; sign categories, panel counts, and street sides are encoded into the tile. The response includes an ETag and public cache headers.
- `GET /api/parking-signs/:signId` returns complete rule descriptions for a mapped sign location. The map calls this after a user taps a tile feature.
- Authenticated clients must use `POST /api/parking-signs/nearby` with a JSON body such as `{"latitude":41.88,"longitude":-87.63}`. This replaces GET to keep coordinates out of URL logs. Do not log request bodies.
- `GET /health` is a public health check.

## Profile admin dashboard

The [admin import guide](docs/IMPORTS.md) includes a preview-only exercise, field mappings and failure recovery.

Set the Clerk user's **public metadata** to include `{"role":"admin"}` in the same Clerk instance used by the app and API. Preserve unrelated metadata. Refresh the signed-in user or sign in again. The app shows **My profile → Admin dashboard** for this exact value. Organization roles and user-editable metadata do not grant access. The API reloads the Clerk user for each request and scopes each upload to its creator.

Install the updated frontend dependencies and rebuild existing native development clients for Expo Document Picker. Restart the API. Choose a UTF-8 CSV up to 512 MiB. The reverse proxy and host must also support that upload size and duration. The admin uploader recognizes known exports and estimates other US cities from up to 500 sampled rows with longitude and latitude. The offline directory in `us-places.txt.gz` is the gzip-compressed text file from the [US Census 2025 national places gazetteer](https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2025_Gazetteer/2025_Gaz_place_national.zip). Census internal points and land area provide approximate locations, not legal boundaries. Time zones come from tz-lookup. Upload one city at a time. Verify the proposed city, accepted counts, sample pins and mapping. Use Edit mapping for unresolved columns, projections, incorrect estimates or custom parking codes. Mixed inventories use a keyword and code filter. Only disable it for parking-only sources.

After approval, publication upserts the accepted rows in a transaction. Keep the city and dataset ID consistent across versions, and use different dataset IDs for distinct sources in the same city. Unique source IDs track edits. Missing or shared IDs use full-row fingerprints, so changes can create additional panels. Rows absent from a later file are retained. The original NYC profile preserves legacy IDs and requires an unchanged mapping. Other US sources display on the map but do not use the NYC reminder calendar. Map tiles and nearby queries use indexed WGS84 coordinates.

Deploy the updated client and API once, including `us-places.txt.gz` and the production dependencies. Normal startup sync adds the geographic index and SignMappings table. Allow time for index creation on large installations. New city uploads need no deployment. Custom mappings are stored in PostgreSQL on save or publication, scoped to the admin, inferred dataset, delimiter and headers. When inference fails, check any saved mapping before proceeding. Existing local mapping files are not migrated automatically.

Run this implementation on a single persistent API instance. The server keeps up to eight jobs in memory and stages files in temporary directories. Idle jobs expire at the hourly check after upload. Restarting the process loses job state and may leave temporary files. Keep the screen open for progress. Closing the page does not cancel publication. Large imports need disk space for both input and output and memory for the deduplication index. Before scaling to multiple instances, use shared storage and a durable job queue.

## Admin operations

Restart the API after updating. The normal startup sync creates the operations tables and adds nullable borough and flag fields. No separate database or new credentials are needed. Clerk public metadata role `admin` grants access to the dashboard and account management. Use a trusted admin account. The API verifies the role with Clerk for each admin request. Admins cannot change their own access. Demote another admin before suspending them.

- Reports refer to a public sign or an explicitly shared missing-sign pin. The review queue omits the reporter identifier. Approval records a review decision. Public rules change only through a separate edit or import. A review flag alone does not hide a sign.
- Active counts use distinct authenticated IDs that loaded parking state or the web map on a UTC day. The 30-day window includes today. Counts start when this code is deployed. Web map starts are client-reported and exclude editor maps. They are not billing data.
- Reminder counts use retained delivery records and recorded failed attempts. System health shows current API uptime and database reachability on a successful overview request. The error feed records route templates and event counts without request bodies.
- Publications from the dashboard or CLI capture before-images in PostgreSQL, including new-row markers. Allow additional storage for each batch. Imports made before this release cannot be rolled back. Roll back in reverse publishing order. A changed or missing row, an incomplete snapshot or a saved spot using a newly inserted sign prevents rollback. Imports serialize sign writes. Rollback also blocks parking spot writes during verification and restore. Large operations can outlast the browser request. Refresh history before retrying.
- The borough field holds the original borough for NYC and the city and state for other published US sources. Existing rows need a reimport or an edit to populate it. Sign detail and tile responses may remain cached for a minute.
- Run `npm test` for unit tests. In PowerShell, `$env:PARKD_TEST_LOCAL='1'` enables PostgreSQL integration tests with a localhost DATABASE_URL. Each database test creates and drops its own randomly named schema. Clerk writes are simulated.
