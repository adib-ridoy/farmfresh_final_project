import express from "express";
import http from "node:http";
import { Server as SocketServer } from "socket.io";
import bcrypt from "bcryptjs";
import passport from "passport";
import { Strategy as GoogleStrategy } from "passport-google-oauth2";
import { initializeDatabase, pool } from "./config/schema.js";
import { appConfig } from "./config/app.js";
import {
  securityHeaders,
  sessionMiddleware,
  originProtection,
} from "./middleware/security.js";
import { notFoundHandler, errorHandler } from "./middleware/error.js";
import catalogRoutes from "./routes/catalog.routes.js";
import accountRoutes from "./routes/account.routes.js";
import sellerRoutes from "./routes/seller.routes.js";
import authRoutes from "./routes/auth.routes.js";
import auctionRoutes from "./routes/auction.routes.js";
import coldHubRoutes from "./routes/cold-hub.routes.js";
import { runAuctionLifecycle } from "./models/auction.repository.js";

const app = express();
const port = appConfig.port;
const httpServer = http.createServer(app);
const io = new SocketServer(httpServer, {
  cors: appConfig.isProduction ? false : { origin: true, credentials: true },
});
app.locals.io = io;

io.on("connection", (socket) => {
  socket.on("auction:join", (auctionId) => {
    const parsedId = parseInt(auctionId, 10);
    if (Number.isInteger(parsedId) && parsedId > 0) {
      socket.join(`auction:${parsedId}`);
      socket.emit("auction:joined", { auctionId: parsedId });
    }
  });
  socket.on("auction:leave", (auctionId) => {
    const parsedId = parseInt(auctionId, 10);
    if (Number.isInteger(parsedId) && parsedId > 0) {
      socket.leave(`auction:${parsedId}`);
    }
  });
});

app.set("view engine", "ejs");
app.set("views", "views");

app.use(securityHeaders);
app.use((req, res, next) => {
  const startedAt = process.hrtime.bigint();
  res.on("finish", () => {
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    if (appConfig.isProduction) {
      console.log(
        JSON.stringify({
          level: "info",
          event: "http_request",
          method: req.method,
          path: req.originalUrl,
          status: res.statusCode,
          durationMs: Math.round(elapsedMs),
        }),
      );
    }
  });
  next();
});
app.use(express.static("public"));
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: true, limit: "100kb" }));
app.use(sessionMiddleware);
app.use(originProtection);
app.use(passport.initialize());
app.use(passport.session());

app.use((req, res, next) => {
  res.locals.user = req.session.user || null;
  next();
});

app.use(async (req, res, next) => {
  try {
    if (req.session.user && req.session.user.role === "seller") {
      const check = await pool.query(
        "SELECT 1 FROM farmers WHERE user_id = $1 LIMIT 1",
        [req.session.user.id],
      );
      res.locals.hasShop = check.rowCount > 0;
    } else {
      res.locals.hasShop = false;
    }

    if (req.session.user) {
      const cartCountRes = await pool.query(
        "SELECT COUNT(*) FROM cart WHERE user_id = $1",
        [req.session.user.id],
      );
      res.locals.cartCount = parseInt(cartCountRes.rows[0].count, 10) || 0;
    } else {
      res.locals.cartCount = 0;
    }
  } catch (err) {
    console.error("Middleware error", err);
    res.locals.hasShop = res.locals.hasShop || false;
    res.locals.cartCount = res.locals.cartCount || 0;
  }
  next();
});

passport.serializeUser((user, done) => done(null, user.id));

passport.deserializeUser(async (id, done) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, name, email, role FROM users WHERE id = $1",
      [id],
    );
    if (!rows.length) return done(null, false);
    done(null, rows[0]);
  } catch (err) {
    done(err);
  }
});

const googleConfigured =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET;

if (googleConfigured) {
  passport.use(
    new GoogleStrategy(
      {
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: process.env.GOOGLE_CALLBACK_URL || "/auth/google/callback",
        passReqToCallback: false,
      },
      async (accessToken, refreshToken, profile, done) => {
        try {
          const email = profile?.emails?.[0]?.value;
          const name =
            profile?.displayName ||
            [profile?.name?.givenName, profile?.name?.familyName]
              .filter(Boolean)
              .join(" ")
              .trim();
          if (!email) return done(new Error("No email returned from Google"));

          const existing = await pool.query(
            "SELECT id, name, email, role FROM users WHERE email = $1",
            [email],
          );
          if (existing.rowCount) return done(null, existing.rows[0]);

          const randomPwd = Math.random().toString(36).slice(-12);
          const hashedPassword = await bcrypt.hash(randomPwd, 10);
          const insert = await pool.query(
            `INSERT INTO users (name, email, password, role, is_verified)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, name, email, role`,
            [name || email, email, hashedPassword, "buyer", true],
          );
          return done(null, insert.rows[0]);
        } catch (err) {
          return done(err);
        }
      },
    ),
  );
} else {
  console.warn(
    "Google OAuth not configured: set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable",
  );
}

app.get("/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.status(200).json({ status: "ok", database: "connected" });
  } catch (error) {
    console.error("Health check failed:", error);
    res.status(503).json({ status: "degraded", database: "unavailable" });
  }
});

app.use(catalogRoutes);
app.use(accountRoutes);
app.use(sellerRoutes);
app.use(authRoutes);
app.use(auctionRoutes);
app.use(coldHubRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export { app };

let server;

let auctionLifecycleTimer;

export async function startServer() {
  await initializeDatabase();
  console.log("Database initialized");
  server = httpServer.listen(port, () => {
    console.log(`Server running on http://localhost:${port}`);
  });

  const runLifecycle = async () => {
    try {
      await runAuctionLifecycle();
    } catch (error) {
      console.error("Auction lifecycle error:", error);
    }
  };
  await runLifecycle();
  auctionLifecycleTimer = setInterval(runLifecycle, 5000);
  auctionLifecycleTimer.unref?.();

  return server;
}

async function shutdown(signal) {
  console.log(JSON.stringify({ level: "info", event: "shutdown", signal }));
  if (auctionLifecycleTimer) clearInterval(auctionLifecycleTimer);
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  await pool.end();
  process.exit(0);
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

if (process.env.NODE_ENV !== "test") {
  startServer().catch((err) => {
    console.error("Startup failed:", err.message || err);
    console.error(
      "Make sure PostgreSQL is running and .env credentials are correct",
    );
    process.exit(1);
  });
}
