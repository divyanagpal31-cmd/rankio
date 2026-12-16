import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { serve } from "https://deno.land/std@0.210.0/http/server.ts";
import { handlePayPalWebhook } from "../_shared/paypal-webhook.ts";

const plans = {
  starter: { name: "AI Visibility Report", amount: "9.99" },
  growth: { name: "Team Pack", amount: "34.99" },
} as const;
type PlanId = keyof typeof plans;
const url = Deno.env.get("SUPABASE_URL") ?? "";
let key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
try {
  const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
  key = keys.default || key;
} catch { /* use legacy service key */ }
const clientId = Deno.env.get("PAYPAL_CLIENT_ID") ?? "";
const secret = Deno.env.get("PAYPAL_CLIENT_SECRET") ?? "";
const base = (Deno.env.get("PAYPAL_API_BASE") ?? "https://api-m.sandbox.paypal.com").replace(/\/$/, "");
const currency = (Deno.env.get("PAYPAL_CURRENCY") ?? "USD").toUpperCase();
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}
function planFor(value: unknown): PlanId {
  if (value !== "starter" && value !== "growth") throw new Error("Unsupported plan");
  return value;
}
async function paypal(path: string, init: RequestInit = {}, token?: string): Promise<any> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", token ? "Bearer " + token : "Basic " + btoa(clientId + ":" + secret));
  if (token) headers.set("Content-Type", "application/json");
  const response = await fetch(base + path, { ...init, headers });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error("PayPal request failed (" + response.status + ")");
  return result;
}
async function accessToken(): Promise<string> {
  const result = await paypal("/v1/oauth2/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (!result.access_token) throw new Error("PayPal access token unavailable");
  return result.access_token;
}
function returnUrl(value: unknown, path: string): string {
  const target = new URL(String(value));
  const origins = ["https://www.rankio.ai", "https://rankio.ai",
    ...(Deno.env.get("PAYPAL_RETURN_ORIGINS") ?? "").split(",").map(s => s.trim()).filter(Boolean)];
  if (base === "https://api-m.sandbox.paypal.com") origins.push("http://localhost:5173", "http://127.0.0.1:5173");
  if (!origins.includes(target.origin) || target.pathname !== path || target.username || target.password) {
    throw new Error("Invalid checkout return URL");
  }
  return target.toString();
}
async function userId(req: Request): Promise<string> {
  const bearer = req.headers.get("Authorization") ?? "";
  if (!bearer.startsWith("Bearer ")) throw new Error("Sign in required");
  const { data, error } = await admin.auth.getUser(bearer.slice(7));
  if (error || !data.user) throw new Error("Sign in required");
  const { error: profileError } = await admin.from("profiles").upsert(
    { id: data.user.id, email: data.user.email ?? null }, { onConflict: "id", ignoreDuplicates: true },
  );
  if (profileError) throw new Error("Unable to prepare account");
  return data.user.id;
}
function matchesAmount(amount: any, plan: PlanId) {
  return amount && String(amount.value) === plans[plan].amount &&
    String(amount.currency_code).toUpperCase() === currency;
}
function checkOrder(order: any, id: string, user: string): PlanId {
  if (order.id !== id || order.intent !== "CAPTURE" || !Array.isArray(order.purchase_units) ||
      order.purchase_units.length !== 1) throw new Error("Invalid PayPal order");
  const unit = order.purchase_units[0];
  const plan = planFor(unit.reference_id);
  if (unit.custom_id !== user || !matchesAmount(unit.amount, plan)) throw new Error("Order details do not match");
  return plan;
}
async function ensureRecorded(user: string, id: string, plan: PlanId) {
  // Ignore duplicates and then verify the existing row. Never overwrite a purchase.
  const { error } = await admin.from("payment_transactions").upsert({
    user_id: user, provider: "paypal", provider_order_id: id, status: "CREATED",
    plan_slug: plan, plan_name: plans[plan].name, amount: plans[plan].amount, currency,
  }, { onConflict: "provider,provider_order_id", ignoreDuplicates: true });
  if (error) throw new Error("Unable to record checkout");
}
async function grantCompleted(order: any, id: string, user: string, plan: PlanId) {
  if (checkOrder(order, id, user) !== plan || order.status !== "COMPLETED") {
    throw new Error("Payment is not complete");
  }
  const captures = order.purchase_units[0]?.payments?.captures;
  const capture = Array.isArray(captures) && captures.length === 1 ? captures[0] : null;
  if (!capture?.id || capture.status !== "COMPLETED" || !matchesAmount(capture.amount, plan)) {
    throw new Error("A completed capture with the expected amount is required");
  }
  await ensureRecorded(user, id, plan);
  const { data, error } = await admin.rpc("record_verified_paypal_purchase", {
    p_user_id: user, p_order_id: id, p_capture_id: capture.id,
    p_payer_id: order.payer?.payer_id ?? null, p_plan: plan,
    p_amount: plans[plan].amount, p_currency: currency,
    p_payload: { order_id: id, capture_id: capture.id, status: capture.status },
  });
  if (error) throw new Error("Payment received. Credit recording is pending. Please retry.");
  return data;
}

serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!url || !key || !clientId || !secret ||
      !["https://api-m.sandbox.paypal.com", "https://api-m.paypal.com"].includes(base)) {
    return json({ error: "Payment checkout is not available right now." }, 500);
  }
  try {
    if (req.headers.has("paypal-transmission-sig")) {
      if (!Deno.env.get("PAYPAL_WEBHOOK_ID")) return new Response(null, { status: 503 });
      return await handlePayPalWebhook(req, admin, base, clientId, secret, await accessToken());
    }
    const user = await userId(req);
    const body = await req.json();
    if (body.action === "create_order") {
      const plan = planFor(body.plan_id);
      const returnTo = returnUrl(body.return_url, "/paypal/success");
      const cancelTo = returnUrl(body.cancel_url, "/paypal/cancel");
      const token = await accessToken();
      const order = await paypal("/v2/checkout/orders", {
        method: "POST", body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{ reference_id: plan, custom_id: user, description: plans[plan].name,
            amount: { currency_code: currency, value: plans[plan].amount } }],
          application_context: { brand_name: Deno.env.get("APP_NAME") ?? "Rankio",
            user_action: "PAY_NOW", shipping_preference: "NO_SHIPPING",
            return_url: returnTo, cancel_url: cancelTo },
        }),
      }, token);
      const approval = order.links?.find((link: any) => ["approve", "payer-action"].includes(link.rel))?.href;
      if (!order.id || !approval) throw new Error("PayPal approval link unavailable");
      await ensureRecorded(user, order.id, plan);
      return json({ order_id: order.id, approval_url: approval, plan_id: plan,
        amount: plans[plan].amount, currency });
    }
    if (body.action === "capture_order") {
      const id = String(body.order_id ?? "").trim();
      if (!/^[A-Z0-9]{10,40}$/.test(id)) return json({ error: "Invalid order ID" }, 400);
      const token = await accessToken();
      const path = "/v2/checkout/orders/" + id;
      let order = await paypal(path, {}, token);
      const plan = checkOrder(order, id, user);
      await ensureRecorded(user, id, plan);
      if (order.status === "APPROVED") {
        try {
          await paypal(path + "/capture", {
            method: "POST", headers: { "PayPal-Request-Id": "cap-" + id }, body: "{}",
          }, token);
        } catch { /* The capture may already have succeeded. Read the order again. */ }
        order = await paypal(path, {}, token);
      }
      const subscription = await grantCompleted(order, id, user, plan);
      return json({ order_id: id, plan_id: plan, subscription });
    }
    if (body.action === "recover_orders") {
      const { data: pending, error } = await admin.from("payment_transactions")
        .select("provider_order_id").eq("user_id", user).eq("provider", "paypal")
        .eq("status", "CREATED").order("created_at", { ascending: false }).limit(20);
      if (error) throw new Error("Unable to check pending purchases");
      if (!pending?.length) return json({ recovered: 0 });
      const token = await accessToken();
      let recovered = 0;
      for (const row of pending) {
        const id = row.provider_order_id;
        if (!/^[A-Z0-9]{10,40}$/.test(id)) continue;
        try {
          const order = await paypal("/v2/checkout/orders/" + id, {}, token);
          const plan = checkOrder(order, id, user);
          if (order.status === "COMPLETED") {
            await grantCompleted(order, id, user, plan);
            recovered++;
          }
        } catch { console.error("Unable to reconcile a pending PayPal order"); }
      }
      return json({ recovered });
    }
    return json({ error: "Unsupported action" }, 400);
  } catch (error) {
    console.error("PayPal checkout failed", error instanceof Error ? error.message : "Unknown error");
    return json({ error: error instanceof Error ? error.message : "Payment checkout failed." }, 400);
  }
});
