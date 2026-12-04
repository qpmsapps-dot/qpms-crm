# HK MIS Deep Cleaning and Training

The authenticated HK MIS routes use the full Deep Cleaning and HK Training reporting interfaces. The assignment is enforced independently of controls in the browser. Standard Retail, MEPC, Central MIS and Field Officer routes retain their existing behavior.

- Deep Cleaning reports, evidence and file exports call the HK MIS report lane instead of the admin-only report endpoint. The screen keeps the month, region, store, date, status and search filters, schedule and submissions tabs, evidence drawer and one-slide Before/After PowerPoint layout.
- HK Training reuses the existing training overview, details and download controls, but only uses the HK MIS report, session detail and evidence routes. No MEPC session or legacy management API is queried from this screen.
- Only the monthly Deep Cleaning template preview and import are newly eligible for writes. No generic MIS mutation, schedule correction, FO assignment or FO evidence submission authority is granted. An import uses the exact canonical Store Master state, validates every row, and saves atomically with an audited receipt; an unchanged retry is idempotent.
- Training from the field still requires the existing Field Officer check-in and proof workflow. Office upload is not part of this candidate; it needs a decision between attaching evidence to an existing session and recording a new office-entered session.

## Release and pause

The reporting UI uses existing installed database read capabilities. The monthly import starts off unless `RETAIL_HK_MIS_SCHEDULE_IMPORT_ENABLED=true` and its separate verified database capability is present. Verify the canonical planner/validator fingerprints and execute the reviewed `retail_hk_mis_schedule_import_20261203.sql` proposal only when activating monthly import. Do not enable broader MIS/Store Master write capabilities.

For acceptance, open an existing HK MIS account with validated AP‑1/AP‑2 grants. Verify November Deep Cleaning results and download a PowerPoint without admin access. Verify HK Training details and both Excel and PowerPoint for an authorized session. Confirm a region outside the assignment is refused at the backend. When checking monthly import in production, preview an authorized workbook without committing synthetic rows.

If the importer needs to be paused, switch its dedicated flag off. Its recovery proposal removes only the importer capability and preserves previously accepted schedules and audit history.
