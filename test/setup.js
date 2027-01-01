import "dotenv/config.js";

process.env.NODE_ENV = "test";
const testDatabase = process.env.FARMFRESH_TEST_DB || "farmfresh_test";

if (!/^farmfresh_test(?:_[a-z0-9]+)*$/.test(testDatabase)) {
  throw new Error("Tests require a dedicated farmfresh_test database name");
}
process.env.DB_NAME = testDatabase;
const { default: pool } = await import("../config/database.js");
const { initializeDatabase } = await import("../config/schema.js");

export async function resetTestDatabase() {
  const database = await pool.query("SELECT current_database() AS name");
  if (database.rows[0].name !== testDatabase) {
    throw new Error(
      "Refusing to reset a database other than the selected test database",
    );
  }
  await initializeDatabase();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "DELETE FROM reviews WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)",
      ["phase7-%"],
    );
    await client.query(
      "DELETE FROM cart WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)",
      ["phase7-%"],
    );
    await client.query(
      "DELETE FROM admin_audit_logs WHERE admin_id IN (SELECT id FROM users WHERE email LIKE $1)",
      ["phase7-%"],
    );
    await client.query("DELETE FROM quality_assurance_images");
    await client.query("DELETE FROM order_fulfillment_adjustments");
    await client.query("DELETE FROM quality_assurance_items");
    await client.query("DELETE FROM quality_assurances");
    await client.query("DELETE FROM cold_hub_handoffs");
    await client.query("DELETE FROM cold_hub_disputes");
    await client.query("DELETE FROM order_status_events");
    await client.query("DELETE FROM cold_hub_notifications");
    await client.query("DELETE FROM shipment_items");
    await client.query("DELETE FROM cold_hub_shipments");
    await client.query("DELETE FROM cold_hub_users");
    await client.query("DELETE FROM cold_hubs");
    await client.query(
      "DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1))",
      ["phase7-%"],
    );
    await client.query(
      "DELETE FROM orders WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)",
      ["phase7-%"],
    );
    await client.query(
      `DELETE FROM order_items WHERE product_id IN
       (SELECT id FROM products WHERE name LIKE $1)`,
      ["Phase7 %"],
    );
    await client.query(
      `DELETE FROM auction_notifications WHERE auction_id IN
       (SELECT id FROM auctions WHERE title LIKE $1)`,
      ["Phase7 %"],
    );
    await client.query(
      `DELETE FROM auction_events WHERE auction_id IN
       (SELECT id FROM auctions WHERE title LIKE $1)`,
      ["Phase7 %"],
    );
    await client.query(
      `DELETE FROM auction_messages WHERE auction_id IN
       (SELECT id FROM auctions WHERE title LIKE $1)`,
      ["Phase7 %"],
    );
    await client.query(
      `DELETE FROM auction_winners WHERE auction_id IN
       (SELECT id FROM auctions WHERE title LIKE $1)`,
      ["Phase7 %"],
    );
    await client.query(
      "TRUNCATE TABLE bids,auction_bid_flags RESTART IDENTITY",
    );
    await client.query("DELETE FROM auctions WHERE title LIKE $1", [
      "Phase7 %",
    ]);
    await client.query("DELETE FROM products WHERE name LIKE $1", ["Phase7 %"]);
    await client.query("DELETE FROM farmers WHERE farm_name LIKE $1", [
      "Phase7 %",
    ]);
    await client.query("DELETE FROM users WHERE email LIKE $1", ["phase7-%"]);
    await client.query(
      `UPDATE admin_registration_state SET claimed_at=NULL,admin_user_id=NULL
       WHERE singleton=true AND NOT EXISTS (
         SELECT 1 FROM users WHERE role IN ('admin','hub_admin')
       )`,
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function closeTestDatabase() {
  await pool.end();
}
