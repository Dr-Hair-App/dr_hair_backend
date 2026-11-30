-- Admin list and audit filters commonly combine a status/actor/action filter
-- with descending chronological order. Keep indexes limited to those paths.
CREATE INDEX IF NOT EXISTS "idx_audit_events_action_created_read"
  ON "audit_events" (
    json_extract(payload, '$.action') ASC,
    json_extract(payload, '$.created_at') DESC
  );

CREATE INDEX IF NOT EXISTS "idx_audit_events_actor_created_read"
  ON "audit_events" (
    json_extract(payload, '$.actorId') ASC,
    json_extract(payload, '$.created_at') DESC
  );

CREATE INDEX IF NOT EXISTS "idx_hair_tests_status_created_read"
  ON "hair_tests" (
    json_extract(payload, '$.status') ASC,
    json_extract(payload, '$.created_at') DESC
  );

CREATE INDEX IF NOT EXISTS "idx_orders_created_read"
  ON "orders" (json_extract(payload, '$.created_at') DESC);

CREATE INDEX IF NOT EXISTS "idx_clinical_reports_visibility_deleted_read"
  ON "clinical_reports" (
    json_extract(payload, '$.visibility') ASC,
    json_extract(payload, '$.deleted_at') ASC
  );
