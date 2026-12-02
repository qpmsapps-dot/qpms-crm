# Development CI and immutable release evidence

Routine PR validation uses the actual `pull_request.base.sha` from the event. Local
and manual runs resolve the current remote target ref, never an integration-base
allowlist. Invalid/missing targets fail; a caller cannot substitute another target
for the event. No application file needs a historical blob fingerprint to reach tests.

`prIntegrity.mjs` records exact target/head, changed paths, affected modules and
security-sensitive review paths. Its result is **not** release authorization.
Deleting tests/workflows fails pending explicit replacement review. Existing
functional, authorization, SQL/concurrency, browser, export, lint and build commands
remain mandatory. Shared web/backend/database/test/CI/dependency paths conservatively
trigger every existing module workflow, including KM and mounted JWT tests.

`sharedIntegrity.mjs` retains its legacy pure payload verifier and manifest readers
for immutable evidence, but its routine checkout entry point delegates to dynamic
target validation. Historical fingerprint tests explicitly read the recorded release
at `a0444e0364f3820225f224796959d67b8ce5a668` through `releaseEvidence.mjs`.
That SHA identifies evidence only; it never determines whether current PR changes
are permitted. Existing manifest/probe files and released SQL are unchanged.
Historical tests retain all mutation assertions; current behavioral tests import
and execute candidate application modules, not archived application modules.

The former inline UI gate mixed file hashes/control-count equality with development
validation. It is replaced by target classification; its immutable payload mutation
probes remain reproducible, and every subsequent functional/security/browser step
is preserved. Changes to CI policy require human review; tests cannot provide
independent approval of their own modifications.

## Validation

`node --test tests/ciArchitecture.test.js` checks parallel PRs, a moving target,
missing/forged targets, test deletion, broad module fan-out, read-only PR permissions,
and retention of every existing functional/native/browser/build/lint command.
Existing historical guard/compatibility suites continue running in their workflows.

The existing Shared CI workflow supports explicit manual candidate acceptance. It fetches the requested PR (including PR #140 / Issue #139 and PR #141) read-only,
records each exact SHA, and overlays **only this PR's CI/test/documentation files**
in disposable runners. Application files stay at each candidate SHA. It runs real
candidate parser/report/security tests and isolated PostgreSQL17 correction tests;
PR #140 also runs its eight local-browser fixture cases. PR #141 adds WO/WO-P parser,
HK/MEPC one-day credit, cap, duplicate, correction-history and concurrent-idempotency
acceptance. This is pre-merge overlay evidence, not native exact-head CI on PR #141
after the remediation merges, and not authenticated production UAT.

The WO status CHECK fixture was obtained by a read-only production catalog query
on December 2, 2026. It is applied only to a disposable PostgreSQL fixture, with all
daily-cap, immutable-source and writer authorization protections retained. There
is no production migration in this PR. Existing original workbook tests retain
their pre-existing opt-in requirement; no private workbook is copied into CI.

## Review and release gates

No deployment workflow, production flag, branch rule, RLS, application API or
financial record is changed by this remediation. GitHub currently reports main
unprotected; this PR does not grant itself approval or change repository settings.
The documented independent security/data acceptance requirement remains mandatory
before application deployment. On December 2 the owner explicitly authorized the
CI-only PR #142 merge after technical review, retaining that deployment review gate.
The implementing agent's self-review does not provide independent application approval. Never use admin override,
fake approval, disabled checks or force-push to merge.

After the applicable CI review and all mandatory checks pass (CI-only merge authorization above; independent acceptance remains required for application deployment):
1. Re-fetch main; resolve and test any conflict on the remediation branch.
2. Merge the accepted remediation using the normal repository process.
3. Update PR #141 with that main, preserving its one-line WO/WO-P change. Re-run
   all newly affected workflows and the explicit PR141 acceptance suite. Record
   its resulting exact SHA and current production CHECK compatibility.
4. Review current attendance correction controls and deployment/rollback artifacts;
   obtain any still-required release approval. Only then deploy the matching
   attendance backend. Read-only smoke checks precede any separately authorized
   attendance submission/correction. No attendance upload is authorized by CI.
5. PR #140 must similarly update from main and resolve its legacy workflow pin
   edits in favor of dynamic development validation, retaining its new tests and
   broad shared-path triggers. Its FO mapping/identity/UAT gates remain separate.

Rollback of this CI PR is a reviewed Git revert with fresh checks; do not alter
production data. Attendance deployment rollback must restore the previous recorded
backend artifact and verify health/authorization. The already-installed production
WO constraint is not removed or modified by this CI change.

Candidate acceptance is deliberately separate from routine PR jobs: run the existing Shared CI workflow with candidate_pr and validation_kind inputs on the remediation ref. A broken or changing parallel application PR cannot become a permanent dependency of unrelated PR checks. Failures remain recorded and must be resolved on that candidate; they are never converted to successes.
