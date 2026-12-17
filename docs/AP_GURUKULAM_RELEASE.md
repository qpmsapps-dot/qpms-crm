# AP Gurukulam pilot release

The pilot is part of the existing myQPMS services. The ticketing proposal reuses the canonical client and schools from the draft import when installed. It leaves their activation and saved registrations intact. Establish the live migration state before applying either proposal through the approved database release process. Apply the ticketing proposal before the pilot proposal when both are missing.

Keep the API, web and push flags disabled until the approved identities and their permissions have been verified. Set the API's `GURUKULAM_PILOT_SCHOOL_CODE` to the approved school's code. The API uses this server-side scope for school sign-in, tickets, evidence and assignment delivery. Configure only the Principal, the assigned FO and the Head Office monitor. A Principal registration draft is separate from an approved Auth identity and school access. Head Office uses the dedicated `AP Gurukulam Head Office` profile role with web access enabled and mobile access disabled.

Verify the three live identities against both the ticketing API and the shared Data API before provisioning is approved. The Head Office UI and ticket workflow permissions alone do not establish isolation from other tenants. Use the existing live SMS provider and an authorised test handset for the Principal's OTP.

When approved, the server gate is `ENABLE_GURUKULAM_TICKETING` and the web gate is `VITE_ENABLE_GURUKULAM_TICKETING`. Assignment delivery also requires `ENABLE_GURUKULAM_ASSIGNMENT_PUSH`. Keep delivery disabled until device registration, sound and tap-through are confirmed separately.

If the pilot needs to be paused, disable assignment delivery and the ticketing API gate first. Deactivate the Gurukulam client in the approved database operation and disable the web entry on its next release. Retain tickets and evidence for review. Verify that ticket routes reject access and that the existing application still operates.
