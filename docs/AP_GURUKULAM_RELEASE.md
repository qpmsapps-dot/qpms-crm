# AP Gurukulam pilot release

The pilot is part of the existing myQPMS services. The schema proposals create the client inactive and default new schools to inactive. Establish the live migration state before applying either proposal through the approved database release process. Apply the ticketing proposal before the pilot proposal when both are missing.

Keep the API, web and push flags disabled until the approved test identities and their permissions have been verified. Set the API's `GURUKULAM_PILOT_SCHOOL_CODE` to the approved fictional school's code. The API uses this server-side scope for school sign-in, tickets, evidence and assignment delivery. Configure only the Principal, the assigned FO and the Head Office monitor. Head Office uses the dedicated `AP Gurukulam Head Office` profile role with web access enabled and mobile access disabled.

Verify the three live identities against both the ticketing API and the shared Data API before provisioning is approved. The Head Office UI and ticket workflow permissions alone do not establish isolation from other tenants. Use the existing live SMS provider and an authorised test handset for the Principal's OTP.

When approved, the server gate is `ENABLE_GURUKULAM_TICKETING` and the web gate is `VITE_ENABLE_GURUKULAM_TICKETING`. Assignment delivery also requires `ENABLE_GURUKULAM_ASSIGNMENT_PUSH`. Keep delivery disabled until device registration, sound and tap-through are confirmed separately.

If the pilot needs to be paused, disable assignment delivery and the ticketing API gate first. Deactivate the Gurukulam client in the approved database operation and disable the web entry on its next release. Retain tickets and evidence for review. Verify that ticket routes reject access and that the existing application still operates.

## User Management draft preview (local only)

On a disposable environment that already has the Gurukulam ticketing schema, apply
`supabase/proposals/ap_gurukulam_user_management.sql`. Set
`ENABLE_GURUKULAM_ADMIN_DRAFTS=true` for the API and
`VITE_ENABLE_GURUKULAM_ADMIN_DRAFTS=true` for the web build. Both default off.
Access is for active platform admins. Add synthetic schools to the isolated roster first.

- Invite User → QPMS Employee → Enable Gurukulam Ticketing uses AP and
  Gurukulam. Field Officers require specific schools; Help Desk is scoped to
  Gurukulam-wide read-only web access. The assignment saves as an inactive
  draft, not a ticketing grant. Existing employees keep their current profile
  and do not receive another invite. The normal new employee invite still
  sends its password-setup email on explicit submission.
- Invite User → Gurukulam Client Person registers one school's Principal and
  mobile in the private draft table, with designation fixed to Principal and
  no email or department input. It does not create an Auth user, send an
  invite or send an OTP. There is no automatic access activation.
- These controls do not implement bulk roster import, new school creation,
  production activation, or a passwordless live login change. Keep production
  flags off until the separate data isolation gate passes. Do not put real
  contact information, school rosters, or secrets in Git.

### Bulk Principal draft onboarding (disabled by default)

Use the same local/staging feature flags as the Invite User draft. In a
disposable environment, apply `supabase/proposals/ap_gurukulam_principal_bulk_draft.sql`
after the user-management draft proposal. Then an authorized platform admin can
open **Invite User → Gurukulam Client Person → Bulk principal drafts**.

Select a private JSON with a `candidates` array (1–250 rows). Each candidate
has `source_row` (positive integer), `district`, `school_name`,
`full_name`, and `mobile` (Indian mobile). An optional `review` array is
counted locally and never uploaded. Do not commit the roster or put it in
public file storage.

Preview resolves a unique existing AP Gurukulam school by district and school
name after case/whitespace normalization. It does not infer aliases or add
schools. Save ready drafts repeats the match, checks the preview's school
code, rejects duplicate mobiles and schools, and never overwrites existing
drafts. Exact repeats are classified as already saved. Resolve conflicts
through the existing authorized manual flow. Neither preview nor commit
grants app access or sends invites/OTPs.
