# Rule rollout

## Seattle

[SDOT field dictionary, pp. 2–3](https://www.seattle.gov/Documents/Departments/SDOT/GIS/Street_Signs_OD.pdf) and [Parking Signs layer](https://services.arcgis.com/ZOyb2t4B0UYuYNYH/arcgis/rest/services/Parking_Signs/FeatureServer/0). The layer confirms EPSG:2926 and has no weekday domain. The dictionary's weekday examples conflict with the observed 1–7 ranges. Only Sunday and Monday single-day windows are supported for noncustom R7-NPX panels with matching category and no qualifiers. The [SDOT sign legend](https://www.seattle.gov/documents/Departments/SDOT/BikeProgram/Ballard%20Bike%20Study/30_Design/Bike_Route_Study_30percent_Plans_2024-07-05.pdf#page=91) illustrates a timed NPX restriction. Never borrow its example hours.

Keep source codes and validated minute offsets in provenance for review. Missing custom flags, extra text and field notes need human interpretation. Do not submit a category description by itself to the text-only AI adapter. Confirm day numbering, range inclusivity and end-of-day semantics with SDOT before automating recurring ranges.

## Austin

[City field dictionary](https://data.austintexas.gov/api/views/ggnk-3ykn.json) for [Roadway Sign Assets](https://data.austintexas.gov/d/ggnk-3ykn). The message describes the panel, MUTCD code corroborates it and facing describes orientation. Do not infer arrows from facing or join separate panels by location. The numeric status domain is unlabeled. Restrict detection to the sample's QC-complete status 1 cohort with no removal date. Status alone never establishes a rule. Exact no-parking and pay-to-park panels without hours are type-only. Tow plaques and qualifiers stay unknown. Only explicit unconditional anytime wording yields a schedule.

The report's classifiedOnly count is a subset of unresolved. An inferred category is retained in provenance for review. It cannot set an all-day color or schedule a reminder.

San Francisco monthly cleaning uses weeksOfMonth for ordinal weekdays, e.g. [1,3] means first and third. Deploy a client that displays ordinals before publishing these records. Seattle day and time codes are preserved verbatim for review pending confirmation of their semantics. A category, arrow or standalone tow-away panel cannot establish a precise schedule.

Reminders reuse the current spot, opt-in and email ledger. Only NYC street cleaning with a supported suspension calendar is eligible. Overnight starts use the posted start day. A corrected deadline can generate a new email. Flagged or unresolved imported panels on the same side suppress precise reminders. The worker rechecks current data each pass. No new location history is collected.

The admin router accepts an injected provider with predict(text, { signal, maxCents }) and a positive integer maxCents per request. Set budgetCents per upload. Defaults are disabled. Only the first ten unresolved panels are sampled, with at most two attempts each. No provider receives coordinates or raw rows. Review data handling, per-account limits and contract pricing before enabling any live adapter. Approval accepts current server-generated tokens only. Unselected suggestions expire with the job. Publication logs approved fingerprints and rules with the actor and batch.

Audit at 0225b04 and client 7c4e3ca. Neither checkout included PARKD_ROADMAP.md or CI workflows. Follow the supplied implementation order. Austin and SF mix parking and unrelated assets. Seattle uses projected feet and separate schedule fields. Keep unsupported formats unresolved. Existing staging hashes full rows, keeps separate panels and excludes exact duplicates. Reuse its identity and reporting, the admin publication transaction, snapshot rollback, current spot per car and email delivery ledger.

Startup adds nullable rule and provenance JSONB columns. Existing rows keep their original text. A null rule on a new import means unresolved. Schedule days run Sunday 0 through Saturday 6. End before start crosses midnight. Verify with npm test and the opt-in database checks in MAINTENANCE.md. PARKD_TEST_MIGRATION=1 additionally needs a disposable localhost role with CREATEDB. It exercises fresh sync, a populated upgrade and rollback of a legacy batch.

For recovery stop writers, reverse affected imports newest first with the upgraded API before reverting application code. Retain the additive columns. Old code cannot validate new snapshot digests or maintain parsed rules, so keep import and edit endpoints offline until upgraded again.
