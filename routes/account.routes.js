import { Router } from "express";
import { body } from "express-validator";
import { loginLimiter, registrationLimiter } from "../middleware/security.js";
import { requireIdempotencyKey } from "../middleware/security.js";
import { requireAuth, requireAuthApi } from "../middleware/auth.js";
import { handleValidationErrors } from "../middleware/validation.js";
import * as account from "../controllers/account.controller.js";

const router = Router();

router.post(
  "/register",
  registrationLimiter,
  [
    body("firstName")
      .trim()
      .isLength({ min: 1, max: 50 })
      .withMessage("First name must be 1-50 characters"),
    body("lastName")
      .trim()
      .isLength({ min: 1, max: 50 })
      .withMessage("Last name must be 1-50 characters"),
    body("email")
      .trim()
      .isEmail()
      .isLength({ max: 255 })
      .normalizeEmail()
      .withMessage("Valid email is required"),
    body("phone")
      .trim()
      .isLength({ min: 7, max: 20 })
      .withMessage("Valid phone number is required"),
    body("password")
      .isLength({ min: 8, max: 128 })
      .matches(/[A-Za-z]/)
      .matches(/[0-9]/)
      .withMessage("Password must contain letters and numbers"),
    body("confirmPassword")
      .custom((value, { req }) => value === req.body.password)
      .withMessage("Passwords do not match"),
    body("userType").isIn(["buyer", "seller"]).withMessage("Invalid user type"),
  ],
  handleValidationErrors,
  account.register,
);

router.post(
  "/login",
  loginLimiter,
  [
    body("email")
      .trim()
      .isEmail()
      .isLength({ max: 255 })
      .normalizeEmail()
      .withMessage("Valid email is required"),
    body("password")
      .isLength({ min: 1, max: 128 })
      .withMessage("Password is required"),
  ],
  handleValidationErrors,
  account.login,
);
router.get("/logout", account.logout);

router.get("/cart", requireAuth, account.viewCart);
router.post(
  "/cart/add",
  requireAuthApi,
  [
    body("productId")
      .isInt({ min: 1 })
      .withMessage("Valid product ID is required"),
    body("quantity")
      .isInt({ min: 1, max: 100000 })
      .withMessage("Quantity must be a positive integer"),
  ],
  handleValidationErrors,
  account.addToCart,
);
router.post(
  "/cart/update",
  requireAuthApi,
  [
    body("cartId").isInt({ min: 1 }).withMessage("Valid cart ID is required"),
    body("quantity")
      .isInt({ min: 1, max: 100000 })
      .withMessage("Quantity must be a positive integer"),
  ],
  handleValidationErrors,
  account.updateCart,
);
router.delete("/cart/remove/:cartId", requireAuthApi, account.removeCart);
router.post(
  "/checkout",
  requireAuth,
  requireIdempotencyKey,
  [
    body("deliveryAddress")
      .trim()
      .isLength({ min: 5, max: 1000 })
      .withMessage("Delivery address must be 5-1000 characters"),
    body("phoneNumber")
      .trim()
      .isLength({ min: 7, max: 20 })
      .withMessage("Valid phone number is required"),
    body("paymentMethod")
      .isIn(["cod"])
      .withMessage("Cash on delivery is the only available payment method"),
  ],
  handleValidationErrors,
  account.checkout,
);
router.post("/orders/:id/cancel", requireAuthApi, account.cancelOrder);
router.get("/my-orders", requireAuth, account.myOrders);

export default router;
