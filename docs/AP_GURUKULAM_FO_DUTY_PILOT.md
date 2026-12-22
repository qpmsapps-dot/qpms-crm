# Gurukulam FO duty tracking — review-only rollout

These proposals are default-off. They do not change existing Retail tracking, ticket access, demo data or payroll. Gurukulam duty distance is a separate measured total, not a travel claim.

## Confirmed workflow

1. **Start Day** starts a school FO's duty. End Day always stops location recording, without requiring a GPS fix or Check Out. The last duty pin is timestamped, not labelled live. Expiry is capped at 16 hours or local midnight, whichever is earlier. A missing Check Out stays missing; no location is inferred.
2. **Add Site** lists only the FO's active assigned schools. The device captures fresh GPS (reported accuracy 50 m or better), and the server stores an immutable proposed pin against the actual school. A saved pin appears as Pending. It becomes Verified only after a separately authorised reviewer confirms it. Review is a separate permission from read-only tracking; do not grant it to all MIS users. A mistaken pin requires a separately reviewed correction, not an FO overwrite.
3. **Check In / Check Out** require a fresh location within 150 metres of the verified pin. The server calculates distance. Only one school visit can be open. This is a check against the device's reported GPS, not proof of physical presence.
4. **Checklist** unlocks after Check In and is locked to the current school and visit ID. The server rejects a different school or any submission after Check Out or End Day. Check Out requires the server-confirmed receipt for the exact visit. Old receipt reuse is rejected, and retrying the same request produces one receipt. Submit still requires a fresh GPS fix and a Yes, No, or N/A answer for every item.
5. **Web tracking** is read-only for individually approved Gurukulam viewers. The intended audience is Nagaraj, named Gurukulam MIS accounts, and Kishore Kumar. It reports all active AP Gurukulam FO profiles, last authorised duty pin, and school check-ins/outs for the selected IST date. It does not imply that every FO is currently enrolled.

## Review and verification

- Apply base ticketing, visit checklist, and template proposals before `ap_gurukulam_fo_duty_tracking.sql` in an isolated test database. Do not apply or grant production access simply to preview the UI.
- Verify `node --test tests/gurukulamFoDutyTracking.test.js` and the existing checklist/ticket access regressions.
- Default-off switches: backend `ENABLE_GURUKULAM_FO_DUTY_TRACKING` (plus core checklist gate if submitting checklists), web `VITE_ENABLE_GURUKULAM_FO_TRACKING`, and FO build `ENABLE_GURUKULAM_DUTY_TRACKING`. Never fall back to an unlocked checklist in the enabled pilot.
- FO review UI is foreground-only. Before releasing duty tracking with the screen locked, test an approved Android foreground service/notification, permission revocation, process restart, GPS off, network loss, sign-out and failed End Day. No off-duty capture. Current implementation keeps only the latest pin per duty plus visit pins; it does not calculate routes, distances travelled or payroll.
- One-FO pilot: verify scoped permissions and the real school's pin independently, test within/outside 150 m and retry after weak GPS, verify the locked checklist and accurate dashboard events. Agree who verifies site pins, name authorised MIS viewers, and agree the precise location retention period before activation.
- End Day stops the session even outside a geofence. A forgotten Check Out is reviewed as a missing event, not automatically stamped at a guessed location.

## API contract

`GET /api/client-ticketing/gurukulam/fo/duty-tracking` returns duty, open visit and assigned schools with site status. POST to `start-day`, `location`, `register-site`, `check-in`, `check-out`, or `end-day` under that path. GPS payload uses the phone timestamp, coordinates, accuracy and reported mock flag. Checkout also requires its active visit ID.

`GET /api/client-ticketing/gurukulam/head-office/fo-tracking/access` checks the monitoring grant without returning locations. GET at the parent path returns the dated report. `POST /verify-site` is separate and denied for ordinary viewers. The visit checklist gates its form and submission using a server-held open visit; it returns a locked school and visit ID to the app.

## Approved 22 Dec UI and data additions

Three tabs: Home, Tickets, Profile. Checklist is a Home drill-down. Checkout is server-gated by the visit receipt. End Day remains unconditional and flags an unfinished visit. The duty API now samples accurate in-duty GPS fixes, with a 30-second minimum for periodic location calls, and sums measured segments after suppressing GPS jitter. Segments above 160 km/h or across >120 seconds are omitted and flagged as partial; no route interpolation. History is scoped to the current FO and last 30 days. A single point or no accepted measured segment returns null distance instead of pretending zero. A self-only profile-photo endpoint compresses/strips metadata from JPEG/PNG before saving; no identity changes. Confirm retention, viewer scope and physical signed-device screen-off capture/End Day tests before live activation. These are review proposals, not a deployed migration.

For the FO ticket tab the tracked-officer wrapper calls the same existing row-authorising ticket RPC and returns confirmed requester review fields. A note on the new closure path is persisted atomically; older photo-only clients remain supported. The profile photo is not available to other FO or viewer accounts.
