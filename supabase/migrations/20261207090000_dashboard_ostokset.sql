-- Dashboard: richer hub "mitä" on _liidit + ostokset view with lead attribution.
-- Applied live via Supabase; kept in repo so environments stay in sync.

CREATE OR REPLACE VIEW public.dashboard_ostokset AS
WITH first_lead AS (
  SELECT DISTINCT ON (lower(sahkoposti))
    lower(sahkoposti) AS email_key,
    sahkoposti,
    nimi,
    koe,
    lahde,
    lahde_tyyppi,
    magnet,
    liikenne,
    created_at AS lead_at
  FROM public._liidit
  ORDER BY lower(sahkoposti), created_at ASC
)
SELECT
  la.id,
  la.email AS sahkoposti,
  COALESCE(NULLIF(TRIM(BOTH FROM la.name), ''::text), fl.nimi) AS nimi,
  la.product_name AS tuote,
  la.price_eur AS hinta_eur,
  'laudatur'::text AS ostos_tyyppi,
  COALESCE(la.utm_source, fl.lahde_tyyppi) AS mistä,
  COALESCE(la.utm_medium, fl.liikenne) AS liikenne,
  fl.koe,
  fl.lahde,
  fl.lahde_tyyppi,
  fl.magnet AS liidi_mita,
  fl.lead_at,
  la.created_at AS ostettu_at,
  la.created_at >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Helsinki'::text)::date AT TIME ZONE 'Europe/Helsinki'::text) AS tanaan
FROM public.laudatur_access la
LEFT JOIN first_lead fl ON fl.email_key = lower(la.email);

GRANT SELECT ON public.dashboard_ostokset TO service_role;
