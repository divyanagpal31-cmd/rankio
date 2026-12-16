# Scanner and PayPal rollout

The scanner now connects to validated public IP addresses and checks each redirect.
It accepts HTTP on port 80 and HTTPS on port 443, with a 2 MiB response limit and
five redirects. DNS and TCP/TLS support must be confirmed in the hosted Edge runtime.
The optional browser renderer is disabled unless
`BROWSER_RENDER_PUBLIC_NETWORK_ONLY=true` is set alongside `BROWSER_RENDER_URL`.
Enable it only if the renderer independently blocks private destinations,
redirects and unsafe subresource requests.

## Development project first

1. Link the Supabase CLI to the development project and review
   `supabase migration list --linked` and `supabase db push --dry-run`.
2. Apply the migration with `supabase db push` after reviewing the output.
3. Deploy `scan` and `paypal-checkout` to that project. Checkout uses
   `verify_jwt = false` in config so PayPal can deliver signed webhooks.
   Checkout actions still verify the Supabase user explicitly.
4. In the matching PayPal app, register the webhook URL
   `https://PROJECT_REF.supabase.co/functions/v1/paypal-checkout` for
   payment capture completed and refunded events. Save its ID as
   `PAYPAL_WEBHOOK_ID` in that project's Edge Function secrets. Use sandbox
   credentials and the sandbox API base for development.
5. Check public HTTP and HTTPS scans, redirects, large pages, local URL rejection,
   self-scan rejection, and any configured renderer. Check Edge Function logs
   for DNS or TCP permission errors.
6. Purchase the 1-credit and 5-credit plans in sandbox. Verify the combined
   balance, repeated callbacks, report unlocks, cancellation, and refund handling.
   Verify a completed capture is recovered after closing the browser.

## Production

Back up the database, confirm the project reference, and repeat the migration
and function deployment in the production project. Configure a separate live
PayPal webhook and its ID when using live credentials. Allow any additional
trusted preview origins with the comma-separated `PAYPAL_RETURN_ORIGINS` secret.
Deploy the updated frontend after the migration and functions are in place.

Full refunds cancel the credits belonging to that purchase. Partial refunds
are recorded for manual review and do not automatically remove credits.
Monitor webhook delivery and reconcile failed events in PayPal. Login also
checks recent unrecorded orders for completed captures.

Keep checkout disabled during a rollback until the database and function versions
are compatible. The previous checkout code expires other active subscriptions,
so it must not be used with the new multiple-purchase credit model.
