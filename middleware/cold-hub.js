import { findActiveHubForUser } from "../models/cold-hub.repository.js";

export async function requireColdHub(req, res, next) {
  if (!req.session.user) return res.redirect("/cold-hub/login");
  if (req.session.user.role !== "cold_hub_employee") {
    return res.status(403).send("Forbidden: Cold Hub access only");
  }

  try {
    const hub = await findActiveHubForUser(req.session.user.id);
    if (hub.rowCount === 0) {
      return res.status(403).send("Cold Hub account is inactive");
    }
    req.coldHub = hub.rows[0];
    if (!req.coldHub.is_verified) {
      return res
        .status(403)
        .send("Cold Hub registration is pending admin approval");
    }
    next();
  } catch (error) {
    next(error);
  }
}
