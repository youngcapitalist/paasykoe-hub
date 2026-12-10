/** Helpers for purchase-path (ostoreitti) display on dashboards. */

export function euro(n) {
  if (n == null || n === "") return null;
  const num = Number(n);
  if (Number.isNaN(num)) return null;
  return `${num} €`;
}

export function examLabel(koe) {
  if (koe === "L") return "Laudatur";
  if (!koe || koe === "?") return "Tuntematon";
  return `Koe ${koe}`;
}

export function reittiLabel(reittiTyyppi) {
  const map = {
    laudatur_kysely: "Laudatur-kysely",
    tasotesti: "Tasotesti",
    pdf: "PDF-lataus",
    seo: "SEO / artikkeli",
    taitotesti: "Taitotesti",
    tuntematon: "Tuntematon",
  };
  return map[reittiTyyppi] || reittiTyyppi || "Tuntematon";
}

/** Step chips for a purchase row from dashboard_ostokset. */
export function ostoreittiSteps(o) {
  const steps = [];
  steps.push({
    key: "lahde",
    label: "1. Lähde",
    value: o.lahde_tyyppi || o.mistä || "Tuntematon",
  });
  steps.push({
    key: "teki",
    label: "2. Mitä teki",
    value: o.liidi_mita || o.lahde || "—",
  });
  if (o.drip_stream || o.tarjous_eur || o.tarjous_otsikko) {
    const bits = [];
    if (o.drip_stream) bits.push(`drip:${o.drip_stream}`);
    if (o.drip_status) bits.push(o.drip_status);
    if (o.tarjous_otsikko) bits.push(o.tarjous_otsikko);
    if (o.tarjous_eur != null) bits.push(`tarjous ${euro(o.tarjous_eur)}`);
    steps.push({
      key: "tarjous",
      label: "3. Tarjous / drip",
      value: bits.join(" · ") || "Drip",
    });
  }
  steps.push({
    key: "osto",
    label: o.drip_stream || o.tarjous_eur ? "4. Osti" : "3. Osti",
    value: [o.tuote, euro(o.hinta_eur)].filter(Boolean).join(" · ") || "Ostos",
  });
  return steps;
}
