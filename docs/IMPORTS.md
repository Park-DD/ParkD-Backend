# Publishing parking signs

Use **Admin dashboard → Data imports** to add one US city at a time. Keep the original export and record its source, download date and dataset ID. These details matter on the next update because a change of identity can create a second set of pins.

## Try a preview without publishing

Save the following as a UTF-8 file named `chicago-preview.csv`. The coordinates and signs are synthetic test data. Use a development account and stop at review.

```csv
Sign ID,Street Name,Latitude,Longitude,Sign Text
100,Example St,41.8781,-87.6298,NO PARKING ANYTIME
100,Example St,41.8781,-87.6298,NO PARKING ANYTIME
101,Example St,41.8782,-87.6300,STOP
102,Example St,41.8783,-87.6301,NO STANDING ANYTIME
```

1. Choose **Choose CSV**. With a fresh mapping, expect Chicago, IL and `America/Chicago`.
2. Check for four rows read and two accepted. The identical row counts as `exact_duplicate`. The stop sign counts as `not_recognized_as_parking`.
3. On web, switch between sample pins and check street placement. The sample contains up to the first five accepted rows. It cannot establish coverage of an entire city.
4. Choose **Start another upload** to discard the preview. A preview alone never changes public signs.

## Review a real source

| Check | What to look for |
| --- | --- |
| Place | Confirm city and state against the publisher. An adjacent suburb can be closer to the sample than the city center. |
| Dataset ID | Reuse the same ID for updates. Assign different IDs to independent feeds in the same city, even if the suggested IDs match. |
| Coordinates | X is longitude or easting. Y is latitude or northing. Bounds always use degrees in west, south, east, north order. |
| Projection | Use `EPSG:4326` for longitude and latitude in degrees. For projected data, use a definition supported by the server and check a known intersection. |
| Panels | Inspect sign code, description and street. A generic category may omit the actual time restrictions. Verify the original source before trusting the displayed summary. |
| Coverage | Compare accepted and excluded counts against the source. The parking filter uses keywords and codes and can miss local abbreviations. Only include all sign types for a parking-only export. |

Use **Edit mapping** to correct a suggestion, then preview again. An unfamiliar projection, mixed cities or a file containing only polygon geometry may require preparation outside ParkD. Never invent point locations from sign counts.

### Known exports

| Profile | X and Y | What makes this source different |
| --- | --- | --- |
| [NYC](../sign-profiles/nyc.json) | `sign_x_coord`, `sign_y_coord` | Uses its original projection and legacy panel keys. Editing this mapping disables publication. |
| [Seattle](../sign-profiles/seattle.json) | `x`, `y` | Washington North, US survey feet, `EPSG:2926`. Some location descriptions have literal quotes. Rows without trailing coordinates are excluded. |
| [Austin](../sign-profiles/austin.json) | `longitude`, `latitude` | Accepts the matching display-label headers too. The profile filters removed assets. The inventory includes other road signs. |
| [San Francisco](../sign-profiles/san-francisco.json) | `point_x`, `point_y` | Uses `asset_id`, `legend` and in-service filters. The parking filter also considers `sign_category`. |

### Publishing and checking results

Select **Publish to live map**, review the count and choose **Confirm publication**. Keep the page open. When it finishes, check **Import history** for the time, actor, count and import ID. In **Signs & map**, search for the city or a sample street. On the driver map, enter parking mode and zoom to level 16 or higher. Allow up to a minute for cached tiles and details to refresh.

Publication updates matching rows and inserts new ones. It retains records missing from the latest file. Review removals separately. An admin review flag does not hide a pin. Public map coverage and NYC reminder eligibility are separate.

## Recover from a failed import

| Symptom | Next step |
| --- | --- |
| Blank source details | Confirm separate coordinate columns and one city per file. Provide missing metadata in the form. |
| CSV quoting or column count error | Inspect the reported physical line and preceding record in a text editor. A quoted field can span lines. Check delimiter, escaped quotes and embedded commas. |
| Nearly all rows outside bounds | Check X/Y order, units and projection before changing the bounds. |
| No accepted rows | Inspect the exclusion breakdown. A mapped source ID must be populated. At least a code or description must be present on each accepted row. |
| Upload rejected | Check the 512 MiB limit, UTF-8 header names, proxy request limit, request timeout and admin access. |
| Lost connection after approval | Check job status or import history before repeating the operation. Closing the tab does not cancel a running transaction. |
| Expired job | Upload the original again. The server retains jobs in memory and checks for idle jobs hourly. Restarting it loses those jobs. |
| Wrong data published | Stop further imports and sign edits. Identify the latest active batch in history and check whether rollback is available. |

**Rollback** is global across cities. Only the newest active import can be reversed. A later edit, a missing row, an incomplete snapshot or a saved spot linked to a newly inserted sign blocks the entire operation. Investigate a conflict before proceeding. Preserve users’ saved spots. A rollback restores sign rows and leaves saved mappings in place.

## Maintainer notes

[Header detection](../sign-profiles.js) checks exact profiles before suggesting aliases. [City inference](../detect-city.js) examines up to 500 records within the first 512 KiB. It uses the local [2025 Census places directory](https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.2025.html), sample medians and approximate place size. A suggested place is an estimate. If the sample is ambiguous, the form stays editable.

[Staging](../stage-signs.js) converts coordinates to WGS84 and streams results to a private job directory. The report counts logical CSV records, excluding the header and blank lines. Exact duplicates use a hash of the source scope and sorted header/value pairs. The set of seen hashes, source IDs and code catalog grow with the file.

[Publication](../import-parking-signs.js) writes batches of 2,000 inside one [tracked transaction](../sign-history.js). For new US sources the identity includes country, region, city and dataset. A unique asset ID allows corrected text or coordinates to update the same row. Shared pole IDs and unmapped IDs fall back to the full row fingerprint. A changed field or a change in ID uniqueness can therefore produce another panel. The map groups panels by position, so a marker count can differ from a row count.

### HTTP lifecycle

All paths below are relative to `/api/admin/imports`. Use the same authenticated administrator throughout. The server checks ownership on every job request.

| Request | Result |
| --- | --- |
| `POST /` with raw `text/csv` | Returns `id`, `profile`, `fields`, `recognized`, `inferred` and `saved`. |
| `POST /:id/preview` with `{"profile": …}` | Returns 202 and begins staging. Send numeric bounds and preserve the header list and delimiter. |
| `GET /:id` | Poll while `staging` or `publishing`. Read `report`, `rows` and `live` when `ready`. On `failed` inspect `error`. |
| `POST /:id/save` | Saves an eligible custom mapping after a nonempty preview. Returns 204. |
| `POST /:id/approve` | Publishes the last staged file. A 202 means accepted for processing. Wait for `published`. |
| `DELETE /:id` | Discards an idle job. Busy jobs return 409. This does not roll back sign data. |

The [CLI preview](../README.md#import-parking-signs) is useful for inspecting every rejected row. The dashboard adds city inference and parking filtering for publishable non-NYC sources, so CLI counts can differ. Use the dashboard preview as the final publication check.
