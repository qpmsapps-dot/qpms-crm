# Gurukulam tickets-only web workspace

The designated AP Gurukulam Branch Head can use the existing myQPMS account and
lands directly on the Head Office ticket queue. The web shell allows only the
queue and ticket detail and does not mount the general CRM navigation. Web sign
out is local to that session. The employee profile, role, existing mobile
access and credentials do not change.

Two independent controls are required:
- An admin-managed Auth app metadata key `qpms_web_workspace` with value
  `gurukulam_tickets_only` selects the limited web shell. Do not set it in
  user-editable metadata.
- An active, non-preview `gurukulam.head_office` row with
  `tickets_only_web=true` authorises read-only access for an active,
  web-enabled AP Gurukulam Branch Head. The deployed API passes the configured
  live pilot school into the RPC; the usual pilot filtering applies to tickets,
  photos and PDF downloads. Maple Grove and mutation operations are excluded.
  Existing MIS and admin cohorts use their original rules. This does not remove
  the underlying account permissions used by mobile and does not introduce a
  separate browser JWT audience.

Rollout: deploy the web code; apply the schema proposal (default off); verify the
approved employee code, linked Auth record, confirmed email and existing role.
Grant and application metadata can then be set for that account only. Do not
overwrite any unrelated Auth metadata or repurpose an existing preview grant.
The person signs out and back in to load the updated workspace.

Rollback: deactivate only the new Head Office grant, and remove only the
`qpms_web_workspace` key from the same Auth account. Sign out and back in to
return to the previous web workspace. No ticket data changes.
