# Gurukulam field visit checklist — review and pilot runbook

The checklist is separate from Gurukulam Tickets, Monthly Supplies, and ordinary site visits. This branch makes no production database changes, seeds no live questions, and grants nobody access. The tickets-only workspace becomes the Gurukulam workspace with two navigation links. Existing ticket URLs, role, login and Maple Grove preview rules remain unchanged.

## Activation prerequisites

1. Confirm the exact approved checklist wording/order and whether Yes/No/Not applicable is the right answer model. The proposed form uses this three-choice model; it will not show a submit button without an active version containing real questions. Create a new version when changing questions rather than mutating a used version.
2. Confirm each participating FO already has mobile sign-in and an active Gurukulam assignment to an active school. This feature does not add/reassign FOs, activate draft schools, or change ticket pilot routing.
3. Verify Nagaraj's existing tickets-only Head Office grant; populate `gurukulam.visit_checklist_monitor_schools` with only the authorised school codes for that specific profile. No grant defaults, demo schools forbidden. Use a reviewed list; do not assign all schools by default.
4. Apply `supabase/proposals/ap_gurukulam_visit_checklist.sql` after base Gurukulam ticketing and the tickets-only web grant exist, in a test environment first. This creates separate checklist tables and a service-role-only RPC. Do not grant data table access to ordinary authenticated users.
5. Keep endpoints/sites off until ready. Backend: `ENABLE_GURUKULAM_VISIT_CHECKLIST=true`; current Vite build: `VITE_ENABLE_GURUKULAM_VISIT_CHECKLIST=true`; signed FO Flutter app: `--dart-define=ENABLE_GURUKULAM_VISIT_CHECKLIST=true`. This is separate from the ticket/APK flags. When the app or server is unavailable, there is no coordinate-free fallback.
6. Confirm with the business owner who may view precise coordinates and how long visit/location records are retained. The app captures location only when the officer taps Submit, not continuously. There is no external map or location export in this draft.

## Review and device acceptance

- In the CRM checkout run `node --test tests/gurukulamVisitChecklist.test.js` after installing repo dependencies. Use the existing ticket workspace and pilot tests as regressions.
- Build the matching FO branch; verify existing Google location permission configuration on a signed phone build. Use two test FOs, two approved test schools and a restricted Head Office login in non-production.
- Enabled FO: confirm only assigned schools are shown; fill all questions; deny location/disable Location and confirm no submission; grant permission, get a current location, and confirm exactly one new submission appears after a retry. Test an unassigned school via the isolated automated fixture, not a production account.
- Nagaraj scope: confirm Tickets remains accessible, queue and ticket photos unchanged, and **Gurukulam Checklist** shows only submissions for explicitly granted schools with school, FO, submitted time (IST), answers, and device latitude/longitude, fix time and accuracy. Another tickets-only reviewer without checklist grants must not see records. Checklist cannot change tickets, profiles, routing or visit submissions.
- No Maple Grove visit is accepted into the operational checklist. Demo tickets, including any existing admin/Nagaraj preview, remain governed by the original ticket system.
- Validation checks numeric coordinates, freshness, reported precision, platform mock flag and server-side authorisation. Captured device location is not proof of physical presence; no geofence or device-level attestation is included. Reporting is read-only. Submitting requires an online session; repeat requests in the same form use the same request ID after uncertain responses. If a phone/app restarts after a timeout, check the dashboard before starting a second visit.

Rollback: turn off the checklist flags and keep stored submissions intact. Disable monitor school grants explicitly if necessary. No ticket changes are part of rollback.
