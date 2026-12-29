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
    `SELECT id, auction_id, order_date, delivery_date, total_price, delivery_address, status
     FROM orders WHERE user_id = $1 ORDER BY order_date DESC`,
    [userId],
  );
}

export function findMyOrderItems(orderIds) {
  return pool.query(
    `SELECT oi.order_id, oi.product_id, oi.quantity, oi.price, oi.subtotal,
            p.name as product_name, p.unit
     FROM order_items oi
     LEFT JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = ANY($1::int[])`,
    [orderIds],
  );
}
