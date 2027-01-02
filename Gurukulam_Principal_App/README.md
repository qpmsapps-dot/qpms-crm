# Gurukulam Principal UI - Phase 1
Two isolated Flutter UI screens based on the user-approved 31 December 2026 mockup.
- Landing page → Login screen, mobile-number and password validation, password reveal, keyboard handling and scroll support.
- Valid form submission shows a UI-preview notice; no real authentication, network calls, stored credentials, backend, database, or changes to NIMS/FO.
- Assets: minister portrait from user-supplied reference; full QPMS wordmark from existing CRM `Client_Ticketing_App/assets/Images/qpms_logo.png`; AP emblem, APSWREIS, Swachh Bharat, CM portrait extracted from approved review mockup (replace with verified official high-resolution artwork before any production release).
- The package is a standalone source module (no Android release/signing/project overwrite). On a Flutter workstation, use `flutter pub get`, `flutter analyze`, `flutter test`; add independent platform scaffold when ready (`flutter create --platforms=android --project-name gurukulam_principal_app --org in.co.qpms .` only after confirming unique application ID; do not replace this source).
- `preview/Gurukulam_Principal_UI_Preview.html` is a matching interactive browser prototype for UI feedback, not the compiled Flutter app. It runs without a server and never transmits form values.
- Flutter SDK is not available in the review environment. Flutter tests are supplied but not yet executed. Preview interaction logic passed a Node DOM harness; browser visual testing could not run because Chromium is missing and its download was blocked. See preview/test-results.txt. No APK built or production changes made.

## Full-build checkpoint (2 Jan 2027)
The first implementation slice adds a real Flutter summary view and the supplied MOU/checklist catalog. Home intentionally contains no links or tap actions. Do not point the login to a demo or production data until the server verifies the account and returns its assigned school. The detailed operational pages and authenticated API remain implementation work; the summary view takes an explicit authenticated snapshot model and displays missing data as unconfigured.
