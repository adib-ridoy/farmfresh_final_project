import { Router } from "express";
import { body } from "express-validator";
import { requireAuth, requireSeller } from "../middleware/auth.js";
import { handleValidationErrors } from "../middleware/validation.js";
import { productUpload } from "../middleware/upload.js";
import { requireAuctionCsrf } from "../middleware/security.js";
import * as seller from "../controllers/seller.controller.js";

const router = Router();

router.get("/create-shop", seller.createShopPage);
router.post(
  "/create-shop",
  requireSeller,
  requireAuctionCsrf,
  [
    body("farmName")
      .trim()
      .isLength({ min: 2, max: 255 })
      .withMessage("Farm name must be 2-255 characters"),
    body("address")
      .trim()
      .isLength({ min: 5, max: 1000 })
      .withMessage("Address must be 5-1000 characters"),
    body("district")
      .trim()
      .isLength({ min: 2, max: 100 })
      .withMessage("District must be 2-100 characters"),
    body("farmSize")
      .optional({ values: "falsy" })
      .isFloat({ min: 0, max: 1000000 })
      .withMessage("Farm size must be non-negative"),
  ],
  handleValidationErrors,
  seller.createShop,
);

router.get("/profile", seller.profile);
router.get("/profile/edit", requireAuth, seller.editProfilePage);
router.post(
  "/profile/edit",
  requireAuth,
  requireAuctionCsrf,
  [
    body("name")
      .trim()
      .isLength({ min: 2, max: 100 })
      .withMessage("Name must be 2-100 characters"),
    body("phone")
      .optional({ values: "falsy" })
      .isLength({ max: 20 })
      .withMessage("Phone is too long"),
    body("farm_name")
      .optional({ values: "falsy" })
      .isLength({ max: 255 })
      .withMessage("Farm name is too long"),
    body("district")
      .optional({ values: "falsy" })
      .isLength({ max: 100 })
      .withMessage("District is too long"),
    body("address")
      .optional({ values: "falsy" })
      .isLength({ max: 1000 })
      .withMessage("Address is too long"),
    body("farm_size")
      .optional({ values: "falsy" })
      .isFloat({ min: 0, max: 1000000 })
      .withMessage("Farm size must be non-negative"),
  ],
  handleValidationErrors,
  seller.updateProfile,
);

router.get("/add-product", requireSeller, seller.addProductPage);
router.post(
  "/add-product",
  requireSeller,
  productUpload.single("image_file"),
  [
    body("name")
      .trim()
      .isLength({ min: 2, max: 255 })
      .withMessage("Product name must be 2-255 characters"),
    body("description")
      .optional({ values: "falsy" })
      .isLength({ max: 3000 })
      .withMessage("Description is too long"),
    body("category")
      .optional({ values: "falsy" })
      .isLength({ max: 100 })
      .withMessage("Category is too long"),
    body("unit")
      .optional({ values: "falsy" })
      .isLength({ max: 50 })
      .withMessage("Unit is too long"),
    body("price")
      .isFloat({ min: 0.01, max: 10000000 })
      .withMessage("Price must be positive"),
    body("stock_quantity")
      .isInt({ min: 0, max: 100000000 })
      .withMessage("Stock must be non-negative"),
    body("image_url")
      .optional({ values: "falsy" })
      .isURL({ protocols: ["http", "https"], require_protocol: true })
      .withMessage("Image URL must be a valid HTTP(S) URL"),
  ],
  handleValidationErrors,
  seller.addProduct,
);
router.get("/seller/products/:id/edit", requireSeller, seller.editProductPage);
router.post(
  "/seller/products/:id/edit",
  requireSeller,
  productUpload.single("image_file"),
  [
    body("name").trim().isLength({ min: 2, max: 255 }),
    body("description").optional({ values: "falsy" }).isLength({ max: 3000 }),
    body("category").optional({ values: "falsy" }).isLength({ max: 100 }),
    body("unit").optional({ values: "falsy" }).isLength({ max: 50 }),
    body("price").isFloat({ min: 0.01, max: 10000000 }),
    body("stock_quantity").isInt({ min: 0, max: 100000000 }),
  ],
  handleValidationErrors,
  seller.updateProduct,
);
router.post(
  "/seller/products/:id/deactivate",
  requireSeller,
  seller.deactivateProduct,
);
router.post(
  "/seller/products/:id/reactivate",
  requireSeller,
  seller.reactivateProduct,
);

router.get("/my-farm", requireSeller, seller.myFarm);
router.get("/edit-farm", requireSeller, seller.editFarmPage);
router.post(
  "/edit-farm",
  requireSeller,
  requireAuctionCsrf,
  [
    body("farmName")
      .trim()
      .isLength({ min: 2, max: 255 })
      .withMessage("Farm name must be 2-255 characters"),
    body("address")
      .optional({ values: "falsy" })
      .isLength({ max: 1000 })
      .withMessage("Address is too long"),
    body("district")
      .optional({ values: "falsy" })
      .isLength({ max: 100 })
      .withMessage("District is too long"),
    body("farmSize")
      .optional({ values: "falsy" })
      .isFloat({ min: 0, max: 1000000 })
      .withMessage("Farm size must be non-negative"),
  ],
  handleValidationErrors,
  seller.editFarm,
);

router.get("/seller/orders", requireSeller, seller.sellerOrders);

export default router;
