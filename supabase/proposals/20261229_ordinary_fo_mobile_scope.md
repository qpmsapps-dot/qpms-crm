# Ordinary FO mobile access – controlled review only

The FO checkpoint `18f78af7699e8872e35c39756d1f6b3171c119f5` expects the server's mobile capabilities. The existing live resolver is a narrow pilot registry, not an ordinary FO role resolver. The signed 1.0.37 controlled APK therefore rejected an active normal FO. The Build 31 archive `cf3a7b32b957df72d3673dc758854bfce187e674` is not a safe replacement: it omits 56 current app source files, including the Site Visit history index and MEPC workflow. It also previously reused a cached user after explicit profile denial.

## Proposed lane

- Default off. `RETAIL_ORDINARY_FO_MOBILE_IDENTITY_HASHES` is a server-owned explicit controlled-cohort allowlist of SHA-256 auth/profile identity pairs. No identities, tokens or credentials belong in Git. No cohort membership may be inferred from a client or from a pilot denial.
- Existing JWT middleware and service-role profile lookup remain unchanged. Check active, mobile-enabled Retail FO role, matched identity, explicit known state, no demo/read-only profile. The service-role-only SQL reads the private pilot registry (including expired records), verifies unique auth and normalized employee identity, and checks the live HK category policy. Existing pilot records use the existing resolver unchanged, including denial.
- Self-only attendance, GPS/KM tracking, claims creation, site visits, Activities and Deep Cleaning presentation permissions reflect the existing ordinary FO workflows. HK is conditional on the existing category policy; no MEPC, OOS, MIS, management, admin, cross-state, or web privileges are added. Generic AP remains held for authoritative state scope validation. The unimplemented mobile-access travel/own endpoint is not advertised.
- Do not change existing RLS, upload, finance, rate, location or checkout rules. The client continues to enforce its short-lived permission snapshot, and server APIs/RLS remain authoritative for every data access. No SQL or production environment changes made in this review.

## Verification and release gates

51 Node tests passed, including existing legacy/Standalone checks and synthetic mounted HTTP positive, negative and revocation tests. 17 isolated PostgreSQL checks passed using PGlite 0.3.14, including uniqueness, disabled account, category, current/expired pilot separation, anon/authenticated denial and service_role-only execute. Run the companion .mjs in an isolated test environment with PGlite installed, or set PGLITE_MODULE to the locally installed package module path. This is a synthetic in-memory database, not a production connection.

Before any deployment: confirm exact approved cohort, real live policy dependencies, unchanged legacy pilot outcomes, and external CI. Apply the reviewed SQL only after approval and record its checksum; deploy code with an empty cohort; verify existing behavior before separately enabling one authorized ordinary test user. Test fresh sign-in, disabled account, Activities/HK topics and photos, Start/End Day, GPS, claims, and state-bound store selection without harming live employee records. MEPC manager flow and any other role extensions are separate. No staff rollout before successful handset testing.

Rollback: unset the cohort configuration and verify existing pilot behavior; the new read-only SQL has no effect on existing application tables. If necessary, remove the new RPC through a separately approved rollback after dependency checks. No app changes or APK published in this backend review.
