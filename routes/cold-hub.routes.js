import { Router } from "express";
import { body } from "express-validator";
import { requireColdHub } from "../middleware/cold-hub.js";
import { requireAdmin, requireAuth } from "../middleware/auth.js";
import { handleValidationErrors } from "../middleware/validation.js";
import { registrationLimiter } from "../middleware/security.js";
import { loginLimiter } from "../middleware/security.js";
import { requireSeller } from "../middleware/auth.js";
import { productUpload } from "../middleware/upload.js";
import * as coldHub from "../controllers/cold-hub.controller.js";

const router = Router();

router.get("/cold-hub/register", coldHub.registerPage);
router.post(
  "/cold-hub/register",
  registrationLimiter,
  [
    body("hubName")
      .trim()
      .isLength({ min: 2, max: 255 })
      .withMessage("Hub name is required"),
    body("ownerName")
      .trim()
      .isLength({ min: 2, max: 255 })
      .withMessage("Owner name is required"),
    body("email")
      .trim()
      .isEmail()
      .normalizeEmail()
      .withMessage("Valid email is required"),
    body("phone")
      .trim()
      .isLength({ min: 7, max: 30 })
      .withMessage("Valid phone is required"),
    body("address")
      .trim()
      .isLength({ min: 5, max: 1000 })
      .withMessage("Address is required"),
    body("password")
      .isLength({ min: 8, max: 128 })
      .matches(/[A-Za-z]/)
      .matches(/[0-9]/)
      .withMessage("Password must contain letters and numbers"),
    body("confirmPassword")
      .custom((value, { req }) => value === req.body.password)
      .withMessage("Passwords do not match"),
  ],
  handleValidationErrors,
  coldHub.register,
);

router.get("/cold-hub/login", coldHub.loginPage);
router.post(
  "/cold-hub/login",
  loginLimiter,
  [
    body("email")
      .trim()
      .isEmail()
      .normalizeEmail()
      .withMessage("Valid email is required"),
    body("password")
      .isLength({ min: 1, max: 128 })
      .withMessage("Password is required"),
  ],
  handleValidationErrors,
  coldHub.login,
);

router.get("/cold-hub/logout", requireColdHub, coldHub.logout);
router.get("/cold-hub/notifications", requireAuth, coldHub.notifications);
router.post(
  "/cold-hub/notifications/read",
  requireAuth,
  coldHub.markNotificationsRead,
);
router.post(
  "/cold-hub/shipments/:id/dispute",
  requireAuth,
  [
    body("reason")
      .trim()
      .isLength({ min: 10, max: 2000 })
      .withMessage("Dispute reason must be 10-2000 characters"),
  ],
  handleValidationErrors,
  coldHub.createDispute,
);
router.get(
  "/admin/fulfillment-reviews",
  requireAdmin,
  coldHub.adminFulfillmentReviews,
);
router.post(
  "/admin/order-disputes/:id/resolve",
  requireAdmin,
  [
    body("decision").isIn(["resolve", "dismiss"]),
    body("resolution").trim().isLength({ min: 5, max: 2000 }),
  ],
  handleValidationErrors,
  coldHub.resolveOrderDispute,
);
router.post(
  "/admin/fulfillment-adjustments/:id/refund",
  requireAdmin,
  [body("details").optional().trim().isLength({ max: 1000 })],
  handleValidationErrors,
  coldHub.markRefundProcessed,
);
router.get("/cold-hub/dashboard", requireColdHub, coldHub.dashboard);
router.get("/track/:orderNumber", requireAuth, coldHub.buyerTracking);
router.get("/my-orders/:id/track", requireAuth, coldHub.buyerTracking);
router.get("/cold-hub/shipments", requireColdHub, coldHub.shipmentList);
router.get("/cold-hub/shipments/:id", requireColdHub, coldHub.shipmentDetail);
router.post(
  "/seller/orders/:id/ship",
  requireSeller,
  productUpload.single("seller_image"),
  [
    body("coldHubId").isInt({ min: 1 }).withMessage("Cold Hub is required"),
    body("packageCount")
      .isInt({ min: 1 })
      .withMessage("Package count must be positive"),
  ],
  handleValidationErrors,
  coldHub.shipOrder,
);
router.post(
  "/seller/orders/:orderId/fulfillment-adjustments/:adjustmentId/replacement",
  requireSeller,
  [body("details").optional().trim().isLength({ max: 500 })],
  handleValidationErrors,
  coldHub.markReplacementSent,
);
router.post(
  "/cold-hub/shipments/:id/receive",
  requireColdHub,
  coldHub.receiveShipment,
);
router.post(
  "/cold-hub/shipments/:id/quality",
  requireColdHub,
  productUpload.array("qaImages", 10),
  [
    body("decision")
      .isIn([
        "Fully Approved",
        "Partially Approved",
        "Rejected",
        "Needs Resubmission",
      ])
      .withMessage("Invalid quality decision"),
  ],
  handleValidationErrors,
  coldHub.submitQuality,
);
router.post(
  "/cold-hub/shipments/:id/handoff",
  requireColdHub,
  productUpload.single("receiptImage"),
  [
    body("handoffMethod")
      .trim()
      .isLength({ min: 2, max: 100 })
      .withMessage("Handoff method is required"),
    body("deliveryProvider")
      .optional({ values: "falsy" })
      .isLength({ max: 255 }),
  ],
  handleValidationErrors,
  coldHub.handoffShipment,
);

export default router;
