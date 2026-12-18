import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Miniflare } from 'miniflare';
import { applyD1Migration } from './helpers/d1-migrations.js';
import { setWorkerBindings, clearDatabaseBinding } from '../src/shared/database/runtime.js';
import { creditCancellationRefund } from '../src/modules/rewards/RefundWalletCredit.js';
import { getWallet } from '../src/modules/rewards/WalletRepository.js';
import { CancelOrderUseCase } from '../src/modules/commerce/application/CancelOrderUseCase.js';
import { RefundOrderUseCase } from '../src/modules/commerce/application/RefundOrderUseCase.js';
import { CommerceController } from '../src/modules/commerce/presentation/commerce.controller.js';
import { AppointmentController } from '../src/modules/appointments/presentation/appointment.controller.js';
import { Order } from '../src/modules/commerce/domain/Order.js';

function response() {
  return { status() { return this; }, json(body) { this.body = body; return this; } };
}
async function invoke(handler, request) {
  const res = response();
  let error;
  await handler(request, res, (e) => { error = e; });
  if (error) throw error;
  return res.body;
}

test('cancelled Cashfree payments can credit the wallet once or track a provider refund', async () => {
  const runtime = new Miniflare({ workers: [{ config: {
    name: 'refund-flow-test', compatibilityDate: '2026-11-16',
    manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default { fetch() { return new Response("ok"); } }' } } },
    env: { DB: { type: 'd1', id: 'refund-flow-test' } },
  } }] });
  try {
    const db = await runtime.getD1Database('DB');
    setWorkerBindings({ DB: db, DRHAIR_DEPLOYMENT_ENV: 'testing', CASHFREE_ENV: 'TEST' });
    for (const name of ['0001_initial_schema.sql', '0015_referral_rewards.sql', '0016_sandbox_wallet.sql', '0017_cancelled_split_wallet.sql']) {
      await applyD1Migration(db, await readFile(new URL('../migrations/' + name, import.meta.url), 'utf8'));
    }
    const orders = new Map();
    for (const id of ['ORD-wallet', 'ORD-original']) orders.set(id, new Order({
      order_id: id, user_id: '7', items: [{ product_id: 'p1', title: 'Kit', price: 500, quantity: 1 }],
      pricing: { subtotal: 500, total: 500 }, payment: { gateway: 'cashfree', payment_status: 'Paid', transaction_id: 'cf-' + id },
      fulfillment: { status: 'Preparing' },
    }));
    const repo = {
      async findById(id) { return orders.get(id); },
      async update(id, patch) {
        const old = orders.get(id);
        const next = new Order({ ...old.toJSON(), ...patch,
          payment: { ...old.payment, ...patch.payment }, fulfillment: { ...old.fulfillment, ...patch.fulfillment } });
        orders.set(id, next);
        return next;
      },
    };
    const inventory = { async releaseStock() {} };
    let calls = 0;
    const gateway = { async processRefund() { calls++; return { id: 'cf-refund', status: 'pending' }; } };
    const cancel = new CancelOrderUseCase({ orderRepository: repo, inventoryRepository: inventory });
    const refund = new RefundOrderUseCase({ orderRepository: repo, inventoryRepository: inventory, paymentGatewayService: gateway });
    const notices = [];
    const controller = new CommerceController({ orderRepository: repo, cancelOrderUseCase: cancel, refundOrderUseCase: refund,
      notificationRepository: { async create(n) { notices.push(n); return { id: 'n' }; } } });
    const request = (id, destination) => ({ user: { id: 7 }, params: { orderId: id },
      body: { reason: 'Changed plans', refund_destination: destination } });
    await assert.rejects(() => invoke(controller.cancelPatientOrder.bind(controller), request('ORD-wallet', null)), /refund destination/);
    await assert.rejects(() => invoke(controller.cancelPatientOrder.bind(controller), { ...request('ORD-wallet', 'wallet'), user: { id: 8 } }), /not found/i);
    await invoke(controller.cancelPatientOrder.bind(controller), request('ORD-wallet', 'wallet'));
    assert.equal((await getWallet('7')).balance_paise, 50000);
    await creditCancellationRefund({ userId: 7, kind: 'order', entityId: 'ORD-wallet', amountPaise: 50000 });
    assert.equal((await getWallet('7')).balance_paise, 50000);
    assert.equal(orders.get('ORD-wallet').payment.payment_status, 'Refunded');
    await invoke(controller.cancelPatientOrder.bind(controller), request('ORD-original', 'original'));
    assert.equal(orders.get('ORD-original').payment.refund_status, 'pending');
    assert.equal(calls, 1);
    assert.ok(notices.some((n) => n.title === 'Order refund pending'));
    assert.ok(notices.some((n) => n.title === 'Order refund processed'));
  } finally { clearDatabaseBinding(); await runtime.dispose(); }
});

test('appointment cancellation tracks pending Cashfree refund and webhook completion', async () => {
  let appointment = { id: 'APT-1', userId: 7, status: 'Confirmed', payment_method: 'Cashfree',
    payment_status: 'Paid', payment_order_id: 'APT-7-test', payment_transaction_id: 'cf-1', consultation_fee: 500,
    starts_at: '2027-01-01T04:30:00Z' };
  const repo = { async findById() { return appointment; }, async findByPaymentOrderId() { return appointment; },
    async update(_id, patch) { appointment = { ...appointment, ...patch }; return appointment; } };
  const notices = [];
  const controller = new AppointmentController({ appointmentRepository: repo, userRepository: { async findById() { return null; } },
    patientActivityRepository: { async record() {} }, notificationRepository: { async create(n) { notices.push(n); return { id: 'n' }; } },
    paymentGatewayService: { async refundCapturedPayment() { return { id: 'cf-r', status: 'pending' }; } } });
  await invoke(controller.updatePatient, { user: { id: 7 }, params: { appointmentId: 'APT-1' },
    body: { action: 'cancel', refund_destination: 'original' } });
  assert.equal(appointment.status, 'Cancelled');
  assert.equal(appointment.refund_status, 'pending');
  const event = { refund: { order_id: 'APT-7-test', cf_refund_id: 'cf-r', refund_amount: 500, refund_status: 'SUCCESS', refund_currency: 'INR' } };
  await controller.recoverCashfreeRefundEventFromWebhook(event);
  await controller.recoverCashfreeRefundEventFromWebhook(event);
  assert.equal(appointment.payment_status, 'Refunded');
  assert.equal(appointment.refund_amount, 500);
  assert.equal(notices.filter((n) => n.title === 'Appointment refund processed').length, 1);
});
