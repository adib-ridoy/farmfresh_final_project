import pool from "../config/database.js";

export function findUserByEmail(email) {
  return pool.query(
    "SELECT id, name, email, password, role FROM users WHERE email = $1",
    [email],
  );
}

export function findFarmerByUserId(userId) {
  return pool.query("SELECT id FROM farmers WHERE user_id = $1", [userId]);
}

export function insertUser(values) {
  return pool.query(
    `INSERT INTO users (name, email, password, phone, role, is_verified)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      values.name,
      values.email,
      values.password,
      values.phone,
      values.role,
      false,
    ],
  );
}

export function findMyOrders(userId) {
  return pool.query(
    `SELECT o.id,o.auction_id,o.order_date,o.delivery_date,o.total_price,
            o.delivery_address,o.status,o.payment_method,o.payment_status,o.is_paid,
            o.tracking_number,o.shipment_id,o.current_location,o.estimated_delivery_at,
            o.quality_status,a.title AS auction_title,a.winner_price,
            s.status AS shipment_status,s.shipment_number
     FROM orders o
     LEFT JOIN auctions a ON a.id=o.auction_id
     LEFT JOIN cold_hub_shipments s ON s.id=o.shipment_id
     WHERE o.user_id=$1 ORDER BY o.order_date DESC`,
    [userId],
  );
}

export function findMyOrderItems(orderIds) {
  return pool.query(
    `SELECT oi.order_id,oi.product_id,oi.quantity,oi.price,oi.subtotal,
          COALESCE(oi.item_name,p.name) AS product_name,
          COALESCE(oi.unit,p.unit) AS unit
     FROM order_items oi
     LEFT JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = ANY($1::int[])`,
    [orderIds],
  );
}
