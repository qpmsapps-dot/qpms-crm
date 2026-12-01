# PR #138 — independent approval evidence, December 1, 2026

This follow-up supersedes the unresolved source-validation items in
`approved-km-adjustments-implementation.md`. Work resumed from
`9c2ee36a07cd9cdbfb339ec55a41802c2306719f` in the existing feature worktree.
The unrelated dirty root checkout was preserved. No production writes, migration,
settings changes, merge or deployment were performed.

## Exact reviewed CI compatibility

The existing `shared-integrity.v1` manifest now pins a separate
`.github/shared-manual-km-pins.json` registry. Every PR #138 source, test and
documentation blob is required by its Git content hash. The shared verifier and
shared CI workflow remain pinned in the original manifest. The UI protection
workflow is regenerated with its original transformation, retaining all independent
self-tests and subsequent protection steps. No workflow is skipped or disabled.

The integrated base `a0444e0364f3820225f224796959d67b8ce5a668` is independently
verified using its own original registries, including the previously omitted
attendance registry. Unknown bases remain rejected. New tests mutate/remove each
reviewed path, alter workflow permissions/tests, add unrelated financial/auth/mobile/
SQL paths, change the registry and make protected blobs unavailable. Existing
Training, dashboard, attendance and historical release tests remain in force.

The broader UI workflow also exposed a month-rollover defect in its existing
Deep Cleaning browser fixture: November-only records were evaluated against the
real December clock, yielding zero completion. The fixture now fixes Date to its
November reference period for both baseline and candidate; timers and all existing
assertions remain unchanged. No Deep Cleaning application logic was changed.

## Financial controls and reconciliation

| Check | Evidence and result |
| --- | --- |
| Authoritative rate | RPC reads and locks the selected completed payable attendance in the source month; browser rate/actor fields cannot override it. The rate is snapshotted in the immutable receipt. UI requires explicit rate selection. Production canonical code uses saved attendance `rate_per_km`; no profile rate column was found. Finance must still independently verify the actual selected rate/reference. |
| Signed calculation | Positive/negative/precision/mixed-rate unit tests plus executed PostgreSQL tests. Reimbursement impact is rounded signed KM × saved rate. Preview rounding also matches PostgreSQL's half-away-from-zero rule for fractional-rate deductions. |
| Duplicate submissions | Independent concurrent sessions with identical employee/reference/payload produce one row and one replay; changed payload conflicts. |
| Recovery coexistence | Monthly baseline adds approved October credits and only unapplied incremental credits. Applied credits are already in attendance and are excluded. Manual reporting enables the matching recovery projections so RPC/report totals agree. |
| Payment month | October source correction posts to November/December payment month; settlement overlap rejects a paid target period. Original paid attendance and settlement records remain unchanged. |
| Recalculation | Append-only manual ledger is independent of GPS calculations. New AFTER trigger checks the financial month after attendance changes and rejects underflow. GPS-only updates remain permitted. Independent simultaneous recalculations cannot jointly overdraw a deduction. |
| Concurrency | Native PostgreSQL 17.6 with independent connections tested duplicate races, competing deductions, concurrent settlement insertion and competing recalculations. Posting takes attendance SHARE lock before month advisory lock to avoid inverted lock order with attendance DML. Locks are transaction-scoped; rare manual posting briefly blocks attendance DML and needs release latency review. |
| Audit | Immutable before/after totals, source/payment month, saved rate/attendance, submitting approver, reference authority, reason and reference. Reversal appends an opposite receipt; restricted API/UI expose provenance. |
| Totals and exports | State and consolidated datasets reconcile to employee rows. Applied recovery credits appear once. Excel workbook is parsed back and PDF text is extracted to verify final amounts. Ticket/parking/other transport subtotals remain unchanged by manual distance adjustments. Restricted approval/source details are excluded from financial export columns. |

The manual ledger has no direct browser grants. Service role has SELECT and
EXECUTE on the authorized RPC, without direct INSERT/UPDATE/DELETE/TRUNCATE.
RLS and function grants are exercised in disposable PostgreSQL tests.

## Production compatibility — measured read-only this run

Connected project: `QPMS CRM Production`, ref `ubawkjdbtickdlrgkulz`, PostgreSQL
17.6.1.127. Catalog queries confirmed the required attendance, profile, settlement
and recovery columns/types. Manual ledger/RPC and migration version were absent.
Existing October/incremental/canonical/scope preservation triggers were inspected
and are not replaced by this migration.

Aggregate snapshot: 4,953 incremental credits were marked applied, zero unapplied;
zero approved October recovery entries. No employee coordinates, tokens or individual
payment records were fetched. This snapshot is compatibility evidence, not permission
to migrate or proof of an individual employee's approved rate or unpaid correction.

The migration now also depends on the two existing recovery tables and adds
`zz_manual_km_preserve_payable`; it does not replace any installed preservation
trigger or update existing reimbursement rows. Its catalog prerequisites exist at
the measured snapshot. Recheck the migration ledger/contracts immediately before
any independently authorized release; do not rerun an installed migration.

## Reproducible validation

Measured local results: **185** financial/attendance/KM tests, **7** native
PostgreSQL tests, **271** shared-integrity/protection tests, **92** retail
regression tests and **4** browser tests passed, with zero failures or skips in
those runs. Backend/JSX syntax and whitespace checks also passed. Production
preflight found no expected function/trigger name collisions, confirmed all three
database roles and confirmed browsers cannot CREATE in the public schema.

- Financial/attendance/KM suite: the explicit fourteen test files in
  `.github/workflows/approved-km-adjustments.yml`, run with `node --test`.
- Native independent sessions: `MANUAL_KM_NATIVE_POSTGRES=1 node --test
  backend/tests/approvedKmAdjustmentNativePostgres.test.js`; tool/bin/output paths
  are explicitly isolated by the native helper. No environment files are loaded.
- Browser: `npx playwright test --config tests/browser/manual-km.config.js`.
  Actual FOActivities employee detail is bundled with synthetic loopback URLs,
  no environment files and a synthetic session; all non-loopback requests are
  aborted. Four tests passed. Download transport is mocked; workbook/PDF content
  is independently validated by backend export tests.
- Integrity: `node .github/sharedIntegrity.mjs
  a0444e0364f3820225f224796959d67b8ce5a668 --working-tree`, plus the exact shared CI
  test command. Check GitHub results for the final pushed SHA.

Local outputs were generated outside the feature checkout. Initial unsuccessful
browser attempts and runtime artifacts were retained under
`D:/QPMS_CRM/artifacts/manual-km-pr138-20261201`; later outputs use the OS temp folder.

## Independent approval and deployment decision

**NO-GO for deployment until independent release approval and authenticated staging
acceptance.** The connected browser had only `about:blank`; no authenticated
production/staging session was available. Production does not yet have this feature's
migration, and this task does not authorize deployment to create such a session.
Synthetic browser success must not be represented as authenticated production
acceptance. An approved staging environment/operator must apply the reviewed
migration there and verify real JWT/profile authorization, saved rate/reference,
submission/retry/audit and full-month PDF/Excel totals before production release.

Finance owns approval/reference/rate acceptance; the database/release owner owns
the migration/grant/trigger and lock-latency review; the independent QA/release
reviewer owns authenticated acceptance and final CI review. These are the remaining
external approval/acceptance gates, not actions performed by this development task.

Both posting/reporting feature flags and explicit emergency-pause release remain
required. No flags were changed. Reports with adjustments require complete payment
months and All Status; attendance-status subsets are rejected rather than silently
omitting or misallocating monthly adjustments. The separate legacy operational
attendance export retains its prior scope.
Use **Export Reimbursement Excel** or **Export Travel Claim PDF** for state and
consolidated financial reimbursement totals.
