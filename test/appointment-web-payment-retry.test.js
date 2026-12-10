import test from 'node:test';
import assert from 'node:assert/strict';
import { AppointmentController } from '../src/modules/appointments/presentation/appointment.controller.js';

test('web order-ID-only retry returns an existing paid appointment after a lost response', async () => {
  const startsAt = '2030-01-07T04:30:00.000Z';
  const orderId = 'APT-123-1-deadbeef';
  const existing = { id: 'appointment-1', userId: 1, starts_at: startsAt, payment_order_id: orderId, payment_status: 'Paid', status: 'Confirmed' };
  const controller = new AppointmentController({
    appointmentRepository: {
      findByPaymentOrderId: async (id) => id === orderId ? existing : null,
      findByPaymentTransactionId: async () => null,
    },
    userRepository: { findById: async () => ({ id: 1 }) },
    paymentGatewayService: {
      getPaymentOrder: async () => ({ order_id: orderId, order_amount: 500, order_currency: 'INR', order_tags: { app_order_id: orderId, patient_id: '1', starts_at: startsAt, consultation_fee: '500' } }),
      verifyCapturedPayment: async () => ({ transaction_id: 'payment-1' }),
    },
  });
  controller.validateSlot = async () => { throw new Error('This sitting is already booked.'); };
  controller.serialize = (appointment) => appointment;
  const response = { status() { return this; }, json(value) { this.body = value; return this; } };
  let error;
  await controller.verifyAndBook({ user: { id: 1 }, body: { starts_at: startsAt, reason: 'Consultation', cashfree_order_id: orderId } }, response, (value) => { error = value; });
  assert.equal(error, undefined);
  assert.equal(response.body.data.id, existing.id);
});

test('a transaction already used by another patient is not returned on retry', async () => {
  let gatewayCalls = 0;
  const controller = new AppointmentController({
    appointmentRepository: { findByPaymentTransactionId: async () => ({ id: 'private-appointment', userId: 2, starts_at: '2030-01-07T04:30:00.000Z' }) },
    userRepository: { findById: async () => ({ id: 1 }) },
    paymentGatewayService: { getPaymentOrder: async () => { gatewayCalls += 1; } },
  });
  const response = { status() { return this; }, json(value) { this.body = value; return this; } };
  let error;
  await controller.verifyAndBook({ user: { id: 1 }, body: { starts_at: '2030-01-07T04:30:00.000Z', reason: 'Consultation', cashfree_order_id: 'APT-123-1-deadbeef', payment_id: 'payment-1' } }, response, (value) => { error = value; });
  assert.equal(error?.statusCode, 409);
  assert.equal(response.body, undefined);
  assert.equal(gatewayCalls, 0);
});

test('rejects a payment order for a different patient before slot validation or capture', async () => {
  let captured = false;
  let slotChecked = false;
  const startsAt = '2030-01-07T04:30:00.000Z';
  const orderId = 'APT-123-1-deadbeef';
  const controller = new AppointmentController({
    appointmentRepository: {},
    paymentGatewayService: {
      getPaymentOrder: async () => ({ order_id: orderId, order_amount: 500, order_currency: 'INR', order_tags: { app_order_id: orderId, patient_id: '2', starts_at: startsAt, consultation_fee: '500' } }),
      verifyCapturedPayment: async () => { captured = true; },
    },
  });
  controller.validateSlot = async () => { slotChecked = true; };
  let error;
  await controller.verifyAndBook({ user: { id: 1 }, body: { starts_at: startsAt, reason: 'Consultation', cashfree_order_id: orderId } }, {}, (cause) => { error = cause; });
  assert.equal(error?.statusCode, 400);
  assert.equal(slotChecked, false);
  assert.equal(captured, false);
});
