import { validationResult } from "express-validator";

export function handleValidationErrors(req, res, next) {
  const result = validationResult(req);
  if (result.isEmpty()) return next();

  const firstError = result.array()[0]?.msg || "Invalid input";
  if (req.accepts(["html", "json"]) === "json") {
    return res.status(400).json({
      success: false,
      message: firstError,
      errors: result.array(),
    });
  }
  return res.status(400).send(firstError);
}
