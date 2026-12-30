# MIS field .38 — review only

CRM baseline 3ed6462942c50dd1cd068dd05ff6e139d0d6824f; FO baseline 18f78af7699e8872e35c39756d1f6b3171c119f5; original increment 7 archive SHA256 68c8a7357ee3c62f4fb6624f1897a459ae2f2c0c75023873d9b36f0a89bf8df5.
No production migration, deployment, activation, identity grant, or signing has occurred. This folder is not an automatic migration directory.

Role-specific mobile scope: HK MIS HK Training and independent Deep Cleaning; MEPC/OOS MIS MEPC Training only. Own duty, visits, GPS, travel legs and claims reuse normal FO ledger and canonical End Day calculations, never new client-computed reimbursement. Existing FO and manager admission remains unchanged. No direct inspection, audit, MoM, add-site, cross-state permissions or broad storage grants. Existing explicit assignment revision and state scope enforced. Existing disabled or unassigned accounts remain unavailable; no OOS assignment exists currently.

SQL proposal ordering, **disposable reviewed schema only**, not instructions to execute in production:
1. retail_mis_field_scope_review.sql
2. retail_mis_training_db_review.sql
3. retail_mis_checkin_receipt_review.sql
4. retail_mis_training_receipt_guard_review.sql
5. retail_mis_deep_cleaning_independent_review.sql
6. retail_mis_central_login_review.sql
7. retail_mis_direct_field_integration_review.sql
8. retail_mis_field_transition_integrity_review.sql
9. retail_mis_user_channels_review.sql (additive service-only User Management wrappers; no existing RPC replaced)

New database control defaults OFF; no entitlement rows seeded. Unconfigured users retain old authorization and My Travel behavior. Configured identity (by prior auth ID or current profile binding) fails closed when disabled, revoked, changed or control disabled. Do not activate with any old open My Travel day. Do not delete entitlements to roll back: hold new starts and review old/new open days and unsent GPS/evidence/claims first. Revoke new specific access only after orderly synchronization of open field days, then use version-controlled rollback reviewed against real native database, preserving all financial records and receipts. Never run proposal against production simply to test.

Synthetic tests: in this directory install exact package-lock in test-only scratch then run node --test scope_fixture.test.mjs training_fixture.test.mjs checkin_fixture.test.mjs training_receipt_integration.test.mjs cleaning_fixture.test.mjs direct_field_fixture.test.mjs. 24 passed including default-off/unconfigured legacy, revoked, changed auth, owner/state scope, training receipts, independent cleaning, direct inspection denial. In backend run node --test tests/retailMis*.test.js (38 passed in isolated Express route/service tests). These do not replace full repository tests, native full-schema integration, actual authenticated role testing, device GPS/claims and canonical KM verification, or existing .37 regressions.

On approved test environment separately validate no pre-existing policy changes for unconfigured identities and full native SQL compatibility before deploying backend. Build v1.0.38 with versionCode at least 2026121604, greater than every installed/tester and verified same-package APK. Preserve exact .37 tracking/build flags and disabled legacy MIS pilot; field workspace is from current verified server grant, not a flag. Run complete Flutter tests/analyze and report any reproducible baseline failures; sign with secure original signer only. Test actual role accounts (authorized test identity without employee password) and Monish navigation separately. No staff distribution or production deployment until explicit checks and approval.

### User Management channels (same live database)
Mobile Access uses an explicit boolean admin intent, never a raw profile flag alone. The new user-save wrapper calls the existing assignment/profile RPC within one transaction and writes the existing proposed entitlement table. No identities seeded, field control remains off, Central MIS excluded from this editor. A new MIS invite begins mobile-off; only a deliberate enabled request after global approval is saved atomically with verified official assignment. Web-only edits preserve valid existing mobile grants on identical role/identity/state sets despite legacy revision increment; explicit revoke or changed scope disables the retained configured row without fallback. An active FO/legacy duty must finish and sync before a real enrolment/revocation/reassignment, not before ordinary Web Access edits. Existing legacy FO/manager cohort paths untouched.

Preflight exact existing service-role-only RPC definition MD5 fingerprints (normalized CRLF): rpc_retail_mis_assign f5dabe00790396f1331315996c1c40b9, rpc_retail_mis_assignments 6db4682cad082d848adc362c579845d0, rpc_retail_mis_user_save b8de038fc5ec0fbf0131c36594cb9ec2. No existing RPC bodies or ACLs replaced. Additional wrappers roll back independently by dropping only rpc_retail_mis_user_save_channels_v1, rpc_retail_mis_assignments_channels_v1 and rpc_retail_mis_user_contract_channels_v1, after reverting backend callers; data/entitlement history retained. New unit and native fixtures are review-only and use the established CI workflow. Full authenticated handset integration is not established by these fixtures. No extra environment or customer data required or created.
