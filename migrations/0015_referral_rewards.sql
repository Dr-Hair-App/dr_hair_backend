CREATE TABLE referral_codes (
  user_id TEXT PRIMARY KEY NOT NULL,
  code TEXT UNIQUE NOT NULL
);

CREATE TABLE referral_claims (
  invitee_id TEXT PRIMARY KEY NOT NULL,
  inviter_id TEXT NOT NULL,
  reward_code TEXT UNIQUE NOT NULL,
  amount INTEGER NOT NULL CHECK (amount > 0),
  minimum_order INTEGER NOT NULL CHECK (minimum_order > amount),
  payment_environment TEXT NOT NULL,
  claimed_at TEXT NOT NULL,
  CHECK (invitee_id <> inviter_id)
);

CREATE INDEX idx_referral_claims_inviter ON referral_claims (inviter_id, claimed_at DESC);

CREATE UNIQUE INDEX idx_orders_referral_reward ON orders (json_extract(payload, '$.pricing.coupon_code'))
WHERE json_extract(payload, '$.pricing.coupon_code') GLOB 'RG-*'
  AND (json_extract(payload, '$.fulfillment.status') IS NOT 'Cancelled'
    OR json_extract(payload, '$.payment.paid_at') IS NOT NULL);

CREATE VIEW referral_rewards AS
SELECT claim.*,
  CASE
    WHEN EXISTS (
      SELECT 1 FROM orders
      WHERE json_extract(payload, '$.pricing.coupon_code') GLOB 'RG-*'
        AND json_extract(payload, '$.pricing.coupon_code') = claim.reward_code
        AND (json_extract(payload, '$.fulfillment.status') IS NOT 'Cancelled'
          OR json_extract(payload, '$.payment.paid_at') IS NOT NULL)
    ) THEN 'used'
    WHEN EXISTS (
      SELECT 1 FROM orders
      WHERE json_extract(payload, '$.user_id') = claim.invitee_id
        AND julianday(json_extract(payload, '$.created_at')) >= julianday(claim.claimed_at)
        AND json_extract(payload, '$.payment.gateway') = 'cashfree'
        AND json_extract(payload, '$.payment.gateway_environment') = claim.payment_environment
        AND json_extract(payload, '$.payment.payment_status') = 'Paid'
        AND json_extract(payload, '$.payment.paid_at') IS NOT NULL
        AND length(json_extract(payload, '$.payment.transaction_id')) > 0
        AND coalesce(json_extract(payload, '$.payment.refund_amount'), 0) = 0
        AND coalesce(json_extract(payload, '$.payment.refund_pending_amount'), 0) = 0
        AND json_extract(payload, '$.fulfillment.status') = 'Delivered'
        AND json_extract(payload, '$.pricing.total') >= claim.minimum_order
    ) THEN 'available'
    ELSE 'pending'
  END AS status
FROM referral_claims claim;

CREATE TRIGGER orders_validate_referral_reward
BEFORE INSERT ON orders
WHEN json_extract(NEW.payload, '$.pricing.coupon_code') GLOB 'RG-*'
  AND NOT EXISTS (
    SELECT 1 FROM referral_rewards
    WHERE reward_code = json_extract(NEW.payload, '$.pricing.coupon_code')
      AND inviter_id = json_extract(NEW.payload, '$.user_id')
      AND status = 'available'
      AND amount = json_extract(NEW.payload, '$.pricing.discount')
      AND minimum_order <= json_extract(NEW.payload, '$.pricing.subtotal')
  )
BEGIN
  SELECT RAISE(ABORT, 'REFERRAL_GIFT_UNAVAILABLE');
END;
