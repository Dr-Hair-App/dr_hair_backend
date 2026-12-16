import { createRewardsRouter } from './modules/rewards/rewards.routes.js';
import { createAppReleaseRouter } from './modules/app-releases/app-release.routes.js';
import { createReleaseIngestRouter } from './modules/app-releases/ingest-release.routes.js';
import express from 'express';
import cors from 'cors';
import compression from 'compression';
import morgan from 'morgan';
import { config } from './config/env.js';
import { createContainer } from './container.js';
import { errorHandler } from './shared/middlewares/error.middleware.js';
import { NotFoundError } from './shared/errors/index.js';
import { databaseStatus } from './shared/database/database.js';
import { InventoryOperationModel, OrderModel, ProviderWebhookEventModel } from './shared/database/models.js';
import { sendError } from './shared/utils/response.js';
import { requestIdMiddleware } from './shared/middlewares/requestId.middleware.js';
import { adminApiTraceMiddleware } from './shared/middlewares/admin-api-trace.middleware.js';
import { patientApiTraceMiddleware } from './shared/middlewares/patient-api-trace.middleware.js';
import { cacheControl } from './shared/middlewares/cache.middleware.js';
import { authenticateToken } from './shared/middlewares/auth.middleware.js';
import { requireAnyPermission } from './shared/middlewares/admin.middleware.js';

const isDatabaseReady = (database) => {
  if (database === 'connected') return true;

  // A deployed environment must not report healthy without durable storage.
  return database === 'memory' && config.env !== 'production';
};

// Probe the domain tables required by commerce so health checks cannot return
// a false green when D1 bindings or schema access are unavailable.
const checkDatabaseReadiness = async () => {
  const database = databaseStatus();
  if (database !== 'connected') return { database, ready: isDatabaseReady(database) };
  try {
    await Promise.all([
      OrderModel.findOne().select('_id').maxTimeMS(1500).lean(),
      ProviderWebhookEventModel.findOne().select('_id').maxTimeMS(1500).lean(),
      InventoryOperationModel.findOne().select('_id').maxTimeMS(1500).lean(),
    ]);
    return { database: 'connected', ready: true };
  } catch {
    return { database: 'unavailable', ready: false };
  }
};

export const createApp = (overrides = {}) => {
  const app = express();
  const container = createContainer(overrides);
  if (config.env === 'production') app.set('trust proxy', 1);

  // Normalize client IP for serverless / Cloudflare Worker runtimes so rateLimiters have a valid key
  app.use((req, _res, next) => {
    let fallbackIp = '127.0.0.1';
    try {
      if (req.socket?.remoteAddress) fallbackIp = req.socket.remoteAddress;
      else if (req.ip) fallbackIp = req.ip;
    } catch {
      fallbackIp = '127.0.0.1';
    }
    const rawIp = req.headers['cf-connecting-ip'] ||
                  req.headers['x-real-ip'] ||
                  (typeof req.headers['x-forwarded-for'] === 'string'
                    ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
                    : null) ||
                  fallbackIp;
    try {
      Object.defineProperty(req, 'ip', {
        value: rawIp,
        writable: true,
        configurable: true,
      });
    } catch {
      req.ip = rawIp;
    }
    if (req.socket && !req.socket.remoteAddress) {
      req.socket.remoteAddress = rawIp;
    }
    next();
  });

  // 1. Global Middlewares
  app.use(requestIdMiddleware);
  app.use(adminApiTraceMiddleware({
    record: (event) => container.repositories.adminApiTrafficRepository.record(event),
  }));
  app.use(patientApiTraceMiddleware({
    record: (event) => container.repositories.adminApiTrafficRepository.record(event),
  }));
  app.use(
    cors({
      exposedHeaders: ['X-Request-ID', 'X-Server-Request-ID'],
      origin(origin, callback) {
        if (!origin) {
          return callback(null, true);
        }
        if (config.isDev) {
          if (
            config.cors.origins.length === 0 ||
            config.cors.origins.includes('*') ||
            config.cors.origins.includes(origin) ||
            origin.startsWith('http://localhost:') ||
            origin.startsWith('http://127.0.0.1:')
          ) {
            return callback(null, true);
          }
          return callback(null, false);
        }

        // Deployed environments use a strict origin allowlist.
        if (config.cors.origins.includes(origin)) {
          return callback(null, true);
        }
        return callback(null, false);
      },
    }),
  );
  // Compression middleware relies on Node stream behavior that can close the
  // Worker HTTP response before the Node compatibility bridge flushes it.
  if (!process.env.DRHAIR_DEPLOYMENT_ENV) {
    app.use(compression({ threshold: 1024 }));
  }
  // Cloudflare applies Brotli/Gzip at the edge for deployed Workers. Tell
  // intermediate caches that the representation varies by client encoding.
  app.use((_req, res, next) => {
    res.vary('Accept-Encoding');
    next();
  });
  app.use(express.json({
    limit: '10mb',
    verify(req, res, buffer) {
      const pathname = String(req.originalUrl || '').split('?')[0];
      if (pathname === '/api/v1/commerce/webhook/payment' || pathname === '/commerce/webhook/payment') {
        req.rawBody = Buffer.from(buffer);
      }
    },
  }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  if (config.env !== 'test' && !process.env.DRHAIR_DEPLOYMENT_ENV) {
    app.use(morgan('dev'));
  }

  // 2. System & Health Check Endpoints
  app.get('/', async (req, res) => {
    const { database: db, ready: healthy } = await checkDatabaseReadiness();
    res.status(healthy ? 200 : 503).json({
      name: 'Dr. Hair Backend API',
      version: '1.0.0',
      status: healthy ? 'operational' : 'unavailable',
      database: db,
      architecture: 'Modular Monolith + Clean Architecture',
      documentation: null,
      openapi: null,
      endpoints: {
        auth: ['/auth/send_login_otp', '/auth/verify_login_otp'],
        adminAuth: ['/api/v1/admin-auth/login'],
        users: ['/api/v1/users/checkUser', '/api/v1/users/loginSignup', '/api/v1/users/get_profile'],
        hairTest: ['/HairTest/submit_form', '/HairTest/hair_test', '/HairTest/get_treatment_history/:reference_no'],
        review: ['/Review/review_get'],
        videos: ['/api/v1/videos'],
        categories: ['/api/v1/categories', '/api/v1/categories/products', '/api/v1/categories/videos', '/api/v1/categories/services'],
        products: ['/api/v1/products', '/api/v1/products/:id'],
        media: ['/api/v1/media/assets/:objectKey', '/api/v1/media'],
        notifications: ['/api/v1/notifications', '/api/v1/notifications/device-tokens'],
        admin: ['/api/v1/admin/users', '/api/v1/admin/hair-tests', '/api/v1/admin/treatments', '/api/v1/admin/reviews'],
      },
    });
  });

  app.get('/health', async (req, res) => {
    const { database: db, ready: healthy } = await checkDatabaseReadiness();
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'unavailable',
      database: db,
      uptime: process.uptime(),
      memory: {
        rss_bytes: process.memoryUsage().rss,
        heap_used_bytes: process.memoryUsage().heapUsed,
      },
      timestamp: new Date().toISOString(),
    });
  });

  // Never acknowledge API writes in process memory on a production deployment.
  // Keep health endpoints reachable so operators can diagnose and restore the DB.
  const isProductionDeployment = config.env === 'production';
  app.use((req, res, next) => {
    if (isProductionDeployment && databaseStatus() !== 'connected') {
      return sendError(res, {
        message: 'Database is temporarily unavailable. Please retry when service is restored.',
        statusCode: 503,
      });
    }
    return next();
  });

  // 3. Exact Flutter App & Legacy Routes (Preserving case sensitivity as per API_DOCUMENTATION.md)
  // Auth Module
  app.use('/auth', container.routers.authRouter);

  // Users Module (Mapped to /Admin and /admin)
  app.use('/Admin', container.routers.userRouter);
  app.use('/admin', container.routers.userRouter);

  // Hair Test Module (Mapped to /HairTest and /hairtest)
  app.use('/HairTest', container.routers.hairTestRouter);
  app.use('/HairTest', container.routers.treatmentRouter); // handles /HairTest/get_treatment_history/:reference_no
  app.use('/hairtest', container.routers.hairTestRouter);
  app.use('/hairtest', container.routers.treatmentRouter);

  // Reviews Module (Mapped to /Review and /review)
  app.use('/Review', cacheControl({ maxAge: 60, sMaxAge: 300, staleWhileRevalidate: 600 }), container.routers.reviewRouter);
  app.use('/review', cacheControl({ maxAge: 60, sMaxAge: 300, staleWhileRevalidate: 600 }), container.routers.reviewRouter);

  // Service catalog is managed as D1 categories; avoid fabricated static prices and ratings.
  app.get('/services', cacheControl({ maxAge: 60, sMaxAge: 120, staleWhileRevalidate: 300 }), container.controllers.categoryController.listServicesForHome);
  app.get('/api/v1/services', cacheControl({ maxAge: 60, sMaxAge: 120, staleWhileRevalidate: 300 }), container.controllers.categoryController.listServicesForHome);

  // Public clinic appointment closed dates / holidays
  app.get('/api/v1/appointments/closed-dates', cacheControl({ maxAge: 60, sMaxAge: 300, staleWhileRevalidate: 600 }), container.controllers.appointmentController.listClosedDates);
  app.get('/api/v1/appointments/availability', container.controllers.appointmentController.getPatientAvailability);

  // App Config & Release Policies (Feature flags & version check for mobile/web clients)
  app.get('/api/v1/app/config', cacheControl({ maxAge: 60, sMaxAge: 120, staleWhileRevalidate: 300 }), container.controllers.adminController.getAppConfig);
  app.get('/api/v1/app/version', cacheControl({ maxAge: 60, sMaxAge: 120, staleWhileRevalidate: 300 }), container.controllers.adminController.getAppConfig);
  app.use('/api/v1/app', createAppReleaseRouter());
  app.use('/api/v1/internal/app-releases', createReleaseIngestRouter());

  // 4. Versioned RESTful API Routes (Modern Aliases)
  app.use('/api/v1/auth', container.routers.authRouter);
  app.use('/api/v1/admin-auth', container.routers.adminAuthRouter);
  app.use('/api/v1/users', container.routers.userRouter);
  app.use('/api/v1/hair-tests', container.routers.hairTestRouter);
  app.use('/api/v1/treatments', container.routers.treatmentRouter);
  app.get('/api/v1/reviews', cacheControl({ maxAge: 60, sMaxAge: 300, staleWhileRevalidate: 600 }), container.controllers.reviewController.getReviews);
  app.use('/api/v1/reviews', cacheControl({ maxAge: 60, sMaxAge: 300, staleWhileRevalidate: 600 }), container.routers.reviewRouter);
  app.use('/api/v1/notifications', container.routers.notificationRouter);
  app.use('/api/v1/media', container.routers.mediaRouter);
  app.use('/api/v1/videos', cacheControl({ maxAge: 30, sMaxAge: 60, staleWhileRevalidate: 120 }), container.routers.videoPublicRouter);
  app.use('/api/v1/categories', cacheControl({ maxAge: 120, sMaxAge: 300, staleWhileRevalidate: 600 }), container.routers.categoryRouter);
  app.use('/categories', cacheControl({ maxAge: 120, sMaxAge: 300, staleWhileRevalidate: 600 }), container.routers.categoryRouter);
  app.use('/api/v1/admin/categories', authenticateToken, requireAnyPermission('products.manage', 'content.edit'), container.routers.categoryRouter);
  app.use('/api/v1/products', cacheControl({ maxAge: 30, sMaxAge: 60, staleWhileRevalidate: 120 }), container.routers.productPublicRouter);
  app.use('/products', cacheControl({ maxAge: 30, sMaxAge: 60, staleWhileRevalidate: 120 }), container.routers.productPublicRouter);
  app.use('/api/v1/admin/products', container.routers.productAdminRouter);
  app.use('/api/v1/cart', container.routers.cartRouter);
  app.use('/cart', container.routers.cartRouter);
  app.use('/api/v1/content', cacheControl({ maxAge: 15, sMaxAge: 30, staleWhileRevalidate: 0 }), container.routers.contentRouter);
  app.get('/api/v1/commerce/coupons', cacheControl({ maxAge: 60, sMaxAge: 180, staleWhileRevalidate: 360 }), (req, res, next) => container.controllers.commerceController.listCoupons(req, res, next));
  app.use('/api/v1/commerce', container.routers.commerceRouter);
  app.use('/api/v1/patient/addresses', container.routers.patientAddressRouter);
  app.use('/api/v1/patient/rewards', createRewardsRouter(container.services.cashfreePaymentGatewayService));
  app.use('/api/v1/patient/orders', container.routers.patientOrderRouter);
  app.use('/api/v1/admin/orders', container.routers.adminOrderRouter);
  app.use('/api/v1/admin/coupons', container.routers.adminCouponRouter);
  app.use('/api/v1/admin', container.routers.adminRouter);
  app.use('/api/v1/patient', container.routers.patientClinicalRouter);
  app.use('/api/v1/support', container.routers.supportRouter);
  app.use('/support', container.routers.supportRouter);

  // 5. 404 Route Not Found Handler
  app.use((req, res, next) => {
    next(new NotFoundError(`Route ${req.method} ${req.originalUrl} not found`));
  });

  // 6. Global Error Handler
  app.use(errorHandler);

  return { app, container };
};

