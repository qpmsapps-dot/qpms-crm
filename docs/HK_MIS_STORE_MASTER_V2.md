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
| Previous-month AOP | Pending proposal; existing independent review/apply, Super Admin required |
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
  recorded Super Admin acceptance. The frontend never reports a request as applied.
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
