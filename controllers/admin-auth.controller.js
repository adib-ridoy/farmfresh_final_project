import { timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";
import * as admin from "../models/admin.repository.js";

function setupKeyMatches(supplied) {
  const expected = process.env.ADMIN_SETUP_KEY;
  if (!expected || typeof supplied !== "string") return false;
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  return (
    expectedBuffer.length === suppliedBuffer.length &&
    timingSafeEqual(expectedBuffer, suppliedBuffer)
  );
}

function renderRegistration(res, options = {}) {
  res.status(options.status || 200).render("admin-register.ejs", {
    registrationUnavailable: options.unavailable || false,
    setupConfigured: Boolean(process.env.ADMIN_SETUP_KEY),
    error: options.error || null,
  });
}

export async function registrationPage(req, res, next) {
  try {
    req.session.adminAuthForm = true;
    const unavailable = await admin.findAdminRegistrationStatus();
    renderRegistration(res, {
      unavailable,
      error: unavailable
        ? "Admin registration is not available because an admin account already exists."
        : null,
    });
  } catch (error) {
    next(error);
  }
}

export async function registrationAvailability(_req, res, next) {
  try {
    if (await admin.findAdminRegistrationStatus()) {
      return renderRegistration(res, {
        status: 409,
        unavailable: true,
        error:
          "Admin registration is not available because an admin account already exists.",
      });
    }
    next();
  } catch (error) {
    next(error);
  }
}

export async function register(req, res, next) {
  try {
    if (await admin.findAdminRegistrationStatus()) {
      return renderRegistration(res, {
        status: 409,
        unavailable: true,
        error:
          "Admin registration is not available because an admin account already exists.",
      });
    }
    if (!process.env.ADMIN_SETUP_KEY) {
      return renderRegistration(res, {
        status: 503,
        error:
          "Admin registration is disabled until ADMIN_SETUP_KEY is configured.",
      });
    }
    if (!setupKeyMatches(req.body.setupKey)) {
      return renderRegistration(res, {
        status: 403,
        error: "The admin setup key is invalid.",
      });
    }
    if (req.body.password !== req.body.confirmPassword) {
      return renderRegistration(res, {
        status: 400,
        error: "Passwords do not match.",
      });
    }
    const result = await admin.registerHubAdmin({
      name: req.body.name.trim(),
      email: req.body.email,
      phone: req.body.phone,
      password: await bcrypt.hash(req.body.password, 12),
    });
    if (result.error) {
      return renderRegistration(res, {
        status: result.status,
        unavailable: result.status === 409,
        error: result.error,
      });
    }
    res.redirect("/admin/login");
  } catch (error) {
    if (error.code === "23505") {
      return renderRegistration(res, {
        status: 409,
        unavailable: true,
        error: "Admin registration is not available.",
      });
    }
    next(error);
  }
}

export async function loginPage(req, res) {
  if (req.session.user?.role === "hub_admin") {
    return res.redirect("/admin/cold-hubs");
  }
  req.session.adminAuthForm = true;
  res.render("admin-login.ejs", { error: null });
}

export async function login(req, res, next) {
  try {
    const result = await admin.findHubAdminByEmail(req.body.email);
    const user = result.rows[0];
    if (
      !user ||
      user.is_suspended ||
      !(await bcrypt.compare(req.body.password, user.password))
    ) {
      return res.status(401).render("admin-login.ejs", {
        error: "Invalid admin email or password.",
      });
    }
    req.session.regenerate((error) => {
      if (error) return next(error);
      req.session.user = {
        id: user.id,
        name: user.name,
        email: user.email,
        role: "hub_admin",
      };
      req.session.save((saveError) => {
        if (saveError) return next(saveError);
        res.redirect("/admin/cold-hubs");
      });
    });
  } catch (error) {
    next(error);
  }
}
