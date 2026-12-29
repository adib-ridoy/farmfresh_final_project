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

export function requireSeller(req, res, next) {
  if (!req.session.user) return res.redirect("/login");
  if (req.session.user.role !== "seller") {
    return res.status(403).send("Forbidden: seller access only");
  }
  next();
}
