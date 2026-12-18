import test from 'node:test';
import assert from 'node:assert/strict';
import { Miniflare } from 'miniflare';
import { D1Model } from '../src/shared/database/D1Model.js';
import { runWithDatabaseBinding } from '../src/shared/database/runtime.js';
import { OrderRepository } from '../src/modules/commerce/infrastructure/OrderRepository.js';
import { Order } from '../src/modules/commerce/domain/Order.js';

test('D1 carrier updates preserve cursors and reject competing stale writes', async () => {
  const runtime = new Miniflare({ workers: [{ config: { name: 'isolated-carrier-test', compatibilityDate: '2026-11-16', manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok") } }' } } }, env: { DB: { type: 'd1', id: 'isolated-carrier-db' } } } }] });
  try {
    const db = await runtime.getD1Database('DB');
    await db.exec('CREATE TABLE orders (row_key TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)), created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);');
    await db.exec('CREATE TABLE filter_test (row_key TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);');
    await runWithDatabaseBinding(db, async () => {
      const filters = new D1Model('filter_test');
      await filters.create({ id: 'object', metadata: { slug: 'hair-care' } });
      await filters.create({ id: 'array', metadata: [{ slug: 'hair-care' }] });
      await filters.create({ id: 'other', metadata: { slug: 'other' } });
      assert.deepEqual((await filters.find({ 'metadata.slug': 'hair-care' }).lean()).map(row => row.id).sort(), ['array', 'object']);
      const repo = new OrderRepository();
      const order = new Order({ order_id: 'ORD-D1-CARRIER', user_id: 'test',
        items: [{ product_id: 'p', price: 100, quantity: 1 }], pricing: { total: 100 },
        fulfillment: { status: 'Shipped', awb_code: 'AWB-FWD', shiprocket_return_awb: 'AWB-RETURN' } });
      await repo.create(order);
      const snapshot = await repo.findByAwb('AWB-RETURN');
      assert.ok(snapshot, 'return AWB must be indexed in the stored order');
      const event = { event_id: 'scan-1', status: 'DELIVERED', timestamp: '2026-09-09T00:00:00Z' };
      assert.ok(await repo.applyCarrierEvent(snapshot, { event, mappedStatus: 'Delivered', isReturn: false, stale: false }));
      assert.equal(await repo.applyCarrierEvent(snapshot, { event: { ...event, event_id: 'scan-2' }, mappedStatus: 'Shipped', isReturn: true, stale: false }), null);
      const saved = await repo.findById(order.order_id);
      assert.equal(saved.fulfillment.status, 'Delivered');
      assert.equal(saved.fulfillment.shiprocket_last_event_id, 'scan-1');
      assert.equal(saved.fulfillment.shiprocket_last_event_at, event.timestamp);
      assert.equal(saved.timeline.at(-1).label, 'Carrier update: DELIVERED');
      const pending = new Order({ order_id: 'ORD-D1-PAYMENT', user_id: 'test',
        items: [{ product_id: 'p', price: 100, quantity: 1 }], pricing: { total: 100 },
        payment: { gateway: 'cashfree', payment_status: 'Pending', payment_intent_id: 'ORD-D1-PAYMENT' },
        fulfillment: { status: 'Preparing' } });
      await repo.create(pending);
      const capture = { orderId: pending.order_id, paymentIntentId: pending.order_id, paymentId: 'payment-1' };
      const results = await Promise.all([repo.markPaymentCaptured(capture), repo.markPaymentCaptured(capture)]);
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal((await repo.findById(pending.order_id)).payment.payment_status, 'Paid');
      const snapshot2 = await repo.findById(pending.order_id);
      await Promise.all([
        repo.update(pending.order_id, { payment: { gateway_status: 'captured' } }),
        repo.applyCarrierEvent(snapshot2, { event: { event_id: 'scan-3', status: 'IN TRANSIT', timestamp: '2026-09-10T00:00:00Z' },
          mappedStatus: 'Shipped', isReturn: false, stale: false }),
      ]);
      const combined = await repo.findById(pending.order_id);
      assert.equal(combined.payment.payment_status, 'Paid');
      assert.equal(combined.payment.gateway_status, 'captured');
      assert.equal(combined.fulfillment.status, 'Shipped');
      assert.equal(combined.fulfillment.shiprocket_last_event_id, 'scan-3');
    });
  } finally { await runtime.dispose(); }
});
