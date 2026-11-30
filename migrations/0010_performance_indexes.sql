-- Close remaining high-volume lookup gaps without changing stored payloads.
-- Email has a full expression index so OR-based login predicates can use it
-- even when SQLite cannot prove the existing partial-index predicate.
CREATE INDEX IF NOT EXISTS "idx_users_email_lookup"
  ON "users" (json_extract(payload, '$.email'));

CREATE INDEX IF NOT EXISTS "idx_users_phone_normalized_lookup"
  ON "users" (json_extract(payload, '$.phoneNormalized'));

-- Product lookups accept either id or SKU. `id` already has a unique index.
CREATE INDEX IF NOT EXISTS "idx_products_sku_lookup"
  ON "products" (json_extract(payload, '$.sku'));

-- Public/admin review filters and chronological list paths.
CREATE INDEX IF NOT EXISTS "idx_reviews_type_status_page_created_read"
  ON "reviews" (
    json_extract(payload, '$.review_type') ASC,
    json_extract(payload, '$.status') ASC,
    json_extract(payload, '$.page') ASC,
    json_extract(payload, '$.created_at') DESC
  );

-- Public videos filter by status and category and return newest first.
CREATE INDEX IF NOT EXISTS "idx_videos_status_category_created_read"
  ON "videos" (
    json_extract(payload, '$.status') ASC,
    json_extract(payload, '$.category') ASC,
    json_extract(payload, '$.created_at') DESC
  );

-- Published content is filtered by status/type/placement and ordered for display.
CREATE INDEX IF NOT EXISTS "idx_content_status_type_placement_sort_created_read"
  ON "content_items" (
    json_extract(payload, '$.status') ASC,
    json_extract(payload, '$.type') ASC,
    json_extract(payload, '$.placement') ASC,
    json_extract(payload, '$.sortOrder') ASC,
    json_extract(payload, '$.created_at') DESC
  );

-- Order list filters combine fulfillment/payment status with newest-first order.
CREATE INDEX IF NOT EXISTS "idx_orders_fulfillment_payment_created_read"
  ON "orders" (
    json_extract(payload, '$.fulfillment.status') ASC,
    json_extract(payload, '$.payment.payment_status') ASC,
    json_extract(payload, '$.created_at') DESC
  );

CREATE INDEX IF NOT EXISTS "idx_orders_payment_status_created_read"
  ON "orders" (
    json_extract(payload, '$.payment.payment_status') ASC,
    json_extract(payload, '$.created_at') DESC
  );

CREATE INDEX IF NOT EXISTS "idx_orders_coupon_payment_created_read"
  ON "orders" (
    json_extract(payload, '$.pricing.coupon_code') ASC,
    json_extract(payload, '$.payment.status') ASC,
    json_extract(payload, '$.created_at') DESC
  )
  WHERE json_type(payload, '$.pricing.coupon_code') = 'text'
    AND json_extract(payload, '$.pricing.coupon_code') <> '';

-- Support inbox defaults to newest-first; admins commonly filter status.
CREATE INDEX IF NOT EXISTS "idx_support_status_created_read"
  ON "support_inquiries" (
    json_extract(payload, '$.status') ASC,
    json_extract(payload, '$.created_at') DESC
  );

CREATE INDEX IF NOT EXISTS "idx_support_user_created_read"
  ON "support_inquiries" (
    json_extract(payload, '$.user_id') ASC,
    json_extract(payload, '$.created_at') DESC
  );
