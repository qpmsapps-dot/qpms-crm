# All-state Standalone operational mobile admission

The signed v1.0.38 FO app already maps a verified `standalone_fo` assignment with these existing self-duty permissions to Home, Activities, Site Visit and Profile. The new lane uses the same contract; no mobile change or new APK is necessary.

## Release order

1. Review the isolated SQL scope and mounted-route results. Install only `20270102_standalone_fo_mobile_scope_v2.sql` after approval. It creates one read-only service-role-only RPC; no profile, attendance, GPS, site-visit, KM, payment, RLS or web permission changes.
2. Deploy the reviewed backend revision with new `STANDALONE_FO_MOBILE_IDENTITY_HASHES` unset. Prior admission code, KL cohort, Retail and MIS scopes, and existing controlled ticket/pilot admission remain authoritative.
3. Enroll only approved, active, provisioned, uniquely bound Standalone FO identities with Mobile Access ON and a supported state. Calculate the same state/role-bound SHA-256 using `standaloneFoIdentityHash`. Set the comma-separated hash list in the backend service environment; do not expose it on the public repository or client. No public IDs, credentials or hashes belong in the PR.
4. Reopen/sign in on the existing 1.0.38 app. Confirm actual successful login and current operational grants; never clear app data. Check self-owned Start/End Day, GPS, Site Visit and Tasks for a willing test user. Do not create artificial production activity.

The all-state lane only runs after a normal admission denial; it does not override an existing valid or service-unavailable legacy grant. The SQL private-pilot guard rejects any identity linked to the private registry and remains fail closed. A pilot conflict requires independent reconciliation. It grants neither the ticket pilot nor Retail training/deep cleaning, MIS, web, administrative or cross-employee permissions.

## Rollback

Unset only `STANDALONE_FO_MOBILE_IDENTITY_HASHES` and redeploy the prior backend if needed. Existing cohorts and feature switches must remain untouched. Remove the new function only after confirming the old code is restored and no new grant is used:

```sql
drop function if exists public.rpc_mobile_standalone_fo_scope_v2(uuid,uuid);
```

## Evidence limitations

Unit and mounted-route tests are synthetic and do not prove a physical handset signed in. No production write, new scope grant or deploy is included in this source review.
