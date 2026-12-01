# PR #138 — fresh Finance and isolated staging validation

Starting reviewed commit: `31cc79f198630f54b8fe0026a6088026114a9b67`.
Date: December 1, 2026. This report distinguishes isolated technical evidence
from business approval and managed staging acceptance.

## Environment and Finance evidence

Fresh connected-provider inventory found one Supabase project, **QPMS CRM
Production**, with **zero development branches**. Railway exposes only its
**production** environment. The connected browser had only `about:blank`.
There is no connected managed staging database/app or authenticated staging session.
No hosted environment was created, migrated, deployed or changed.

Production was queried read-only for prerequisites, default ACLs, saved attendance
rates and approval metadata. Required columns exist; the manual ledger/RPC and
migration version were absent. November completed payable records show saved Bike
rate ₹4 and Car rate ₹8 (1,240 / 83 rows at the measured snapshot). Two bounded
November 30 attendance samples confirmed `36.63 × 4 = 146.52` and
`20.89 × 8 = 167.12` in saved financial fields. These are source/rate consistency
observations, **not Finance approval** or evidence of unpaid corrections.

PR comments and reviews contained no Finance evidence. The checked financial
approval table had zero rows; October/November monthly settlements had zero rows.
Other external approval channels were not available. Actual approval of rates,
authority, payment month and report totals is **PENDING / NOT ESTABLISHED**.
Synthetic acceptance references are never business approval.

## Fresh review findings and narrow fixes

1. Production default privileges grant TRIGGER, REFERENCES and MAINTAIN on new
   tables. The original migration removed direct DML but left those service-role
   privileges. It now revokes **all** service-role ledger privileges before granting
   SELECT only. The new isolated fixture reproduces production-like default ACLs
   and checks every ledger privilege for anon, authenticated and service_role.
2. A pending saved payable row with zero petrol amount was priced in reports using
   the existing saved-KM/rate policy, while the RPC receipt baseline used zero.
   The monthly SQL baseline now follows that existing report policy. It does not
   recalculate or verify GPS, invent a manual rate, or update attendance.

The migration has not been installed in production, so the existing proposed file
was corrected. It must not be rerun if another operator has since installed it;
recheck the ledger and contracts at release time.

## Independent acceptance method

`backend/tests/approvedKmIndependentFinance.test.js` uses a fresh disposable native
PostgreSQL cluster, a separately constructed schema/data fixture, actual adjustment
routes, actual SQL RPCs and actual report builders. Expected money is calculated
with an independent BigInt hundredths oracle. It does not reuse the existing
implementation's test fixture or expected-value helper.

The loopback app verifies HMAC signatures, issuer, audience and expiry of locally
issued test JWTs, then loads the actor's profile from PostgreSQL. The browser runs
the real FOActivities employee view and sends real HTTP requests to the real
adjustment router and PostgreSQL. Critical adjustment/context/audit/report endpoints
are not mocked. All identities, rates, claim data and references are synthetic; no
production data, credentials or sessions are copied into the fixture.

This **does not exercise Supabase Auth/GoTrue, hosted PostgREST, Railway networking
or a full production database with every installed trigger**. The local auth adapter
is test-only, never an alternative production authentication path. Managed staging
acceptance remains unverified.

## Calculation and reconciliation results

| Synthetic case | Saved database rate | Final payable KM | Distance reimbursement |
| --- | --- | --- | --- |
| 940 + 500 | ₹4 / KM | 1,440 | ₹5,760 |
| 940 − 120 | ₹8 / KM | 820 | ₹6,560 |
| Browser 940 + `500` / `+500` | ₹4 / KM | 1,440 | ₹5,760 |
| Browser 940 − `120` | ₹4 / KM | 820 | ₹3,280 |

The initial two employees reconcile to **2,260 KM / ₹12,320** across employee,
state and consolidated totals. After browser reversals and its final deduction,
both employees have 820 KM and the actual downloaded consolidated Excel/PDF
reconcile to **₹9,840**. The saved 940 KM already contains an applied 20 KM / ₹80
credit: that credit is not counted twice. A separate unapplied synthetic 2 KM / ₹8
credit appears exactly once in SQL and report totals.

Accepted checks also cover forged browser rate/actor fields, unauthorized and forged
JWTs, missing references, conflicting retries, concurrent duplicate HTTP requests,
10 concurrent distinct submissions, paid source-month preservation, append-only
reversals, duplicate reversal rejection, restricted audit visibility and preservation
of every saved attendance/GPS field. Complete payment months and All Status are
required; invalid report subsets return 409 instead of misleading totals.

## Migration, rollback, recovery and lock measurements

- A failure injected before migration commit rolls back the ledger and functions;
  the unchanged base schema/data remain and the clean migration subsequently succeeds.
- An approved entry created inside a transaction disappears on rollback. No receipt
  or financial change survives that aborted transaction.
- Native `pg_dump` / `pg_restore` backup recovery is an explicit acceptance test.
  The local Windows portable server lacks those client binaries, so that subtest
  is reported SKIPPED locally. Linux CI installs PostgreSQL 17 and must execute the
  rehearsal, comparing ledger/attendance/settlement snapshots and restored guards.
- All measured database/application tests use loopback and synthetic data only.
  No production migration or reimbursement writes were issued.

Measured local results after the final extra recovery scenario:

| Measurement | Observed |
| --- | --- |
| Database RPC replay p95, 20 samples | 0.96 ms |
| New adjustment database p50 / p95, 20 samples | 2.56 / 4.33 ms |
| Maximum of 10 concurrent HTTP submissions | 279.98 ms |
| Unrelated attendance DML during a deliberately held 250 ms transaction | 265.93 ms |

The lock is **table-wide**, so unrelated attendance DML waits for the manual
transaction to finish. These small-fixture results are not a production-load or
hosted-network SLA. No production acceptance threshold was supplied; production-scale
lock latency and the table-wide contention policy need independent acceptance.
Fresh runs emit `ISOLATED_FINANCE_MEASUREMENTS` and a JSON artifact outside the repo.

The existing 185-test financial/attendance/KM suite passed again. The combined
existing and fresh native suites reported **18 passed, zero failed, one skipped**
locally; the single skip is the explicitly unavailable Windows backup client.
The fresh suite includes the database-backed browser path, not only mocked transport.

Rollback procedure for an independently authorized release: before posting, retain
the additive schema and preserve all original records. After any posting, stop new
submissions with the posting gate while keeping manual reporting enabled; do not
drop/truncate the ledger or roll reports back to a version that omits approved
receipts. Restore only an approved backup into an isolated recovery target and
reconcile ledger, attendance, settlements and permissions before any separately
authorized cutover. No production rollback or setting change was executed here.

## Required remaining acceptance and release decision

**NO-GO for production deployment** while managed staging and Finance approval are
outstanding. Do not label the whole release technically ready based on local JWT
tests alone. An authorized staging operator must provide an isolated Supabase/Auth
and app environment, apply the reviewed migration there and verify real user login,
profile authorization, actual PostgREST grants/RPCs, submit/retry/reversal/audit,
production-like lock latency and real hosted PDF/Excel downloads.

Finance must separately approve the actual employee rate, reference/authority,
claim/payment month and reconciled reimbursement totals. Nothing here grants that
approval. Existing CI protections remain enabled; required native acceptance and
recovery are added to the feature workflow. No merge, production deployment,
production migration, financial posting or mobile change is authorized by this report.

## Final approval authority clarification ? December 1, 2026

The business owner confirmation supplied in this development session names the
myQPMS Super Admin as final manual-KM authority. The user explicitly clarified
**QPMSADMIN only; exclude delegated Admins**. This records a policy instruction,
not approval of any actual claim, rate, payment or deployment.

Read-only production inspection found QPMSADMIN stored as Admin, with the existing
profile/Auth identity binding used by retailInitialAdminAccess.js. There are four
Admin profiles and no literal Super Admin profile. The installed retail_mis_super
function also recognizes three delegated Admin identities: it must NOT be reused
for final manual-KM financial approval. No global role or Retail policy was changed.

The earlier PR implementation allowed any active Admin/QPMS Admin to immediately
approve; that contradicts the clarified narrower authority. API, proposed RPC and
UI are now restricted to the exact existing QPMSADMIN profile ID, Auth user ID and
employee code. API verifies JWT identity binding; RPC reloads the authoritative
profile. The selected approval_authority must equal the authenticated final
approver. Selecting another administrator is not delegated approval evidence.
The direct approval action remains atomic; no separate maker/checker queue or
Finance approval is inferred. Existing no-self-claim protection remains.

Existing immutable receipts preserve approved_by/created_by, approved_at, employee,
source/payment month, signed KM, reason/reference, source attendance/rate,
financial impact and before/after totals; reversals append new final decisions.
Tests use public identity identifiers with exclusively synthetic claims and JWTs,
not production credentials, sessions or employee claim data.

Release assessment remains NO-GO. To clear the authority gate, retain the owner's
QPMSADMIN-only policy reference in the release record and demonstrate hosted
staging approval by that account, denial of all delegated/other Admins (API and
database RPC), and an immutable receipt/audit export matching its Auth identity,
server timestamp and exact approved claim. Confirm who may replace that account
before any future relinking. Separately obtain Finance evidence for actual saved
rates, approval references, payment month and reconciled totals, plus hosted
staging, lock/recovery acceptance and independent release authorization.

This clarification supersedes earlier statements that ordinary Admins may finalize
manual KM. Earlier documents requiring independent Finance/release acceptance
remain applicable; no authoritative company policy waiving them was supplied.
No production schema, profile, permissions, flags or financial records were changed.


## Focused zero-cost release work plan — December 1, 2026

Scope is PR #138 only. This section changes the **work plan**, not authorization policy or passed/failed evidence. No release gate is waived by this document.

1. **Resolve table-wide locking before release.** The existing isolated tests show that unrelated attendance DML waits behind manual adjustment transactions. Review the migration and RPC transaction lock scope; propose a narrower row/advisory locking strategy only if it preserves idempotency, settlement protection, receipt atomicity, and concurrency safety. Add a regression test demonstrating unrelated attendance writes are not blocked while same-employee conflicting adjustments serialize. If a safe narrow lock cannot be proven, retain NO-GO and document a measured operational threshold for independent acceptance.
2. **Zero-cost hosted target inventory.** Check existing Railway/Supabase environments and authentication paths. Never point staging writes at production or copy live employee claims. If no isolated hosted target exists, report BLOCKED; do not substitute locally minted JWTs for hosted Auth acceptance or create paid resources.
3. **Targeted acceptance.** Verify exact QPMSADMIN Auth/profile binding, denial for delegated admins, immutable receipts, signed KM arithmetic, rate preservation, duplicate/retry behavior, settled-month protection, and emergency-disable behavior. Preserve evidence for each scenario. Run the existing independent native/PostgreSQL recovery tests and report their actual outcome, including skips.
4. **Business acceptance sheet.** Prepare a read-only calculation sheet for QPMSTN10035, source October 2026, proposed payment November 2026, +424 KM at saved ₹4/KM, +₹1,696, without posting or asserting unsettled status. Require actual payment-period eligibility, reference and totals to be accepted by the designated Finance authority or a documented authorized exception consistent with QPMS policy. QPMSADMIN approval of an individual correction is already recorded; it does not itself waive separate release acceptance.
5. **Release decision.** Capture exact-head CI, hosted evidence or documented BLOCKED status, lock/recovery acceptance, independent release approval, migration preflight, backup readiness and emergency-disable verification. Merge, migrate, deploy and post only after all mandatory gates are actually cleared and explicit deployment authorization is obtained.

No production data, roles, release flags, migration or financial postings are changed by this plan. Do not broaden scope into historical reconciliation.

## Fresh recovery from 5e53cf83 and insert-race remediation

The branch was fetched and fast-forwarded safely from 9fab3a7c to
5e53cf83cec7a1e1b39bdf29277ebf61314a5076. All 14 automatic checks eventually
passed on that starting head, including shared integrity; no bypass was needed.
The incoming change replaces the broad attendance SHARE table lock with scoped
employee/payment-month row locks and the existing advisory lock.

Fresh independently added native tests failed on three gaps before the fix:
new attendance INSERT bypassed preservation, row movement did not validate the
destination employee/month, and pending financial baselines could be underpriced
by a saved-rate change omitted from the trigger comparison. The proposed migration
now covers INSERT/UPDATE/DELETE, locks each affected employee/month before looking
for committed receipts, checks both old/new month keys in sorted order, and checks
all saved fields used by the monthly amount policy. GPS-only evidence still passes.
A first uncommitted receipt cannot be missed by a racing insert. No attendance
SHARE table lock was restored. The settlement table lock remains intentionally
conservative to serialize with arbitrary existing settlement writers, including
empty-period inserts; no settlement writer or legacy policy was rewritten.

Native regression tests cover insert-first and approval-first orderings, both
settlement orderings, concurrent deductions/recalculations, destination movement,
saved-rate changes, idempotency and paid-month rejection. The unrelated-employee
probe now performs an actual financial attendance update, not merely a GPS-only
metadata update that would bypass the financial guard. Locally it finished in
9.23 ms while approval stayed open for 250 ms. Fresh new-adjustment RPC p95 was
3.38 ms; ten concurrent HTTP submissions completed within 224.92 ms. These are
small isolated-fixture measurements, not a production SLA or hosted acceptance.

The 186-test full financial regression suite passed. Combined native suites:
23 passed, zero failed, one Windows-only backup-client skip (24 tests total).
The existing required Linux CI must run all 24 including backup/restore with no
skips. No workflow or security assertions were removed; exact reviewed pins renewed.

### Read-only business calculation - NOT POSTED OR FINANCE APPROVED

For QPMSTN10035, 27 completed payable October 2026 Bike attendance rows store
INR 4/KM. One eligible saved basis is attendance
456c7bac-2e04-489d-bcbd-bbd7889f9e92 dated October 31. November has 24 saved rows,
no overlapping settlement row, no unapplied incremental credit and no approved
November recovery overlay. Applying the existing saved-payable report policy in
a read-only query gives 940.08 KM / INR 3,760.32. Proposed +424 at saved INR 4
adds INR 1,696.00; projected totals are 1,364.08 KM / INR 5,456.32.
This is a measured snapshot calculation, not proof of nonpayment or approval.
November passes the checked no-settlement/source-before-payment rules only;
Finance must confirm the actual payment period, unpaid overlap, reason/reference,
rate acceptance and report totals. No approval reference or actual posting receipt
was supplied. The earlier work-plan phrase suggesting individual approval was
already recorded must not be treated as claim-specific approval evidence: the
recorded owner comment establishes authority scope, not approval of this claim.
Never put this actual claim into synthetic test fixtures or post it during testing.

Hosted target inventory remains blocked: no Supabase development branch and only
Railway production are exposed. No paid resource was created, no live Auth/RPC
submission tested, and no hosted acceptance inferred from local JWTs. Production
manual ledger/migration remain absent. Production backup/readiness, live release
flags, Finance acceptance and independent release authorization remain unverified
or pending. Before release, recheck migration installation and all dependencies;
never rerun an installed migration. Stop new posting on rollback while retaining
ledger and adjustment-aware reports; independently authorize any recovery/cutover.
Deployment decision remains NO-GO until these mandatory external gates clear.
