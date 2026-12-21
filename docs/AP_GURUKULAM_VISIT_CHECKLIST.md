# Gurukulam field visit checklist — review and pilot runbook

The checklist is separate from Gurukulam Tickets, Monthly Supplies, and ordinary site visits. This branch makes no production database changes, does not activate any checklist, and grants nobody access. The tickets-only workspace becomes the Gurukulam workspace with two navigation links. Existing ticket URLs, role, login and Maple Grove preview rules remain unchanged.

## Activation prerequisites

1. Version 1 contains the 20 supplied school-cleaning checks in their original order. Review the Yes/No/Not applicable answer model before enabling. The proposed form uses this three-choice model; it will not show a submit button without an active version containing real questions. Create a new version when changing questions rather than mutating a used version.
2. Confirm each participating FO already has mobile sign-in and an active Gurukulam assignment to an active school. This feature does not add/reassign FOs, activate draft schools, or change ticket pilot routing.
3. Verify Nagaraj's existing tickets-only Head Office grant; populate `gurukulam.visit_checklist_monitor_schools` with only the authorised school codes for that specific profile. No grant defaults, demo schools forbidden. Use a reviewed list; do not assign all schools by default.
4. Apply `supabase/proposals/ap_gurukulam_visit_checklist.sql` after base Gurukulam ticketing and the tickets-only web grant exist, in a test environment first. This creates separate checklist tables and a service-role-only RPC. Apply `supabase/proposals/ap_gurukulam_visit_checklist_template_v1.sql` afterward; it loads version 1 inactive, with no demo rows or monitoring grants. Do not grant data table access to ordinary authenticated users.
5. Keep endpoints/sites off until ready. Backend: `ENABLE_GURUKULAM_VISIT_CHECKLIST=true`; current Vite build: `VITE_ENABLE_GURUKULAM_VISIT_CHECKLIST=true`; signed FO Flutter app: `--dart-define=ENABLE_GURUKULAM_VISIT_CHECKLIST=true`. This is separate from the ticket/APK flags. When the app or server is unavailable, there is no coordinate-free fallback.
6. Confirm with the business owner who may view precise coordinates and how long visit/location records are retained. The app captures location only when the officer taps Submit, not continuously. Clicking the recorded coordinates opens Google Maps in a new tab. It sends the coordinates to Google only on click; no location export is included.

## Review and device acceptance

- In the CRM checkout run `node --test tests/gurukulamVisitChecklist.test.js` after installing repo dependencies. Use the existing ticket workspace and pilot tests as regressions.
- Build the matching FO branch; verify existing Google location permission configuration on a signed phone build. Use two test FOs, two approved test schools and a restricted Head Office login in non-production.
- Enabled FO: confirm only assigned schools are shown; fill all questions; deny location/disable Location and confirm no submission; grant permission, get a current location, and confirm exactly one new submission appears after a retry. Test an unassigned school via the isolated automated fixture, not a production account.
- Nagaraj scope: confirm Tickets remains accessible, queue and ticket photos unchanged, and **Gurukulam Checklist** shows only submissions for explicitly granted schools with school, FO, submitted time (IST), answers, and device latitude/longitude, fix time and accuracy. Another tickets-only reviewer without checklist grants must not see records. Checklist cannot change tickets, profiles, routing or visit submissions.
- No Maple Grove visit is accepted into the operational checklist. Demo tickets, including any existing admin/Nagaraj preview, remain governed by the original ticket system.
- Validation checks numeric coordinates, freshness, reported precision, platform mock flag and server-side authorisation. Captured device location is not proof of physical presence; no geofence or device-level attestation is included. Reporting is read-only. Submitting requires an online session; repeat requests in the same form use the same request ID after uncertain responses. If a phone/app restarts after a timeout, check the dashboard before starting a second visit.

Rollback: turn off the checklist flags and keep stored submissions intact. Disable monitor school grants explicitly if necessary. No ticket changes are part of rollback.

## Read-only meeting demo and local preview

In the local development build with Checklist enabled, open the authorised Gurukulam Checklist view and select **Preview mock visit**. The local preview is read-only and separate from the real queue. For the meeting, the same fictional visit is available in the live Gurukulam workspace only for the opted-in Nagaraj tickets-only account through 31 December while the production checklist flag is off. Neither the demo nor the Google Maps link grants access to the real checklist queue. It does not require or create a database record. Use **Back to real visits** to leave the preview.

**DEMO-VISIT-001 · Maple Grove Demo School · Demo Field Officer · 21 Dec 2026, 10:45 AM IST**  
Sample GPS: `18.285045, 83.872788` (±12 m), captured at 10:44:48 AM IST. The supplied example pin is not a recording of an FO visit. The visit, timestamp and answers are fictional.

**16 Yes · 3 No · 1 Not applicable**

| # | Checking point | Answer |
|---|---|---|
| 1 | Classroom cleaning | Yes |
| 2 | Lab / practical classroom cleaning | Yes |
| 3 | Principal’s office cleaning | Yes |
| 4 | Office room cleaning | Yes |
| 5 | All corridors cleaning | No |
| 6 | Staircase cleaning | Yes |
| 7 | School prayer ground cleaning | Yes |
| 8 | Terrace cleaning | Not applicable |
| 9 | Male student washrooms cleaning | Yes |
| 10 | Female student washrooms cleaning | Yes |
| 11 | Office staff washrooms cleaning | Yes |
| 12 | Dormitory cleaning | Yes |
| 13 | Cobweb removal and dusting | Yes |
| 14 | All doors and fans cleaning | Yes |
| 15 | Dining hall cleaning | Yes |
| 16 | RO plant / water cooler area cleaning | No |
| 17 | Playground cleaning | Yes |
| 18 | Road cleaning | Yes |
| 19 | Store room cleaning | Yes |
| 20 | Cleaning materials availability | No |
