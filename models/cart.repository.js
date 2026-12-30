import pool from "../config/database.js";
import { randomUUID } from "node:crypto";

export function findCart(userId) {
  return pool.query(
    `SELECT c.id,c.quantity,p.id AS product_id,p.name,p.price,p.unit,
          p.image_url,p.stock_quantity,p.is_verified,p.is_active,
          f.farm_name,f.id AS farmer_id
     FROM cart c
     JOIN products p ON c.product_id = p.id
     JOIN farmers f ON p.farmer_id = f.id
     WHERE c.user_id = $1
     ORDER BY c.added_at DESC`,
    [userId],
  );
}

export function findProductStock(productId) {
  return pool.query(
    `SELECT id,stock_quantity,is_verified,is_active FROM products WHERE id=$1`,
    [productId],
  );
}

export async function addCartItem(userId, productId, quantity) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const product = await client.query(
      `SELECT id,stock_quantity FROM products
       WHERE id=$1 AND is_verified=TRUE AND is_active=TRUE FOR UPDATE`,
      [productId],
    );
    if (!product.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Product is not available", status: 404 };
    }
    const existing = await client.query(
      `SELECT id,quantity FROM cart WHERE user_id=$1 AND product_id=$2 FOR UPDATE`,
      [userId, productId],
    );
    const newQuantity = (existing.rows[0]?.quantity || 0) + quantity;
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      newQuantity > product.rows[0].stock_quantity
    ) {
      await client.query("ROLLBACK");
      return { error: "Quantity exceeds available stock", status: 400 };
    }
    if (existing.rowCount) {
      await client.query("UPDATE cart SET quantity=$1 WHERE id=$2", [
        newQuantity,
        existing.rows[0].id,
      ]);
    } else {
      await client.query(
        `INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,$3)
         ON CONFLICT(user_id,product_id) DO UPDATE SET quantity=cart.quantity+EXCLUDED.quantity`,
        [userId, productId, quantity],
      );
    }
    await client.query("COMMIT");
    return {
      success: true,
      quantity: newQuantity,
      isNewItem: existing.rowCount === 0,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function updateCartItemForUser(userId, cartId, quantity) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const item = await client.query(
      `SELECT c.id,c.product_id,p.stock_quantity,p.is_verified,p.is_active
       FROM cart c JOIN products p ON p.id=c.product_id
       WHERE c.id=$1 AND c.user_id=$2 FOR UPDATE OF c,p`,
      [cartId, userId],
    );
    if (!item.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Cart item not found", status: 404 };
    }
    if (!item.rows[0].is_verified || !item.rows[0].is_active) {
      await client.query("ROLLBACK");
      return { error: "Product is not available", status: 400 };
    }
    if (
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > item.rows[0].stock_quantity
    ) {
      await client.query("ROLLBACK");
      return { error: "Quantity exceeds available stock", status: 400 };
    }
    await client.query("UPDATE cart SET quantity=$1 WHERE id=$2", [
      quantity,
      cartId,
    ]);
    await client.query("COMMIT");
    return { success: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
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
  idempotencyKey,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (paymentMethod !== "cod") {
      await client.query("ROLLBACK");
      return {
        status: 400,
        body: {
          success: false,
          message:
            "Only cash on delivery is available until online payments are integrated",
        },
      };
    }
    const existingRequest = await client.query(
      `SELECT response FROM checkout_requests
       WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE`,
      [userId, idempotencyKey],
    );
    if (existingRequest.rowCount > 0 && existingRequest.rows[0].response) {
      await client.query("COMMIT");
      return {
        status: 200,
        body: { ...existingRequest.rows[0].response, idempotentReplay: true },
      };
    }
    const checkoutGroupId = randomUUID();
    const requestInsert = await client.query(
      `INSERT INTO checkout_requests(user_id,idempotency_key,checkout_group_id)
       VALUES($1,$2,$3) ON CONFLICT(user_id,idempotency_key) DO NOTHING RETURNING id`,
      [userId, idempotencyKey, checkoutGroupId],
    );
    if (!requestInsert.rowCount) {
      const replay = await client.query(
        `SELECT response FROM checkout_requests WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE`,
        [userId, idempotencyKey],
      );
      await client.query("COMMIT");
      if (replay.rows[0]?.response) {
        return {
          status: 200,
          body: { ...replay.rows[0].response, idempotentReplay: true },
        };
      }
      return {
        status: 409,
        body: {
          success: false,
          message: "Checkout request is already being processed",
        },
      };
    }
    const cartRes = await client.query(
      `SELECT c.id,c.quantity,p.id AS product_id,p.farmer_id,p.name,p.unit,
              p.price,p.stock_quantity,p.is_verified,p.is_active
       FROM cart c JOIN products p ON c.product_id = p.id
       WHERE c.user_id=$1 ORDER BY p.id FOR UPDATE OF c,p`,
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
      if (!item.is_verified || !item.is_active) {
        await client.query("ROLLBACK");
        return {
          status: 400,
          body: {
            success: false,
            message: `Product ${item.product_id} is not approved for sale`,
          },
        };
      }
    }
    const groups = new Map();
    for (const item of cartRes.rows) {
      if (!groups.has(item.farmer_id)) groups.set(item.farmer_id, []);
      groups.get(item.farmer_id).push(item);
    }
    const orderIds = [];
    const orderSummaries = [];
    for (const [farmerId, items] of groups.entries()) {
      const subtotal = items.reduce(
        (sum, item) => sum + Number(item.price) * Number(item.quantity),
        0,
      );
      const orderRes = await client.query(
        `INSERT INTO orders
         (user_id,farmer_id,total_price,delivery_address,status,payment_method,is_paid,
          payment_status,tracking_number,quality_status,current_location,order_date,
          checkout_group_id,idempotency_key)
         VALUES($1,$2,$3,$4,'Pending','cod',FALSE,'COD Collect',$5,'Pending',
                'Processing',NOW(),$6,$7) RETURNING id`,
        [
          userId,
          farmerId,
          subtotal + deliveryFee,
          deliveryAddress.trim(),
          `FF-${Date.now().toString(36).toUpperCase()}-${userId}-${farmerId}`,
          checkoutGroupId,
          randomUUID(),
        ],
      );
      const orderId = orderRes.rows[0].id;
      orderIds.push(orderId);
      orderSummaries.push({
        orderId,
        farmerId,
        subtotal,
        deliveryFee,
        total: subtotal + deliveryFee,
      });
      for (const item of items) {
        const quantity = Number(item.quantity);
        await client.query(
          `INSERT INTO order_items(order_id,product_id,quantity,price,subtotal,item_name,unit)
           VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            orderId,
            item.product_id,
            quantity,
            item.price,
            Number(item.price) * quantity,
            item.name,
            item.unit,
          ],
        );
        const stockUpdate = await client.query(
          `UPDATE products SET stock_quantity=stock_quantity-$1,updated_at=NOW()
           WHERE id=$2 AND stock_quantity >= $1 AND is_active=TRUE AND is_verified=TRUE`,
          [quantity, item.product_id],
        );
        if (stockUpdate.rowCount !== 1) {
          throw new Error(
            `Stock changed while checkout was in progress for product ${item.product_id}`,
          );
        }
      }
      await client.query(
        `INSERT INTO order_status_events(order_id,old_status,new_status,actor_role,actor_id,location,note)
         VALUES($1,NULL,'Pending','buyer',$2,'Marketplace','Seller-specific order placed')`,
        [orderId, userId],
      );
    }

    await client.query(
      "UPDATE users SET phone = $1, updated_at = NOW() WHERE id = $2",
      [phoneNumber.trim(), userId],
    );
    await client.query("DELETE FROM cart WHERE user_id = $1", [userId]);
    const response = {
      success: true,
      message: "Order placed successfully",
      checkoutGroupId,
      orderIds,
      orderId: orderIds[0],
      orders: orderSummaries,
      sellerOrderCount: orderIds.length,
      deliveryFeePerSeller: deliveryFee,
    };
    await client.query(
      `UPDATE checkout_requests SET order_ids=$1,response=$2::jsonb WHERE user_id=$3 AND idempotency_key=$4`,
      [orderIds, JSON.stringify(response), userId, idempotencyKey],
    );
    await client.query("COMMIT");
    return {
      status: 200,
      body: response,
    };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function cancelUnshippedOrder(userId, orderId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await client.query(
      `SELECT id,status,shipment_id,auction_id,payment_method
       FROM orders WHERE id=$1 AND user_id=$2 FOR UPDATE`,
      [orderId, userId],
    );
    if (!order.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Order not found", status: 404 };
    }
    if (
      order.rows[0].status !== "Pending" ||
      order.rows[0].shipment_id ||
      order.rows[0].auction_id ||
      order.rows[0].payment_method !== "cod"
    ) {
      await client.query("ROLLBACK");
      return {
        error:
          "Only unshipped cash-on-delivery marketplace orders can be cancelled",
        status: 409,
      };
    }
    const items = await client.query(
      `SELECT product_id,quantity FROM order_items
       WHERE order_id=$1 AND product_id IS NOT NULL ORDER BY product_id FOR UPDATE`,
      [orderId],
    );
    for (const item of items.rows) {
      await client.query(
        "UPDATE products SET stock_quantity=stock_quantity+$1,updated_at=NOW() WHERE id=$2",
        [item.quantity, item.product_id],
      );
    }
    await client.query(
      `UPDATE orders SET status='Cancelled',payment_status='Cancelled by buyer',
       current_location='Order cancelled before shipment',updated_at=NOW() WHERE id=$1`,
      [orderId],
    );
    await client.query(
      `INSERT INTO order_status_events
       (order_id,old_status,new_status,actor_role,actor_id,location,note)
       VALUES($1,'Pending','Cancelled','buyer',$2,'Marketplace','Buyer cancelled before shipment')`,
      [orderId, userId],
    );
    await client.query("COMMIT");
    return { success: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
