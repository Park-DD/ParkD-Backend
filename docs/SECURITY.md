# Release checks

Set NODE_ENV=production. Configure PARKD_WEB_ORIGINS with exact comma-separated HTTPS origins for the client and Clerk authorized parties, without trailing slashes. Test browser sign-in and the native token audience in QA. Local development allows localhost HTTP and explicitly listed origins.

Terminate TLS at a trusted ingress. Set PARKD_TRUSTED_PROXIES only to its specific addresses or CIDRs, restrict direct HTTP access, and have the ingress overwrite forwarded headers. No forwarded headers are trusted by default. Only GET /health accepts plaintext in production. Check HTTPS, preflight, rejected origins and health before rolling out.
