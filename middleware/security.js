import helmet from "helmet";
import session from "express-session";
import { rateLimit } from "express-rate-limit";
import { createHmac, timingSafeEqual } from "node:crypto";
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

function sessionCsrfToken(req) {
  return createHmac("sha256", appConfig.sessionSecret)
    .update(
      `${req.sessionID}:${req.session.user?.id || "anonymous"}:auction-csrf`,
    )
    .digest("hex");
}

export function csrfTokenMiddleware(req, res, next) {
  res.locals.csrfToken = req.session ? sessionCsrfToken(req) : "";
  next();
}

export function requireAuctionCsrf(req, res, next) {
  if (!appConfig.isProduction) return next();
  const expected = Buffer.from(sessionCsrfToken(req), "hex");
  const suppliedText = req.get("x-csrf-token") || req.body?._csrf || "";
  if (!/^[a-f0-9]{64}$/i.test(suppliedText)) {
    return res
      .status(403)
      .json({ success: false, message: "Invalid CSRF token" });
  }
  const supplied = Buffer.from(suppliedText, "hex");
  if (
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  ) {
    return res
      .status(403)
      .json({ success: false, message: "Invalid CSRF token" });
  }
  next();
}

export function requireIdempotencyKey(req, res, next) {
  const key = req.get("Idempotency-Key");
  if (
    (!key && appConfig.isProduction) ||
    (key &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        key,
      ))
  ) {
    return res.status(400).json({
      success: false,
      message: "A valid UUID Idempotency-Key header is required",
    });
  }
  next();
}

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

export const adminLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many admin login attempts. Try again later.",
  },
});

export const auctionBidLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { success: false, message: "Too many bids. Try again later." },
});

export const auctionChatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many chat messages. Try again later.",
  },
});

export const auctionPaymentLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: {
    success: false,
    message: "Too many payment attempts. Try again later.",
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
  if (!appConfig.isProduction) return next();

  const origin = req.get("origin") || req.get("referer");
  if (!origin) {
    return res
      .status(403)
      .json({ success: false, message: "Request origin is required" });
  }

  try {
    const originUrl = new URL(origin);
    const originHost = originUrl.host.toLowerCase();
    const requestHost = (req.get("host") || "").toLowerCase();

    const allowedHosts = new Set(
      [
        "localhost:3000",
        "127.0.0.1:3000",
        requestHost,
        process.env.APP_HOST?.toLowerCase(),
      ].filter(Boolean),
    );

    if (!allowedHosts.has(originHost)) {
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
