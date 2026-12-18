import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveCarrierStatus, isStaleCarrierEvent } from '../src/modules/commerce/domain/carrierStatus.js';
import { OrderRepository } from '../src/modules/commerce/infrastructure/OrderRepository.js';
import { Order } from '../src/modules/commerce/domain/Order.js';
import { store } from '../src/shared/database/store.js';

test('negative, reverse, and out-for-delivery scans cannot mark delivered', () => {
  for (const rawStatus of ['Undelivered', 'Not delivered', 'RTO Delivered', 'Return delivered', 'Out for delivery']) {
    assert.notEqual(resolveCarrierStatus({ current: 'Shipped', rawStatus, statusCode: 7 }), 'Delivered', rawStatus);
  }
  assert.equal(resolveCarrierStatus({ current: 'Shipped', rawStatus: 'DELIVERED', statusCode: 7 }), 'Delivered');
});

test('terminal states and delivered orders cannot regress', () => {
  for (const current of ['Cancelled', 'Refunded', 'Return requested', 'Delivered']) {
    assert.equal(resolveCarrierStatus({ current, rawStatus: 'IN TRANSIT', statusCode: 18 }), current);
    assert.equal(resolveCarrierStatus({ current, rawStatus: 'DELIVERED', statusCode: 7 }), current);
  }
  assert.equal(resolveCarrierStatus({ current: 'Shipped', rawStatus: 'DELIVERED', isReturn: true }), 'Shipped');
});

test('older or undated events cannot replace a known newer scan', () => {
  assert.equal(isStaleCarrierEvent({ timestamp: '08 09 2026 16:00:00' }, '09 09 2026 16:00:00'), true);
  assert.equal(isStaleCarrierEvent({ timestamp: '' }, '2026-09-09T16:00:00Z'), true);
  assert.equal(isStaleCarrierEvent({ timestamp: '2026-09-10T16:00:00Z' }, '09 09 2026 16:00:00'), false);
});

test('carrier writes reject a stale snapshot and match return AWBs', async () => {
  const repo = new OrderRepository();
  const order = new Order({ order_id: 'ORD-CARRIER-CAS-TEST', user_id: 'test', items: [{ product_id: 'p', title: 'Product', price: 100, quantity: 1 }],
    pricing: { total: 100 }, fulfillment: { status: 'Shipped', awb_code: 'FWD-CAS', shiprocket_return_awb: 'RET-CAS' } });
  await repo.create(order);
  try {
    const snapshot = await repo.findByAwb('RET-CAS');
    assert.equal(snapshot.order_id, order.order_id);
    const event = { event_id: 'one', status: 'DELIVERED', timestamp: '2026-09-09T00:00:00Z' };
    assert.ok(await repo.applyCarrierEvent(snapshot, { event, mappedStatus: 'Delivered', isReturn: false, stale: false }));
    assert.equal(await repo.applyCarrierEvent(snapshot, { event: { ...event, event_id: 'two' }, mappedStatus: 'Shipped', isReturn: false, stale: false }), null);
    const saved = await repo.findById(order.order_id);
    assert.equal(saved.fulfillment.status, 'Delivered');
    assert.equal(saved.fulfillment.shiprocket_last_event_id, 'one');
    assert.equal(saved.fulfillment.shiprocket_last_event_at, event.timestamp);
    assert.equal(await repo.applyCarrierEvent(snapshot, { event: { ...event, event_id: 'three' }, mappedStatus: 'Shipped', isReturn: true, stale: false }), null);
  } finally {
    store.orders = (store.orders || []).filter(item => item.order_id !== order.order_id);
  }
});

test('live checkout cannot use simulated delivery quotes', async () => {
  const { CheckoutUseCase } = await import('../src/modules/commerce/application/CheckoutUseCase.js');
  const checkout = new CheckoutUseCase({
    paymentGatewayService: { environment: 'PRODUCTION' },
    shiprocketService: { getConfiguration: () => ({ configured: true, environment: 'mock', testMode: true }) },
  });
  await assert.rejects(checkout.execute({ userId: 'test', paymentGateway: 'cashfree' }), /configured live delivery service/);
});
