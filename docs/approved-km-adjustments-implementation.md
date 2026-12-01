# Approved KM adjustments — implementation contract

## Purpose
Support approved positive and negative KM reimbursement corrections without changing GPS measurements, site visits, or attendance travel history.

## Financial invariants
- Store immutable GPS/eligible KM separately from signed approved adjustment KM.
- Final payable KM = max(0, saved eligible KM + sum of approved, non-reversed KM adjustments).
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
