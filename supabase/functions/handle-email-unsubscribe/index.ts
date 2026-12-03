import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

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
  const email = emailRaw.trim().toLowerCase();
  const now = new Date().toISOString();

  await client.from("suppressed_emails").upsert(
    {
      email,
      reason: "unsubscribe",
      metadata: { via: "handle-email-unsubscribe", at: now },
    },
    { onConflict: "email" },
  );

  await client
    .from("lead_drip_enrollments")
    .update({ status: "cancelled", updated_at: now })
    .eq("email", email)
    .neq("status", "cancelled");

  await client
    .from("active_nurture_streams")
    .update({ status: "unsubscribed", updated_at: now })
    .eq("email", email)
    .in("status", ["active", "paused"]);

  await client
    .from("email_unsubscribe_tokens")
    .update({ used_at: now })
    .eq("id", tokenId);

  await client
    .from("email_unsubscribe_tokens")
    .update({ used_at: now })
    .eq("email", email)
    .is("used_at", null);

  await client.from("email_send_log").insert({
    message_id: null,
    template_name: "system",
    recipient_email: email,
    status: "suppressed",
    error_message: "Recipient unsubscribed via handle-email-unsubscribe",
    metadata: { via: "handle-email-unsubscribe" },
  });

  return { success: true, email };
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
  return json({ ...result, valid: true });
});
