import { Router } from "express";
import { body } from "express-validator";
import {
  requireAuth,
  requireAuthApi,
  requireSeller,
} from "../middleware/auth.js";
import { handleValidationErrors } from "../middleware/validation.js";
import { productUpload } from "../middleware/upload.js";
import {
  auctionBidLimiter,
  auctionChatLimiter,
} from "../middleware/security.js";
import * as auction from "../controllers/auction.controller.js";

const router = Router();

router.get("/auctions", auction.listAuctions);
router.get("/auction/:id", auction.auctionDetail);
router.get("/create-auction", requireSeller, auction.createAuctionPage);
router.post(
  "/create-auction",
  requireSeller,
  productUpload.single("image_file"),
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
  ],
  handleValidationErrors,
  (req, res, next) => {
    if (req.file) req.body.imageUrl = `/uploads/${req.file.filename}`;
    next();
  },
  auction.createAuction,
);
router.get("/seller/auctions", requireSeller, auction.sellerAuctions);
router.get("/auction-history", requireAuth, auction.auctionHistory);
router.get("/auction/:id/edit", requireSeller, auction.editAuctionPage);
router.post(
  "/auction/:id/edit",
  requireSeller,
  productUpload.single("image_file"),
  [
    body("title").trim().isLength({ min: 3, max: 255 }),
    body("quantity").isInt({ min: 1 }),
    body("unit").trim().isLength({ min: 1, max: 50 }),
    body("startingPrice").isFloat({ min: 0.01 }),
    body("startsAt").isISO8601(),
    body("endsAt").isISO8601(),
  ],
  handleValidationErrors,
  (req, res, next) => {
    if (req.file) req.body.imageUrl = `/uploads/${req.file.filename}`;
    next();
  },
  auction.updateAuction,
);
router.post("/auction/:id/cancel", requireSeller, auction.cancelAuction);
router.post(
  "/auction/:id/bid",
  requireAuthApi,
  auctionBidLimiter,
  [
    body("bidAmount")
      .isFloat({ min: 0.01 })
      .withMessage("Valid bid amount is required"),
  ],
  handleValidationErrors,
  auction.placeBid,
);
router.post(
  "/auction/:id/message",
  requireAuthApi,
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
router.post("/auction/:id/join", requireAuthApi, auction.joinAuction);
router.post(
  "/auction/:id/settle",
  requireAuth,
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
router.get(
  "/auction-notifications",
  requireAuthApi,
  auction.auctionNotifications,
);

export default router;
