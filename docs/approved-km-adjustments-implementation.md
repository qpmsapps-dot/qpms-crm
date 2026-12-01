# Approved KM adjustments — implementation contract

## Purpose
Support approved positive and negative KM reimbursement corrections without changing GPS measurements, site visits, or attendance travel history.

## Financial invariants
- Store immutable GPS/eligible KM separately from signed approved adjustment KM.
- Final payable KM = saved eligible KM + sum of approved ledger entries; reject deductions below zero rather than silently clamping them. Reversals are new, opposite signed entries.
- Only approved entries affect reimbursement; use the applicable approved vehicle rate, and preserve rate provenance.
- Never infer kilometres from a rupee-only approval; model amount-only adjustments separately.
- Reject duplicate approval references, require server-side authorization, and audit approval/reversal events.
- Keep source period, payment period, approver, approval evidence/reference and reason in restricted audit records.
- Ordinary employee-facing reports and exports show final payable KM and amount only, not adjustment detail; do not label payable KM as GPS-measured KM.
- Do not silently modify existing attendance financial columns in ways that trigger canonical reconciliation or double-credit.

## Initial acceptance cases (fixtures, not production writes)
- Silambarasan, QPMSTN10035: November saved eligible 940.08 km, proposed approved prior-period correction +500.00 km from October, at ₹4/km -> payable 1440.08 km and ₹5760.32. Approval evidence must be verified before posting.
- B Suresh, QPMSTN3082: 24 attendance days × proposed +10 km at ₹8/km -> +240 km / ₹1920, pending separate correction basis and approval.
- Negative adjustments cannot yield negative payable KM; reversing an adjustment restores previous totals.

## Delivery sequence
1. Trace all existing attendance financial read paths, export builders, and financial authorization tables.
2. Implement versioned Supabase migration and least-privilege backend approval API.
3. Implement restricted admin UI and central payable calculation selector.
4. Add positive/negative, duplicate, authorization, mixed-rate, reporting and reconciliation regression tests.
5. Run CI and independent review before migration/deployment; do not apply production adjustments from this PR.

## Recovery audit — December 1, 2026

Recovered the existing worktree `.worktrees/approved-km-adjustments-20261201` on
`feature/approved-km-adjustments-20261201`. Initial local HEAD and live PR #138
head both equalled `2a68f5ef2d96c7be3a6f9af9ce8c9910bdb5119d` (14 pushed commits).
Fetched main was `a0444e0364f3820225f224796959d67b8ce5a668`; the branch was
14 ahead / 0 behind. Root `main` was a different, extensively dirty checkout and
was not used for implementation. No reset, stash, worktree switch or cleanup occurred.

Eight tracked modifications and two untracked implementation/test files survived.
The pushed version had a disabled UI/503 endpoint and an initial ledger skeleton;
the surviving local work contained the RPC, form, reports and database tests.
Those changes were reviewed and continued in place, without duplicating a PR.

| Component | Recovered state | Completed source and validation |
| --- | --- | --- |
| Database migration | Partial, uncommitted RPC | Existing migration extended with append-only ledger, trusted-rate RPC, locks, before/after receipts and restricted grants; isolated PGlite execution passed |
| Backend endpoint | Partial, uncommitted | JWT-mounted context, submit and paginated audit routes; synthetic mounted HTTP tests passed |
| Financial calculation | Partial | Signed KM and snapshotted saved employee rate; zero-underflow, replay, conflicting reference and settlement protection tested |
| Employee detail UI | Partial, uncommitted | Signed input, source/payment months, saved rate selection, approval reference, authority, reason, receipt and restricted audit/reversal controls; JSX syntax checked |
| Report integration | Partial, uncommitted | Employee range, operations totals and consolidated state sections; positive/negative and cross-state totals tested |
| Security and audit | Partial | Backend actor authorization plus RPC profile revalidation, service-only execution, no direct ledger writes, immutable receipts; authenticated submitter is actual approver, referenced authority recorded separately |
| Tests and CI | Initial unit tests committed | 180 local tests passed; dedicated financial regression workflow added; GitHub results must be checked on pushed head |

### Controls and interpretation

- Admin / QPMS Admin must verify the external approval reference and the selected
  source-month attendance rate. A saved payable attendance rate is the trusted
  rate source; this does not invent a separate rate approval record.
- Selecting an authority records the reference's authority, not a login or approval
  performed by that person. `approved_by` is the authenticated submitting admin.
- Ledger entries post only to unsettled payment periods. Original paid attendance
  and settlements are never updated. Retries with identical employee/reference and
  payload return the same receipt; changed payloads conflict. Reversals append.
- Report reads paginate and throw on ledger failures. Once adjustments exist,
  payment ranges must contain complete months; partial-month allocation is undefined.
- Reporting removes approval reference, identities and reasons from its projection;
  authorized administrators obtain provenance through the separate audit endpoint.
- Posting requires both `KM_MANUAL_ADJUSTMENTS_ENABLED=true` and
  `KM_MANUAL_ADJUSTMENTS_REPORTING_ENABLED=true`, plus an explicit
  `KM_FINANCIAL_WRITES_EMERGENCY_PAUSE=false`. No settings were changed.

### Validation and release blockers

Local command: `node --test` with the fourteen explicitly listed test files in
`.github/workflows/approved-km-adjustments.yml`: **180 passed, zero failed**.
This includes synthetic HTTP middleware, disposable in-memory PostgreSQL migration
execution, state/consolidated report calculations, employee range, existing
reconciliation/authorization tests and PDF generation/extraction regressions.
PGlite queues work on one embedded connection: duplicate replay is tested, but this
is not proof of simultaneous independent PostgreSQL transaction behavior.
Both changed JSX files passed esbuild syntax transformation; `git diff --check`
passed. No production environment files, credentials or browser sessions were loaded.
No APK or local application build, deployment or financial posting was performed.

**NOT READY for production deployment** until the release owner completes:

1. Verify installed production table/function contracts and migration ledger,
   including settlement/profile columns and existing grants, before separately
   authorizing and applying this migration. No live schema inspection was performed.
2. Finance confirms saved attendance rate provenance and approves actual references.
   Verify coexistence with any unapplied October/incremental recovery ledger credits:
   submission baseline currently uses saved attendance plus this manual ledger,
   while standard reports also include other enabled recovery overlays.
3. Validate independent PostgreSQL sessions for competing deductions, reversals and
   settlement insertion, and validate later canonical recalculation cannot invalidate
   a previously accepted deduction's saved financial baseline.
4. Check all CI results for the exact pushed commit, perform authenticated staging
   UI/API/report acceptance, then obtain separate migration/deployment/gate approval.

Local/synthetic success does not establish production acceptance or meet the 5 PM
report deadline by itself. No operational approval, payment or production state is inferred.
