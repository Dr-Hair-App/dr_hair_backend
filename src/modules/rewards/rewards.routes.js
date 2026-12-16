import { Router } from 'express';
import { authenticateToken } from '../../shared/middlewares/auth.middleware.js';
import { BadRequestError, ForbiddenError } from '../../shared/errors/index.js';
import { sendSuccess } from '../../shared/utils/response.js';
import { applyReferral, getRewards } from './RewardsRepository.js';

import { getWallet, startTopup, reconcileTopup } from './WalletRepository.js';

export function createRewardsRouter(gateway) {
  const router = Router();
  router.use(authenticateToken, (req, res, next) => {
    if (req.user?.role !== 'user' || !req.user.id) return next(new ForbiddenError('Patient access required.'));
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', async (req, res, next) => {
    try {
      const offset = Number(req.query.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new BadRequestError('Invalid activity offset.');
      sendSuccess(res, { data: await getRewards(String(req.user.id), offset) });
    } catch (error) { next(error); }
  });
  router.get('/wallet', async (req, res, next) => {
    try {
      const offset = Number(req.query.offset ?? 0);
      if (!Number.isSafeInteger(offset) || offset < 0) throw new BadRequestError('Invalid activity offset.');
      sendSuccess(res, { data: await getWallet(String(req.user.id), offset, req.query.direction) });
    } catch (error) { next(error); }
  });
  router.post('/wallet/topups', async (req, res, next) => {
    try {
      const userId = String(req.user.id);
      sendSuccess(res, { data: await startTopup({
        userId, gateway, amount: req.body?.amount_paise, requestKey: req.get('Idempotency-Key'),
        customer: { id: userId, name: req.user.name, phone: req.user.phone, email: req.user.email },
      }) });
    } catch (error) { next(error); }
  });
  router.post('/wallet/topups/:id/reconcile', async (req, res, next) => {
    try {
      sendSuccess(res, { data: await reconcileTopup({ id: req.params.id, userId: String(req.user.id), gateway }) });
    } catch (error) { next(error); }
  });
  router.post('/referral', async (req, res, next) => {
    try {
      const userId = String(req.user.id);
      await applyReferral(userId, req.body?.code);
      sendSuccess(res, { data: await getRewards(userId) });
    } catch (error) { next(error); }
  });
  return router;
}
