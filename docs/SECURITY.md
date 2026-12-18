# Release checks

Enable Clerk MFA and enroll administrators before rollout. Verify the signed session token contains both fva values. All admin access requires verified first and second factors. All admin writes require both under 15 minutes old. Sign in again before a long import or sensitive change if needed. Missing claims deny access. Existing non-admin parking calls are unaffected.

Set NODE_ENV=production. Configure PARKD_WEB_ORIGINS with exact comma-separated HTTPS origins for the client and Clerk authorized parties, without trailing slashes. Test browser sign-in and the native token audience in QA. Local development allows localhost HTTP and explicitly listed origins.

Terminate TLS at a trusted ingress. Set PARKD_TRUSTED_PROXIES only to its specific addresses or CIDRs, restrict direct HTTP access, and have the ingress overwrite forwarded headers. No forwarded headers are trusted by default. Only GET /health accepts plaintext in production. Check HTTPS, preflight, rejected origins and health before rolling out.
