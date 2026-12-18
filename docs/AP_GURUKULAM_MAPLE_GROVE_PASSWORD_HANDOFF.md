# Maple Grove Principal UI test

This build opens the approved Principal screen, not a separate demo form. Open **Maple Grove Demo**, enter the demo ID **0000000001** and the password of the configured verified email account. No SMS or QR is required for this test login. School and FO are fixed by the server to Maple Grove and the confirmed Duppalavalasa pilot FO; it grants no live Principal or employee access.

- No new Auth account is created and no email is sent by this change. If the test owner forgot their password, arrange a separately approved password reset after verifying account ownership.
- Apply the reviewed **ap_gurukulam_maple_grove_principal_password.sql** proposal after the earlier Maple Grove demos. On the API only, set **GURUKULAM_MAPLE_GROVE_PASSWORD_EMAIL** to the approved verified non-staff test email and set **ENABLE_GURUKULAM_MAPLE_GROVE_PASSWORD_DEMO=true**. The earlier Maple Grove demo and QR flags remain enabled. Do not put the email or any credentials into an APK or source file.
- Signed into CRM as platform admin, open **User Management → Invite User → Gurukulam Client Person → Maple Grove Demo School → Enable demo password**. Only this admin can turn the binding off. The action sends no email and never replaces another admin's binding.
- Test both demo areas, photo submission, accept and after-photo closure using the same reference. Use only sample photos. The sandbox validates demo receipt recovery and same-school API scope; physical-device camera remains a handset check. Dev's FO app is unchanged.

## Build locally with Flutter

From the existing `D:\QPMS_CRM\Client_Ticketing_App` use the approved local variables and matching Client release signer. Preserve unrelated local work; do not commit the variable file, keystore or passwords.

```powershell
flutter pub get
flutter analyze lib/features/raise_ticket/gurukulam_requester_screen.dart lib/features/auth/login_screen.dart
flutter test --dart-define=BACKEND_API_URL=https://ticketing.test --dart-define=GURUKULAM_REQUESTER_DEVICE_ENROLLMENT=true --dart-define=ENABLE_GURUKULAM_MONTHLY_SUPPLIES=true test/gurukulam_device_enrollment_test.dart test/nims_contact_flow_test.dart
flutter build apk --release --dart-define-from-file=.env.gurukulam-client-live.json
```

Verify `com.qpms.clientticketing`, version **1.0.5**, build **2026121805** and the expected release signature. No need to uninstall the previous app. The prior QR APK continues to use its existing endpoints. No real school or NIMS sign-in was altered.

Run `node tests/gurukulamMapleGrovePasswordIntegration.mjs` with root and backend dependencies installed for the isolated backend/database test.
