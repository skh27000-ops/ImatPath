// Paddle webhook: gives access after a paid order and closes it after a full refund (public.entitlements, public.orders).
// Not authenticated by a Supabase JWT: it is authenticated by the Paddle-Signature header, an HMAC-SHA256 made with
// PADDLE_WEBHOOK_SECRET (the "secret key" of the notification destination). Without that secret it refuses every request.
// Events used: transaction.completed, adjustment.updated.
// The site sends the ImatPath account id with the checkout as custom_data.user_id; the email is read from that account.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const enc = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Paddle-Signature: "ts=1671552777;h1=<hex>"  signed text: "<ts>:<raw body>"
export async function verify(secret: string, header: string, body: string, nowSec = Date.now() / 1000): Promise<boolean> {
  if (!header) return false;
  const parts: Record<string, string> = {};
  for (const p of header.split(";")) { const i = p.indexOf("="); if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
  const ts = Number(parts.ts);
  if (!parts.ts || !parts.h1 || !Number.isFinite(ts) || Math.abs(nowSec - ts) > 300) return false; // stops old requests being replayed
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(`${parts.ts}:${body}`));
  const hex = Array.from(new Uint8Array(mac)).map((b) => b.toString(16).padStart(2, "0")).join("");
  return safeEqual(hex, parts.h1.toLowerCase());
}

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

// Paddle amounts are strings in the smallest unit (cents)
const cents = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : 0; };

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const secret = (Deno.env.get("PADDLE_WEBHOOK_SECRET") || "").trim();
  if (!secret) return json({ error: "webhook secret is not configured" }, 500); // fail closed

  const raw = await req.text();
  if (!(await verify(secret, req.headers.get("paddle-signature") || "", raw))) return json({ error: "invalid signature" }, 403);

  let payload: any;
  try { payload = JSON.parse(raw); } catch { return json({ error: "bad json" }, 400); }

  const event = String(payload?.event_type || "");
  const data = payload?.data ?? {};
  if (event !== "transaction.completed" && event !== "adjustment.updated") return json({ ok: true, ignored: event });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const now = new Date().toISOString();

  // ---------- paid ----------
  if (event === "transaction.completed") {
    const orderId = String(data.id || "");
    const userId = String(data?.custom_data?.user_id || "");
    if (!orderId) return json({ ok: true, skipped: "no id" });
    if (!UUID.test(userId)) return json({ ok: true, skipped: "no account id in custom_data" }); // someone paid outside the site: handle by hand

    const { data: u, error: ue } = await db.auth.admin.getUserById(userId);
    const email = String(u?.user?.email || "").trim().toLowerCase();
    if (ue || !email) return json({ ok: true, skipped: "account not found" });

    const t = data?.details?.totals ?? {};
    const gross = cents(t.total), tax = cents(t.tax);
    const net = Math.max(0, gross - tax); // what the buyer paid before tax, after any discount: what the partner commission is based on (same whether Paddle adds tax or includes it)
    const pay = (data?.payments ?? []).find((p: any) => String(p?.status) === "captured") ?? (data?.payments ?? [])[0];
    const { error: logError } = await db.from("orders").upsert({
      order_id: orderId, email, user_id: userId, product: "ImatPath Self-Study", provider: "paddle",
      amount: net, gross, tax, fee: t.fee != null ? cents(t.fee) : null, earnings: t.earnings != null ? cents(t.earnings) : null,
      payment_method: pay?.method_details?.type ? String(pay.method_details.type) : null,
      discount_id: data.discount_id ? String(data.discount_id) : null, customer_id: data.customer_id ? String(data.customer_id) : null,
      refunded_amount: 0, currency: String(data.currency_code || "EUR").toLowerCase(), discount_code: null,
      status: "paid", created_at: data.billed_at || data.created_at || now, updated_at: now,
    }, { onConflict: "order_id", ignoreDuplicates: true }); // a redelivery must not reset a refund already recorded
    if (logError) console.error("order log failed", logError.message);

    const { data: cur, error: readError } = await db.from("entitlements").select("plan,status,order_id").eq("email", email).maybeSingle();
    if (readError) return json({ error: readError.message }, 500); // Paddle retries
    if (cur?.plan === "owner") return json({ ok: true, skipped: "owner" });
    if (cur?.status === "refunded" && cur.order_id === orderId) return json({ ok: true, skipped: "already refunded" });

    const { error } = await db.from("entitlements").upsert(
      { email, plan: "selfstudy", status: "active", order_id: orderId, paid_at: now, updated_at: now, user_id: userId },
      { onConflict: "email" },
    );
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, granted: "selfstudy" });
  }

  // ---------- refund ----------
  if (String(data.action) !== "refund" || String(data.status) !== "approved") return json({ ok: true, skipped: "not an approved refund" });
  const adjId = String(data.id || "");
  const orderId = String(data.transaction_id || "");
  if (!adjId || !orderId) return json({ ok: true, skipped: "no ids" });

  // each refund counts once, even if Paddle sends it again
  const seen = await db.from("paddle_adjustments").insert({ id: adjId });
  if (seen.error) {
    if (seen.error.code === "23505") return json({ ok: true, skipped: "already counted" });
    return json({ error: seen.error.message }, 500);
  }

  const { data: ord, error: oe } = await db.from("orders").select("email,amount,refunded_amount").eq("order_id", orderId).maybeSingle();
  if (oe) { await db.from("paddle_adjustments").delete().eq("id", adjId); return json({ error: oe.message }, 500); }
  if (!ord) return json({ ok: true, skipped: "order not found" });

  const refunded = Math.min(ord.amount, ord.refunded_amount + cents(data?.totals?.total ?? data?.totals?.subtotal));
  const full = String(data.type) === "full" || refunded >= ord.amount;
  const { error: upErr } = await db.from("orders").update({
    refunded_amount: full ? ord.amount : refunded, status: full ? "refunded" : "partially_refunded", updated_at: now,
  }).eq("order_id", orderId);
  if (upErr) { await db.from("paddle_adjustments").delete().eq("id", adjId); return json({ error: upErr.message }, 500); }

  if (!full) return json({ ok: true, skipped: "partial refund" });
  const { data: cur } = await db.from("entitlements").select("plan").eq("email", ord.email).maybeSingle();
  if (cur?.plan === "owner") return json({ ok: true, skipped: "owner" });
  const { error } = await db.from("entitlements").update({ status: "refunded", order_id: orderId, updated_at: now }).eq("email", ord.email);
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true, revoked: true });
});
