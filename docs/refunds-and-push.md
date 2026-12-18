# Cancellation refunds and push notifications

Patients cancelling an eligible paid Cashfree order or appointment select the Dr. Hair wallet or the original payment method. Wallet credits are recorded in the wallet ledger immediately on successful processing. Original-method refunds remain pending until Cashfree confirms them. The displayed 2–3 business days is an estimate and depends on the payment provider and bank. Split orders return the original wallet contribution to the wallet and route the Cashfree portion to the selected destination.

## Setup

- Apply D1 migration `0017_cancelled_split_wallet.sql` before serving the updated backend. Run the existing migration workflow against the intended environment.
- Configure Cashfree credentials and the public HTTPS `CASHFREE_WEBHOOK_URL` for the existing commerce webhook endpoint. Configure refund events in the Cashfree dashboard and verify signed deliveries. Localhost cannot receive provider webhooks without a reachable HTTPS endpoint.
- Set server secrets `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` for an FCM service account with permission to send messages. Keep the private key server-side.
- For web push, configure the five `NEXT_PUBLIC_FIREBASE_*` variables in `web_app/.env.example` from the same Firebase project, including the Web Push certificate key. Rebuild the web app after changing public variables. Browser push requires HTTPS or localhost, a supported browser and explicit notification permission.
- Mobile push uses the existing Firebase app configuration and device-token registration. Enable notifications in the browser's portal notification settings or the mobile app and verify a device receives a test message.

## Verification

Use Cashfree sandbox to exercise successful, pending and failed refunds for both orders and appointments. Confirm wallet balance and ledger references, original-method status, signed webhook replay handling, and notification history and delivery on both platforms. Provider processing and device delivery can take longer than the displayed estimate.
