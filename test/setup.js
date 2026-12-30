import "dotenv/config.js";

process.env.NODE_ENV = "test";
process.env.DB_NAME = "farmfresh_test";

if ((process.env.DB_NAME || "").includes("farmfresh_test") === false) {
  throw new Error('Tests require DB_NAME to include "farmfresh_test"');
}
import pool from "../config/database.js";
import { initializeDatabase } from "../config/schema.js";

export async function resetTestDatabase() {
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
