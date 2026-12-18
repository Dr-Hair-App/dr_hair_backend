import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { BadRequestError } from '../../../shared/errors/index.js';
import { authenticateToken } from '../../../shared/middlewares/auth.middleware.js';
import { requireAdmin, requireSuperAdmin, requirePermission, requireAnyPermission } from '../../../shared/middlewares/admin.middleware.js';
import { uploadClinicalReportFile } from '../../../shared/middlewares/clinical-report-upload.middleware.js';
import { enforceUploadRequestSize } from '../../../shared/middlewares/upload.middleware.js';
import {
  cleanupAdminContentUploadOnError,
  parseAdminContentPayload,
  uploadAdminContentMedia,
  uploadedAssets,
  validateAdminContentUpload,
} from '../../../shared/middlewares/admin-content-media-upload.middleware.js';
import { validate } from '../../../shared/validators/validate.middleware.js';
import { createRateLimitStore } from '../../../shared/middlewares/rate-limit-store.js';
import { normalizeLogin } from '../../../shared/utils/normalize-login.js';
import { createAdminReleaseRouter } from '../../app-releases/admin-release.routes.js';
import { adminApiTrafficQuerySchema } from '../../../shared/validators/admin-api-traffic.validator.js';
import {
  adminPatientCreateSchema,
  adminPatientOtpRequestSchema,
  adminPatientOtpVerifySchema,
} from '../../../shared/validators/admin-patient.validator.js';
import {
  adminReviewIdSchema,
  adminReviewStatusSchema,
  createAdminReviewSchema,
  updateAdminReviewSchema,
} from '../../../shared/validators/review.validator.js';
import {
  adminContentIdSchema,
  createAdminContentSchema,
  updateAdminContentSchema,
  updateAdminContentStatusSchema,
} from '../../../shared/validators/admin-content.validator.js';

export const clinicalReportUploadPermissions = ['documents.upload', 'reports.approve', 'hair-tests.upload'];
export const clinicalReportReadPermissions = ['documents.view', 'reports.approve'];
export const clinicalReportListPermissions = [...clinicalReportReadPermissions, 'documents.share', 'reports.share'];
export const clinicalReportMinePermissions = clinicalReportUploadPermissions;

export const createAdminRouter = ({ adminController, notificationController, videoController, appointmentController, contentController, commerceController, supportController, mediaController = null }) => {
  const router = Router();
  router.use(authenticateToken, requireAdmin);

  if (typeof mediaController?.migrateLayout === 'function') {
    router.post('/storage/r2-media-layout/migrate', requireSuperAdmin, mediaController.migrateLayout);
  }

  router.get('/me', adminController.getCurrentAdmin);
  router.get('/dashboard/summary', adminController.getDashboardSummary);
  router.get('/accounts', requireSuperAdmin, adminController.listAdminAccounts);
  router.post('/accounts', requireSuperAdmin, adminController.createAdminAccount);
  router.post('/accounts/invite', requireSuperAdmin, adminController.inviteAdmin);
  router.patch('/accounts/:id/access', requireSuperAdmin, adminController.updateAdminAccess);
  router.put('/accounts/:id/access', requireSuperAdmin, adminController.updateAdminAccess);
  router.patch('/accounts/:id/status', requireSuperAdmin, adminController.setAdminStatus);
  router.post('/accounts/:id/rotate-password', requireSuperAdmin, adminController.rotateAdminPassword);
  router.delete('/accounts/:id', requireSuperAdmin, adminController.deleteAdminAccount);

  // Feature Flags & Releases
  router.get('/features', adminController.listFeatureFlags);
  router.patch('/features/:key', requireSuperAdmin, adminController.updateFeatureFlag);
  router.get('/releases', requireSuperAdmin, adminController.listReleasePolicies);
  router.put('/releases/:platform', requireSuperAdmin, adminController.updateReleasePolicy);
  router.use('/app-releases', requireSuperAdmin, createAdminReleaseRouter());

  // Audit Logs & Redacted Exports
  router.get('/audit-logs', requireAnyPermission('audit.view'), adminController.listAuditLogs);
  router.get('/audit-logs/export', requireAnyPermission('audit.view', 'audit.export'), adminController.exportAuditLogs);
  router.get('/api-traffic', requirePermission('audit.view'), validate({ query: adminApiTrafficQuerySchema }), adminController.listAdminApiTraffic);

  // Operational Exports
  router.get('/exports/patients', requirePermission('patients.export'), adminController.exportPatients);
  router.get('/exports/appointments', requireAnyPermission('bookings.manage', 'appointments.export'), adminController.exportAppointments);

  // Clinic appointments and availability
  router.get('/appointments', requirePermission('bookings.manage'), appointmentController.listAdmin);
  router.post('/appointments', requirePermission('bookings.manage'), appointmentController.createAdmin);
  router.patch('/appointments/:appointmentId', requirePermission('bookings.manage'), appointmentController.updateAdmin);
  router.post('/appointments/:appointmentId/refund', requirePermission('bookings.manage'), appointmentController.refundAdmin);
  router.get('/appointments/schedule', requirePermission('bookings.manage'), appointmentController.getScheduleConfigAdmin);
  router.put('/appointments/schedule', requirePermission('bookings.manage'), appointmentController.updateScheduleConfigAdmin);
  router.get('/appointments/closed-dates', requirePermission('bookings.manage'), appointmentController.listClosedDates);
  router.post('/appointments/closed-dates', requirePermission('bookings.manage'), appointmentController.createClosedDate);
  router.delete('/appointments/closed-dates/:date', requirePermission('bookings.manage'), appointmentController.deleteClosedDate);
  router.get('/appointment-billing', requirePermission('bookings.manage'), appointmentController.getBillingConfigAdmin);
  router.put('/appointment-billing', requirePermission('bookings.manage'), appointmentController.updateBillingConfigAdmin);

  // Payments & Received Financials
  router.get('/payments', requireAnyPermission('bookings.manage', 'orders.manage', 'analytics.view'), adminController.listReceivedPayments);
  if (commerceController) {
    router.get('/commerce/readiness', requireAnyPermission('orders.manage', 'bookings.manage', 'analytics.view'), (req, res, next) => commerceController.getReadiness(req, res, next));
    router.get('/commerce/sales-report', requireAnyPermission('orders.manage', 'analytics.view'), (req, res, next) => commerceController.getSalesReport(req, res, next));
  }

  // Patients and clinical directory
  router.get('/users/segments', requireAnyPermission('patients.view', 'patients.lookup'), adminController.getPatientSegments);
  router.get('/users/search', requireAnyPermission('patients.view', 'patients.lookup'), adminController.searchUsers);
  router.get('/users', requireAnyPermission('patients.view', 'patients.lookup'), adminController.listUsers);
  const patientOtpIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: createRateLimitStore('admin-patient-otp-ip'),
  });
  const patientOtpPhoneLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: createRateLimitStore('admin-patient-otp-phone'),
    keyGenerator(req) {
      const phone = normalizeLogin(req.body?.phone || '');
      return createHash('sha256').update(phone || 'missing-phone').digest('hex');
    },
  });
  const patientOtpVerifyIpLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: createRateLimitStore('admin-patient-otp-verify-ip'),
  });
  router.post('/users/otp', requirePermission('patients.edit'), patientOtpIpLimiter, validate({ body: adminPatientOtpRequestSchema }), patientOtpPhoneLimiter, adminController.sendPatientPhoneOtp);
  router.post('/users/otp/verify', requirePermission('patients.edit'), patientOtpVerifyIpLimiter, validate({ body: adminPatientOtpVerifySchema }), adminController.verifyPatientPhoneOtp);
  router.post('/users', requirePermission('patients.edit'), validate({ body: adminPatientCreateSchema }), adminController.createAdminPatient);
  router.get('/users/:userId/lookup', requireAnyPermission('patients.lookup', 'patients.view'), adminController.lookupPatient);
  router.get('/users/:userId', requirePermission('patients.view'), adminController.getPatient);
  router.get('/users/:userId/archive', requireSuperAdmin, adminController.getPatientArchive);
  router.patch('/users/:userId', requirePermission('patients.edit'), adminController.updatePatient);
  router.patch('/users/:userId/status', requireSuperAdmin, adminController.setUserStatus);
  router.delete('/users/:userId', requireSuperAdmin, adminController.deleteUser);

  // Clinical reports
  router.get('/reports/mine', requireAnyPermission(...clinicalReportMinePermissions), adminController.listMyReports);
  router.get('/reports', requireAnyPermission(...clinicalReportListPermissions), adminController.listAllReports);
  router.post('/users/:userId/reports', requireAnyPermission(...clinicalReportUploadPermissions), uploadClinicalReportFile, adminController.uploadPatientReport);
  router.delete('/users/:userId/reports/:reportId', requireAnyPermission('documents.upload', 'reports.approve'), adminController.deletePatientReport);
  router.post('/users/:userId/reports/:reportId/restore', requireAnyPermission('documents.upload', 'reports.approve'), adminController.restorePatientReport);
  router.patch('/users/:userId/reports/:reportId/visibility', requireAnyPermission('documents.share', 'reports.share'), adminController.updatePatientReportVisibility);
  router.get('/users/:userId/reports/:reportId/download', requireAnyPermission(...clinicalReportReadPermissions), adminController.downloadPatientReport);

  // Clinical check-ins & Scalp photos
  router.patch('/users/:userId/progress-checkins/:checkInId', requireAnyPermission('progress.review', 'care-plans.edit'), adminController.reviewProgressCheckIn);
  router.delete('/users/:userId/assessments/:assessmentId/photos/:photoIndex', requireSuperAdmin, adminController.deletePatientScalpPhoto);

  // Hair tests & Assessments
  router.get('/hair-tests', requireAnyPermission('hair-tests.view', 'assessments.review'), adminController.listHairTests);
  router.get('/hair-tests/:referenceNo', requireAnyPermission('hair-tests.view', 'assessments.review'), adminController.getHairTest);
  router.patch('/hair-tests/:referenceNo', requireAnyPermission('assessments.review', 'hair-tests.submit', 'hair-tests.upload', 'care-plans.edit'), adminController.updateHairTest);
  router.patch('/hair-tests/:referenceNo/status', requireAnyPermission('assessments.review', 'hair-tests.submit', 'hair-tests.upload'), adminController.updateHairTestStatus);

  // Care plans / treatments
  router.get('/treatments', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.listTreatments);
  router.post('/treatments', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.createTreatment);
  router.get('/treatments/:treatmentId', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.getTreatment);
  router.patch('/treatments/:treatmentId', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.updateTreatment);
  router.post('/treatments/:treatmentId/withdraw', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.withdrawTreatment);
  router.delete('/treatments/:treatmentId', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.withdrawTreatment);

  // Care plans alias endpoints
  router.get('/care-plans', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.listTreatments);
  router.post('/care-plans', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.createTreatment);
  router.get('/care-plans/:treatmentId', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.getTreatment);
  router.patch('/care-plans/:treatmentId', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.updateTreatment);
  router.post('/care-plans/:treatmentId/withdraw', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.withdrawTreatment);
  router.delete('/care-plans/:treatmentId', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.withdrawTreatment);

  router.post('/users/:userId/diet-plan', requireAnyPermission('care-plans.edit', 'assessments.review'), adminController.updatePatientDietPlan);

  // Support inquiries
  if (supportController) {
    router.get('/support/inquiries', requireAnyPermission('content.edit', 'patients.view'), supportController.listInquiries);
    router.patch('/support/inquiries/:id', requireAnyPermission('content.edit', 'patients.view'), supportController.updateInquiry);
  }

  // Reviews
  router.get('/reviews', requireAnyPermission('content.edit', 'content.publish'), adminController.listReviews);
  router.post('/reviews', requirePermission('content.edit'), enforceUploadRequestSize, uploadAdminContentMedia, parseAdminContentPayload('review'), validateAdminContentUpload({ body: createAdminReviewSchema }), adminController.createAdminReview, cleanupAdminContentUploadOnError);
  router.put('/reviews/:id', requirePermission('content.edit'), enforceUploadRequestSize, uploadAdminContentMedia, parseAdminContentPayload('review'), validateAdminContentUpload({ params: adminReviewIdSchema, body: updateAdminReviewSchema }), adminController.updateAdminReview, cleanupAdminContentUploadOnError);
  router.delete('/reviews/:id', requirePermission('content.edit'), validate({ params: adminReviewIdSchema }), adminController.deleteAdminReview);
  router.patch('/reviews/status', requirePermission('content.publish'), validate({ body: adminReviewStatusSchema }), adminController.updateReviewStatus);
  router.post('/notifications/send-to-user', requireAnyPermission('notifications.manage'), notificationController.sendToUser);
  router.post('/notifications/broadcast', requireAnyPermission('notifications.manage'), notificationController.broadcast);
  router.get('/notifications/history', requireAnyPermission('notifications.manage'), notificationController.listCampaigns);
  router.get('/notifications/audience-count', requireAnyPermission('notifications.manage'), notificationController.previewAudience);
  router.post('/notifications/campaigns/:id/cancel', requireAnyPermission('notifications.manage'), notificationController.cancelCampaign);
  router.post('/media/videos/youtube', requireAnyPermission('content.edit', 'content.publish'), videoController.addYouTubeVideo);
  router.post('/media/content-image', requirePermission('content.edit'), enforceUploadRequestSize, uploadAdminContentMedia, (req, res, next) => {
    try {
      if ((req.files?.file || []).length || (req.files?.files || []).length !== 1) throw new BadRequestError('Choose one image to upload.');
      const asset = uploadedAssets(req);
      if (!asset) throw new BadRequestError('Choose an image to upload.');
      res.status(201).json({ status: 'success', data: asset });
    } catch (error) { next(error); }
  }, cleanupAdminContentUploadOnError);
  router.get('/media/videos', requireAnyPermission('content.edit', 'content.publish', 'media.upload'), videoController.listAdmin);
  router.put('/media/videos/:publicId', requireAnyPermission('content.edit', 'content.publish'), videoController.updateVideo);
  router.patch('/media/videos/:publicId', requireAnyPermission('content.edit', 'content.publish'), videoController.updateVideo);
  router.put('/media/videos', requireAnyPermission('content.edit', 'content.publish'), videoController.updateVideo);
  router.patch('/media/videos', requireAnyPermission('content.edit', 'content.publish'), videoController.updateVideo);
  router.patch('/media/videos/status', requireAnyPermission('content.edit', 'content.publish'), videoController.updateStatus);
  router.delete('/media/videos/:publicId', requireAnyPermission('content.edit', 'content.publish'), videoController.deleteVideo);
  router.delete('/media/videos', requireAnyPermission('content.edit', 'content.publish'), videoController.deleteVideo);

  if (contentController) {
    router.get('/content/home/:surface', requireAnyPermission('content.edit', 'content.publish'), contentController.getHomeLayoutDraft);
    router.put('/content/home/:surface/draft', requirePermission('content.edit'), contentController.saveHomeLayoutDraft);
    router.post('/content/home/:surface/preview', requireAnyPermission('content.edit', 'content.publish'), contentController.previewHomeLayout);
    router.post('/content/home/:surface/publish', requirePermission('content.publish'), contentController.publishHomeLayout);
    router.get('/content/home/:surface/revisions', requireAnyPermission('content.edit', 'content.publish'), contentController.listHomeLayoutRevisions);
    router.post('/content/home/:surface/rollback', requirePermission('content.publish'), contentController.rollbackHomeLayout);
    router.get('/content', requireAnyPermission('content.edit', 'content.publish'), contentController.listAdmin);
    router.post('/content', requirePermission('content.edit'), enforceUploadRequestSize, uploadAdminContentMedia, parseAdminContentPayload('content'), validateAdminContentUpload({ body: createAdminContentSchema }), contentController.createContent, cleanupAdminContentUploadOnError);
    router.patch('/content/:id/status', requirePermission('content.publish'), validate({ params: adminContentIdSchema, body: updateAdminContentStatusSchema }), contentController.updateStatus);
    router.put('/content/:id', requirePermission('content.edit'), enforceUploadRequestSize, uploadAdminContentMedia, parseAdminContentPayload('content'), validateAdminContentUpload({ params: adminContentIdSchema, body: updateAdminContentSchema }), contentController.updateContent, cleanupAdminContentUploadOnError);
    router.delete('/content/:id', requirePermission('content.edit'), validate({ params: adminContentIdSchema }), contentController.deleteContent);
  }

  if (commerceController) {
    router.get('/orders', requirePermission('orders.manage'), (req, res, next) => commerceController.listAdminOrders(req, res, next));
    router.get('/orders/:orderId', requirePermission('orders.manage'), (req, res, next) => commerceController.getAdminOrder(req, res, next));
    router.patch('/orders/:orderId/fulfillment', requirePermission('orders.manage'), (req, res, next) => commerceController.updateFulfillment(req, res, next));
    router.post('/orders/:orderId/shiprocket', requirePermission('orders.manage'), (req, res, next) => commerceController.createShiprocketShipment(req, res, next));
    router.post('/orders/:orderId/cancel', requirePermission('orders.manage'), (req, res, next) => commerceController.cancelAdminOrder(req, res, next));
    router.post('/orders/:orderId/refund', requirePermission('orders.manage'), (req, res, next) => commerceController.refundAdminOrder(req, res, next));
    router.post('/products/:productId/inventory', requirePermission('products.manage'), (req, res, next) => commerceController.restockProduct(req, res, next));
    router.get('/products/:productId/inventory', requirePermission('products.manage'), (req, res, next) => commerceController.getProductLedger(req, res, next));
  }

  return router;
};
