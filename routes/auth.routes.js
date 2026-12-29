import { Router } from "express";
import passport from "passport";
import pool from "../config/database.js";

const router = Router();
const googleConfigured =
  process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET;

if (googleConfigured) {
  router.get(
    "/auth/google",
    passport.authenticate("google", { scope: ["profile", "email"] }),
  );
  router.get(
    "/auth/google/farmfresh",
    passport.authenticate("google", { failureRedirect: "/login" }),
    async (req, res) => {
      if (req.user) {
        req.session.user = {
          id: req.user.id,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role,
        };
        if (req.user.role === "seller") {
          try {
            const farmerRes = await pool.query(
              "SELECT id FROM farmers WHERE user_id = $1",
              [req.user.id],
            );
            if (farmerRes.rowCount === 0) return res.redirect("/create-shop");
          } catch (err) {
            console.error("Post-Google farmer check failed", err);
          }
        }
      }
      res.redirect("/");
    },
  );
} else {
  router.get("/auth/google", (req, res) => {
    res.status(503).send("Google login not configured");
  });
}

export default router;
