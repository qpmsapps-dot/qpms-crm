-- December 2026 state-team confirmation, not a maintenance call.
CREATE TABLE IF NOT EXISTS public.retail_december_2026_cm_team_confirmations (
  retail_store_id uuid PRIMARY KEY REFERENCES public.reliance_retail_store_master(id),
  confirmed_as_of date NOT NULL CHECK (confirmed_as_of = date '2026-12-15'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  recorded_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.retail_december_2026_cm_team_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.retail_december_2026_cm_team_confirmations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.retail_december_2026_cm_team_confirmations TO service_role;

COMMENT ON TABLE public.retail_december_2026_cm_team_confirmations IS
  'December 2026 only. State-team attestation supplied as store codes; actual maintenance completion dates not supplied. Not an operational call log and excluded from recorded completion KPIs.';
