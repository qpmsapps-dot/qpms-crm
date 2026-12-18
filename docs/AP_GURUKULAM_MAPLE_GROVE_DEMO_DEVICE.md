# Maple Grove Android demo device

This is a one-device, 24-hour demo session for a signed-in platform admin. It is not a Principal account, has no mobile number and has no access to real schools. The actor recorded on synthetic tickets is the issuing admin.

Apply the reviewed `ap_gurukulam_maple_grove_demo_device.sql` proposal after the admin demo proposal. Deploy to the existing production CRM only after checks. Keep `ENABLE_GURUKULAM_DEMO_DEVICE_QR` disabled by default. A signed Client APK with the Maple Grove entry is required before attempting handset checks; the old Client APK does not support this flow. Dev's existing FO app needs no update.

In User Management, open Invite User → Gurukulam Client Person → Maple Grove Demo School → Generate demo QR. A fresh QR expires after 20 minutes and invalidates your earlier demo QR or session. Scan it from the Client APK, or copy the setup code on the same phone. No credentials or QR image should be shared outside the authenticated admin handoff. From the app, raise two synthetic tickets and compare each reference with Dev's FO queue. Revoke the demo device in CRM to stop access; prior demo tickets remain for audit.

The redeemable code and app device token are randomly generated, stored as hashes only, and kept out of logs. The service-only database functions recheck the issuing admin role at enrollment and every operation. A single enrollment cannot mint a second session. Only the existing Maple Grove submission RPC can be called by the device grant. Flag rollback is to set `ENABLE_GURUKULAM_DEMO_DEVICE_QR=false`; this does not affect the existing browser demo or Principal flow.

Run `node tests/gurukulamMapleGroveQrIntegration.mjs` with root and backend dependencies installed.
