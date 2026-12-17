# AP Gurukulam employee work mapping

This adds ordinary QPMS employee invitations for Gurukulam, not school access or ticketing. No DB migration, seed, existing account update, school assignment, requester login, or new email mechanism is included.

Both flags default off. Set `ENABLE_GURUKULAM_EMPLOYEE_INVITES=true` on the API and rebuild web with `VITE_ENABLE_GURUKULAM_EMPLOYEE_INVITES=true` only when approved. Removing both restores the old UI and disables new invitations under this work mapping.

Under User Management → Invite User → QPMS Employee, select Business Gurukulam. State AP is set automatically. Use the normal employee code, name, email, mobile and required reporting fields. Keep existing password setup invitation and reset processes. Do not use a different business as a shortcut for a missing manager.

Normal hierarchy: FO reports to an eligible Gurukulam/AP Operations Manager; Operations Manager reports to an eligible Gurukulam/AP Branch Head; Branch Head uses the existing GM picker. If a valid manager and Branch Head are missing, the authorized admin must confirm who really holds each role before setting up that hierarchy. This change does not create or promote them automatically.
