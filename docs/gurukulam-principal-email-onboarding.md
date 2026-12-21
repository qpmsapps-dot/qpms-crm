# Gurukulam Principal email onboarding (one-school pilot)

This is opt-in and independent of Register Person, existing device enrollment,
employee invites, NIMS and Maple Grove. A Principal never receives a CRM staff
profile or an admin-supplied password. Keep the existing school drafts.

## Before enabling

1. Verify the configured Gurukulam pilot school is active, has an active area
   and has exactly one eligible FO. Confirm the Principal's name and registered
   number match any saved draft and that the approved inbox belongs to them.
   Existing Auth accounts, staff identities or requester grants are not adopted
   or replaced by this flow.
2. Apply `supabase/proposals/ap_gurukulam_principal_email_onboarding.sql` after
   the roster/device proposals. It creates no accounts or access. Apply via
   the project's reviewed migration workflow; do not use the test SQL in live.
3. Deploy current web and API together, initially with the flag off. Add the
   exact deployed `https://<web-origin>/gurukulam/set-password` to Supabase
   Auth Redirect URLs and verify that the existing Auth Invite template honors
   the Supabase confirmation URL. Do not change the global Site URL, SMTP or
   employee invite template just to enable this feature.
4. The API needs the existing ticketing, draft and requester enrollment flags,
   the same `GURUKULAM_PILOT_SCHOOL_CODE`, approved frontend CORS, and
   `GURUKULAM_PRINCIPAL_EMAIL_ORIGIN=https://<web-origin>`. Set
   `ENABLE_GURUKULAM_PRINCIPAL_EMAIL=true` only for the controlled pilot
   after the database and callback are ready.
5. Build the existing Client APK with its approved signing/configuration,
   `GURUKULAM_REQUESTER_DEVICE_ENROLLMENT=true`, and
   `ENABLE_GURUKULAM_PRINCIPAL_PASSWORD=true`. Verify a newer Android version
   code than the installed build. Do not build or reinstall the FO APK.

## Pilot acceptance

- Use one approved recipient. In User Management → Invite User → Gurukulam
  Client Person, select the pilot school, enter name, registered mobile and
  email, then click Send Setup Invite. Register Person still saves a draft only.
- Verify the actual invite arrives and opens the dedicated Gurukulam page,
  including on the Principal's phone. Set the password there, then log in to the
  Client app with mobile and password. Confirm only the assigned school, and
  that new app launch restores the session. Confirm wrong passwords and
  different schools are denied; verify existing enrollment, FO and NIMS still
  work. Use no live ticket for this test unless separately approved.
- Existing email/mobile conflicts and uncertain sends are review cases. Do not
  delete accounts or send duplicate invites to work around a reservation.
  Do not paste passwords, invite links or session tokens into chat/logs.
  The first-release link sets a new password; self-service recovery after setup
  and re-invite after expiry are not exposed in this change.

## Verification commands

```sh
node --test backend/tests/gurukulamPrincipalEmail.test.mjs backend/tests/gurukulamRequesterDevice.test.mjs backend/tests/gurukulamAdminDemoEnrollment.test.mjs backend/tests/gurukulamPrincipalImportRoute.test.js
node --test tests/gurukulamPrincipalEmail.test.js tests/gurukulamRosterActivation.test.js tests/gurukulamBulkPrincipalDraft.test.js tests/gurukulamTicketingDraftUpgrade.test.js
npm run build
cd Client_Ticketing_App
flutter test test/gurukulam_device_enrollment_test.dart --dart-define=BACKEND_API_URL=https://ticketing.test --dart-define=ENABLE_GURUKULAM_CLIENT_REVIEW=true --dart-define=ENABLE_GURUKULAM_MONTHLY_SUPPLIES=true --dart-define=GURUKULAM_REQUESTER_DEVICE_ENROLLMENT=true --dart-define=ENABLE_GURUKULAM_PRINCIPAL_PASSWORD=true
```

The NIMS regression test on the baseline commit `adf60a5` does not compile:
it refers to absent AuthController and app-config members. Reconcile the
approved Client build source before producing a release APK. Do not disable or
rewrite NIMS logic to make this pilot compile.

## Pause

Disable the API feature to stop new password invites and sign-ins immediately.
Existing device grants honor their normal expiry or explicit revocation. If a
specific pilot must be revoked, use a scoped reviewed action for that invitation
and requester; never disable the entire Gurukulam service or delete drafts.
Retain the employee-sync exclusion and invitation records when disabling the
feature so that Principal Auth accounts are never auto-imported as employees.
