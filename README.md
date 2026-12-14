# Parking API

The Express API is the source of truth for parking data. It verifies Clerk session tokens and associates each record with the authenticated Clerk user.

## Project structure

- `app.js` configures Express, Clerk authentication, public sign routes, and startup.
- `request-logging.js` decides which completed requests appear in the API terminal.
- `routes/parking.js` implements authenticated car and parking operations.
- `routes/parkingSignTiles.js` serves public vector tiles and parking-sign details.
- `models/` defines the Sequelize tables, relationships, and compatibility sync.
- `import-parking-signs.js` streams and imports the NYC sign CSV.
- `parking-sign-classification.js` categorizes sign panels for map styling.
- `test/` contains the Node test suite.

The backend directory has its own `.gitignore`. Keep `.env`, `node_modules/`, and uploaded car photos out of commits.

## Configuration

Copy `.env.example` to `.env` and set these required values:

- `DATABASE_URL`: PostgreSQL connection string used to store parking data.
- `CLERK_PUBLISHABLE_KEY`: publishable key for the same Clerk application used by Expo.
- `CLERK_SECRET_KEY`: server-only key used to verify Clerk sessions. Never put it in the Expo app.
- `PORT` (optional): HTTP port; defaults to `3000`.

On startup, a single line lists the names of any missing settings. The app adds the parking tables and updates the existing `Users` table for Clerk-linked accounts when it starts.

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

Import the supplied NYC parking-sign CSV into PostgreSQL before using nearby sign lookup:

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
- A `ParkingSpot` stores the parked coordinates and time; its `parkingSignId` is optional for private or off-street parking.
- `ParkingSign` rows store imported NYC sign records and their geographic coordinates and side of street. A parking spot can reference one sign row; nearby panels at that same location are returned together.

## API

User-specific `/api` endpoints require a valid Clerk bearer token. Public NYC sign data is available without a token.

- `GET /api/parking-state` returns a user's cars, selected car, and current parking.
- `POST /api/cars` creates a car and selects it. Send `name`, `make`, `model`, and `color` as multipart form fields and an optional `image` file (JPEG, PNG, WebP, HEIC, HEIF, AVIF, or GIF; maximum 5 MB). Name defaults to the make and model.
- `PATCH /api/cars/:carId` updates an owned car's name, make, model, color, and optional photo using the same multipart fields as `POST /api/cars`.
- `DELETE /api/cars/:carId` deletes an owned car, its current parking spot, and its uploaded photo.
- `DELETE /api/cars/:carId/parking/:spotId` clears the current spot for an owned car. It returns `204` if no spot remains and `409` if the car has a newer spot.
- `PATCH /api/cars/:carId/parking/:spotId` updates the current spot's optional `note` (up to 240 characters) or `reminderEnabled` preference. Use `null` to remove the note.
- `GET /api/cars/:carId/image` returns an owned car's uploaded photo and requires authentication.

Car photos are currently stored on the backend filesystem in `uploads/car-images`; back up that directory with the database. Move the image storage adapter to cloud object storage before deploying to hosts with ephemeral filesystems.
- `PATCH /api/parking-state/selected-car` selects an owned car. Body: `{ "carId" }`.
- `PUT /api/parking-state/current` saves the current spot and replaces the user's prior current spot. Body: `{ "carId", "location": { "latitude", "longitude" }, "signId" }`; `signId` may be `null`.
- `GET /api/parking-signs/tiles/:z/:x/:y.pbf` returns a cacheable Mapbox Vector Tile for zoom levels 16–20. Tile bounds are queried against the imported PostgreSQL coordinates; sign categories, panel counts, and street sides are encoded into the tile. The response includes an ETag and public cache headers.
- `GET /api/parking-signs/:signId` returns complete rule descriptions for a mapped sign location. The map calls this after a user taps a tile feature.
- `GET /api/parking-signs/nearby?latitude=...&longitude=...` remains available to authenticated clients as a center-radius lookup.
- `GET /health` is a public health check.
