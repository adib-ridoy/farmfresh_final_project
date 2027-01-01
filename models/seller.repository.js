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
          mobile_banking_number, is_verified, verification_hub_id, verification_status,
          verification_reason, rating, total_reviews, updated_at
     FROM farmers WHERE user_id = $1`,
    [userId],
  );
}

export function findFarmProducts(farmerId) {
  return pool.query(
    `SELECT id,name,description,category,price,stock_quantity,unit,image_url,
            is_verified,is_active,created_at
     FROM products WHERE farmer_id = $1 ORDER BY created_at DESC`,
    [farmerId],
  );
}

export function findSellerProduct(productId, farmerId) {
  return pool.query(
    `SELECT id,name,description,category,price,stock_quantity,unit,image_url,
            is_verified,is_active
     FROM products WHERE id=$1 AND farmer_id=$2`,
    [productId, farmerId],
  );
}

export function updateSellerProduct(productId, farmerId, values) {
  return pool.query(
    `UPDATE products SET name=$1,description=$2,category=$3,price=$4,
       stock_quantity=$5,unit=$6,image_url=COALESCE($7,image_url),
       is_verified=FALSE,updated_at=NOW()
     WHERE id=$8 AND farmer_id=$9 AND is_active=TRUE
     RETURNING id`,
    [
      values.name,
      values.description || null,
      values.category || null,
      values.price,
      values.stockQuantity,
      values.unit || null,
      values.imagePath || null,
      productId,
      farmerId,
    ],
  );
}

export function deactivateSellerProduct(productId, farmerId) {
  return pool.query(
    `UPDATE products SET is_active=FALSE,updated_at=NOW()
     WHERE id=$1 AND farmer_id=$2 AND is_active=TRUE RETURNING id`,
    [productId, farmerId],
  );
}

export function reactivateSellerProduct(productId, farmerId) {
  return pool.query(
    `UPDATE products SET is_active=TRUE,is_verified=FALSE,updated_at=NOW()
     WHERE id=$1 AND farmer_id=$2 AND is_active=FALSE RETURNING id`,
    [productId, farmerId],
  );
}

export function findPendingProducts() {
  return pool.query(
    `SELECT p.id,p.name,p.description,p.category,p.price,p.stock_quantity,p.unit,
            p.image_url,p.created_at,f.farm_name,u.name AS seller_name,u.email AS seller_email
     FROM products p JOIN farmers f ON f.id=p.farmer_id
     JOIN users u ON u.id=f.user_id
     WHERE p.is_verified=FALSE AND p.is_active=TRUE
     ORDER BY p.created_at ASC`,
  );
}

export async function reviewProduct(productId, adminId, decision, reason = "") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const approved = decision === "approve";
    const result = await client.query(
      `UPDATE products SET is_verified=$1,is_active=$2,updated_at=NOW()
       WHERE id=$3 AND is_verified=FALSE AND is_active=TRUE
       RETURNING id,farmer_id,name`,
      [approved, approved, productId],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Pending product not found", status: 404 };
    }
    await client.query(
      `INSERT INTO admin_audit_logs(admin_id,entity_type,entity_id,action,details)
       VALUES($1,'product',$2,$3,$4::jsonb)`,
      [
        adminId,
        productId,
        approved ? "approved" : "rejected",
        JSON.stringify({ reason }),
      ],
    );
    const seller = await client.query(
      "SELECT user_id FROM farmers WHERE id=$1",
      [result.rows[0].farmer_id],
    );
    await client.query(
      `INSERT INTO auction_notifications(user_id,title,message)
       VALUES($1,$2,$3)`,
      [
        seller.rows[0].user_id,
        approved ? "Product approved" : "Product rejected",
        approved
          ? `${result.rows[0].name} is now published.`
          : `${result.rows[0].name} was rejected. ${reason}`,
      ],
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

async function requestVerificationAfterIdentityChange(client, userId) {
  const result = await client.query(
    `UPDATE farmers SET verification_status='pending',is_verified=false,
       verification_reason='Farm or contact details changed; review is required.',
       verification_submitted_at=NOW(),verification_reviewed_at=NULL,verification_reviewed_by=NULL
     WHERE user_id=$1 AND verification_status='approved' AND is_verified=true
       AND verification_hub_id IS NOT NULL
     RETURNING id,farm_name,verification_hub_id`,
    [userId],
  );
  if (!result.rowCount) return;
  const farm = result.rows[0];
  await client.query(
    `INSERT INTO admin_audit_logs(admin_id,entity_type,entity_id,action,details)
     VALUES(NULL,'seller_verification',$1,'details_changed',$2::jsonb)`,
    [
      farm.id,
      JSON.stringify({
        actor_user_id: userId,
        hub_id: farm.verification_hub_id,
      }),
    ],
  );
  await client.query(
    `INSERT INTO auction_notifications(user_id,title,message)
     VALUES($1,'Seller verification pending','Your farm or contact details changed and require review.')`,
    [userId],
  );
  await client.query(
    `INSERT INTO auction_notifications(user_id,title,message)
     SELECT user_id,'Seller verification submitted',$2 FROM cold_hub_users
     WHERE cold_hub_id=$1 AND is_active=true`,
    [
      farm.verification_hub_id,
      `${farm.farm_name} changed verification details.`,
    ],
  );
}

export async function updateProfile(userId, role, name, phone, farmValues) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previousUser = await client.query(
      "SELECT name,phone FROM users WHERE id=$1 FOR UPDATE",
      [userId],
    );
    await client.query(
      "UPDATE users SET name = $1, phone = $2, updated_at = NOW() WHERE id = $3",
      [name, phone || null, userId],
    );
    if (role === "seller") {
      const previousFarm = await client.query(
        "SELECT farm_name,district,address FROM farmers WHERE user_id=$1 FOR UPDATE",
        [userId],
      );
      await client.query(
        `UPDATE farmers SET farm_name = $1, district = $2, address = $3,
         farm_size = $4, verification_revision = verification_revision + 1,
         updated_at = NOW() WHERE user_id = $5`,
        [
          farmValues.farmName || null,
          farmValues.district || null,
          farmValues.address || null,
          farmValues.farmSize ? parseFloat(farmValues.farmSize) : null,
          userId,
        ],
      );
      const oldUser = previousUser.rows[0];
      const oldFarm = previousFarm.rows[0];
      if (
        oldFarm &&
        (oldUser.name !== name ||
          oldUser.phone !== (phone || null) ||
          oldFarm.farm_name !== (farmValues.farmName || null) ||
          oldFarm.district !== (farmValues.district || null) ||
          oldFarm.address !== (farmValues.address || null))
      ) {
        await requestVerificationAfterIdentityChange(client, userId);
      }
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

export async function updateFarm(userId, values) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previous = await client.query(
      "SELECT farm_name,district,address FROM farmers WHERE user_id=$1 FOR UPDATE",
      [userId],
    );
    const result = await client.query(
      `UPDATE farmers SET farm_name = $1, location = $2, district = $3, address = $4,
     farm_size = $5, products = $6, experience = $7, bank_name = $8,
     account_number = $9, account_holder_name = $10, mobile_banking_provider = $11,
    mobile_banking_number = $12, verification_revision = verification_revision + 1,
    updated_at = NOW() WHERE user_id = $13`,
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
    const oldFarm = previous.rows[0];
    if (
      oldFarm &&
      (oldFarm.farm_name !== (values.farmName ?? null) ||
        oldFarm.district !== (values.district ?? null) ||
        oldFarm.address !== (values.address ?? null))
    ) {
      await requestVerificationAfterIdentityChange(client, userId);
    }
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
