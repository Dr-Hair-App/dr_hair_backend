import { BadRequestError, NotFoundError, ForbiddenError } from '../../../shared/errors/index.js';

export class CancelOrderUseCase {
  constructor({ orderRepository, inventoryRepository, shiprocketService = null, auditEventRepository }) {
    this.orderRepository = orderRepository;
    this.inventoryRepository = inventoryRepository;
    this.auditEventRepository = auditEventRepository;
    this.shiprocketService = shiprocketService;
  }

  async execute({ orderId, userId, reason = 'Customer requested cancellation', actor = null, refundDestination = null }) {
    const cleanOrderId = String(orderId).trim();
    const cleanReason = String(reason ?? '').trim();
    if (!cleanReason || cleanReason.length > 300) {
      throw new BadRequestError('Cancellation reason is required and must be 300 characters or fewer.');
    }
    const order = await this.orderRepository.findById(cleanOrderId);
    if (!order) {
      throw new NotFoundError(`Order not found: ${cleanOrderId}`);
    }

    // Ownership check if called by patient
    if (userId && String(order.user_id) !== String(userId).trim()) {
      throw new ForbiddenError('You can only cancel your own orders');
    }

    const currentStatus = order.fulfillment.status;
    if (['Shipped', 'Delivered', 'Cancelled', 'Refunded'].includes(currentStatus)) {
      throw new BadRequestError(`Cannot cancel order in '${currentStatus}' status`);
    }
    if (userId && order.payment.payment_status === 'Paid') {
      if (Number(order.payment.refund_amount) > 0 || Number(order.payment.refund_pending_amount) > 0 || order.payment.refund_status === 'pending') {
        throw new BadRequestError('This order already has a refund in progress. Contact support.');
      }
      if (order.payment.gateway !== 'cashfree' || !order.payment.transaction_id ||
          !['wallet', 'original'].includes(refundDestination)) {
        throw new BadRequestError('Choose a refund destination for this paid order.');
      }
    }

    if (order.fulfillment.shiprocket_shipment_id || order.fulfillment.awb_code) {
      if (!this.shiprocketService?.cancelShipment) {
        throw new BadRequestError('Shiprocket cancellation is not configured for this order.');
      }
      await this.shiprocketService.cancelShipment({ awbCode: order.fulfillment.awb_code || order.fulfillment.tracking_number });
    }

    // 1. Release reserved stock
    await this.inventoryRepository.releaseStock(order.items, order.order_id);

    // 2. Update order status
    const updated = await this.orderRepository.update(cleanOrderId, {
      ...(userId && order.payment.payment_status === 'Paid' ? {
        payment: { refund_destination: refundDestination, refund_status: 'requested' },
      } : {}),
      fulfillment: {
        status: 'Cancelled',
        inventory_release_status: 'completed',
        cancellation_reason: cleanReason,
        cancelled_at: new Date().toISOString(),
      },
    });

    updated.addTimelineEvent(`Order cancelled: ${cleanReason}`);
    await this.orderRepository.update(cleanOrderId, { timeline: updated.timeline });

    if (this.auditEventRepository) {
      await this.auditEventRepository.record({
        actor: actor || { id: userId || order.user_id, type: userId ? 'patient' : 'admin' },
        action: 'commerce.order.cancelled',
        target: { id: cleanOrderId, type: 'order' },
        metadata: {
          reason: cleanReason,
          previousStatus: currentStatus,
        },
      });
    }

    return updated;
  }
}
