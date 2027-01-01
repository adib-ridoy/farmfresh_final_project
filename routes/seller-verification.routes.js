import { Router } from "express";
import { body, param } from "express-validator";
import { requireHubAdmin, requireSeller } from "../middleware/auth.js";
import { requireColdHub } from "../middleware/cold-hub.js";
import { requireAuctionCsrf } from "../middleware/security.js";
import { handleValidationErrors } from "../middleware/validation.js";
import * as verification from "../controllers/seller-verification.controller.js";

const router = Router();
const reasonValidation = body("reason").custom((reason, { req }) => {
  if (reason != null && typeof reason !== "string")
    throw new Error("Invalid reason");
  const trimmed = (reason || "").trim();
  if (["reject", "revoke"].includes(req.body.decision) && !trimmed) {
    throw new Error("A reason is required");
  }
  if (trimmed.length > 1000) throw new Error("Reason is too long");
  return true;
});

router.post(
  "/seller/verification",
  requireSeller,
  requireAuctionCsrf,
  [
    body("hubId").isInt({ min: 1 }),
    body("note").optional().isString().trim().isLength({ max: 1000 }),
  ],
  handleValidationErrors,
  verification.submitApplication,
);
router.get(
  "/cold-hub/seller-verifications",
  requireColdHub,
  verification.requireHubReviewer,
  verification.hubApplications,
);
router.post(
  "/cold-hub/seller-verifications/:id",
  requireColdHub,
  verification.requireHubReviewer,
  requireAuctionCsrf,
  [
    param("id").isInt({ min: 1 }),
    body("decision").isIn(["approve", "reject", "revoke"]),
    body("revision").isInt({ min: 0 }),
    reasonValidation,
  ],
  handleValidationErrors,
  verification.reviewApplication,
);
router.get("/admin/cold-hubs", requireHubAdmin, verification.adminHubs);
router.post(
  "/admin/cold-hubs/:id/review",
  requireHubAdmin,
  requireAuctionCsrf,
  [
    param("id").isInt({ min: 1 }),
    body("decision").isIn(["approve", "revoke"]),
    reasonValidation,
  ],
  handleValidationErrors,
  verification.reviewHub,
);

export default router;
