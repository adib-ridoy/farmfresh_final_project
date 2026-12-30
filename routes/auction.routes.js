import { Router } from "express";
import { body } from "express-validator";
import {
  requireAuth,
  requireAuthApi,
  requireSeller,
  requireVerifiedSeller,
  requireAdmin,
} from "../middleware/auth.js";
import { handleValidationErrors } from "../middleware/validation.js";
import { productUpload } from "../middleware/upload.js";
import {
  auctionBidLimiter,
  auctionChatLimiter,
  auctionPaymentLimiter,
  requireAuctionCsrf,
  requireIdempotencyKey,
} from "../middleware/security.js";
import * as auction from "../controllers/auction.controller.js";

const router = Router();

router.get("/auctions", auction.listAuctions);
router.get("/auction/:id", auction.auctionDetail);
router.get("/auction/:id/settle", requireAuth, auction.winnerSettlementPage);
router.get("/create-auction", requireVerifiedSeller, auction.createAuctionPage);
router.post(
  "/create-auction",
  requireVerifiedSeller,
  productUpload.array("image_files", 10),
  [
    body("title")
      .trim()
      .isLength({ min: 3, max: 255 })
      .withMessage("Title must be 3-255 characters"),
    body("quantity").isInt({ min: 1 }).withMessage("Quantity must be positive"),
    body("unit")
      .trim()
      .isLength({ min: 1, max: 50 })
      .withMessage("Unit is required"),
    body("startingPrice")
      .isFloat({ min: 0.01 })
      .withMessage("Starting price must be positive"),
    body("minimumIncrement")
      .optional({ values: "falsy" })
      .isFloat({ min: 0.01 })
      .withMessage("Minimum increment must be positive"),
    body("startsAt").isISO8601().withMessage("Valid start time is required"),
    body("endsAt").isISO8601().withMessage("Valid end time is required"),
    body("antiSnipingMinutes")
      .optional()
      .isInt({ min: 0, max: 60 })
      .withMessage("Anti-sniping window must be between 0 and 60 minutes"),
  ],
  handleValidationErrors,
  (req, res, next) => {
    if (req.files?.length) {
      req.body.imageUrls = req.files.map((file) => `/uploads/${file.filename}`);
      req.body.imageUrl = req.body.imageUrls[0];
    }
    next();
  },
  auction.createAuction,
);
router.get("/seller/auctions", requireSeller, auction.sellerAuctions);
router.get("/auction-history", requireAuth, auction.auctionHistory);
router.get("/active-bids", requireAuth, auction.activeBids);
router.get("/notifications", requireAuth, auction.auctionNotificationsPage);
router.get("/admin/auctions", requireAdmin, auction.adminAuctions);
router.get(
  "/admin/auction-controls",
  requireAdmin,
  auction.adminAuctionControls,
);
router.get("/admin/accounts", requireAdmin, auction.adminAccounts);
router.get(
  "/admin/auctions/:id/events",
  requireAdmin,
  auction.adminAuctionEvents,
);
router.get(
  "/admin/auctions/:id/bids.csv",
  requireAdmin,
  auction.exportAuctionBids,
);
router.post(
  "/admin/auctions/:id/suspend",
  requireAdmin,
  [body("reason").optional().trim().isLength({ max: 1000 })],
  handleValidationErrors,
  auction.suspendAdminAuction,
);
router.post(
  "/admin/auctions/:id/resume",
  requireAdmin,
  auction.resumeAdminAuction,
);
router.post(
  "/admin/auctions/:id/cancel",
  requireAdmin,
  [body("reason").optional().trim().isLength({ max: 1000 })],
  handleValidationErrors,
  auction.cancelAdminAuction,
);
router.post(
  "/admin/auction-bid-flags/:flagId/review",
  requireAdmin,
  [
    body("action").isIn(["dismiss", "suspend"]),
    body("details").optional().trim().isLength({ max: 1000 }),
  ],
  handleValidationErrors,
  auction.reviewBidFlag,
);
router.post(
  "/admin/accounts/:userId/suspension",
  requireAdmin,
  [
    body("suspended").isBoolean(),
    body("reason").optional().trim().isLength({ max: 1000 }),
  ],
  handleValidationErrors,
  auction.suspendAdminAccount,
);
router.get("/auction/:id/edit", requireVerifiedSeller, auction.editAuctionPage);
router.post(
  "/auction/:id/edit",
  requireVerifiedSeller,
  productUpload.array("image_files", 10),
  [
    body("title").trim().isLength({ min: 3, max: 255 }),
    body("quantity").isInt({ min: 1 }),
    body("unit").trim().isLength({ min: 1, max: 50 }),
    body("startingPrice").isFloat({ min: 0.01 }),
    body("startsAt").isISO8601(),
    body("endsAt").isISO8601(),
    body("antiSnipingMinutes")
      .optional()
      .isInt({ min: 0, max: 60 })
      .withMessage("Anti-sniping window must be between 0 and 60 minutes"),
  ],
  handleValidationErrors,
  (req, res, next) => {
    if (req.files?.length) {
      req.body.imageUrls = req.files.map((file) => `/uploads/${file.filename}`);
      req.body.imageUrl = req.body.imageUrls[0];
    }
    next();
  },
  auction.updateAuction,
);
router.post(
  "/auction/:id/cancel",
  requireVerifiedSeller,
  auction.cancelAuction,
);
router.post(
  "/auction/:id/bid",
  auctionBidLimiter,
  requireAuthApi,
  requireAuctionCsrf,
  requireIdempotencyKey,
  [
    body("bidAmount")
      .isFloat({ min: 0.01, max: 99999999.99 })
      .withMessage("Bid must be a positive amount within the supported range")
      .bail()
      .custom((value) => /^\d+(?:\.\d{1,2})?$/.test(String(value)))
      .withMessage("Bid can have at most two decimal places"),
  ],
  handleValidationErrors,
  auction.placeBid,
);
router.post(
  "/auction/:id/message",
  requireAuthApi,
  requireAuctionCsrf,
  auctionChatLimiter,
  [
    body("message")
      .trim()
      .isLength({ min: 1, max: 500 })
      .withMessage("Message must be 1-500 characters"),
  ],
  handleValidationErrors,
  auction.postMessage,
);
router.get("/auction/:id/messages", auction.messageHistory);
router.post(
  "/auction/:id/messages/:messageId/report",
  requireAuthApi,
  requireAuctionCsrf,
  auctionChatLimiter,
  [
    body("reason")
      .optional()
      .trim()
      .isLength({ max: 500 })
      .withMessage("Report reason must be at most 500 characters"),
  ],
  handleValidationErrors,
  auction.reportMessage,
);
router.post(
  "/auction/:id/join",
  requireAuthApi,
  requireAuctionCsrf,
  auction.joinAuction,
);
router.post(
  "/auction/:id/settle",
  requireAuth,
  requireAuctionCsrf,
  requireIdempotencyKey,
  [
    body("deliveryAddress")
      .trim()
      .isLength({ min: 5, max: 1000 })
      .withMessage("Delivery address is required"),
    body("paymentMethod")
      .isIn(["cod", "bkash", "nagad", "card", "bank"])
      .withMessage("Invalid payment method"),
  ],
  handleValidationErrors,
  auction.createWinnerOrder,
);
router.post(
  "/auction/:id/payment/retry",
  requireAuthApi,
  requireAuctionCsrf,
  auctionPaymentLimiter,
  auction.retryWinnerPayment,
);
router.post(
  "/admin/auctions/:id/approve",
  requireAdmin,
  auction.approveAuction,
);
router.post(
  "/admin/auctions/:id/feature",
  requireAdmin,
  [body("isFeatured").isBoolean()],
  handleValidationErrors,
  auction.setFeaturedAuction,
);
router.post("/admin/auctions/:id/reject", requireAdmin, auction.rejectAuction);
router.get(
  "/admin/auction-chat/reports",
  requireAdmin,
  auction.adminAuctionChat,
);
router.post(
  "/admin/auction-chat/reports/:reportId/resolve",
  requireAdmin,
  [body("decision").isIn(["dismiss", "resolve"])],
  handleValidationErrors,
  auction.resolveAuctionChatReport,
);
router.post(
  "/admin/auction-chat/:auctionId/messages/:messageId/delete",
  requireAdmin,
  auction.deleteAuctionMessage,
);
router.get(
  "/admin/auction-payments",
  requireAdmin,
  auction.adminAuctionPayments,
);
router.post(
  "/admin/auction-payments/:orderId/fail",
  requireAdmin,
  auctionPaymentLimiter,
  [body("details").optional().trim().isLength({ max: 500 })],
  handleValidationErrors,
  auction.failAuctionPayment,
);
router.post(
  "/admin/auction-payments/:orderId/confirm",
  requireAdmin,
  auction.confirmAuctionPayment,
);
router.get(
  "/auction-notifications",
  requireAuthApi,
  auction.auctionNotifications,
);
router.post(
  "/auction-notifications/read-all",
  requireAuthApi,
  auction.markAllAuctionNotificationsRead,
);

export default router;
