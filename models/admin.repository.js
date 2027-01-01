import pool from "../config/database.js";

export async function findAdminRegistrationStatus() {
  const result = await pool.query(
    `SELECT state.claimed_at IS NOT NULL OR EXISTS(
       SELECT 1 FROM users WHERE role IN ('admin','hub_admin')
     ) AS unavailable
     FROM admin_registration_state state WHERE state.singleton=true`,
  );
  return result.rows[0]?.unavailable ?? true;
}

export function findHubAdminByEmail(email) {
  return pool.query(
    `SELECT id,name,email,password,role,is_suspended
     FROM users WHERE email=$1 AND role='hub_admin'`,
    [email],
  );
}

export async function registerHubAdmin(values) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const state = await client.query(
      "SELECT claimed_at FROM admin_registration_state WHERE singleton=true FOR UPDATE",
    );
    if (!state.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Admin registration is unavailable", status: 503 };
    }
    const existing = await client.query(
      "SELECT id FROM users WHERE role IN ('admin','hub_admin') ORDER BY id LIMIT 1",
    );
    if (state.rows[0].claimed_at || existing.rowCount) {
      if (existing.rowCount) {
        await client.query(
          `UPDATE admin_registration_state SET claimed_at=COALESCE(claimed_at,NOW()),
             admin_user_id=COALESCE(admin_user_id,$1) WHERE singleton=true`,
          [existing.rows[0].id],
        );
      }
      await client.query("COMMIT");
      return { error: "Admin registration is not available", status: 409 };
    }
    const admin = await client.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
       VALUES($1,$2,$3,$4,'hub_admin',true) RETURNING id`,
      [values.name, values.email, values.password, values.phone || null],
    );
    await client.query(
      `UPDATE admin_registration_state SET claimed_at=NOW(),admin_user_id=$1
       WHERE singleton=true`,
      [admin.rows[0].id],
    );
    await client.query("COMMIT");
    return { success: true };
  } catch (error) {
    await client.query("ROLLBACK");
    if (error.code === "23505") {
      return { error: "Admin registration is not available", status: 409 };
    }
    throw error;
  } finally {
    client.release();
  }
}
