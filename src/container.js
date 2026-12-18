// Modules Repositories & Services
import { OtpRepository } from './modules/auth/infrastructure/OtpRepository.js';
import { SmsService } from './modules/auth/infrastructure/SmsService.js';
import { EmailService } from './modules/auth/infrastructure/EmailService.js';
import { UserRepository } from './modules/users/infrastructure/UserRepository.js';
import { HairTestRepository } from './modules/hair_test/infrastructure/HairTestRepository.js';
import { TreatmentRepository } from './modules/treatment/infrastructure/TreatmentRepository.js';
import { ReviewRepository } from './modules/review/infrastructure/ReviewRepository.js';
import { DeviceTokenRepository } from './modules/notifications/infrastructure/DeviceTokenRepository.js';
import { NotificationRepository } from './modules/notifications/infrastructure/NotificationRepository.js';
import { VideoRepository } from './modules/media/infrastructure/VideoRepository.js';
import { ProductRepository } from './modules/products/infrastructure/ProductRepository.js';
import { CartRepository } from './modules/cart/infrastructure/CartRepository.js';
import { AdminAccountRepository } from './modules/admin/infrastructure/AdminAccountRepository.js';
import { ClinicalReportRepository } from './modules/admin/infrastructure/ClinicalReportRepository.js';
import { R2ImageStorage } from './modules/media/infrastructure/R2ImageStorage.js';
import { AppointmentRepository } from './modules/appointments/infrastructure/AppointmentRepository.js';
import { PatientActivityRepository } from './modules/patient/infrastructure/PatientActivityRepository.js';
import { ProgressCheckInRepository } from './modules/patient/infrastructure/ProgressCheckInRepository.js';
import { PatientCareEventRepository } from './modules/patient/infrastructure/PatientCareEventRepository.js';
import { MediaReferenceRepository } from './modules/media/infrastructure/MediaReferenceRepository.js';
import { PatientArchiveService } from './modules/admin/application/PatientArchiveService.js';
import { SessionRepository } from './modules/auth/infrastructure/SessionRepository.js';
import { AuditEventRepository } from './modules/admin/infrastructure/AuditEventRepository.js';
import { AdminApiTrafficRepository } from './modules/admin/infrastructure/AdminApiTrafficRepository.js';
import { CampaignRepository } from './modules/notifications/infrastructure/CampaignRepository.js';
import { CampaignSchedulerService } from './modules/notifications/application/CampaignSchedulerService.js';
import { ContentRepository } from './modules/content/infrastructure/ContentRepository.js';
import { HomeLayoutRepository } from './modules/content/infrastructure/HomeLayoutRepository.js';
import { AddressRepository } from './modules/commerce/infrastructure/AddressRepository.js';
import { InventoryRepository } from './modules/commerce/infrastructure/InventoryRepository.js';
import { OrderRepository } from './modules/commerce/infrastructure/OrderRepository.js';
import { ProviderWebhookEventRepository } from './modules/commerce/infrastructure/ProviderWebhookEventRepository.js';
import { CouponRepository } from './modules/commerce/infrastructure/CouponRepository.js';
import { CashfreePaymentGatewayService } from './modules/commerce/infrastructure/CashfreePaymentGatewayService.js';
import { FeatureFlagRepository } from './modules/admin/infrastructure/FeatureFlagRepository.js';
import { AppReleasePolicyRepository } from './modules/admin/infrastructure/AppReleasePolicyRepository.js';
import { SupportInquiryRepository } from './modules/support/infrastructure/SupportInquiryRepository.js';
import { GeminiAiService } from './modules/ai/infrastructure/GeminiAiService.js';
import { sendPushNotification } from './modules/notifications/infrastructure/FirebaseAdminMessaging.js';

// Use Cases
import { SendOtpUseCase } from './modules/auth/application/SendOtpUseCase.js';
import { VerifyOtpUseCase } from './modules/auth/application/VerifyOtpUseCase.js';
import { SendSignupOtpUseCase } from './modules/auth/application/SendSignupOtpUseCase.js';
import { LoginWithPasswordUseCase } from './modules/auth/application/LoginWithPasswordUseCase.js';
import { RegisterWithPasswordUseCase } from './modules/auth/application/RegisterWithPasswordUseCase.js';
import { SocialAuthUseCase } from './modules/auth/application/SocialAuthUseCase.js';
import { VerifySocialSignupUseCase } from './modules/auth/application/VerifySocialSignupUseCase.js';
import { ForgotPasswordUseCase } from './modules/auth/application/ForgotPasswordUseCase.js';
import { ResetPasswordUseCase } from './modules/auth/application/ResetPasswordUseCase.js';
import { OtpService } from './modules/auth/application/OtpService.js';
import { CheckUserUseCase } from './modules/users/application/CheckUserUseCase.js';
import { RegisterUserUseCase } from './modules/users/application/RegisterUserUseCase.js';
import { GetProfileUseCase } from './modules/users/application/GetProfileUseCase.js';
import { UpdateProfileUseCase } from './modules/users/application/UpdateProfileUseCase.js';
import { UpdateProfilePictureUseCase } from './modules/users/application/UpdateProfilePictureUseCase.js';
import { DeleteAccountUseCase } from './modules/users/application/DeleteAccountUseCase.js';
import { SubmitHairTestUseCase } from './modules/hair_test/application/SubmitHairTestUseCase.js';
import { GetHairTestsUseCase } from './modules/hair_test/application/GetHairTestsUseCase.js';
import { GenerateHairTestAiAssessmentUseCase } from './modules/hair_test/application/GenerateHairTestAiAssessmentUseCase.js';
import { ProcessQueuedAiAssessmentUseCase } from './modules/hair_test/application/ProcessQueuedAiAssessmentUseCase.js';
import { GenerateAssessmentDietPlanUseCase } from './modules/hair_test/application/GenerateAssessmentDietPlanUseCase.js';
import { GenerateAssessmentRoutineUseCase } from './modules/hair_test/application/GenerateAssessmentRoutineUseCase.js';
import { AssessmentProductAvailabilityService } from './modules/hair_test/application/AssessmentProductAvailabilityService.js';
import { DetectScalpImageUseCase } from './modules/hair_test/application/DetectScalpImageUseCase.js';
import { VerifyAndStoreScalpPhotoUseCase } from './modules/hair_test/application/VerifyAndStoreScalpPhotoUseCase.js';
import { GetTreatmentHistoryUseCase } from './modules/treatment/application/GetTreatmentHistoryUseCase.js';
import { GetReviewsUseCase } from './modules/review/application/GetReviewsUseCase.js';
import { CreateReviewUseCase } from './modules/review/application/CreateReviewUseCase.js';
import { ListProductsUseCase } from './modules/products/application/ListProductsUseCase.js';
import { GetProductByIdUseCase } from './modules/products/application/GetProductByIdUseCase.js';
import { CreateProductUseCase } from './modules/products/application/CreateProductUseCase.js';
import { UpdateProductUseCase } from './modules/products/application/UpdateProductUseCase.js';
import { DeleteProductUseCase } from './modules/products/application/DeleteProductUseCase.js';
import { ListCategoriesUseCase } from './modules/categories/application/ListCategoriesUseCase.js';
import { CategoryRepository } from './modules/categories/infrastructure/CategoryRepository.js';
import { CategoryController } from './modules/categories/presentation/category.controller.js';
import { createCategoryRouter } from './modules/categories/presentation/category.routes.js';
import { GetCartUseCase } from './modules/cart/application/GetCartUseCase.js';
import { AddToCartUseCase } from './modules/cart/application/AddToCartUseCase.js';
import { UpdateCartItemUseCase } from './modules/cart/application/UpdateCartItemUseCase.js';
import { RemoveCartItemUseCase } from './modules/cart/application/RemoveCartItemUseCase.js';
import { ClearCartUseCase } from './modules/cart/application/ClearCartUseCase.js';
import { ApplyCouponUseCase } from './modules/cart/application/ApplyCouponUseCase.js';
import { AdminAuthUseCase } from './modules/admin/application/AdminAuthUseCase.js';
import { CreateAdminAccountUseCase } from './modules/admin/application/CreateAdminAccountUseCase.js';
import { SendPatientPhoneOtpUseCase } from './modules/admin/application/SendPatientPhoneOtpUseCase.js';
import { VerifyPatientPhoneOtpUseCase } from './modules/admin/application/VerifyPatientPhoneOtpUseCase.js';
import { CreateAdminPatientUseCase } from './modules/admin/application/CreateAdminPatientUseCase.js';
import { CheckoutUseCase } from './modules/commerce/application/CheckoutUseCase.js';
import { GetShippingQuoteUseCase } from './modules/commerce/application/GetShippingQuoteUseCase.js';
import { VerifyPaymentUseCase } from './modules/commerce/application/VerifyPaymentUseCase.js';
import { CancelOrderUseCase } from './modules/commerce/application/CancelOrderUseCase.js';
import { RefundOrderUseCase } from './modules/commerce/application/RefundOrderUseCase.js';
import { UpdateFulfillmentUseCase } from './modules/commerce/application/UpdateFulfillmentUseCase.js';
import { CreateShiprocketShipmentUseCase } from './modules/commerce/application/CreateShiprocketShipmentUseCase.js';
import { RetryShiprocketPickupUseCase } from './modules/commerce/application/RetryShiprocketPickupUseCase.js';
import { CreateShiprocketReturnUseCase } from './modules/commerce/application/CreateShiprocketReturnUseCase.js';
import { ShiprocketService } from './modules/commerce/infrastructure/ShiprocketService.js';

// Controllers
import { AuthController } from './modules/auth/presentation/auth.controller.js';
import { UserController } from './modules/users/presentation/user.controller.js';
import { HairTestController } from './modules/hair_test/presentation/hair_test.controller.js';
import { TreatmentController } from './modules/treatment/presentation/treatment.controller.js';
import { ReviewController } from './modules/review/presentation/review.controller.js';
import { NotificationController } from './modules/notifications/presentation/notification.controller.js';
import { VideoController } from './modules/media/presentation/video.controller.js';
import { ProductController } from './modules/products/presentation/product.controller.js';
import { CartController } from './modules/cart/presentation/cart.controller.js';
import { AdminController } from './modules/admin/presentation/admin.controller.js';
import { AdminAuthController } from './modules/admin/presentation/admin-auth.controller.js';
import { PatientClinicalController } from './modules/patient/presentation/patient-clinical.controller.js';
import { AppointmentController } from './modules/appointments/presentation/appointment.controller.js';
import { ContentController } from './modules/content/presentation/content.controller.js';
import { CommerceController } from './modules/commerce/presentation/commerce.controller.js';
import { SupportController } from './modules/support/presentation/support.controller.js';

// Routers
import { createAuthRouter } from './modules/auth/presentation/auth.routes.js';
import { createUserRouter } from './modules/users/presentation/user.routes.js';
import { createHairTestRouter } from './modules/hair_test/presentation/hair_test.routes.js';
import { createTreatmentRouter } from './modules/treatment/presentation/treatment.routes.js';
import { createReviewRouter } from './modules/review/presentation/review.routes.js';
import { createNotificationRouter } from './modules/notifications/presentation/notification.routes.js';
import { createVideoRouter } from './modules/media/presentation/video.routes.js';
import { createProductRouters } from './modules/products/presentation/product.routes.js';
import { createCartRouter } from './modules/cart/presentation/cart.routes.js';
import { MediaController } from './modules/media/presentation/media.controller.js';
import { createMediaRouter } from './modules/media/presentation/media.routes.js';
import { createAdminRouter } from './modules/admin/presentation/admin.routes.js';
import { createAdminAuthRouter } from './modules/admin/presentation/admin-auth.routes.js';
import { createPatientClinicalRouter } from './modules/patient/presentation/patient-clinical.routes.js';
import { createContentRouter } from './modules/content/presentation/content.routes.js';
import { createSupportRouter, createAdminSupportRouter } from './modules/support/presentation/support.routes.js';
import {
  createCommerceRouter,
  createPatientAddressRouter,
  createPatientOrderRouter,
  createAdminOrderRouter,
  createAdminCouponRouter,
} from './modules/commerce/presentation/commerce.routes.js';

/**
 * Dependency Injection Container
 * Initializes and wires clean architecture components
 */
export const createContainer = (overrides = {}) => {
  // 1. Infrastructure Layer (Repositories & External Services)
  const otpRepository = overrides.otpRepository || new OtpRepository();
  const smsService = overrides.smsService || new SmsService();
  const emailService = overrides.emailService || new EmailService();
  const otpService = overrides.otpService || new OtpService({ otpRepository });
  const userRepository = overrides.userRepository || new UserRepository();
  const hairTestRepository = overrides.hairTestRepository || new HairTestRepository();
  const treatmentRepository = overrides.treatmentRepository || new TreatmentRepository();
  const reviewRepository = overrides.reviewRepository || new ReviewRepository();
  const deviceTokenRepository = overrides.deviceTokenRepository || new DeviceTokenRepository();
  const notificationRepository = overrides.notificationRepository || new NotificationRepository();
  const videoRepository = overrides.videoRepository || new VideoRepository();
  const productRepository = overrides.productRepository || new ProductRepository();
  const categoryRepository = overrides.categoryRepository || new CategoryRepository();
  const cartRepository = overrides.cartRepository || new CartRepository();
  const adminAccountRepository = overrides.adminAccountRepository || new AdminAccountRepository();
  const clinicalReportRepository = overrides.clinicalReportRepository || new ClinicalReportRepository();
  const appointmentRepository = overrides.appointmentRepository || new AppointmentRepository();
  const patientActivityRepository = overrides.patientActivityRepository || new PatientActivityRepository();
  const progressCheckInRepository = overrides.progressCheckInRepository || new ProgressCheckInRepository();
  const patientCareEventRepository = overrides.patientCareEventRepository || new PatientCareEventRepository();
  const mediaReferenceRepository = overrides.mediaReferenceRepository || new MediaReferenceRepository();
  const patientArchiveService =
    overrides.patientArchiveService || new PatientArchiveService({ clinicalReportRepository });
  const imageStorage = overrides.imageStorage || new R2ImageStorage();
  const sessionRepository = overrides.sessionRepository || new SessionRepository();
  const auditEventRepository = overrides.auditEventRepository || new AuditEventRepository();
  const adminApiTrafficRepository = overrides.adminApiTrafficRepository || new AdminApiTrafficRepository();
  const campaignRepository = overrides.campaignRepository || new CampaignRepository();
  const contentRepository = overrides.contentRepository || new ContentRepository();
  const addressRepository = overrides.addressRepository || new AddressRepository();
  const inventoryRepository = overrides.inventoryRepository || new InventoryRepository();
  const orderRepository = overrides.orderRepository || new OrderRepository();
  const providerWebhookEventRepository = overrides.providerWebhookEventRepository || new ProviderWebhookEventRepository();
  const couponRepository = overrides.couponRepository || new CouponRepository();
  const cashfreePaymentGatewayService = overrides.cashfreePaymentGatewayService || new CashfreePaymentGatewayService();
  // Cashfree is the sole online gateway for new checkout sessions. The
  // explicit provider flag is retained for deployment configuration, but
  // defaults to Cashfree so an unset variable cannot silently route to Razorpay.
  const paymentGatewayService = overrides.paymentGatewayService || cashfreePaymentGatewayService;
  const featureFlagRepository = overrides.featureFlagRepository || new FeatureFlagRepository();
  const appReleasePolicyRepository = overrides.appReleasePolicyRepository || new AppReleasePolicyRepository();
  const supportInquiryRepository = overrides.supportInquiryRepository || new SupportInquiryRepository();
  const campaignSchedulerService =
    overrides.campaignSchedulerService ||
    new CampaignSchedulerService({
      campaignRepository,
      deviceTokenRepository,
      notificationRepository,
      auditEventRepository,
    });

  // 2. Application Layer (Use Cases)
  const sendOtpUseCase = new SendOtpUseCase({
    otpRepository,
    otpService,
    smsService,
  });

  const verifyOtpUseCase = new VerifyOtpUseCase({
    otpRepository,
    otpService,
    userRepository,
    sessionRepository,
  });

  const sendSignupOtpUseCase =
    overrides.sendSignupOtpUseCase ||
    new SendSignupOtpUseCase({
      otpRepository,
      otpService,
      userRepository,
      smsService,
      emailService,
    });

  const loginWithPasswordUseCase =
    overrides.loginWithPasswordUseCase ||
    new LoginWithPasswordUseCase({
      userRepository,
      sessionRepository,
    });

  const registerWithPasswordUseCase =
    overrides.registerWithPasswordUseCase ||
    new RegisterWithPasswordUseCase({
      userRepository,
      otpRepository,
      otpService,
      sessionRepository,
    });

  const socialAuthUseCase =
    overrides.socialAuthUseCase ||
    new SocialAuthUseCase({
      userRepository,
      sessionRepository,
    });

  const verifySocialSignupUseCase =
    overrides.verifySocialSignupUseCase ||
    new VerifySocialSignupUseCase({
      userRepository,
      otpRepository,
      otpService,
      sessionRepository,
    });

  const forgotPasswordUseCase =
    overrides.forgotPasswordUseCase ||
    new ForgotPasswordUseCase({
      userRepository,
      otpService,
      emailService,
    });

  const resetPasswordUseCase =
    overrides.resetPasswordUseCase ||
    new ResetPasswordUseCase({
      userRepository,
      otpService,
      sessionRepository,
    });

  const checkUserUseCase = new CheckUserUseCase({
    userRepository,
  });

  const registerUserUseCase = new RegisterUserUseCase({
    userRepository,
  });

  const getProfileUseCase = new GetProfileUseCase({
    userRepository,
  });

  const updateProfileUseCase = new UpdateProfileUseCase({
    userRepository,
    imageStorage,
  });

  const updateProfilePictureUseCase = new UpdateProfilePictureUseCase({
    userRepository,
    imageStorage,
  });

  const deleteAccountUseCase = new DeleteAccountUseCase({
    userRepository,
  });

  const geminiAiService = overrides.geminiAiService || new GeminiAiService({ imageStorage });
  const assessmentProductAvailabilityService = overrides.assessmentProductAvailabilityService ||
    new AssessmentProductAvailabilityService({ productRepository, featureFlagRepository });

  const processQueuedAiAssessmentUseCase = new ProcessQueuedAiAssessmentUseCase({
    hairTestRepository,
    geminiAiService,
    assessmentProductAvailabilityService,
    deviceTokenRepository,
    notificationRepository,
    sendPushNotification,
  });

  const submitHairTestUseCase = new SubmitHairTestUseCase({
    hairTestRepository,
    imageStorage,
    geminiAiService,
    assessmentProductAvailabilityService,
    processQueuedAiAssessmentUseCase,
  });

  const getHairTestsUseCase = new GetHairTestsUseCase({
    hairTestRepository,
    imageStorage,
  });

  const generateHairTestAiAssessmentUseCase = new GenerateHairTestAiAssessmentUseCase({
    hairTestRepository,
    geminiAiService,
    assessmentProductAvailabilityService,
  });

  const generateAssessmentDietPlanUseCase = new GenerateAssessmentDietPlanUseCase({
    hairTestRepository,
    treatmentRepository,
    progressCheckInRepository,
    geminiAiService,
  });

  const generateAssessmentRoutineUseCase = new GenerateAssessmentRoutineUseCase({
    hairTestRepository,
    treatmentRepository,
    geminiAiService,
  });

  const detectScalpImageUseCase = new DetectScalpImageUseCase({
    geminiAiService,
  });
  const verifyAndStoreScalpPhotoUseCase = new VerifyAndStoreScalpPhotoUseCase({
    detectScalpImageUseCase,
    imageStorage,
  });

  const getTreatmentHistoryUseCase = new GetTreatmentHistoryUseCase({
    treatmentRepository,
    clinicalReportRepository,
  });

  const getReviewsUseCase = new GetReviewsUseCase({
    reviewRepository,
  });

  const createReviewUseCase = new CreateReviewUseCase({
    reviewRepository,
  });

  const adminAuthUseCase = new AdminAuthUseCase({ adminAccountRepository, sessionRepository });
  const createAdminAccountUseCase = new CreateAdminAccountUseCase({ adminAccountRepository });
  const sendPatientPhoneOtpUseCase = overrides.sendPatientPhoneOtpUseCase || new SendPatientPhoneOtpUseCase({
    userRepository,
    otpService,
    smsService,
  });
  const verifyPatientPhoneOtpUseCase = overrides.verifyPatientPhoneOtpUseCase || new VerifyPatientPhoneOtpUseCase({
    otpService,
  });
  const createAdminPatientUseCase = overrides.createAdminPatientUseCase || new CreateAdminPatientUseCase({
    userRepository,
    otpService,
  });
  const listProductsUseCase = new ListProductsUseCase({ productRepository });
  const getProductByIdUseCase = new GetProductByIdUseCase({ productRepository });
  const createProductUseCase = new CreateProductUseCase({ productRepository, imageStorage });
  const updateProductUseCase = new UpdateProductUseCase({ productRepository, imageStorage, mediaReferenceRepository });
  const deleteProductUseCase = new DeleteProductUseCase({ productRepository, imageStorage, mediaReferenceRepository });
  const listCategoriesUseCase =
    overrides.listCategoriesUseCase ||
    new ListCategoriesUseCase({
      productRepository,
      videoRepository,
      categoryRepository,
    });
  const getCartUseCase = new GetCartUseCase({ cartRepository });
  const addToCartUseCase = new AddToCartUseCase({ cartRepository, productRepository });
  const updateCartItemUseCase = new UpdateCartItemUseCase({ cartRepository });
  const removeCartItemUseCase = new RemoveCartItemUseCase({ cartRepository });
  const clearCartUseCase = new ClearCartUseCase({ cartRepository });
  const applyCouponUseCase = new ApplyCouponUseCase({ cartRepository, couponRepository });

  const shiprocketService = overrides.shiprocketService || new ShiprocketService();
  const getShippingQuoteUseCase =
    overrides.getShippingQuoteUseCase ||
    new GetShippingQuoteUseCase({ productRepository, addressRepository, shiprocketService });
  const checkoutUseCase =
    overrides.checkoutUseCase ||
    new CheckoutUseCase({
      orderRepository,
      productRepository,
      addressRepository,
      inventoryRepository,
      cartRepository,
      paymentGatewayService,
      getShippingQuoteUseCase,
      shiprocketService,
      couponRepository,
      auditEventRepository,
    });
  const verifyPaymentUseCase =
    overrides.verifyPaymentUseCase ||
    new VerifyPaymentUseCase({
      orderRepository,
      paymentGatewayService,
      auditEventRepository,
    });
  const cancelOrderUseCase =
    overrides.cancelOrderUseCase ||
    new CancelOrderUseCase({
      orderRepository,
      inventoryRepository,
      shiprocketService,
      auditEventRepository,
    });
  const refundOrderUseCase =
    overrides.refundOrderUseCase ||
    new RefundOrderUseCase({
      orderRepository,
      inventoryRepository,
      paymentGatewayService,
      auditEventRepository,
    });
  const updateFulfillmentUseCase =
    overrides.updateFulfillmentUseCase ||
    new UpdateFulfillmentUseCase({
      orderRepository,
      auditEventRepository,
    });
  const createShiprocketShipmentUseCase =
    overrides.createShiprocketShipmentUseCase ||
    new CreateShiprocketShipmentUseCase({ orderRepository, shiprocketService, getShippingQuoteUseCase, auditEventRepository });
  const retryShiprocketPickupUseCase = new RetryShiprocketPickupUseCase({ orderRepository, shiprocketService, auditEventRepository });
  const createShiprocketReturnUseCase = new CreateShiprocketReturnUseCase({ orderRepository, shiprocketService, auditEventRepository });

  // 3. Presentation Layer (Controllers)
  const authController = new AuthController({
    sendOtpUseCase,
    verifyOtpUseCase,
    loginWithPasswordUseCase,
    sendSignupOtpUseCase,
    registerWithPasswordUseCase,
    socialAuthUseCase,
    verifySocialSignupUseCase,
    forgotPasswordUseCase,
    resetPasswordUseCase,
    userRepository,
    hairTestRepository,
    sessionRepository,
    deviceTokenRepository,
  });

  const userController = new UserController({
    checkUserUseCase,
    registerUserUseCase,
    getProfileUseCase,
    updateProfileUseCase,
    updateProfilePictureUseCase,
    deleteAccountUseCase,
    sessionRepository,
  });

  const hairTestController = new HairTestController({
    submitHairTestUseCase,
    getHairTestsUseCase,
    generateHairTestAiAssessmentUseCase,
    generateAssessmentDietPlanUseCase,
    generateAssessmentRoutineUseCase,
    detectScalpImageUseCase,
    verifyAndStoreScalpPhotoUseCase,
    hairTestRepository,
  });

  const treatmentController = new TreatmentController({
    getTreatmentHistoryUseCase,
    treatmentRepository,
  });

  const reviewController = new ReviewController({
    getReviewsUseCase,
    createReviewUseCase,
  });
  const notificationController = new NotificationController({
    deviceTokenRepository,
    notificationRepository,
    campaignRepository,
    campaignSchedulerService,
    auditEventRepository,
  });
  const homeLayoutRepository = new HomeLayoutRepository();
  const contentController = new ContentController({ contentRepository, auditEventRepository, homeLayoutRepository });
  const categoryController = new CategoryController({ listCategoriesUseCase, categoryRepository });
  const videoController = new VideoController({ videoRepository, listCategoriesUseCase });
  const productController = new ProductController({
    listProductsUseCase,
    getProductByIdUseCase,
    createProductUseCase,
    updateProductUseCase,
    deleteProductUseCase,
    listCategoriesUseCase,
    imageStorage,
  });
  const cartController = new CartController({
    getCartUseCase,
    addToCartUseCase,
    updateCartItemUseCase,
    removeCartItemUseCase,
    clearCartUseCase,
    applyCouponUseCase,
    notificationRepository,
    deviceTokenRepository,
  });
  const adminAuthController = new AdminAuthController({ adminAuthUseCase });
  const appointmentController = new AppointmentController({
    appointmentRepository,
    userRepository,
    patientActivityRepository,
    notificationRepository,
    deviceTokenRepository,
    auditEventRepository,
    paymentGatewayService,
    featureFlagRepository,
  });
  const patientClinicalController = new PatientClinicalController({
    hairTestRepository,
    treatmentRepository,
    clinicalReportRepository,
    appointmentRepository,
    patientActivityRepository,
    progressCheckInRepository,
    patientCareEventRepository,
    imageStorage,
    submitHairTestUseCase,
    featureFlagRepository,
    assessmentProductAvailabilityService,
  });
  const supportController =
    overrides.supportController ||
    new SupportController({
      supportInquiryRepository,
    });
  const mediaController = new MediaController({ mediaReferenceRepository });
  const adminController = new AdminController({
    userRepository,
    hairTestRepository,
    treatmentRepository,
    clinicalReportRepository,
    reviewRepository,
    adminAccountRepository,
    createAdminAccountUseCase,
    sendPatientPhoneOtpUseCase,
    verifyPatientPhoneOtpUseCase,
    createAdminPatientUseCase,
    imageStorage,
    appointmentRepository,
    patientActivityRepository,
    progressCheckInRepository,
    auditEventRepository,
    adminApiTrafficRepository,
    featureFlagRepository,
    appReleasePolicyRepository,
    productRepository,
    orderRepository,
    sessionRepository,
    notificationRepository,
    deviceTokenRepository,
  });

  const commerceController =
    overrides.commerceController ||
    new CommerceController({
      addressRepository,
      inventoryRepository,
      orderRepository,
      providerWebhookEventRepository,
      notificationRepository,
      deviceTokenRepository,
      couponRepository,
      checkoutUseCase,
      getShippingQuoteUseCase,
      verifyPaymentUseCase,
      cancelOrderUseCase,
      refundOrderUseCase,
      updateFulfillmentUseCase,
      createShiprocketShipmentUseCase,
      retryShiprocketPickupUseCase,
      createShiprocketReturnUseCase,
      appointmentController,
      shiprocketService,
      paymentGatewayService,
    });

  // 4. Routes
  const authRouter = createAuthRouter({ authController });
  const userRouter = createUserRouter({ userController });
  const hairTestRouter = createHairTestRouter({ hairTestController });
  const treatmentRouter = createTreatmentRouter({ treatmentController });
  const reviewRouter = createReviewRouter({ reviewController });
  const notificationRouter = createNotificationRouter({ notificationController });
  const categoryRouter = createCategoryRouter({ categoryController });
  const videoRouters = createVideoRouter({ videoController });
  const productRouters = createProductRouters({ productController });
  const cartRouter = createCartRouter({ cartController });
  const mediaRouter = createMediaRouter({ mediaController });
  const contentRouter = createContentRouter({ contentController });
  const commerceRouter = createCommerceRouter({ commerceController });
  const patientAddressRouter = createPatientAddressRouter({ commerceController });
  const patientOrderRouter = createPatientOrderRouter({ commerceController });
  const adminOrderRouter = createAdminOrderRouter({ commerceController });
  const adminRouter = createAdminRouter({
    adminController,
    notificationController,
    videoController,
    appointmentController,
    contentController,
    commerceController,
    supportController,
    mediaController,
  });
  const adminAuthRouter = createAdminAuthRouter({ adminAuthController });
  const patientClinicalRouter = createPatientClinicalRouter({
    patientClinicalController,
    appointmentController,
    treatmentController,
  });
  const supportRouter = createSupportRouter({ supportController });
  const adminSupportRouter = createAdminSupportRouter({ supportController });
  const adminCouponRouter = createAdminCouponRouter({ commerceController });

  return {
    repositories: {
      otpRepository,
      userRepository,
      hairTestRepository,
      treatmentRepository,
      clinicalReportRepository,
      appointmentRepository,
      patientActivityRepository,
      progressCheckInRepository,
      patientCareEventRepository,
      reviewRepository,
      deviceTokenRepository,
      notificationRepository,
      videoRepository,
      productRepository,
      cartRepository,
      mediaReferenceRepository,
      adminAccountRepository,
      sessionRepository,
      campaignRepository,
      contentRepository,
      auditEventRepository,
      adminApiTrafficRepository,
      addressRepository,
      inventoryRepository,
      orderRepository,
      couponRepository,
      featureFlagRepository,
      appReleasePolicyRepository,
      supportInquiryRepository,
    },
    services: {
      smsService,
      emailService,
      otpService,
      imageStorage,
      patientArchiveService,
      campaignSchedulerService,
      paymentGatewayService,
      cashfreePaymentGatewayService,
      geminiAiService,
    },
    useCases: {
      sendOtpUseCase,
      verifyOtpUseCase,
      sendSignupOtpUseCase,
      loginWithPasswordUseCase,
      registerWithPasswordUseCase,
      socialAuthUseCase,
      verifySocialSignupUseCase,
      forgotPasswordUseCase,
      resetPasswordUseCase,
      checkUserUseCase,
      registerUserUseCase,
      getProfileUseCase,
      updateProfileUseCase,
      updateProfilePictureUseCase,
      deleteAccountUseCase,
      submitHairTestUseCase,
      getHairTestsUseCase,
      generateHairTestAiAssessmentUseCase,
      processQueuedAiAssessmentUseCase,
      generateAssessmentDietPlanUseCase,
      detectScalpImageUseCase,
      verifyAndStoreScalpPhotoUseCase,
      getTreatmentHistoryUseCase,
      getReviewsUseCase,
      createReviewUseCase,
      listProductsUseCase,
      getProductByIdUseCase,
      createProductUseCase,
      updateProductUseCase,
      deleteProductUseCase,
      getCartUseCase,
      addToCartUseCase,
      updateCartItemUseCase,
      removeCartItemUseCase,
      clearCartUseCase,
      applyCouponUseCase,
      adminAuthUseCase,
      createAdminAccountUseCase,
      sendPatientPhoneOtpUseCase,
      verifyPatientPhoneOtpUseCase,
      createAdminPatientUseCase,
      checkoutUseCase,
      verifyPaymentUseCase,
      cancelOrderUseCase,
      refundOrderUseCase,
      updateFulfillmentUseCase,
      createShiprocketShipmentUseCase,
    },
    controllers: {
      authController,
      userController,
      hairTestController,
      treatmentController,
      reviewController,
      notificationController,
      videoController,
      productController,
      cartController,
      mediaController,
      adminController,
      adminAuthController,
      appointmentController,
      patientClinicalController,
      contentController,
      commerceController,
      supportController,
      categoryController,
    },
    routers: {
      authRouter,
      userRouter,
      hairTestRouter,
      treatmentRouter,
      reviewRouter,
      notificationRouter,
      categoryRouter,
      videoPublicRouter: videoRouters.publicRouter,
      videoAdminRouter: videoRouters.adminRouter,
      productPublicRouter: productRouters.publicRouter,
      productAdminRouter: productRouters.adminRouter,
      cartRouter,
      mediaRouter,
      adminRouter,
      adminAuthRouter,
      patientClinicalRouter,
      contentRouter,
      commerceRouter,
      patientAddressRouter,
      patientOrderRouter,
      adminOrderRouter,
      adminCouponRouter,
      supportRouter,
      adminSupportRouter,
    },
  };
};
