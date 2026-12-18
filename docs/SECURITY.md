# Release checks

## Retention job

Before rollout choose retention periods and provision a separate unprivileged PARKD_RETENTION_ROLE during migration. Set RETENTION_DATABASE_URL only on a daily scheduler running npm run retention:run. Start in dry run. Check aggregate counts and recovery backups, then set PARKD_RETENTION_APPLY=1 on that scheduler to enable deletion. Unset it to stop deletion. Deleted data requires backup restoration.

PARKD_VISIT_DAYS defaults to 30 UTC calendar days including today. PARKD_DELIVERY_DAYS and PARKD_CLOSED_REPORT_DAYS default to 90 days. Valid range is 30–3650 days. Closed reports age from their last update. Delivery dashboard totals reflect retained history. No deletion of open reports, current parking sessions, account records, admin audit trails or rollback snapshots. Decide separate backup and audit retention before rollout.

## Imports

Per API instance allow eight jobs and two concurrent staging workers. Each admin gets four jobs and one worker. A job allows 512 MiB input and 1 GiB of CSV output, one million rows, 256 columns, 64 KiB parser records and 16K characters per field. Worker old space is limited to 512 MiB. PARKD_IMPORT_TIMEOUT_MS defaults to five minutes for upload and staging separately. Use a private per-instance temporary volume with disk limits. Expired v2 folders are reclaimed on startup after 24 hours. Existing pre-upgrade temporary directories need operator review. Publication stays transactional.

## Database rollout

Provision a fresh runtime login without ownership, inherited owner membership, schema CREATE, CREATEDB or CREATEROLE. PostgreSQL 15+ public schema defaults are assumed. Use a distinct migration job with MIGRATION_DATABASE_URL set to the schema owner and PARKD_RUNTIME_ROLE set to the login name. Back up first and run npm run db:migrate in a maintenance window. The command uses existing idempotent upgrades and grants the application table privileges. Re-running grants does not revoke old privileges. Never inject migration credentials into the API, importer or worker.

Run production with NODE_ENV=production and DATABASE_URL set to the runtime login. Startup validates privileges and schema without DDL. Development keeps startup sync. For rollback keep the upgraded schema and restore the previous compatible build after testing. Do not grant ownership back to the API. The isolated migration suite requires disposable CREATEDB and CREATEROLE permissions.

Enable Clerk MFA and enroll administrators before rollout. Verify the signed session token contains both fva values. All admin access requires verified first and second factors. All admin writes require both under 15 minutes old. Sign in again before a long import or sensitive change if needed. Missing claims deny access. Existing non-admin parking calls are unaffected.

Set NODE_ENV=production. Configure PARKD_WEB_ORIGINS with exact comma-separated HTTPS origins for the client and Clerk authorized parties, without trailing slashes. Test browser sign-in and the native token audience in QA. Local development allows localhost HTTP and explicitly listed origins.

Terminate TLS at a trusted ingress. Set PARKD_TRUSTED_PROXIES only to its specific addresses or CIDRs, restrict direct HTTP access, and have the ingress overwrite forwarded headers. No forwarded headers are trusted by default. Only GET /health accepts plaintext in production. Check HTTPS, preflight, rejected origins and health before rolling out.
