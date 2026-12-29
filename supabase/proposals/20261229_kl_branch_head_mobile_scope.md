# Kerala Branch Head mobile access — review only

Separate disabled-by-default identity cohort RETAIL_KL_BRANCH_HEAD_MOBILE_IDENTITY_HASHES. Applies to an active, mobile-enabled, unique, authenticated KL Branch Head with the existing All Businesses profile. Configure only the specifically reviewed identity; role, state, business, pilot exclusion and native MEPC category eligibility are rechecked. Returns only own standard duties/travel/visits/legacy activity and native MEPC grant. No new cross-employee or financial permission, no profile edits, no changes to FO/OM/KAM/MIS cohorts. No new APK required for admission; controlled handset confirmation required. The KL MIS workflows remain separate because the released APK disables the MIS pilot.

Review SQL only, apply separately after approval; anon/authenticated execution denied, service role only. Rollback: remove the independent Branch Head environment variable; leave the existing managers intact. No raw identity hashes or credentials in Git.

Local checks: 108 focused Node tests, 21 existing and 20 new isolated PostgreSQL synthetic checks.
