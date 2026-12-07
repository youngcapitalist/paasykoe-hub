-- Dashboard purchases with clear purchase path (ostoreitti) + drip/offer attribution.

DROP VIEW IF EXISTS public.dashboard_ostokset;

CREATE VIEW public.dashboard_ostokset AS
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
),
latest_drip AS (
  SELECT DISTINCT ON (lower(email))
    lower(email) AS email_key,
    stream,
    status,
    payload,
    created_at AS drip_at,
    updated_at AS drip_updated_at
  FROM public.lead_drip_enrollments
  ORDER BY lower(email), created_at DESC
)
SELECT
  la.id,
  la.email AS sahkoposti,
  COALESCE(NULLIF(TRIM(BOTH FROM la.name), ''::text), fl.nimi) AS nimi,
  la.product_name AS tuote,
  la.product_id AS tuote_id,
  la.price_eur AS hinta_eur,
  'laudatur'::text AS ostos_tyyppi,
  COALESCE(la.utm_source, fl.lahde_tyyppi) AS mistä,
  COALESCE(la.utm_medium, fl.liikenne) AS liikenne,
  fl.koe,
  fl.lahde,
  fl.lahde_tyyppi,
  fl.magnet AS liidi_mita,
  fl.lead_at,
  ld.stream AS drip_stream,
  ld.status AS drip_status,
  NULLIF(ld.payload->>'personalTitle', '') AS tarjous_otsikko,
  CASE
    WHEN (ld.payload->>'priceEur') ~ '^[0-9]+(\.[0-9]+)?$'
      THEN (ld.payload->>'priceEur')::numeric
    ELSE NULL
  END AS tarjous_eur,
  NULLIF(ld.payload->>'productId', '') AS tarjous_tuote_id,
  NULLIF(ld.payload->>'goalLabel', '') AS tavoite,
  CASE
    WHEN fl.lahde_tyyppi = 'Laudatur-kysely' AND ld.stream = 'laudaturpro'
      THEN 'Laudatur-kysely → drip → osto'
    WHEN fl.lahde_tyyppi = 'Laudatur-kysely'
      THEN 'Laudatur-kysely → osto'
    WHEN fl.lahde_tyyppi = 'Tasotesti' AND ld.stream IS NOT NULL
      THEN 'Tasotesti → drip → osto'
    WHEN fl.lahde_tyyppi = 'Tasotesti'
      THEN 'Tasotesti → osto'
    WHEN fl.lahde_tyyppi IS NOT NULL AND ld.stream IS NOT NULL
      THEN fl.lahde_tyyppi || ' → drip → osto'
    WHEN fl.lahde_tyyppi IS NOT NULL
      THEN fl.lahde_tyyppi || ' → osto'
    WHEN ld.stream IS NOT NULL
      THEN 'Drip (' || ld.stream || ') → osto'
    ELSE 'Suora / tuntematon → osto'
  END AS ostoreitti,
  CASE
    WHEN fl.lahde_tyyppi = 'Laudatur-kysely' THEN 'laudatur_kysely'
    WHEN fl.lahde_tyyppi = 'Tasotesti' THEN 'tasotesti'
    WHEN fl.lahde_tyyppi = 'PDF-lataus' THEN 'pdf'
    WHEN fl.lahde_tyyppi = 'SEO / artikkeli' THEN 'seo'
    WHEN fl.lahde_tyyppi = 'Taitotesti' THEN 'taitotesti'
    WHEN fl.lahde_tyyppi IS NOT NULL THEN lower(replace(fl.lahde_tyyppi, ' ', '_'))
    ELSE 'tuntematon'
  END AS reitti_tyyppi,
  CASE
    WHEN fl.lead_at IS NULL THEN NULL
    ELSE GREATEST(0, floor(EXTRACT(EPOCH FROM (la.created_at - fl.lead_at)) / 86400))::int
  END AS paivat_liidista,
  la.created_at AS ostettu_at,
  la.created_at >= ((CURRENT_TIMESTAMP AT TIME ZONE 'Europe/Helsinki'::text)::date AT TIME ZONE 'Europe/Helsinki'::text) AS tanaan
FROM public.laudatur_access la
LEFT JOIN first_lead fl ON fl.email_key = lower(la.email)
LEFT JOIN latest_drip ld ON ld.email_key = lower(la.email);

GRANT SELECT ON public.dashboard_ostokset TO service_role;
