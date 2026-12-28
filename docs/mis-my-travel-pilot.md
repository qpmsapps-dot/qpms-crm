# MIS My Travel: backend handoff

**Review only.** This change does not deploy the proposal, grant any user access,
change the mobile app, or build an APK. It creates an isolated My Travel data path,
not a new Field Officer role, FO attendance record, travel claim, or payroll input.

## Mobile integration

Use the existing signed-in Supabase client. Call
`rpc_mis_my_travel_v1(p_action, p_day_id?, p_start_key?, p_points?)`.
Only use this flow for an eligible MIS user; preserve the existing FO flow.
Call `status` before routing to the dedicated My Travel screen. If the capability
is missing, disabled, or errors, do not start tracking or route to FO tools.

| Action | Parameters | Result |
| --- | --- | --- |
| `status` | No additional arguments | `{ enabled, work_date?, active_day? }` |
| `start` | `p_start_key`: a stable UUID generated once per Start Day tap | Own day summary. Same request UUID is safe to retry. A second work day on the same India date is not allowed. |
| `append` | `p_day_id`, `p_points`: 1–100 time-ordered samples | Updated own day summary |
| `end` | `p_day_id`, optional final batch of up to 100 samples | Saves the final batch and closes the day atomically; safe to retry unchanged |
| `history` | No additional arguments | Up to 60 own work days, newest first |

A point is `{ id, recorded_at, lat, lon, accuracy_m }`. Generate and persist a
UUID for each sample; retry with identical data. Send ISO 8601 timestamps with
time zones; only accept samples after server-confirmed Start Day, from that
India calendar day, ordered by capture time. Send small batches visibly
throughout the day. Store pending batches privately per account on-device;
never upload them as another user and do not clear unsent data on a network
error. Flush queued batches in order before End Day, or include the last batch
in End Day. Pause tracking at End Day or date rollover, and stop on sign-out,
authorization loss, or location permission withdrawal. A still-open previous
day can be ended at its last usable fix, not a fabricated GPS destination.

The summary returns `day_id, work_date, started_at, ended_at, end_source,
last_fix_at, km, coverage`. Show null KM as **Not enough GPS data**, not zero.
Show **Partial** separately. KM is a GPS measurement, never payable KM. Skip
unreliable segments and never bridge GPS gaps beyond five minutes. No coordinates
or other staff members appear in history. Use understandable errors for invalid
data, an existing open day, offline sync, and permission withdrawal.

## Production gate (not executed)

- Test with one explicitly approved HK MIS and one MEPC MIS user before wider access.
  Users retain their existing role, login, and web entitlements. Only a verified,
  active, assigned Reliance Retail MIS user with Mobile Access enabled and an
  explicit private pilot grant can use this API. A state-scoped assignment must
  still contain explicit, valid states on every request; a blank or ambiguous
  AP scope cannot be used for admission. No grants are seeded.
- Review the proposal against the live schema before applying it. Approve an
  employee location notice, raw-point retention limit, and corresponding
  retention job for raw GPS samples before real-user tracking. The database
  clears the coordinate anchor on End Day while preserving trip totals and
  identical retry behavior. Raw points still require a bounded retention policy.
  No production GPS is collected by this branch.
- Verify Android and iOS permission behaviour as applicable, pause/resume,
  offline batch retries, midnight recovery, and zero or partial coverage with
  synthetic test routes. Confirm one user cannot view another user's day or
  write to it and that FO and finance reports do not include MIS trips.
- For containment, disable the pilot grant. Do not delete historic records as
  part of an access rollback. Preserve evidence for the approved retention term.

## Local verification

Run `node --test tests/misMyTravelPostgres.test.js` from the repository root.
The tests apply the proposed SQL in an isolated PostgreSQL engine using synthetic
profiles, time-stamped points and sentinel FO records. They do not contact production.
