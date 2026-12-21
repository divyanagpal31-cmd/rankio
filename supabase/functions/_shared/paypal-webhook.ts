import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

// PayPal calls the checkout function without a Supabase JWT. Verify the
// webhook signature and retrieve the payment from PayPal before changing data.
export async function handlePayPalWebhook(req: Request, admin: SupabaseClient, base: string,
  client: string, secret: string, token: string): Promise<Response> {
  const reply = (status: number) => new Response(null, { status });
  const webhookId = Deno.env.get("PAYPAL_WEBHOOK_ID") ?? "";
  if (!webhookId) return reply(503);
  let stage = "read_event";
  try {
    const event = await req.json();
    const headers = ["paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id",
      "paypal-transmission-sig", "paypal-transmission-time"].map(name => req.headers.get(name));
    if (headers.some(value => !value)) return reply(400);
    const api = async (path: string, body?: unknown) => {
      const response = await fetch(base + path, { method: body ? "POST" : "GET",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) {
        console.error("PayPal webhook API request failed", { stage, status: response.status });
        throw new Error("PayPal verification unavailable");
      }
      return await response.json();
    };
    stage = "verify_signature";
    const verified = await api("/v1/notifications/verify-webhook-signature", {
      auth_algo: headers[0], cert_url: headers[1], transmission_id: headers[2],
      transmission_sig: headers[3], transmission_time: headers[4],
      webhook_id: webhookId, webhook_event: event,
    });
    if (verified.verification_status !== "SUCCESS") return reply(400);
    if (event.event_type === "PAYMENT.CAPTURE.COMPLETED") {
      const orderId = event.resource?.supplementary_data?.related_ids?.order_id;
      if (!/^[A-Z0-9]{10,40}$/.test(orderId ?? "")) return reply(503);
      const { data: t, error } = await admin.from("payment_transactions").select("*")
        .eq("provider", "paypal").eq("provider_order_id", orderId).maybeSingle();
      if (error || !t) return reply(503);
      const order = await api("/v2/checkout/orders/" + orderId);
      const unit = order.purchase_units?.[0];
      const captures = unit?.payments?.captures;
      const capture = Array.isArray(captures) && captures.length === 1 ? captures[0] : null;
      const amounts: Record<string, string> = { starter: "9.99", growth: "34.99" };
      const expected = amounts[t.plan_slug];
      const currency = (Deno.env.get("PAYPAL_CURRENCY") ?? "USD").toUpperCase();
      if (order.id !== orderId || order.intent !== "CAPTURE" || order.status !== "COMPLETED" ||
          order.purchase_units?.length !== 1 || unit?.custom_id !== t.user_id ||
          unit?.reference_id !== t.plan_slug || !expected || String(unit.amount?.value) !== expected ||
          unit.amount?.currency_code !== currency || capture?.status !== "COMPLETED" ||
          !capture.id || String(capture.amount?.value) !== expected || capture.amount?.currency_code !== currency) {
        return reply(503);
      }
      const result = await admin.rpc("record_verified_paypal_purchase", {
        p_user_id: t.user_id, p_order_id: orderId, p_capture_id: capture.id,
        p_payer_id: order.payer?.payer_id ?? null, p_plan: t.plan_slug,
        p_amount: expected, p_currency: currency,
        p_payload: { order_id: orderId, capture_id: capture.id, status: capture.status },
      });
      if (result.error) return reply(503);
    } else if (event.event_type === "PAYMENT.CAPTURE.REFUNDED" ||
               event.event_type === "PAYMENT.CAPTURE.PARTIALLY_REFUNDED") {
      const up = event.resource?.links?.find((link: any) => link.rel === "up")?.href ?? "";
      const captureId = event.resource?.supplementary_data?.related_ids?.capture_id ??
        /\/v2\/payments\/captures\/([A-Z0-9]{10,40})(?:$|\?)/.exec(up)?.[1];
      if (!/^[A-Z0-9]{10,40}$/.test(captureId ?? "")) {
        console.error("PayPal refund webhook: capture ID missing");
        return reply(503);
      }
      stage = "retrieve_refund_capture";
      const capture = await api("/v2/payments/captures/" + captureId);
      if (capture.id !== captureId || !["REFUNDED", "PARTIALLY_REFUNDED"].includes(capture.status)) {
        console.error("PayPal refund webhook: capture not yet verified");
        return reply(503);
      }
      stage = "record_refund";
      const result = await admin.rpc("record_paypal_refund", { p_capture_id: captureId, p_status: capture.status });
      if (result.error) {
        console.error("PayPal refund database update failed", { code: result.error.code });
        return reply(503);
      }
    }
    return reply(200);
  } catch {
    console.error("PayPal webhook processing failed", { stage });
    return reply(503);
  }
}
