import pool from "../config/database.js";

export function findUserForProfile(userId) {
  return pool.query(
    "SELECT id, name, email, phone, role, is_verified, created_at FROM users WHERE id = $1",
    [userId],
  );
}

export function findFarmerForProfile(userId) {
  return pool.query(
    "SELECT id, farm_name, district, address, farm_size, is_verified, rating, total_reviews, updated_at FROM farmers WHERE user_id = $1",
    [userId],
  );
}

export function findUserForEdit(userId) {
  return pool.query(
    "SELECT id, name, email, phone, role FROM users WHERE id = $1",
    [userId],
  );
}

export function findFarmerForEdit(userId) {
  return pool.query(
    "SELECT farm_name, district, address, farm_size FROM farmers WHERE user_id = $1",
    [userId],
  );
}

export function findFarm(userId) {
  return pool.query(
    `SELECT id, farm_name, location, district, address, farm_size, products, experience,
            bank_name, account_number, account_holder_name, mobile_banking_provider,
            mobile_banking_number, is_verified, rating, total_reviews, updated_at
     FROM farmers WHERE user_id = $1`,
    [userId],
  );
}

export function findFarmProducts(farmerId) {
  return pool.query(
    `SELECT id, name, category, price, stock_quantity, unit, image_url, is_verified, created_at
     FROM products WHERE farmer_id = $1 ORDER BY created_at DESC`,
    [farmerId],
  );
}

export function findFarmForEdit(userId) {
  return pool.query(
    `SELECT farm_name, location, district, address, farm_size, products, experience,
            bank_name, account_number, account_holder_name, mobile_banking_provider,
            mobile_banking_number
     FROM farmers WHERE user_id = $1`,
    [userId],
  );
}

export function findSellerOrders(farmerId) {
  return pool.query(
    `SELECT DISTINCT o.id,o.auction_id,o.order_date,o.delivery_date,o.total_price,
            o.delivery_address,o.status,o.payment_method,o.is_paid,
            o.tracking_number,o.shipment_id,o.current_location,
            u.name AS buyer_name,u.phone AS buyer_phone,
            a.title AS auction_title,s.status AS shipment_status,
            s.shipment_number,
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id',fa.id,'remedy',fa.remedy,'quantity',fa.quantity,
                'refund_amount',fa.refund_amount,'status',fa.status,'details',fa.details
              ) ORDER BY fa.created_at)
              FROM order_fulfillment_adjustments fa
              WHERE fa.order_id=o.id AND fa.status='pending'
            ),'[]'::jsonb) AS fulfillment_adjustments
     FROM orders o
     JOIN order_items oi ON o.id = oi.order_id
    LEFT JOIN products p ON oi.product_id = p.id
     JOIN users u ON o.user_id = u.id
     LEFT JOIN auctions a ON a.id=o.auction_id
     LEFT JOIN cold_hub_shipments s ON s.id=o.shipment_id
    WHERE p.farmer_id = $1 OR o.farmer_id = $1
     ORDER BY o.order_date DESC`,
    [farmerId],
  );
}

export function findSellerOrderItems(orderIds, farmerId) {
  return pool.query(
    `SELECT oi.order_id,oi.product_id,oi.quantity,oi.price,oi.subtotal,
          COALESCE(oi.item_name,p.name) AS product_name,
          COALESCE(oi.unit,p.unit) AS unit
     FROM order_items oi
         JOIN orders o ON o.id=oi.order_id
     LEFT JOIN products p ON p.id = oi.product_id
         LEFT JOIN farmers f ON p.farmer_id = f.id
         WHERE oi.order_id = ANY($1::int[])
           AND (f.id = $2 OR o.farmer_id = $2)`,
    [orderIds, farmerId],
  );
}

export function findFarmerId(userId) {
  return pool.query("SELECT id FROM farmers WHERE user_id = $1", [userId]);
}

export function insertProduct(farmerId, values) {
  return pool.query(
    `INSERT INTO products
       (farmer_id, name, description, category, price, market_price, stock_quantity, unit, image_url, is_organic, is_verified)
     VALUES ($1, $2, $3, $4, $5, NULL, $6, $7, $8, FALSE, FALSE)`,
    [
      farmerId,
      values.name,
      values.description || null,
      values.category || null,
      parseFloat(values.price),
      parseInt(values.stock_quantity, 10),
      values.unit,
      values.imagePath,
    ],
  );
}

export async function updateProfile(userId, role, name, phone, farmValues) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "UPDATE users SET name = $1, phone = $2, updated_at = NOW() WHERE id = $3",
      [name, phone || null, userId],
    );
    if (role === "seller") {
      await client.query(
        `UPDATE farmers SET farm_name = $1, district = $2, address = $3,
         farm_size = $4, updated_at = NOW() WHERE user_id = $5`,
        [
          farmValues.farmName || null,
          farmValues.district || null,
          farmValues.address || null,
          farmValues.farmSize ? parseFloat(farmValues.farmSize) : null,
          userId,
        ],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function createShop(userId, values) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const exists = await client.query(
      "SELECT 1 FROM farmers WHERE user_id = $1 LIMIT 1",
      [userId],
    );
    if (exists.rowCount > 0) {
      await client.query("ROLLBACK");
      return false;
    }
    await client.query(
      `INSERT INTO farmers
       (user_id, farm_name, location, district, address, farm_size, products, experience,
        bank_name, account_number, account_holder_name, mobile_banking_provider,
        mobile_banking_number, is_verified)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        userId,
        values.farmName,
        values.district,
        values.district,
        values.address,
        values.farmSize ? parseFloat(values.farmSize) : null,
        values.products,
        values.experience,
        values.bankName,
        values.accountNumber,
        values.accountName,
        values.mobileBanking,
        values.mobileNumber,
        false,
      ],
    );
    await client.query("COMMIT");
    return true;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export function updateFarm(userId, values) {
  return pool.query(
    `UPDATE farmers SET farm_name = $1, location = $2, district = $3, address = $4,
     farm_size = $5, products = $6, experience = $7, bank_name = $8,
     account_number = $9, account_holder_name = $10, mobile_banking_provider = $11,
     mobile_banking_number = $12, updated_at = NOW() WHERE user_id = $13`,
    [
      values.farmName,
      values.location,
      values.district,
      values.address,
      values.farmSize ? parseFloat(values.farmSize) : null,
      values.products,
      values.experience,
      values.bankName,
      values.accountNumber,
      values.accountName,
      values.mobileBanking,
      values.mobileNumber,
      userId,
    ],
  );
}
