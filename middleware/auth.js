import pool from "../config/database.js";

export function requireAuth(req, res, next) {
  if (!req.session.user) return res.redirect("/login");
  next();
}

export function requireAuthApi(req, res, next) {
  if (!req.session.user) {
    return res
      .status(401)
      .json({ success: false, message: "Authentication required" });
  }
  next();
}

export async function requireAdmin(req, res, next) {
  if (!req.session.user) return res.redirect("/admin/login");
  try {
    const account = await pool.query("SELECT role FROM users WHERE id=$1", [
      req.session.user.id,
    ]);
    if (account.rows[0]?.role !== "admin") {
      return res.status(403).send("This admin function is unavailable");
    }
    next();
  } catch (error) {
    next(error);
  }
}

export async function requireHubAdmin(req, res, next) {
  if (!req.session.user) return res.redirect("/admin/login");
  try {
    const account = await pool.query(
      "SELECT role,is_suspended FROM users WHERE id=$1",
      [req.session.user.id],
    );
    if (account.rows[0]?.role !== "hub_admin" || account.rows[0].is_suspended) {
      return res.status(403).send("Cold Hub administration access only");
    }
    req.session.user.role = "hub_admin";
    next();
  } catch (error) {
    next(error);
  }
}

export async function requireVerifiedSeller(req, res, next) {
  if (!req.session.user) return res.redirect("/login");
  if (req.session.user.role !== "seller") {
    return res.status(403).send("Forbidden: seller access only");
  }

  try {
    const sellerRepository = await import("../models/seller.repository.js");
    const farmer = await sellerRepository.findFarm(req.session.user.id);
    if (farmer.rowCount === 0) return res.redirect("/create-shop");
    if (!farmer.rows[0].is_verified)
      return res.status(403).send("Seller verification required");
    next();
  } catch (error) {
    next(error);
  }
}

export function requireSeller(req, res, next) {
  if (!req.session.user) return res.redirect("/login");
  if (req.session.user.role !== "seller") {
    return res.status(403).send("Forbidden: seller access only");
  }
  next();
}
