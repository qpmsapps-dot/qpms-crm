# Maple Grove internal demo
This is a production-hosted internal demo with synthetic tickets, not Principal onboarding.
Use the existing CRM and FO apps. No APK rebuild, client identities, SMS or notification worker.

1. Apply the reviewed `ap_gurukulam_maple_grove_admin_demo.sql` proposal.
2. Deploy the matching web and API code. Keep the server flag off by default. After verifying the active Duppalavalasa route and the agreed FO's employee code, set `GURUKULAM_ADMIN_DEMO_FO_EMPLOYEE_CODE` and `ENABLE_GURUKULAM_ADMIN_DEMO=true` in the existing API service. The existing Gurukulam ticketing and admin draft flags must already be enabled.
3. As a platform admin, open **User Management → Invite User → Gurukulam Client Person → Maple Grove Demo School**, choose a non-sensitive sample image, and click **Raise demo ticket**.
4. Have the assigned FO refresh **Tickets**, open the same reference, accept, and close with a different sample image. Keep the reference in the demo notes; do not treat the ticket as a real school report.

The school, FO assignment, and actor identity are server-selected. The demo school never grants a requester session. Production ticket and login scopes are unchanged. The demo allows repeat submissions and caps the open demo queue at 20 tickets, retries are idempotent for the same image, and reports visible to Principals and Head Office exclude the demo school. Disable the API flag after the demo. Keep the synthetic ticket for the audit trail unless separately approved for cleanup.

For the isolated integration check, install root and backend dependencies, then run `node tests/gurukulamAdminMapleGroveIntegration.mjs`.
