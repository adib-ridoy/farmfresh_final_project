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

export function requireAdmin(req, res, next) {
  if (!req.session.user) return res.redirect("/login");
  if (req.session.user.role !== "admin") {
    return res.status(403).send("Forbidden: admin access only");
  }
  next();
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
