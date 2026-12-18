# Gurukulam Client review release

Maple Grove password sign-in and the enrolled pilot Principal use the same Flutter screen. Data, sessions, ticket visibility and monthly decisions remain scoped to their respective school and requester. The FO app and its existing close action do not change.

## Behavior

- FO closure still removes the ticket from the FO queue. New eligible closures are **Awaiting Confirmation** for the requester until the requester confirms. Confirmation is recorded separately, is idempotent, and moves the ticket to **Closed Tickets**. Existing closed tickets stay closed. The requester can open full-size before and after photos for only their tickets.
- The monthly review appears from the first day of an enabled month in India time. **Received** creates no ticket and does not close an existing shortage ticket. **Not Received** creates at most one ticket per school and month. Maple Grove tickets retain the demo label and route to the configured pilot FO. No new notification behavior is introduced.
- This release does not activate Principals, issue QR codes, change login credentials, or enable any other real school. The previous QR APK is not upgraded into the password flow by a server change.

## Deployment order

1. Confirm the existing Gurukulam, requester device enrollment, and Maple Grove password schema is installed. If monthly supplies tables are absent, install `supabase/proposals/ap_gurukulam_monthly_supplies.sql` first. Do not rerun that proposal if already installed. Its tables and view are dependencies.
2. Install `supabase/proposals/ap_gurukulam_client_review.sql` as an additive migration. It does not rewrite existing tickets. Review grants: the public RPC is service-role-only and invokes the existing authenticated session RPCs.
3. For the real Duppalavalasa pilot only, verify the active school, exactly School Building/Open Area, and the configured FO, then call `gurukulam.configure_duppalavalasa_supplies` with that verified school code as a database operator. It will fail closed for an unexpected school or area setup. Maple Grove initializes its separate month on authenticated use; it does not seed real school data.
4. Deploy the matching API after both SQL steps are in place. Smoke-check existing requester and FO paths and the new authenticated history, after-photo, confirmation and supplies routes. Keep the previously signed APK available until the candidate completes the handset test.
5. On Windows use `scripts/build-gurukulam-client.ps1` with `-Commit` set to the verified release commit on GitHub main. It builds in a temporary copy and leaves the Windows working tree unchanged. It rejects a signer/package/version mismatch. Test **Maple Grove Demo → raise sample photo ticket → Dev closes from FO Tickets → Awaiting Confirmation → open completion photo → Confirm Closure → Closed Tickets**. Then test Review Supplies without creating a second not-received ticket for the same month.

## Verification

Run `node tests/gurukulamMapleGrovePasswordIntegration.mjs` with backend dependencies and PGlite installed. This uses an isolated database plus Express and exercises both requester modes, FO routing and closure, legacy history, cross-school denial, repeat confirmation, photo access, auth revocation and supplies deduplication. The focused Flutter widget test requires the normal Client test configuration and the Client review compile-time flag. No production records are required for these tests.
