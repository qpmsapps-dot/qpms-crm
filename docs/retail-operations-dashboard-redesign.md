# Reliance Retail Operations Dashboard

## Phase 1: initial frontend audit
Existing RetailDashboard.jsx uses authenticated /api/reliance-retail/module-reports/dashboard and executiveReport model. Preserve shell, route authorization, report navigation, scope and export. Remove prior-period request and activity panel from visible dashboard. Attendance percentages require complete coverage. Cleaning submissions are not matched schedule completions; thermography approved counts are not submitted counts. Do not fabricate completion rates. CM and PM retain separate windows. Store inventory is authorized, not necessarily active. Zone data is unsupported.

## Phase 2
Five cards, grouped state table, five module tabs. Reuse existing model and charts. No database migration or production changes.

## Phase 3 acceptance gates (pending)
CI build and regression suite; verify authenticated state permissions, current/historical month, zero versus unavailable, report navigation, export, mobile widths and dark theme. Compare figures against source modules and resolve data contract gaps before release. Do not merge until verified.
