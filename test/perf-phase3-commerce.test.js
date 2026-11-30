import assert from 'node:assert/strict';
import test from 'node:test';
import { CommerceController } from '../src/modules/commerce/presentation/commerce.controller.js';
import { OrderRepository } from '../src/modules/commerce/infrastructure/OrderRepository.js';
import { clearDatabaseBinding, setWorkerBindings } from '../src/shared/database/runtime.js';

const makeResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});

function makeController(getCouponAnalytics) {
  return new CommerceController({
    couponRepository: { list: async () => ({ items: [{ code: 'SAVE10' }], total: 1 }) },
    orderRepository: { getCouponAnalytics },
  });
}

test('public coupon list skips global order analytics and omits sales totals', async () => {
  let analyticsCalls = 0;
  const controller = makeController(async () => {
    analyticsCalls += 1;
    return { available: true, discounted_sales: 1234, total_discount_given: 99, total_redemptions: 12, by_coupon: { SAVE10: { discounted_sales: 1234 } } };
  });
  const res = makeResponse();

  await controller.listCoupons({ query: {}, user: { role: 'user' } }, res, (err) => { throw err; });

  assert.equal(analyticsCalls, 0);
  assert.equal(res.body.data.analytics.available, false);
  assert.equal(res.body.data.analytics.discounted_sales, 0);
  assert.equal(res.body.data.coupons[0].discounted_sales, 0);
});

test('admin coupon list retains sales analytics', async () => {
  const controller = makeController(async () => ({
    available: true,
    discounted_sales: 120,
    total_discount_given: 20,
    total_redemptions: 3,
    by_coupon: { SAVE10: { discounted_sales: 120 } },
  }));
  const res = makeResponse();

  await controller.listCoupons({ query: {}, user: { role: 'admin' } }, res, (err) => { throw err; });

  assert.equal(res.body.data.analytics.available, true);
  assert.equal(res.body.data.analytics.discounted_sales, 120);
  assert.equal(res.body.data.coupons[0].discounted_sales, 120);
});

test('D1 coupon analytics groups only paid coupon orders in SQL', async () => {
  let query = '';
  setWorkerBindings({
    DB: {
      prepare(sql) {
        query = sql;
        return { all: async () => ({ results: [
          { coupon_code: 'SAVE10', discounted_sales: 120, total_discount: 20, redemptions: 3 },
        ] }) };
      },
    },
  });

  try {
    const result = await new OrderRepository().getCouponAnalytics();
    assert.match(query, /FROM "orders"/);
    assert.match(query, /json_extract\(payload, '\$\.payment\.status'\) IN/);
    assert.match(query, /GROUP BY UPPER/);
    assert.equal(result.discounted_sales, 120);
    assert.equal(result.total_discount_given, 20);
    assert.equal(result.total_redemptions, 3);
    assert.equal(result.by_coupon.SAVE10.discounted_sales, 120);
  } finally {
    clearDatabaseBinding();
  }
});
