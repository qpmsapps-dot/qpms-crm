# Gurukulam FO Tracking web — review only

This change adds a separate read-only dashboard and navigation entry in the existing myQPMS workspace. It does not deploy or change any memberships, ticket or checklist privileges, mobile builds, database records, or tracking collection.

## Expected contract

- Web flag: `VITE_ENABLE_GURUKULAM_FO_TRACKING=true`. Keep it unset in production until readiness is confirmed.
- `GET /api/client-ticketing/gurukulam/head-office/fo-tracking/access` returns `{ "allowed": true }` only for a verified active monitor grant. It must not include locations or other employee records. Missing, false, unauthorised and unavailable responses do not show the link or mount the tracking page.
- `GET /api/client-ticketing/gurukulam/head-office/fo-tracking?date=YYYY-MM-DD` returns scope-filtered `officers` for the selected date in Asia/Kolkata. It must independently check the same live grant and authorised school scope rather than trusting client state. Expected officer fields: `id`, `name`, `status` (`not_started`, `on_duty`, or `ended`), optional `started_at` and `ended_at`, `last_location` (null, or `latitude`, `longitude`, `recorded_at`), and `school_visits` (each `id`, `school`, `checked_in_at`, nullable `checked_out_at`). ISO timestamps are expected. Do not share out-of-scope records or positions. Do not cache reports publicly.
- Authorised roster under review: Nagaraj, approved Gurukulam MIS, and Kishore Kumar; the web branch hardcodes no accounts. Coordinates remain in the authorised page, without external map embeds/transfer or browser storage. Last-recorded position is labelled as such, not live.
- School check-in/out are shown as recorded; no missing end/check-out is invented. Checklist ownership and edit locks are enforced by the mobile/backend workflow; the web tracking screen makes no edits.

## Verification

```sh
node --test tests/gurukulamFoTrackingWeb.test.js
npm run build
```

In a test deployment with synthetic authorized fixtures, enable the flag and verify:
1. Each approved monitor sees the separate link and only the scope-filtered report; unauthorised accounts see no link and cannot open the route or call the endpoint directly. Verify scope is enforced on every report, including after revocation and for another date.
2. Nagaraj still reaches Gurukulam Tickets and the existing Checklist, with no general workspace access added. MIS and Kishore retain their previous access; the tracking grant does not expand ticket or checklist permissions.
3. Logged records are shown as Not started / On duty / Ended with actual timestamps where present; an open school visit has no checkout. Invalid or absent location is not replaced with a synthetic pin. Check the midnight IST date rollover, no-results, denied, and refresh/error states.
4. Separately prove on a physical FO handset that school check-in opens the checklist and checkout locks edits. A successful dashboard render does not verify mobile collection or persistence.

22 December: Added measured duty KM and GPS coverage status to the authorised read-only table. Missing amounts are never shown as zero. Visit cards show whether the exact visit checklist was submitted; ended duties never imply checkout. Depends on the updated API review (#203). Still default off.
