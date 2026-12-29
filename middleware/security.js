import helmet from "helmet";
import session from "express-session";
import { rateLimit } from "express-rate-limit";
import { appConfig } from "../config/app.js";

export function securityHeaders(req, res, next) {
  return helmet({
    contentSecurityPolicy: appConfig.isProduction ? undefined : false,
  })(req, res, next);
}

export const sessionMiddleware = session({
  name: "farmfresh.sid",
  secret: appConfig.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: appConfig.isProduction,
    maxAge: 24 * 60 * 60 * 1000,
  },
});

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many login attempts. Try again later.",
  },
});

export const registrationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many registration attempts. Try again later.",
  },
});

export function originProtection(req, res, next) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();

  const origin = req.get("origin");
  if (!origin) return next();

  try {
    const originHost = new URL(origin).host;
    const requestHost = req.get("x-forwarded-host") || req.get("host");
    if (originHost !== requestHost) {
      return res
        .status(403)
        .json({ success: false, message: "Request origin is not allowed" });
    }
  } catch (_error) {
    return res
      .status(403)
      .json({ success: false, message: "Invalid request origin" });
  }
  next();
}
