import { Router } from "express";
import { body } from "express-validator";
import { requireAdmin, requireAuthApi } from "../middleware/auth.js";
import { handleValidationErrors } from "../middleware/validation.js";
import * as catalog from "../controllers/catalog.controller.js";

const router = Router();

router.get("/", catalog.home);
router.get("/register", catalog.registerPage);
router.get("/login", catalog.loginPage);
router.get("/farmers", catalog.listFarmers);
router.get("/farmer/:id", catalog.farmerProducts);
router.get("/farmer/:id/contact", catalog.farmerContact);
router.get("/search", catalog.search);
router.get("/products", catalog.listProducts);
router.get(
  "/admin/products/pending",
  requireAdmin,
  catalog.adminPendingProducts,
);
router.post(
  "/admin/products/:id/review",
  requireAdmin,
  [
    body("decision").isIn(["approve", "reject"]),
    body("reason").optional().trim().isLength({ max: 1000 }),
  ],
  handleValidationErrors,
  catalog.adminReviewProduct,
);
router.get("/product/:id", catalog.productDetail);
router.post(
  "/product/:id/rate",
  requireAuthApi,
  [
    body("rating")
      .isInt({ min: 1, max: 5 })
      .withMessage("Rating must be between 1 and 5"),
  ],
  handleValidationErrors,
  catalog.rateProduct,
);
router.post(
  "/product/:id/comment",
  requireAuthApi,
  [
    body("comment")
      .trim()
      .isLength({ min: 1, max: 1000 })
      .withMessage("Comment must be 1-1000 characters"),
  ],
  handleValidationErrors,
  catalog.commentProduct,
);
router.delete("/product/:id/comment", requireAuthApi, catalog.deleteComment);

export default router;
