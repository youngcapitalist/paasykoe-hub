import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);
const PLUS_ALIAS_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "icloud.com",
  "me.com",
  "mac.com",
]);

function normalizeEmail(email: string) {
  return typeof email === "string" ? email.trim().toLowerCase() : "";
}

function canonicalEmailKey(email: string) {
  const norm = normalizeEmail(email);
  const at = norm.lastIndexOf("@");
  if (at < 1) return norm;
  let local = norm.slice(0, at);
  let domain = norm.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (PLUS_ALIAS_DOMAINS.has(domain)) local = local.split("+")[0];
  if (GMAIL_DOMAINS.has(domain)) local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

/** Exact addresses we may need to match/cancel (no domain-wide scans). */
function candidateEmails(email: string) {
  const norm = normalizeEmail(email);
  const key = canonicalEmailKey(email);
  const out = new Set<string>([norm, key].filter(Boolean));
  for (const e of [...out]) {
    if (e.endsWith("@gmail.com")) {
      out.add(e.replace(/@gmail\.com$/, "@googlemail.com"));
    }
    if (e.endsWith("@googlemail.com")) {
      out.add(e.replace(/@googlemail\.com$/, "@gmail.com"));
    }
  }
  return [...out];
}

function orIlikeEmail(candidates: string[]) {
  return candidates.map((e) => `email.ilike."${e}"`).join(",");
}

function json(data: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function sb() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}

function tokenFrom(req: Request, body: Record<string, unknown> | null) {
  const url = new URL(req.url);
  const q = url.searchParams.get("token") || url.searchParams.get("t") || "";
  const b =
    (typeof body?.token === "string" && body.token) ||
    (typeof body?.unsubscribe_token === "string" && body.unsubscribe_token) ||
    (typeof body?.t === "string" && body.t) ||
    "";
  return String(q || b).trim();
}

async function lookupToken(client: ReturnType<typeof sb>, token: string) {
  if (!token) return { kind: "missing" as const };
  const { data, error } = await client
    .from("email_unsubscribe_tokens")
    .select("id, email, token, used_at, created_at")
    .eq("token", token)
    .maybeSingle();
  if (error) return { kind: "error" as const, error };
  if (!data) return { kind: "invalid" as const };
  if (data.used_at) return { kind: "used" as const, row: data };
  return { kind: "ok" as const, row: data };
}

async function applyUnsubscribe(
  client: ReturnType<typeof sb>,
  emailRaw: string,
  tokenId: string,
) {
  const email = normalizeEmail(emailRaw);
  const emailKey = canonicalEmailKey(email);
  const candidates = candidateEmails(email);
  const now = new Date().toISOString();

  // eligibility.js checks suppressed_emails.email against both normalized + email_key
  const suppressRows = [...new Set([email, emailKey])].map((addr) => ({
    email: addr,
    reason: "unsubscribe",
    metadata: { via: "handle-email-unsubscribe", at: now, email_key: emailKey },
  }));
  const { error: suppressError } = await client
    .from("suppressed_emails")
    .upsert(suppressRows, { onConflict: "email" });
  if (suppressError) {
    console.error("suppress failed", suppressError);
    return { ok: false as const, error: "suppress_failed" };
  }

  const dripFilter = [
    ...candidates.map((e) => `email.ilike."${e}"`),
    `email_key.eq."${emailKey}"`,
  ].join(",");
  const { error: dripError } = await client
    .from("lead_drip_enrollments")
    .update({ status: "cancelled", updated_at: now })
    .or(dripFilter)
    .neq("status", "cancelled");
  if (dripError) {
    console.error("drip cancel failed", dripError);
    return { ok: false as const, error: "drip_cancel_failed" };
  }

  const { error: nurtureError } = await client
    .from("active_nurture_streams")
    .update({ status: "unsubscribed", updated_at: now })
    .or(orIlikeEmail(candidates))
    .in("status", ["active", "paused"]);
  if (nurtureError) {
    console.error("nurture cancel failed", nurtureError);
    return { ok: false as const, error: "nurture_cancel_failed" };
  }

  // Mark this token + unused sibling tokens for the same address candidates.
  const { data: siblingTokens, error: siblingLookupError } = await client
    .from("email_unsubscribe_tokens")
    .select("id")
    .is("used_at", null)
    .or(orIlikeEmail(candidates));
  if (siblingLookupError) {
    console.error("token sibling lookup failed", siblingLookupError);
    return { ok: false as const, error: "token_lookup_failed" };
  }
  const tokenIds = [...new Set([tokenId, ...(siblingTokens || []).map((r) => r.id)])];
  const { error: tokenError } = await client
    .from("email_unsubscribe_tokens")
    .update({ used_at: now })
    .in("id", tokenIds);
  if (tokenError) {
    console.error("token mark used failed", tokenError);
    return { ok: false as const, error: "token_update_failed" };
  }

  await client.from("email_send_log").insert({
    message_id: null,
    template_name: "system",
    recipient_email: email,
    status: "suppressed",
    error_message: "Recipient unsubscribed via handle-email-unsubscribe",
    metadata: { via: "handle-email-unsubscribe", email_key: emailKey },
  });

  return { ok: true as const, email, emailKey };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });

  let body: Record<string, unknown> | null = null;
  if (req.method === "POST") body = await req.json().catch(() => ({}));

  const token = tokenFrom(req, body);
  const client = sb();
  const found = await lookupToken(client, token);

  if (found.kind === "missing" || found.kind === "invalid") {
    return json({ valid: false, reason: "invalid_token", success: false }, 200);
  }
  if (found.kind === "error") {
    return json({ valid: false, reason: "server_error", success: false }, 500);
  }
  if (found.kind === "used") {
    if (req.method === "GET") {
      return json({ valid: false, reason: "already_unsubscribed", success: false });
    }
    return json({ success: true, reason: "already_unsubscribed" });
  }

  if (req.method === "GET") return json({ valid: true, email: found.row.email });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const result = await applyUnsubscribe(client, found.row.email, found.row.id);
  if (!result.ok) {
    return json({ success: false, valid: true, reason: result.error }, 500);
  }
  return json({ success: true, valid: true, email: result.email });
});
