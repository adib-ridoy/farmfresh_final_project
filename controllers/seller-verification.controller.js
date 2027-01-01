import * as verification from "../models/seller-verification.repository.js";

export async function requireHubReviewer(req, res, next) {
  try {
    const result = await verification.findAuthorizedReviewer(
      req.session.user.id,
    );
    if (!result.rowCount)
      return res
        .status(403)
        .send("An active, approved Cold Hub reviewer account is required");
    req.reviewHub = result.rows[0];
    next();
  } catch (error) {
    next(error);
  }
}

export async function submitApplication(req, res, next) {
  try {
    const result = await verification.submitApplication(
      req.session.user.id,
      Number(req.body.hubId),
      (req.body.note || "").trim(),
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/my-farm");
  } catch (error) {
    next(error);
  }
}

export async function hubApplications(req, res, next) {
  try {
    const result = await verification.findHubApplications(req.reviewHub.id);
    res.render("cold-hub-seller-verification.ejs", {
      hub: req.reviewHub,
      applications: result.rows,
    });
  } catch (error) {
    next(error);
  }
}

export async function reviewApplication(req, res, next) {
  try {
    const result = await verification.reviewApplication(
      req.reviewHub.id,
      req.session.user.id,
      Number(req.params.id),
      req.body.decision,
      (req.body.reason || "").trim(),
      Number(req.body.revision),
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/cold-hub/seller-verifications");
  } catch (error) {
    next(error);
  }
}

export async function adminHubs(req, res, next) {
  try {
    const result = await verification.findHubsForAdmin();
    res.render("admin-cold-hubs.ejs", { hubs: result.rows });
  } catch (error) {
    next(error);
  }
}

export async function reviewHub(req, res, next) {
  try {
    const result = await verification.reviewHub(
      Number(req.params.id),
      req.session.user.id,
      req.body.decision === "approve",
      (req.body.reason || "").trim(),
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/admin/cold-hubs");
  } catch (error) {
    next(error);
  }
}
