import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-dashboard-token",
};

function esc(s: unknown) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function whenFi(iso: string) {
  const d = new Date(iso);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const diff = Date.now() - d.getTime();
  const day = 86400000;
  if (d.getTime() >= start.getTime()) {
    return `tänään ${d.toLocaleTimeString("fi-FI", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/Helsinki",
    })}`;
  }
  const days = Math.floor(diff / day);
  if (days === 1) return "eilen";
  if (days < 7) return `${days} pv sitten`;
  return d.toLocaleDateString("fi-FI", { timeZone: "Europe/Helsinki" });
}

function examLabel(koe: string) {
  if (koe === "L") return "Laudatur";
  if (!koe || koe === "?") return "Tuntematon";
  return `Koe ${koe}`;
}

function countBy(rows: any[], key: string) {
  const out: Record<string, number> = {};
  for (const r of rows) {
    const k = String(r[key] || "?");
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

function euro(n: unknown) {
  if (n == null || n === "") return "";
  const num = Number(n);
  if (Number.isNaN(num)) return "";
  return `${num} €`;
}

function reittiLabel(reittiTyyppi: string) {
  const map: Record<string, string> = {
    laudatur_kysely: "Laudatur-kysely",
    tasotesti: "Tasotesti",
    pdf: "PDF-lataus",
    seo: "SEO / artikkeli",
    taitotesti: "Taitotesti",
    tuntematon: "Tuntematon",
  };
  return map[reittiTyyppi] || reittiTyyppi || "Tuntematon";
}

function ostoreittiSteps(o: any) {
  const steps: { label: string; value: string }[] = [];
  steps.push({ label: "1. Lähde", value: o.lahde_tyyppi || o.mistä || "Tuntematon" });
  steps.push({ label: "2. Mitä teki", value: o.liidi_mita || o.lahde || "—" });
  if (o.drip_stream || o.tarjous_eur || o.tarjous_otsikko) {
    const bits = [];
    if (o.drip_stream) bits.push(`drip:${o.drip_stream}`);
    if (o.drip_status) bits.push(o.drip_status);
    if (o.tarjous_otsikko) bits.push(o.tarjous_otsikko);
    if (o.tarjous_eur != null) bits.push(`tarjous ${euro(o.tarjous_eur)}`);
    steps.push({ label: "3. Tarjous / drip", value: bits.join(" · ") || "Drip" });
  }
  steps.push({
    label: o.drip_stream || o.tarjous_eur ? "4. Osti" : "3. Osti",
    value: [o.tuote, euro(o.hinta_eur)].filter(Boolean).join(" · ") || "Ostos",
  });
  return steps;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });

  const url = new URL(req.url);
  const token =
    url.searchParams.get("token") ||
    req.headers.get("x-dashboard-token") ||
    "";
  const view = url.searchParams.get("nakyma") || "liidit";
  const examFilter = (url.searchParams.get("koe") || "kaikki").toUpperCase();
  const typeFilter = url.searchParams.get("tyyppi") || "kaikki";
  const reittiFilter = url.searchParams.get("reitti") || "kaikki";
  const tuoteFilter = url.searchParams.get("tuote") || "kaikki";

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const sb = createClient(supabaseUrl, serviceKey);

  const { data: tok } = await sb
    .from("founder_dashboard_tokens")
    .select("token")
    .eq("token", token)
    .maybeSingle();

  if (!tok) {
    return new Response(
      `<!doctype html><meta charset=utf-8><title>Liidit</title>
      <body style="font-family:system-ui;background:#070a12;color:#eef2fb;padding:40px;max-width:520px;margin:auto">
      <h1>Imperium · Liidit</h1>
      <p>Avaa linkki tokenilla: <code>?token=…</code></p>
      </body>`,
      {
        status: 401,
        headers: { ...cors, "Content-Type": "text/html; charset=utf-8" },
      },
    );
  }

  const [{ data: kaikki, error }, { data: ostokset }] = await Promise.all([
    sb.from("_liidit").select("*").order("created_at", { ascending: false }).limit(300),
    sb.from("dashboard_ostokset").select("*").order("ostettu_at", { ascending: false }).limit(100),
  ]);

  if (error) {
    return new Response(JSON.stringify({ error }), {
      status: 500,
      headers: { ...cors, "Content-Type": "application/json" },
    });
  }

  const all = kaikki || [];
  const purchases = ostokset || [];
  const customerSet = new Set(
    purchases.map((p) => String(p.sahkoposti || "").trim().toLowerCase()).filter(Boolean),
  );

  const weekCut = Date.now() - 7 * 86400000;
  const todayAll = all.filter((r) => r.tanaan);
  const weekAll = all.filter((r) => new Date(r.created_at).getTime() >= weekCut);
  const ostoksetWeek = purchases.filter((r) => new Date(r.ostettu_at).getTime() >= weekCut);

  const filtered = all.filter((r) => {
    if (examFilter !== "KAIKKI" && String(r.koe).toUpperCase() !== examFilter) return false;
    if (typeFilter !== "kaikki" && String(r.lahde_tyyppi) !== typeFilter) return false;
    return true;
  });
  const today = filtered.filter((r) => r.tanaan);

  const byExamToday = countBy(todayAll, "koe");
  const byTypeToday = countBy(todayAll, "lahde_tyyppi");
  const byExamWeek = countBy(weekAll, "koe");
  const byReitti = countBy(purchases, "reitti_tyyppi");
  const byTuote = countBy(purchases, "tuote");

  const filteredPurchases = purchases.filter((o) => {
    if (reittiFilter !== "kaikki" && String(o.reitti_tyyppi) !== reittiFilter) return false;
    if (tuoteFilter !== "kaikki" && String(o.tuote) !== tuoteFilter) return false;
    return true;
  });
  const revenue = filteredPurchases.reduce((s, o) => s + (Number(o.hinta_eur) || 0), 0);

  const exams = ["A", "B", "C", "E", "F", "L"];
  const types = [
    "PDF-lataus",
    "Tasotesti",
    "Taitotesti",
    "SEO / artikkeli",
    "Laudatur-kysely",
    "Muu liidi",
    "Hub",
  ];

  const qs = (extra: Record<string, string>) => {
    const u = new URLSearchParams({
      token,
      nakyma: view,
      koe: examFilter === "KAIKKI" ? "kaikki" : examFilter,
      tyyppi: typeFilter,
      reitti: reittiFilter,
      tuote: tuoteFilter,
    });
    for (const [k, v] of Object.entries(extra)) u.set(k, v);
    return `?${u.toString()}`;
  };

  const viewTabs = `
    <a class="tab ${view !== "ostokset" ? "on" : ""}" href="${qs({ nakyma: "liidit" })}">Liidit <em>${todayAll.length}</em></a>
    <a class="tab ${view === "ostokset" ? "on" : ""}" href="${qs({ nakyma: "ostokset" })}">Ostokset <em>${purchases.length}</em></a>
  `;

  let mainHtml = "";

  if (view === "ostokset") {
    const reittiTabs = [
      `<a class="chip ${reittiFilter === "kaikki" ? "on" : ""}" href="${qs({ reitti: "kaikki" })}">Kaikki reitit <em>${purchases.length}</em></a>`,
      ...Object.entries(byReitti)
        .sort((a, b) => b[1] - a[1])
        .map(
          ([k, n]) =>
            `<a class="chip ${reittiFilter === k ? "on" : ""}" href="${qs({ reitti: k })}">${esc(reittiLabel(k))} <em>${n}</em></a>`,
        ),
    ].join("");

    const tuoteTabs = [
      `<a class="chip ${tuoteFilter === "kaikki" ? "on" : ""}" href="${qs({ tuote: "kaikki" })}">Kaikki tuotteet <em>${purchases.length}</em></a>`,
      ...Object.entries(byTuote)
        .sort((a, b) => b[1] - a[1])
        .map(
          ([k, n]) =>
            `<a class="chip ${tuoteFilter === k ? "on" : ""}" href="${qs({ tuote: k })}">${esc(k)} <em>${n}</em></a>`,
        ),
    ].join("");

    const purchaseCards = filteredPurchases
      .map((o) => {
        const steps = ostoreittiSteps(o)
          .map(
            (s) =>
              `<div class="step"><div class="step-label">${esc(s.label)}</div><div class="step-value">${esc(s.value)}</div></div>`,
          )
          .join("");
        const price = euro(o.hinta_eur);
        return `
      <article class="card purchase">
        <div class="top">
          <span class="customer">Asiakas</span>
          ${o.koe ? `<span class="exam">${esc(examLabel(o.koe))}</span>` : ""}
          <span class="route">${esc(o.ostoreitti || reittiLabel(o.reitti_tyyppi))}</span>
        </div>
        <div class="magnet">${esc(o.tuote || "Ostos")}${price ? ` <span class="price">${esc(price)}</span>` : ""}</div>
        <div class="who">${esc(o.nimi || o.sahkoposti)}${o.nimi ? ` <span class="muted">· ${esc(o.sahkoposti)}</span>` : ""}</div>
        <div class="steps">${steps}</div>
        <div class="meta">
          ${o.liikenne ? `<span class="traffic">${esc(o.liikenne)}</span>` : ""}
          <span>Osti ${esc(whenFi(o.ostettu_at))}</span>
          ${o.lead_at ? `<span>Liidi ${esc(whenFi(o.lead_at))}</span>` : ""}
          ${o.paivat_liidista != null ? `<span class="gold">${esc(String(o.paivat_liidista))} pv liidistä → ostoon</span>` : ""}
          ${
            o.tarjous_eur != null && Number(o.tarjous_eur) !== Number(o.hinta_eur)
              ? `<span>Tarjous oli ${esc(euro(o.tarjous_eur))} → osti ${esc(euro(o.hinta_eur))}</span>`
              : ""
          }
        </div>
      </article>`;
      })
      .join("") || `<p class="empty">Ei osumia tällä suodattimella.</p>`;

    const tableRows = filteredPurchases
      .map(
        (o) => `
      <tr>
        <td>${esc(whenFi(o.ostettu_at))}</td>
        <td><strong>${esc(o.nimi || o.sahkoposti)}</strong>${o.nimi ? `<div class="muted mini">${esc(o.sahkoposti)}</div>` : ""}</td>
        <td><strong>${esc(o.tuote)}</strong>${o.koe ? `<div class="muted mini">${esc(examLabel(o.koe))}</div>` : ""}</td>
        <td class="gold"><strong>${esc(euro(o.hinta_eur) || "—")}</strong></td>
        <td>${esc(o.ostoreitti || "")}${o.liidi_mita ? `<div class="muted mini">${esc(o.liidi_mita)}</div>` : ""}</td>
        <td>${esc(euro(o.tarjous_eur) || "—")}${o.drip_stream ? `<div class="muted mini">${esc(o.drip_stream)}</div>` : ""}</td>
        <td>${o.paivat_liidista != null ? `${esc(String(o.paivat_liidista))} pv` : "—"}</td>
      </tr>`,
      )
      .join("");

    mainHtml = `
      <h2>Ostoreitti</h2>
      <div class="chips">${reittiTabs}</div>
      <h2>Tuote</h2>
      <div class="chips">${tuoteTabs}</div>
      <h2>Ostokset (${filteredPurchases.length})</h2>
      ${purchaseCards}
      <h2>Ostolista (tarkastelu)</h2>
      <table>
        <thead><tr><th>Milloin</th><th>Asiakas</th><th>Tuote</th><th>€</th><th>Ostoreitti</th><th>Tarjous</th><th>Pv</th></tr></thead>
        <tbody>${tableRows || `<tr><td colspan=7 class="empty">Ei rivejä</td></tr>`}</tbody>
      </table>
    `;
  } else {
    const examTabs = [`kaikki`, ...exams]
      .map((e) => {
        const active = (e === "kaikki" ? "KAIKKI" : e) === examFilter;
        const n = e === "kaikki" ? todayAll.length : byExamToday[e] || 0;
        const label = e === "kaikki" ? "Kaikki" : examLabel(e);
        return `<a class="tab ${active ? "on" : ""}" href="${qs({ koe: e })}">${esc(label)} <em>${n}</em></a>`;
      })
      .join("");

    const typeTabs = [`kaikki`, ...types]
      .map((t) => {
        const active = t === typeFilter;
        const n = t === "kaikki" ? todayAll.length : byTypeToday[t] || 0;
        if (t !== "kaikki" && !n && !weekAll.some((r) => r.lahde_tyyppi === t)) return "";
        return `<a class="chip ${active ? "on" : ""}" href="${qs({ tyyppi: t })}">${esc(t === "kaikki" ? "Kaikki lähteet" : t)} <em>${n}</em></a>`;
      })
      .join("");

    const matrix = exams
      .map((exam) => {
        const rows = types
          .map((ty) => {
            const n = weekAll.filter((r) => r.koe === exam && r.lahde_tyyppi === ty).length;
            if (!n) return "";
            return `<div class="cell"><span class="k">${esc(ty)}</span><strong>${n}</strong></div>`;
          })
          .join("");
        const total = byExamWeek[exam] || 0;
        if (!total) return "";
        return `<section class="exam-block">
        <header><h3>${esc(examLabel(exam))}</h3><span>${total} / 7 pv</span></header>
        <div class="cells">${rows || `<div class="empty">Ei liidejä</div>`}</div>
      </section>`;
      })
      .join("");

    const recentPurchases = purchases
      .slice(0, 5)
      .map(
        (o) => `
      <article class="card purchase mini">
        <div class="top">
          <span class="customer">${esc(o.tuote || "Ostos")} ${esc(euro(o.hinta_eur))}</span>
          <span class="route">${esc(o.ostoreitti || "")}</span>
        </div>
        <div class="who">${esc(o.nimi || o.sahkoposti)} · ${esc(whenFi(o.ostettu_at))}${
          o.paivat_liidista != null ? ` · ${esc(String(o.paivat_liidista))} pv liidistä` : ""
        }</div>
      </article>`,
      )
      .join("");

    const todayCards = today
      .slice(0, 40)
      .map((r) => {
        const customer = customerSet.has(String(r.sahkoposti || "").trim().toLowerCase());
        return `
    <article class="card">
      <div class="top">
        <span class="exam">${esc(examLabel(r.koe))}</span>
        <span class="type">${esc(r.lahde_tyyppi || "?")}</span>
        ${customer ? `<span class="customer">Asiakas</span>` : ""}
      </div>
      <div class="magnet">${esc(r.magnet)}</div>
      ${r.nimi ? `<div class="who">${esc(r.nimi)}</div>` : ""}
      <div class="meta">
        <span class="traffic">${esc(r.liikenne)}</span>
        <span>${esc(r.sahkoposti)}</span>
        <span>${esc(whenFi(r.created_at))}</span>
      </div>
    </article>`;
      })
      .join("") || `<p class="empty">Ei osumia tällä suodattimella tänään.</p>`;

    const listRows = filtered
      .slice(0, 80)
      .map((r) => {
        const customer = customerSet.has(String(r.sahkoposti || "").trim().toLowerCase());
        return `
    <tr class="${r.tanaan ? "today-row" : ""}">
      <td><strong>${esc(examLabel(r.koe))}</strong>${customer ? `<div class="customer mini">Asiakas</div>` : ""}</td>
      <td><span class="type mini">${esc(r.lahde_tyyppi || "?")}</span></td>
      <td>${esc(r.magnet)}${r.nimi ? `<div class="muted mini">${esc(r.nimi)}</div>` : ""}</td>
      <td>${esc(r.liikenne)}</td>
      <td>${esc(r.sahkoposti)}</td>
      <td>${esc(whenFi(r.created_at))}</td>
    </tr>`;
      })
      .join("");

    const typePills = Object.entries(byTypeToday)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `<span class="pill">${esc(k)} · ${n}</span>`)
      .join("") || `<span class="empty">Ei vielä tänään</span>`;

    mainHtml = `
      ${
        purchases.length
          ? `<div class="section-head"><h2>Viimeisimmät ostokset</h2><a class="link" href="${qs({ nakyma: "ostokset" })}">Avaa ostolista →</a></div>${recentPurchases}`
          : ""
      }
      <h2>Koe</h2>
      <div class="tabs">${examTabs}</div>
      <h2>Lähde</h2>
      <div class="chips">${typeTabs}</div>
      <h2>Tänään · lähteittäin</h2>
      <div class="pills">${typePills}</div>
      <h2>7 pv · jaoteltuna kokeisiin</h2>
      <div class="grid">${matrix || `<p class="empty">Ei liidejä 7 pv</p>`}</div>
      <h2>Uudet tänään</h2>
      ${todayCards}
      <h2>Lista</h2>
      <table>
        <thead><tr><th>Koe</th><th>Lähde</th><th>Mitä</th><th>Liikenne</th><th>Email</th><th>Milloin</th></tr></thead>
        <tbody>${listRows || `<tr><td colspan=6 class="empty">Ei osumia</td></tr>`}</tbody>
      </table>
    `;
  }

  const html = `<!doctype html>
<html lang="fi">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/>
<meta name="theme-color" content="#070a12"/>
<title>Imperium · Liidit & ostot</title>
<style>
  :root{
    --bg:#070a12; --panel:#0e1320; --card:#121828; --line:#1e2740; --text:#eef2fb;
    --muted:#9ca3af; --brand:#6d7cff; --brand-soft:#8b97ff; --good:#34d399; --gold:#f2b53c;
  }
  *{box-sizing:border-box}
  body{margin:0;font-family:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif;background:radial-gradient(1200px 600px at 10% -10%,#1c274055,transparent),var(--bg);color:var(--text);line-height:1.45}
  .wrap{max-width:1100px;margin:0 auto;padding:20px 16px 80px}
  header.topbar{display:flex;align-items:center;gap:12px;margin-bottom:18px}
  .logo{width:36px;height:36px;border-radius:10px;background:linear-gradient(135deg,#6d7cff,#8b97ff);display:grid;place-items:center;font-weight:900}
  h1{font-size:22px;margin:0}
  .sub{color:var(--muted);font-size:13px;margin:2px 0 0}
  .stats{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:18px 0}
  .stat{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px 16px}
  .stat .label{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)}
  .stat .num{font-size:28px;font-weight:800;margin-top:4px;color:#fff}
  .stat .num.gold,.gold{color:var(--gold)}
  h2{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--muted);margin:22px 0 10px}
  .section-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
  .section-head h2{margin-bottom:10px}
  .link{color:var(--gold);text-decoration:none;font-size:12px;font-weight:700}
  .tabs{display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;margin-bottom:10px}
  .tab,.chip{flex:0 0 auto;text-decoration:none;color:var(--muted);border:1px solid var(--line);background:var(--panel);border-radius:999px;padding:8px 12px;font-size:13px;font-weight:600}
  .tab.on,.chip.on{color:#fff;border-color:#6d7cff66;background:#6d7cff26}
  .tab em,.chip em{font-style:normal;opacity:.7;margin-left:4px}
  .chips{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px}
  .pills{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
  .pill{background:#6d7cff1a;color:var(--brand-soft);border:1px solid #6d7cff40;border-radius:999px;padding:6px 12px;font-size:12px;font-weight:700}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px;margin-bottom:8px}
  .exam-block{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:12px 14px}
  .exam-block header{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px}
  .exam-block h3{margin:0;font-size:15px}
  .exam-block header span{color:var(--muted);font-size:12px}
  .cells{display:grid;gap:6px}
  .cell{display:flex;justify-content:space-between;gap:8px;font-size:13px;padding:6px 8px;border-radius:10px;background:#0b0f1a66}
  .cell .k{color:var(--muted)}
  .card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:14px 16px;margin-bottom:10px}
  .card.purchase{border-color:#f2b53c55;background:linear-gradient(135deg,#1a1408,#121828)}
  .card.purchase.mini{padding:12px 14px}
  .card .top{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px}
  .exam{font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--brand-soft)}
  .type{font-size:11px;font-weight:700;border-radius:999px;padding:3px 8px;background:#34d3991a;color:var(--good);border:1px solid #34d39933}
  .type.mini{display:inline-block}
  .customer{font-size:11px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:var(--gold)}
  .customer.mini{margin-top:2px}
  .route{font-size:11px;font-weight:700;border-radius:999px;padding:3px 8px;background:#f2b53c22;color:var(--gold);border:1px solid #f2b53c44}
  .magnet{font-size:15px;font-weight:700;margin:2px 0 8px}
  .price{color:var(--gold)}
  .who{font-size:13px;color:#dbe3f5;margin:-4px 0 8px}
  .muted{color:var(--muted);font-weight:400}
  .muted.mini{font-size:12px;margin-top:2px}
  .steps{display:grid;gap:8px;margin:10px 0}
  .step{background:#0b0f1a99;border:1px solid var(--line);border-radius:12px;padding:8px 10px}
  .step-label{font-size:10px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);font-weight:700}
  .step-value{font-size:13px;font-weight:600;margin-top:2px}
  .meta{display:flex;flex-wrap:wrap;gap:10px 14px;font-size:12px;color:var(--muted)}
  .traffic{background:#1c2740;border-radius:999px;padding:2px 10px;color:#eef2fb;font-weight:600}
  table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--line);border-radius:16px;overflow:hidden;font-size:13px}
  th,td{padding:10px 12px;text-align:left;border-bottom:1px solid var(--line);vertical-align:top}
  th{background:#0b0f1a99;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted)}
  tr.today-row{background:#6d7cff14}
  .empty{color:var(--muted)}
  @media (max-width:640px){
    .stats{grid-template-columns:1fr 1fr}
    table{display:block;overflow-x:auto}
  }
</style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="logo">⚡</div>
      <div>
        <h1>Liidit & ostot</h1>
        <p class="sub">Mistä tuli · mitä teki · minkä ostoreitin · mitä osti</p>
      </div>
    </header>

    <div class="tabs">${viewTabs}</div>

    <div class="stats">
      <div class="stat"><div class="label">Liidit tänään</div><div class="num">+${todayAll.length}</div></div>
      <div class="stat"><div class="label">Liidit / 7 pv</div><div class="num">${weekAll.length}</div></div>
      <div class="stat"><div class="label">Ostot / 7 pv</div><div class="num gold">${ostoksetWeek.length}</div></div>
      <div class="stat"><div class="label">${view === "ostokset" ? "Suodatettu €" : "Ostot yht."}</div><div class="num gold">${view === "ostokset" ? `${revenue} €` : purchases.length}</div></div>
    </div>

    ${mainHtml}
  </div>
</body>
</html>`;

  return new Response(html, {
    headers: {
      ...cors,
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
});
