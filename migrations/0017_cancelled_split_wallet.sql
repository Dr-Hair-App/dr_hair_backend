-- A cancelled split payment must also release its original wallet contribution.
DROP TRIGGER wallet_product_reversal;
CREATE TRIGGER wallet_product_reversal
AFTER UPDATE OF payload ON orders
WHEN json_extract(NEW.payload,'$.fulfillment.status') = 'Cancelled'
   OR json_extract(NEW.payload,'$.payment.payment_status') = 'Refunded'
BEGIN
  INSERT OR IGNORE INTO wallet_entries(reference,user_id,amount_paise,kind)
  SELECT 'reverse:' || reference,user_id,-amount_paise,'reversal'
    FROM wallet_entries WHERE reference = 'order:' || NEW.row_key AND kind = 'purchase';
END;
