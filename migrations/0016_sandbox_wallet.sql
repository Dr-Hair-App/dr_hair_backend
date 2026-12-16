CREATE TABLE wallet_topups (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  request_key TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise BETWEEN 10000 AND 2500000),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'credited', 'expired')),
  payment_id TEXT UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, request_key)
);
CREATE INDEX wallet_topups_patient ON wallet_topups (user_id, created_at DESC, id DESC);

CREATE TABLE wallet_entries (
  reference TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  amount_paise INTEGER NOT NULL CHECK (amount_paise <> 0),
  kind TEXT NOT NULL CHECK (kind IN ('topup', 'purchase', 'booking', 'reversal', 'topup_refund')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX wallet_entries_patient ON wallet_entries (user_id, created_at DESC, reference DESC);

CREATE TRIGGER wallet_credit_verified_topup
AFTER UPDATE OF status ON wallet_topups
WHEN NEW.status = 'credited' AND OLD.status <> 'credited'
BEGIN
  INSERT INTO wallet_entries(reference, user_id, amount_paise, kind)
  VALUES (NEW.id, NEW.user_id, NEW.amount_paise, 'topup');
END;

CREATE TRIGGER wallet_product_debit
AFTER INSERT ON orders
WHEN json_extract(NEW.payload,'$.pricing.wallet_paise') > 0
BEGIN
  SELECT RAISE(ABORT,'WALLET_BALANCE_CHANGED')
  WHERE json_extract(NEW.payload,'$.pricing.wallet_paise') >
    coalesce((SELECT sum(amount_paise) FROM wallet_entries
      WHERE user_id = json_extract(NEW.payload,'$.user_id')),0);
  INSERT INTO wallet_entries(reference,user_id,amount_paise,kind)
  VALUES ('order:' || NEW.row_key,json_extract(NEW.payload,'$.user_id'),
    -json_extract(NEW.payload,'$.pricing.wallet_paise'),'purchase');
END;

CREATE TRIGGER wallet_product_reversal
AFTER UPDATE OF payload ON orders
WHEN (json_extract(NEW.payload,'$.fulfillment.status') = 'Cancelled'
      AND json_extract(NEW.payload,'$.payment.paid_at') IS NULL)
   OR json_extract(NEW.payload,'$.payment.payment_status') = 'Refunded'
BEGIN
  INSERT OR IGNORE INTO wallet_entries(reference,user_id,amount_paise,kind)
  SELECT 'reverse:' || reference,user_id,-amount_paise,'reversal'
    FROM wallet_entries WHERE reference = 'order:' || NEW.row_key AND kind = 'purchase';
END;

CREATE UNIQUE INDEX orders_invitee_discount_once
ON orders (json_extract(payload,'$.user_id'))
WHERE json_extract(payload,'$.pricing.invitee_discount') > 0
  AND (json_extract(payload,'$.fulfillment.status') IS NOT 'Cancelled'
    OR json_extract(payload,'$.payment.paid_at') IS NOT NULL);

CREATE TRIGGER wallet_booking_debit
AFTER INSERT ON clinic_appointments
WHEN json_extract(NEW.payload,'$.payment_method') = 'Wallet'
 AND json_extract(NEW.payload,'$.payment_status') = 'Paid'
BEGIN
  SELECT RAISE(ABORT,'WALLET_BALANCE_CHANGED')
  WHERE round(json_extract(NEW.payload,'$.consultation_fee') * 100) >
    coalesce((SELECT sum(amount_paise) FROM wallet_entries
      WHERE user_id = CAST(json_extract(NEW.payload,'$.userId') AS TEXT)),0);
  INSERT INTO wallet_entries(reference,user_id,amount_paise,kind)
  VALUES ('booking:' || NEW.row_key,CAST(json_extract(NEW.payload,'$.userId') AS TEXT),
    -CAST(round(json_extract(NEW.payload,'$.consultation_fee') * 100) AS INTEGER),'booking');
END;

CREATE TRIGGER wallet_booking_reversal
AFTER UPDATE OF payload ON clinic_appointments
WHEN json_extract(NEW.payload,'$.status') = 'Cancelled'
BEGIN
  INSERT OR IGNORE INTO wallet_entries(reference,user_id,amount_paise,kind)
  SELECT 'reverse:' || reference,user_id,-amount_paise,'reversal'
    FROM wallet_entries WHERE reference = 'booking:' || NEW.row_key AND kind = 'booking';
END;

DROP VIEW referral_rewards;
CREATE VIEW referral_rewards AS
SELECT claim.*, CASE
    WHEN EXISTS (
      SELECT 1 FROM orders
      WHERE json_extract(payload, '$.pricing.coupon_code') GLOB 'RG-*'
        AND json_extract(payload, '$.pricing.coupon_code') = claim.reward_code
        AND (json_extract(payload, '$.fulfillment.status') IS NOT 'Cancelled'
          OR json_extract(payload, '$.payment.paid_at') IS NOT NULL)
    ) THEN 'used'
    WHEN qualified = 1 THEN 'available' ELSE 'pending' END AS status
FROM (SELECT claim.*, CASE WHEN EXISTS (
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
        AND (json_extract(payload, '$.pricing.total')
          + coalesce(json_extract(payload, '$.pricing.wallet_paise'),0) / 100.0
          + coalesce(json_extract(payload, '$.pricing.invitee_discount'),0)) >= claim.minimum_order
    ) THEN 1 ELSE 0 END AS qualified
  FROM referral_claims claim) claim;
