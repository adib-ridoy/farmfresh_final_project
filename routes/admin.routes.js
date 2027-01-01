import { Router } from "express";
import { body } from "express-validator";
import {
  requireAuctionCsrf,
  adminLoginLimiter,
  registrationLimiter,
} from "../middleware/security.js";
import { handleValidationErrors } from "../middleware/validation.js";
import * as adminAuth from "../controllers/admin-auth.controller.js";

const router = Router();

router.get("/admin", (_req, res) => res.redirect("/admin/cold-hubs"));
router.get("/admin/login", adminAuth.loginPage);
router.post(
  "/admin/login",
  adminLoginLimiter,
  requireAuctionCsrf,
  [
    body("email").trim().isEmail().isLength({ max: 255 }).normalizeEmail(),
    body("password").isLength({ min: 1, max: 128 }),
  ],
  handleValidationErrors,
  adminAuth.login,
);
router.get("/admin/register", adminAuth.registrationPage);
router.post(
  "/admin/register",
  registrationLimiter,
  requireAuctionCsrf,
  adminAuth.registrationAvailability,
  [
    body("name").trim().isLength({ min: 2, max: 100 }),
    body("email").trim().isEmail().isLength({ max: 255 }).normalizeEmail(),
    body("phone").optional({ values: "falsy" }).trim().isLength({ max: 20 }),
    body("password")
      .isLength({ min: 8, max: 128 })
      .matches(/[A-Za-z]/)
      .matches(/[0-9]/),
    body("confirmPassword").custom(
      (value, { req }) => value === req.body.password,
    ),
    body("setupKey").isString().isLength({ min: 1, max: 512 }),
  ],
  handleValidationErrors,
  adminAuth.register,
);

export default router;
