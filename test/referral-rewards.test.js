import { applyD1Migration } from './helpers/d1-migrations.js';
import { getWallet, startTopup, reconcileTopup, recordTopupRefund } from '../src/modules/rewards/WalletRepository.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { setWorkerBindings, clearDatabaseBinding } from '../src/shared/database/runtime.js';
import { applyReferral, getInviteeDiscount, getRewards } from '../src/modules/rewards/RewardsRepository.js';
import { CouponRepository } from '../src/modules/commerce/infrastructure/CouponRepository.js';

test('Cashfree referrals unlock private checkout gifts and prevent double redemption', async () => {
  const runtime = new Miniflare({
    workers: [{
      config: {
        name: 'referral-test',
        compatibilityDate: '2026-11-16',
        manifest: {
          mainModule: 'index.js',
          modules: {
            'index.js': {
              type: 'esm',
              contents: 'export default { fetch() { return new Response("ok"); } }',
            },
          },
        },
        env: { DB: { type: 'd1', id: 'referral-test' } },
      },
    }],
  });
  try {
    const db = await runtime.getD1Database('DB');
    const bindings = {
      DB: db, DRHAIR_DEPLOYMENT_ENV: 'testing', CASHFREE_ENV: 'TEST',
      REFERRAL_REWARD_INR: '100', REFERRAL_MIN_ORDER_INR: '500',
    };
    setWorkerBindings(bindings);
    for (const file of ['0001_initial_schema.sql', '0015_referral_rewards.sql', '0016_sandbox_wallet.sql']) {
      const sql = await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8');
      await applyD1Migration(db, sql);
    }
    for (const id of [1, 2, 3]) {
      await db.prepare('INSERT INTO users (row_key, payload) VALUES (?, ?)')
        .bind(String(id), JSON.stringify({ id })).run();
    }
    const inviter = await getRewards('1');
    assert.match(inviter.code, /^DH-[A-F0-9]{7}$/);
    assert.equal((await getRewards('1')).code, inviter.code);
    await assert.rejects(() => applyReferral('1', inviter.code), { statusCode: 400 });
    const competing = await getRewards('3');
    await applyReferral('2', inviter.code);
    await applyReferral('2', inviter.code);
    await assert.rejects(() => applyReferral('2', competing.code), { statusCode: 409 });
    assert.equal((await getRewards('2')).has_applied_code, true);
    assert.equal((await getRewards('1')).activity[0].status, 'pending');

    const createdAt = new Date().toISOString();
    const writeOrder = (id, order) => db.prepare('INSERT INTO orders (row_key, payload) VALUES (?, ?)')
      .bind(id, JSON.stringify(order)).run();
    const updateOrder = (id, order) => db.prepare('UPDATE orders SET payload = ? WHERE row_key = ?')
      .bind(JSON.stringify(order), id).run();
    const original = {
      user_id: '2', created_at: createdAt,
      payment: { gateway: 'cashfree', gateway_environment: 'TEST', payment_status: 'Pending' },
      pricing: { total: 500 },
      fulfillment: { status: 'Delivered' },
    };
    await writeOrder('invitee', original);
    assert.equal((await getRewards('1')).available_balance, 0);
    original.payment = {
      ...original.payment, payment_status: 'Paid', transaction_id: 'test-payment', paid_at: createdAt,
    };
    await updateOrder('invitee', original);
    const wallet = await getRewards('1');
    assert.equal(wallet.available_balance, 100);
    const giftCode = wallet.activity[0].gift_code;
    const coupons = new CouponRepository();
    assert.equal(await coupons.findByCode(giftCode, '2'), null);
    assert.equal((await coupons.findByCode(giftCode, '1')).discount_value, 100);

    const redemption = {
      user_id: '1',
      pricing: { coupon_code: giftCode, discount: 100, subtotal: 500 },
      payment: { payment_status: 'Pending' },
      fulfillment: { status: 'New' },
    };
    await assert.rejects(() => writeOrder('unauthorized', { ...redemption, user_id: '2' }), /REFERRAL_GIFT_UNAVAILABLE/);
    const attempts = await Promise.allSettled([writeOrder('redeem-a', redemption), writeOrder('redeem-b', redemption)]);
    assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
    assert.equal((await getRewards('1')).activity[0].status, 'used');
    const activeId = attempts[0].status === 'fulfilled' ? 'redeem-a' : 'redeem-b';
    await updateOrder(activeId, { ...redemption, fulfillment: { status: 'Cancelled' } });
    assert.equal((await getRewards('1')).available_balance, 100);
    await writeOrder('redeem-retry', redemption);
    await updateOrder('redeem-retry', { ...redemption, fulfillment: { status: 'Cancelled' } });
    original.payment.refund_pending_amount = 500;
    await updateOrder('invitee', original);
    assert.equal((await getRewards('1')).available_balance, 0);
    await assert.rejects(() => writeOrder('after-refund', redemption), /REFERRAL_GIFT_UNAVAILABLE/);
    assert.equal((await getRewards('1')).total_referrals, 0);
    await applyReferral('3', inviter.code);
    assert.equal(await getInviteeDiscount('3', 500), 20);

    let paid = false;
    const gateway = {
      assertConfigured() {},
      createPaymentIntent: async ({ orderId }) => ({ orderId, payment_session_id: 'sandbox-session' }),
      getPaymentOrder: async (id) => ({ order_id: id, order_status: paid ? 'PAID' : 'ACTIVE' }),
      verifyCapturedPayment: async () => ({ transaction_id: 'sandbox-payment-unique' }),
    };
    const request = { userId: '1', amount: 100000, requestKey: 'sandbox-test-topup', gateway };
    const topup = await startTopup(request);
    assert.equal((await startTopup(request)).id, topup.id);
    await assert.rejects(() => startTopup({ ...request, amount: 20000 }), { statusCode: 409 });
    await assert.rejects(() => reconcileTopup({ id: topup.id, userId: '2', gateway }), { statusCode: 404 });
    assert.equal((await reconcileTopup({ id: topup.id, userId: '1', gateway })).status, 'pending');
    assert.equal((await getWallet('1')).balance_paise, 0);
    paid = true;
    await Promise.all([
      reconcileTopup({ id: topup.id, userId: '1', gateway }),
      reconcileTopup({ id: topup.id, paymentId: 'sandbox-payment-unique', gateway }),
    ]);
    assert.equal((await getWallet('1')).balance_paise, 100000);

    const product = { user_id: '1', pricing: { wallet_paise: 70000 },
      fulfillment: { status: 'New' }, payment: { payment_status: 'Pending' } };
    await writeOrder('wallet-order', product);
    const appointment = { userId: 1, consultation_fee: 500, payment_method: 'Wallet',
      payment_status: 'Paid', status: 'Requested' };
    const book = () => db.prepare('INSERT INTO clinic_appointments(row_key,payload) VALUES (?,?)')
      .bind('wallet-appointment', JSON.stringify(appointment)).run();
    await assert.rejects(book, /WALLET_BALANCE_CHANGED/);
    await updateOrder('wallet-order', { ...product, fulfillment: { status: 'Cancelled' } });
    assert.equal((await getWallet('1')).balance_paise, 100000);
    await book();
    assert.equal((await getWallet('1')).balance_paise, 50000);
    await db.prepare('UPDATE clinic_appointments SET payload = ? WHERE row_key = ?')
      .bind(JSON.stringify({ ...appointment,status: 'Cancelled' }), 'wallet-appointment').run();
    assert.equal((await getWallet('1')).balance_paise, 100000);

    const refund = { cf_refund_id: 'refund-1', refund_amount: 100, refund_currency: 'INR', refund_status: 'SUCCESS' };
    await recordTopupRefund(topup.id, refund);
    await recordTopupRefund(topup.id, refund);
    assert.equal((await getWallet('1')).balance_paise, 90000);
    assert.deepEqual((await getWallet('1', 0, 'credit')).activity.map((entry) => entry.kind).sort(),
      ['reversal', 'reversal', 'topup']);
    assert.deepEqual((await getWallet('1', 0, 'debit')).activity.map((entry) => entry.kind).sort(),
      ['booking', 'purchase', 'topup_refund']);

    setWorkerBindings({ ...bindings, DRHAIR_DEPLOYMENT_ENV: 'production' });
    assert.equal((await getRewards('1')).enabled, true);
    assert.equal((await getWallet('1')).enabled, true);
  } finally {
    clearDatabaseBinding();
    await runtime.dispose();
  }
});
