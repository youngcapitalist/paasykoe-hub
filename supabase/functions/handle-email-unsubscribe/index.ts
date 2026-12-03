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

function emailsMatch(a: string, b: string) {
  return canonicalEmailKey(a) === canonicalEmailKey(b);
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
  const now = new Date().toISOString();

  const { error: suppressError } = await client.from("suppressed_emails").upsert(
    {
      email,
      reason: "unsubscribe",
      metadata: { via: "handle-email-unsubscribe", at: now, email_key: emailKey },
    },
    { onConflict: "email" },
  );
  if (suppressError) {
    console.error("suppress failed", suppressError);
    return { ok: false as const, error: "suppress_failed" };
  }

  // Drip: match normalized email OR canonical email_key (Gmail dots/plus aliases).
  const { error: dripError } = await client
    .from("lead_drip_enrollments")
    .update({ status: "cancelled", updated_at: now })
    .or(`email.ilike."${email}",email_key.eq."${emailKey}"`)
    .neq("status", "cancelled");
  if (dripError) {
    console.error("drip cancel failed", dripError);
    return { ok: false as const, error: "drip_cancel_failed" };
  }

  // Nurture has no email_key — load candidates by domain and match canonically.
  const domain = email.includes("@") ? email.split("@")[1] : "";
  const { data: nurtureRows, error: nurtureLookupError } = domain
    ? await client
        .from("active_nurture_streams")
        .select("id, email, status")
        .ilike("email", `%@${domain}`)
        .in("status", ["active", "paused"])
    : { data: [], error: null };
  if (nurtureLookupError) {
    console.error("nurture lookup failed", nurtureLookupError);
    return { ok: false as const, error: "nurture_lookup_failed" };
  }
  const nurtureIds = (nurtureRows || [])
    .filter((r) => emailsMatch(r.email, email))
    .map((r) => r.id);
  if (nurtureIds.length) {
    const { error: nurtureError } = await client
      .from("active_nurture_streams")
      .update({ status: "unsubscribed", updated_at: now })
      .in("id", nurtureIds);
    if (nurtureError) {
      console.error("nurture cancel failed", nurtureError);
      return { ok: false as const, error: "nurture_cancel_failed" };
    }
  }

  // Mark this token + sibling unused tokens for same person (alias-aware).
  const { data: siblingTokens, error: siblingLookupError } = domain
    ? await client
        .from("email_unsubscribe_tokens")
        .select("id, email")
        .is("used_at", null)
        .ilike("email", `%@${domain}`)
    : { data: [], error: null };
  if (siblingLookupError) {
    console.error("token sibling lookup failed", siblingLookupError);
    return { ok: false as const, error: "token_lookup_failed" };
  }
  const tokenIds = new Set<string>([tokenId]);
  for (const row of siblingTokens || []) {
    if (emailsMatch(row.email, email)) tokenIds.add(row.id);
  }
  const { error: tokenError } = await client
    .from("email_unsubscribe_tokens")
    .update({ used_at: now })
    .in("id", [...tokenIds]);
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
    return json(
      { success: false, valid: true, reason: result.error },
      500,
    );
  }
  return json({ success: true, valid: true, email: result.email });
});
