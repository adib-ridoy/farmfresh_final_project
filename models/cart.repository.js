import pool from "../config/database.js";

export function findCart(userId) {
  return pool.query(
    `SELECT c.id, c.quantity, p.id as product_id, p.name, p.price, p.unit,
            p.image_url, p.stock_quantity, f.farm_name, f.id as farmer_id
     FROM cart c
     JOIN products p ON c.product_id = p.id
     JOIN farmers f ON p.farmer_id = f.id
     WHERE c.user_id = $1
     ORDER BY c.added_at DESC`,
    [userId],
  );
}

export function findProductStock(productId) {
  return pool.query("SELECT id, stock_quantity FROM products WHERE id = $1", [
    productId,
  ]);
}

export function findCartItem(userId, productId) {
  return pool.query(
    "SELECT id, quantity FROM cart WHERE user_id = $1 AND product_id = $2",
    [userId, productId],
  );
}

export function updateCartQuantity(cartId, quantity) {
  return pool.query("UPDATE cart SET quantity = $1 WHERE id = $2", [
    quantity,
    cartId,
  ]);
}

export function insertCartItem(userId, productId, quantity) {
  return pool.query(
    "INSERT INTO cart (user_id, product_id, quantity) VALUES ($1, $2, $3)",
    [userId, productId, quantity],
  );
}

export function findCartItemForUser(cartId, userId) {
  return pool.query(
    "SELECT product_id FROM cart WHERE id = $1 AND user_id = $2",
    [cartId, userId],
  );
}

export function removeCartItem(cartId, userId) {
  return pool.query("DELETE FROM cart WHERE id = $1 AND user_id = $2", [
    cartId,
    userId,
  ]);
}

export async function checkout(
  userId,
  deliveryAddress,
  phoneNumber,
  paymentMethod,
  deliveryFee,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cartRes = await client.query(
      `SELECT c.id, c.quantity, p.id AS product_id, p.farmer_id,
              p.price, p.stock_quantity
       FROM cart c JOIN products p ON c.product_id = p.id
       WHERE c.user_id = $1 FOR UPDATE OF p`,
      [userId],
    );
    if (cartRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return {
        status: 400,
        body: { success: false, message: "Cart is empty" },
      };
    }

    for (const item of cartRes.rows) {
      const quantity = Number(item.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        await client.query("ROLLBACK");
        return {
          status: 400,
          body: { success: false, message: "Invalid cart quantity" },
        };
      }
      if (quantity > item.stock_quantity) {
        await client.query("ROLLBACK");
        return {
          status: 400,
          body: {
            success: false,
            message: `Insufficient stock for product ID ${item.product_id}`,
          },
        };
      }
    }

    const subtotal = cartRes.rows.reduce(
      (sum, item) => sum + Number(item.price) * Number(item.quantity),
      0,
    );
    const uniqueFarmerIds = [
      ...new Set(cartRes.rows.map((item) => item.farmer_id)),
    ];
    const primaryFarmerId =
      uniqueFarmerIds.length === 1 ? uniqueFarmerIds[0] : null;

    const orderRes = await client.query(
      `INSERT INTO orders
       (user_id, total_price, delivery_address, status, farmer_id, payment_method, is_paid,
        payment_status, tracking_number, quality_status, current_location, order_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Pending', 'Processing', NOW()) RETURNING id`,
      [
        userId,
        subtotal + deliveryFee,
        deliveryAddress.trim(),
        "Pending",
        primaryFarmerId,
        paymentMethod,
        false,
        paymentMethod === "cod" ? "COD Collect" : "Pending",
        `FF-${Date.now().toString(36).toUpperCase()}-${userId}`,
      ],
    );
    const orderId = orderRes.rows[0].id;

    for (const item of cartRes.rows) {
      const quantity = Number(item.quantity);
      await client.query(
        `INSERT INTO order_items (order_id, product_id, quantity, price, subtotal)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          orderId,
          item.product_id,
          quantity,
          item.price,
          Number(item.price) * quantity,
        ],
      );
      const stockUpdate = await client.query(
        `UPDATE products SET stock_quantity = stock_quantity - $1, updated_at = NOW()
         WHERE id = $2 AND stock_quantity >= $1`,
        [quantity, item.product_id],
      );
      if (stockUpdate.rowCount !== 1) {
        throw new Error(
          `Stock changed while checkout was in progress for product ${item.product_id}`,
        );
      }
    }

    await client.query(
      "UPDATE users SET phone = $1, updated_at = NOW() WHERE id = $2",
      [phoneNumber.trim(), userId],
    );
    await client.query("DELETE FROM cart WHERE user_id = $1", [userId]);
    await client.query(
      `INSERT INTO order_status_events
       (order_id,old_status,new_status,actor_role,actor_id,location,note)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        orderRes.rows[0].id,
        null,
        "Pending",
        "buyer",
        userId,
        "Marketplace",
        "Order placed",
      ],
    );
    await client.query("COMMIT");
    return {
      status: 200,
      body: { success: true, message: "Order placed successfully", orderId },
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
