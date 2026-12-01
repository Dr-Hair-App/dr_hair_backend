-- Payment gateway callbacks resolve appointments by the provider's order ID.
-- Keep the lookup indexed as appointment volume grows without constraining
-- older records that may contain duplicate or empty provider IDs.
CREATE INDEX IF NOT EXISTS "idx_clinic_appointments_payment_order_id_read"
  ON "clinic_appointments" (json_extract(payload, '$.payment_order_id'));
