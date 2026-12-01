# Dr Hair email OTP setup

The password reset and password signup email verification flows use the existing Cloudflare D1 storage and the Resend HTTP API directly. No Resend SDK or paid email provider is required. OTPs are stored as purpose-bound HMAC-SHA256 values; the plaintext code is sent only to the recipient and is never returned by the API.

## Resend domain and DNS

1. Add `drhairindia.com` in Resend. Copy the generated SPF TXT, DKIM record, and return-path SPF/MX records shown for that domain from the Resend dashboard. Record names and values are domain-specific; do not substitute generic values or replace an existing SPF record without merging all authorized senders.
2. Publish the records at your DNS host and wait until Resend marks the domain verified.
3. Publish a DMARC TXT record at `_dmarc.drhairindia.com`, for example `v=DMARC1; p=none; rua=mailto:<mailbox-you-monitor>`. Replace the report address with a mailbox you monitor. Start with `p=none`, review reports, then move to `quarantine` and `reject` after confirming all legitimate senders.
4. Use `noreply@drhairindia.com` as the verified sender. `support@drhair.in` is the configured reply-to address.

## Configuration

Local non-production environment (`backend/.dev.vars`, which must not be committed):

```dotenv
RESEND_API_KEY=re_...
EMAIL_FROM=noreply@drhairindia.com
EMAIL_REPLY_TO=support@drhair.in
OTP_EXPIRY_SECONDS=300
OTP_RESEND_COOLDOWN=60
```

Set `RESEND_API_KEY` as a Cloudflare secret for the environment you intend to use. Keep the other values in that environment's vars. Do not put the key in Flutter, source control, build arguments, or logs. The existing `JWT_SECRET` also protects OTP HMACs and must remain configured as a Cloudflare secret.

## Routes and behavior

- `POST /api/v1/auth/send-signup-otp`: password signup requires `phone`, `email`, and `name`; sends one phone code and a separate email code.
- `POST /api/v1/auth/register`: requires `phone`, `email`, `password`, `otp`, and `email_otp`.
- `POST /api/v1/auth/forgot-password`: accepts `email` or the legacy `login` alias containing an email address and returns the same generic response whether or not the account exists. Phone numbers are rejected and never sent to SMS for password recovery.
- `POST /api/v1/auth/reset-password`: accepts `email` or the legacy `login` alias, `otp`, and `newPassword`; the reset code must be valid and unused. A successful reset revokes active sessions.

Codes expire after five minutes, are limited to five verification attempts, and are purpose-scoped. A code can be consumed once. Resends are limited to one per email/phone per 60 seconds; request limits are also applied by identity and IP and use the existing D1 rate-limit store when bound. Resend's current free plan includes 3,000 transactional emails/month with a 100/day cap; keep transactional overages disabled to remain free.

## Non-production verification

1. Configure a Resend test/staging key and use a mailbox you control; never use a real patient account for flow tests.
2. Start the local Worker against its local D1 database and test signup with a test phone/SMS provider plus test email. Confirm both codes are required and successful signup proceeds.
3. Request a reset for a test account, use the emailed code, and confirm the new password works while the old one does not.
4. Check expiry, five incorrect attempts, replay after successful use, and immediate resend rejection. Verify a different address can request a code and repeated same-address requests are throttled.
5. Automated checks: `npm test`, `npm run typecheck`, and `npm run build:cloudflare`.

## Deployment checklist

After staging verification, set the Resend key separately for the intended Cloudflare environment with `wrangler secret put RESEND_API_KEY --env testing` or, for the root production environment, `wrangler secret put RESEND_API_KEY`. Confirm `EMAIL_FROM`, `EMAIL_REPLY_TO`, `OTP_EXPIRY_SECONDS`, `OTP_RESEND_COOLDOWN`, and `JWT_SECRET` are present for that environment. Deploy using the project's normal release process only after domain verification and staging checks; this implementation does not run deployment or change production data.
