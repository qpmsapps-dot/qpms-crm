# Reliance Retail Operations Dashboard

## Phase 1: initial frontend audit
Existing RetailDashboard.jsx uses authenticated /api/reliance-retail/module-reports/dashboard and executiveReport model. Preserve shell, route authorization, report navigation, scope and export. Remove prior-period request and activity panel from visible dashboard. Attendance percentages require complete coverage. Cleaning submissions are not matched schedule completions; thermography approved counts are not submitted counts. Do not fabricate completion rates. CM and PM retain separate windows. Store inventory is authorized, not necessarily active. Zone data is unsupported.

## Phase 2
Five cards, grouped state table, five module tabs. Reuse existing model and charts. No database migration or production changes.

## Phase 3 acceptance gates (pending)
CI build and regression suite; verify authenticated state permissions, current/historical month, zero versus unavailable, report navigation, export, mobile widths and dark theme. Compare figures against source modules and resolve data contract gaps before release. Do not merge until verified.

## PR #130 CI compatibility correction — 30 November 2026

The starting candidate is `7a9962a2c90f642e4e80f9c2c2216d2fb557eb5f`;
the fetched main baseline is `696a9792df7a2a92d078c00d69bf7de14ffec1d2`.
The initial hosted failures were two integrity-contract rejections of the five
dashboard files and an OOS browser assertion waiting for the former dashboard
heading. The original 26 Retail browser regressions already passed on that
candidate. No application authorization or data-source change was needed.

### Exact authorization changes for independent review

- `.github/shared-dashboard-pins.json` records the seven exact dashboard,
  documentation and browser-test Git blobs, including both corrected OOS tests.
- `.github/shared-integrity-pins.json` pins that registry, the updated verifier,
  the added rejection-test file and the shared test workflow. It adds the exact
  merged main commit to the existing integration bases; the immutable historical
  baseline and every original pin remain in force except the two files changed
  here (the verifier and its test workflow).
- `.github/sharedIntegrity.mjs` composes the dashboard blob map using the same
  complete-path/content verification as the optional Training map. Unknown
  paths, missing files, changed bytes and altered workflow content still fail.
  The registry itself must match its shared-manifest blob. There is no directory
  allowlist or successful early return.
- `.github/workflows/retail-ui-visual-checks.yml` changes only the exact manifest
  and verifier blob IDs in its existing authorization block. All historical
  assertions, 42 UI negative cases, OOS protected-region comparisons and later
  job steps remain.
- `.github/workflows/shared-ci-integrity.yml` adds the dashboard rejection suite
  alongside every existing test. `.github/shared-integrity-probes.json` and all
  85 original probes remain unchanged.
- `tests/sharedDashboardIntegrity.test.js` checks each missing/modified dashboard
  blob, registry tampering, unrelated backend/auth/sidebar/mobile/SQL changes
  and combined Training compatibility. The original negative probes also run.

The OOS browser test still verifies export, OOS exclusion, the disabled sidebar,
all six destination routes, history, evidence, permissions and confirmation.
Only the renamed heading and combined CM/PM card expectations were updated;
the separate CM and PM destinations are now asserted explicitly. Dashboard
browser checks additionally reconcile all six regions and Excel values to the
synthetic source fixture. Unavailable values remain N/A; confirmed source zeroes
remain zeroes.

The standalone OOS presentation test also waits for all seven authorized rows
after clearing its TN filter, before counting the original Legacy/12-Stage
badges. The former immediate count raced the React filter update on Windows
(zero Legacy badges while the TN-only rows were still displayed). Both badge
assertions and all later role, evidence, capability and screenshot checks remain.

No backend, database, SQL, mobile, role, shared sidebar/header, dependency or
production configuration files are modified. Existing production record
accuracy and authenticated acceptance are not established by synthetic tests.
Independent security review is **pending**, as no reviewer is assigned; the
content pins are a review candidate, not independent approval. Merge and
deployment require separate release approval.
