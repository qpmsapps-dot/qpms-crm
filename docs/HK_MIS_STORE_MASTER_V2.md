# HK-MIS Store Master V2

Base: `7832afa3a750878fc0d333cb23a534a9baf94a8d`. Dedicated branch:
`feature/hk-mis-store-master-v2`. Development only; no production migration,
assignment changes, merge or deployment is authorized by this PR.

## Business and permission contract

The owner's Phase 2 requirements dated 3 December 2026 authorize direct,
audited Store Master saves by active explicitly assigned `MIS_HK` accounts.
This is direct business authorization, not independent checker approval.
Both HK and MEPC allocations may be changed. Other HK module mutations remain
denied by the existing router middleware. Generic Unified Management, import,
financial, GPS, FO assignment and platform `store_master` permissions are not granted.

| Action | HK-MIS |
| --- | --- |
| Scoped active/inactive reads, curated details/history, filtered export | Allowed |
| Create identity-only store; edit name, city, format | Direct authorized save |
| Deactivate/reactivate same identity | Immediate, reason required |
| HK/MEPC number, zero or explicit NULL | Independent current-Kolkata-month revisions |
| Earlier current-month effective date | Explicit selection and confirmation |
| Previous-month AOP | Pending proposal; existing independent review/apply, QPMSADMIN required |
| Future-month direct changes, code/geography changes, permanent delete | Denied |
| Other HK module writes or broad Unified access | Existing denial retained |

States come from the existing bound `retail_mis_assignments` record, not profile
geography or caller claims. `AP`/`TN-PY` are view filters requiring both explicit
grants. Stored regions remain AP-1/AP-2/TN/PY/KA/KL/TG. Assignment normalization
preserves PY for HK; other MIS roles retain their existing TN/PY consolidation.

## Implementation

- Existing authenticated MIS mount, scoped services and `useModalFocus` reused.
- One Store Master page; Add/Edit and Details drawers; immediate lifecycle dialogs.
- `/api/reliance-retail/mis/store-master` provides paginated reads, details,
  all-matching curated export, direct save and historical correction requests.
- SQL checks the profile/auth/employee/role/active assignment tuple again.
- Only the service role may execute the public V2 RPC. Its helper functions are
  private; no browser table privileges or RLS bypass are added.
- Mutations serialize with the existing ownership/AOP locks in the same order,
  lock the target store, reject stale baseline tokens and bind retry IDs to the
  exact payload and actor. Store/AOP/upload/audit changes are one transaction.
- Store creation reuses IDENTITY_ONLY and the installed ownership consistency
  check. Its legacy `approval_id` slot points to the actual direct-authorization
  audit receipt, never an invented independent reviewer. `source_sha256` hashes
  the submitted source payload. Existing import approval proofs are unchanged.
- AOP values are validated before numeric(14,4) insertion: omitted means retain,
  JSON NULL means clear, numeric zero remains zero. No silent rounding.
- Only intersecting versions are split. Combined versions preserve the other
  category and existing provenance, prefixes and future intervals. No bulk
  rewrite of production AOP is performed.
- The monthly resolver honors explicit class NULLs. Explicit clears do not
  reactivate November state fallback. Historical finite corrections restore the
  subsequent allocation. Attendance credit, weekly-off and November rules are unchanged.
- Direct-save audit records contain the real actor/role, store, region, reason,
  timestamp, before/after values, effective date, request ID and receipt.
- Historical requests enter `retail_provisional_proposals`. Existing review and
  apply remain independently controlled; historical V2 application requires
  recorded QPMSADMIN acceptance. The frontend never reports a request as applied.
- Fault Tracker has an explicit inactive-store read-only history option.
  Operational defaults, state/store grants and inactive-store write denial remain.

## Verification commands and environment

Run from this isolated checkout with no production environment files or tokens:

```text
RUN_HK_STORE_POSTGRES=true node --test backend/tests/retailHkStoreMasterV2.test.js tests/retailHkStoreMasterExport.test.js
node --test backend/tests/retailMisAccess.test.js backend/tests/retailMisMountedAuth.test.js backend/tests/retailHkMisStandard.test.js backend/tests/retailMonthlyAop.test.js backend/tests/retailAttendanceReportScope.test.js backend/tests/faultTrackerStoreScope.test.js backend/tests/retailMisIssue139.test.js
npm run build
npx playwright test --config playwright.hk-store-master.config.js
```

Native tests use cached/free `postgres:17`, `--network none`, tmpfs storage and a
synthetic database. Browser tests use the actual React page, Express service and
PostgreSQL RPC with a synthetic local authentication provider. They do not prove
hosted Supabase JWT/UAT acceptance. No production connection is used.
The new GitHub workflow runs native tests, existing scope regressions, lint,
build and browser acceptance. Existing workflows and branch protections remain.

Screenshots in `outputs/hk-store-master-v2-20261203/` show KL, All AP, AP-1,
AP-2, Add/Edit, lifecycle confirmations, Details/history and tablet layout.
Every screenshot contains synthetic data. No production workbook is exported.

### Measured development results (3 December 2026)

| Check | Result |
| --- | --- |
| Store Master, native PostgreSQL, MIS authorization, monthly AOP, Fault Tracker and Excel suite | 62 passed; 0 failed; 0 skipped |
| Existing Deep Cleaning, module reporting, FO self-read, Unified and Training regressions | 85 passed; 0 failed; 3 skipped |
| Existing import validation, navigation and review export regressions | 11 passed; 0 failed; 2 skipped (source workbooks unavailable) |
| React / Express / native RPC browser acceptance | 3 passed |
| Existing standard HK workspace browser scope | 1 passed; authorized narrow Store Master navigation asserted; administrative routes remain absent |
| Scoped ESLint and `git diff --check` | Passed |
| Vite production build | Passed; existing large-chunk and mixed ExcelJS import warnings remain |

The five legacy regression skips require unavailable source workbooks or
separately enabled legacy PostgreSQL/browser harnesses. They are not passes.
The new Store Master native migration and browser harnesses were executed.
Browser acceptance also asserts a single initial inventory request under React
StrictMode; unchanged debounce values no longer refetch the same inventory.
The 140-store synthetic fixture measured 262 ms including Docker/psql process
overhead and 23,534 bytes for a 50-row page; this is not hosted latency.

Retail-specific selectors read canonical `reliance_retail_store_master` records
using their existing status and state restrictions. This feature creates Active
IDENTITY_ONLY records there without GPS or FO prerequisites. Generic mobile
selectors may read platform `store_master`; no automatic synchronization or mobile
change is introduced. Existing Retail selector regressions pass; hosted workflow
and physical-device acceptance remain unverified.

### Changed implementation files

- Frontend: `Sidebar.jsx`, `RetailMisWorkspace.jsx`, `RetailHkStoreMaster.jsx`,
  `retailHkStoreMaster.css`, `retailHkStoreMasterApi.js`,
  `retailHkStoreMasterExport.js`, plus the narrowly related `FaultTracker.jsx`
  historical-read option and `UserFormDrawer.jsx` explicit HK TN/PY grants.
- Backend: `retailMisRoutes.js`, `retailHkStoreMasterRoutes.js`,
  `retailHkStoreMasterService.js`, `retailMisAccess.js`,
  `retailAttendanceReporting.js`, `faultTrackerStoreScope.js`, and
  `retailMisUserManagement.js`.
- Database: `supabase/migrations/20261203120129_retail_hk_store_master_v2.sql`
  and read-only `supabase/verification/retail_hk_store_master_v2_preflight.sql`.
- Focused tests/fixtures, browser configuration, one new CI workflow and this
  runbook accompany those changes. Screenshot output is ignored by Git.

Mobile, GPS/KM/petrol/payroll, attendance source records and credit rules,
production assignments and all production data remain unchanged. The original
checkout's 970 status entries were preserved; development uses a separate worktree.

## Controlled staging/release sequence (not executed)

1. Independent review of the migration, historical correction and permission scope.
2. Run the read-only preflight SQL and reconcile current production counts. The
   audit's 1,022 stores / 842 AOP records are references, never application constants.
3. Verify backup/recovery and production migration ledger. Install this migration
   once, in order, only after separate authorization; do not rerun old migrations.
   It uses 5-second lock and 60-second statement timeouts and changes no store or
   assignment records. Rehearse against an isolated production-shaped schema.
4. Deploy matching backend with `RETAIL_HK_STORE_MASTER_WRITES_ENABLED` absent/false.
   Deploy frontend; verify read scope, details, history, null/zero display and exports.
5. Review the TN-only HK identity and fresh revision returned by the preflight.
   An authorized existing assignment administrator submits that exact request via
   `/api/reliance-retail/mis/assignments`. No assignment is changed by the migration.
   No Karnataka account is created; a valid KA grant is supported when provisioned.
6. Perform hosted authentication/authorization acceptance. Use approved isolated
   accounts/data. Do not create test stores in production.
7. Enable the scoped backend write flag only after release acceptance. Verify
   authorized operational saves and monitor errors, duplicate/stale responses and locks.

## Pause and recovery

Set `RETAIL_HK_STORE_MASTER_WRITES_ENABLED=false` to pause new Store Master and
historical-request mutations. Existing read/history functions remain available.
Frontend rollback is safe while retaining the new backend resolver and schema.

After explicit NULL revisions exist, do **not** restore the old constraint or old
resolver: that would reject valid history or resurrect older allocations. Keep
the representation and resolver, pause writes and forward-fix the defect. No
history is deleted. Approved value corrections use another audited revision.
Before any live use, an authorized operator must confirm backup restore scope
and recovery point; local tests are not evidence of production restore readiness.

## Remaining acceptance

- Hosted Supabase JWT/API acceptance and operator UAT.
- Independent security/migration review and normal PR review.
- Approved production migration and explicit write-flag activation.
- Controlled TN/PY assignment update using the existing administrator workflow.
- Verification of production backup/recovery and rollback operator ownership.

No production release or permission change is claimed by development results.

## Phase 3.1 release correction (4 December 2026)

Rollout target: 7 December 2026, subject to the gates below. The accepted frontend
is `https://myqpms.up.railway.app`; backend is
`https://myqpms-crm-back-end-production.up.railway.app`. **myqpms.com DNS/TLS is
OUT OF SCOPE and is not a Store Master release blocker.** No domain changes are needed.

Historical `HK_MIS_HISTORY_V2` decisions and application now require the existing
exact QPMSADMIN profile/auth/employee tuple, active account, web access and Admin
role. The new private `retail_hk_history_qpmsadmin_v2()` predicate is independent
of `retail_mis_super()`. The latter is deliberately unchanged and continues to
recognize the three existing delegated operational Admins for other modules.
Application also verifies the recorded reviewer is QPMSADMIN; previously delegated
historical decisions cannot be applied. Existing independent-maker checks remain.

The backend guard reads persisted proposal policy before direct `/decide`,
`/apply`, `/saved-review/decide` and `/saved-review/aop-apply` entry points. It
binds the verified profile and authenticated user, ignores body identity/policy
claims, denies mixed bulk requests containing historical proposals, and fails
closed if policy lookup fails. Database functions independently repeat the scoped
authority check. Review audit captures the actual auth ID and employee code;
application receipts retain actor, auth ID, reviewer and approval timestamp.

The native fixture contains production-shaped `retail_mis_super()` authority,
including QPMSAP25191, QPMSTNC17010 and QPMSTN4887. Tests must show all three keep
that global capability and ordinary review/apply access, while each is denied
historical V2 decisions/application. API identity forgery, browser RPC denial,
HK direct historical saves, legacy delegated decisions and QPMSADMIN identity
drift are also checked. Routine HK saves, AP separation and AOP semantics remain.

Measured Phase 3.1 local results: focused Store Master/MIS/AOP/export and existing
saved-review/Unified regressions: **77 passed, 0 failed, 2 legacy opt-in/source
workbook skips**. The final native replay-authorization rerun passed all 14 tests
(overlapping coverage, not additional unique tests). The API guard test passed;
Store Master browser tests passed 3/3 and the existing HK workspace browser test
passed 1/1. Scoped lint, production frontend build and diff integrity passed.
The existing dashboard/report/security CI regression set passed all 98 tests
after its administrator-apply fixture was updated to use a real UUID shape and
mock the persisted-policy read. Its stored-kind, actor-forgery and write-gate
assertions are retained, with an additional exact policy-query assertion.
Existing bundle-size/mixed-import warnings remain. Exact-head CI results and the
inherited full-backend failure comparison must be checked after pushing.

Phase 3.1 changes are limited to the migration, `retailUnifiedRoutes.js`, the new
`retailHkHistoricalApproval.js` guard and its test, the native fixture/tests, the
existing HK page's historical approval wording, the administrator-apply regression
fixture, this runbook and its CI workflow.
No production migration, assignment, DNS/TLS or write activation was executed.

### Independent reviewer acceptance checklist

- Confirm exact candidate SHA and its CI; this implementation/self-review is not independent approval.
- Review the scoped database predicate, four API entry points and saved-review bulk paths.
- Verify the unchanged global authority function and retained delegated ordinary permissions.
- Verify HK explicit geography, direct-save scope, NULL/zero/decimal and combined AOP preservation.
- Inspect historical period bounds, independent maker/reviewer, immutable atomic audit, RPC ACLs and RLS.
- Review existing write gates: the new HK flag does not activate the existing Unified/import apply gate.
- Accept the hosted test limitation and controlled read-only production acceptance plan below.

### Backup/recovery evidence still required

The owner confirmed physical-backup availability on 1 December 2026; that is not
a current backup or successful restore claim. Available Supabase MCP tools do not
expose backup inventory/retention/PITR. The dashboard browser reached sign-in.
Owner navigation: Supabase project `ubawkjdbtickdlrgkulz` > Database > Backups >
Scheduled backups, and Point in Time where available. Record the latest successful
backup timestamp/status, earliest retained backup, actual retention setting,
PITR availability and restore window. Name the recovery operator and provide any
existing rehearsal report with recovery point, elapsed time and verification.
If no rehearsal exists, leave it pending; do not claim one or restore production.

### Current TN/PY request (prepare only; refresh revision before execution)

```json
{
  "profile_id": "d8d99c3a-6d71-4749-9137-d581e1649e65",
  "auth_user_id": "1a2084df-1edb-4bf1-8bdb-8a4cd2703d43",
  "employee_code": "QPMSTN4957",
  "role": "MIS_HK",
  "states": ["TN", "PY"],
  "revision": 1,
  "reason": "Owner-approved Store Master V2 TN/PY scope, Phase 2 requirements 3 December 2026"
}
```

HEMALATHA K currently has TN only. Submit this through the existing authenticated
`POST /api/reliance-retail/mis/assignments` workflow only after release authorization.
No production assignment is changed by development or the migration.

### Exact release sequence (not authorized/executed in Phase 3.1)

1. Confirm reviewed candidate, main, mandatory checks and independent acceptance.
2. Confirm backup/recovery evidence and named operator.
3. Re-run the read-only preflight, overlaps, prerequisites, ledger and fresh assignments.
4. Confirm migration compatibility with the running main; capture existing function definitions.
5. Explicitly set `RETAIL_HK_STORE_MASTER_WRITES_ENABLED=false`; retain other existing gates.
6. Apply only `20261203120129_retail_hk_store_master_v2.sql` once; record successful ledger entry.
7. Merge #155 through normal GitHub protections. Both Railway services follow main: **merge triggers deployment**.
8. Monitor both services and verify deployed merge SHA/tree matches the reviewed candidate.
9. Verify `/ready`, frontend assets and both service health/deployment IDs.
10. Using authorized existing accounts, perform actual Supabase JWT read-only acceptance with writes disabled.
11. Verify scoped Store Master visibility and unauthorized state/API rejection; no synthetic production stores.
12. Apply the fresh-revision TN/PY request through the existing authorized assignment workflow.
13. Verify TN/PY access, AP-1/AP-2 filters, details, AOP/audit history and filtered Excel data.
14. Obtain final write-activation authorization, then enable only the scoped HK flag.
15. Validate real authorized operational saves and audit receipts; monitor errors, latency and locks.

There is no isolated hosted Supabase/Railway target in the connected inventory.
Local native/browser tests use synthetic authentication and cannot satisfy actual
hosted JWT or full hosted functional UAT. The read-only production acceptance
stage must be explicitly accepted before release; it does not perform test writes.
Historical application retains `RETAIL_STORE_IMPORT_WRITES_ENABLED`; do not enable
that broader existing gate automatically when enabling routine HK saves.

Emergency pause: set the scoped HK flag false, preserve records/audit/revisions,
investigate and forward-correct. That flag pauses new HK saves/requests, not all
existing administrative apply paths; separately contain an affected historical
apply path if needed. After explicit NULLs exist, retain the compatible database
representation and resolver. Do not roll back to a resolver that resurrects values,
delete history or restore the whole database without separate incident authorization.
