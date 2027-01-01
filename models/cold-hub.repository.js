import pool from "../config/database.js";

export function findHubUserByEmail(email) {
  return pool.query(
    `SELECT u.id,u.name,u.email,u.password,u.role,
            h.id AS cold_hub_id,h.hub_name,h.is_active,h.is_verified
     FROM users u
     LEFT JOIN cold_hub_users cu ON cu.user_id=u.id
     LEFT JOIN cold_hubs h ON h.id=cu.cold_hub_id
     WHERE u.email=$1 AND u.role='cold_hub_employee'`,
    [email],
  );
}

export async function registerColdHub(values, hashedPassword) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const existing = await client.query("SELECT id FROM users WHERE email=$1", [
      values.email,
    ]);
    if (existing.rowCount > 0) {
      await client.query("ROLLBACK");
      return { error: "Email already registered", status: 400 };
    }

    const user = await client.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
       VALUES($1,$2,$3,$4,'cold_hub_employee',false)
       RETURNING id`,
      [values.ownerName, values.email, hashedPassword, values.phone],
    );

    const hub = await client.query(
      `INSERT INTO cold_hubs
       (user_id,hub_name,owner_name,phone,address,district,storage_capacity,
        temperature_range,covered_delivery_areas,license_details,certification_details,
        is_active,is_verified)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,true,false)
       RETURNING id`,
      [
        user.rows[0].id,
        values.hubName,
        values.ownerName,
        values.phone,
        values.address,
        values.district,
        values.storageCapacity,
        values.temperatureRange,
        values.coveredDeliveryAreas,
        values.licenseDetails,
        values.certificationDetails,
      ],
    );

    await client.query(
      `INSERT INTO cold_hub_users(cold_hub_id,user_id,name,role,is_active)
       VALUES($1,$2,$3,'cold_hub_employee',true)`,
      [hub.rows[0].id, user.rows[0].id, values.ownerName],
    );

    await client.query("COMMIT");
    return { success: true, coldHubId: hub.rows[0].id };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function findActiveHubForUser(userId) {
  return pool.query(
    `SELECT h.*,cu.name AS employee_name,cu.role AS employee_role
     FROM cold_hub_users cu
     JOIN cold_hubs h ON h.id=cu.cold_hub_id
     WHERE cu.user_id=$1 AND cu.is_active=true AND h.is_active=true`,
    [userId],
  );
}

export function findColdHubDashboard(coldHubId) {
  return pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE status='Pending Hub Receipt') AS pending_receipt,
       COUNT(*) FILTER (WHERE status='Quality Assurance Pending') AS pending_quality,
       COUNT(*) FILTER (WHERE status='Quality Approved') AS approved,
       COUNT(*) FILTER (WHERE status='Quality Rejected') AS rejected,
       COUNT(*) FILTER (WHERE status='Handed to Delivery System') AS handed_off,
       COUNT(*) AS total
     FROM cold_hub_shipments
     WHERE cold_hub_id=$1`,
    [coldHubId],
  );
}

export function findColdHubShipments(coldHubId, status) {
  const where = status ? "AND s.status=$2" : "";
  const params = status ? [coldHubId, status] : [coldHubId];
  return pool.query(
    `SELECT s.*,o.id AS order_id,o.delivery_address,o.status AS order_status,
            u.name AS buyer_name,u.phone AS buyer_phone,
            f.farm_name
     FROM cold_hub_shipments s
     JOIN orders o ON o.id=s.order_id
     JOIN users u ON u.id=o.user_id
     LEFT JOIN farmers f ON f.user_id=s.seller_id
     WHERE s.cold_hub_id=$1 ${where}
     ORDER BY s.created_at DESC`,
    params,
  );
}

export function findColdHubShipment(shipmentId, coldHubId) {
  return pool.query(
    `SELECT s.*,o.id AS order_id,o.delivery_address,o.status AS order_status,
            buyer.name AS buyer_name,buyer.phone AS buyer_phone,
            seller.name AS seller_name,farm.farm_name
     FROM cold_hub_shipments s
     JOIN orders o ON o.id=s.order_id
     JOIN users buyer ON buyer.id=o.user_id
     JOIN users seller ON seller.id=s.seller_id
     LEFT JOIN farmers farm ON farm.user_id=s.seller_id
     WHERE s.id=$1 AND s.cold_hub_id=$2`,
    [shipmentId, coldHubId],
  );
}

export function findShipmentQuality(shipmentId) {
  return pool.query(
    `SELECT qa.*,u.name AS employee_name
     FROM quality_assurances qa JOIN users u ON u.id=qa.employee_id
     WHERE qa.shipment_id=$1`,
    [shipmentId],
  );
}

export function findShipmentQualityImages(shipmentId) {
  return pool.query(
    `SELECT qai.*,u.name AS uploader_name
     FROM quality_assurance_images qai
     JOIN quality_assurances qa ON qa.id=qai.quality_assurance_id
     JOIN users u ON u.id=qai.uploaded_by
     WHERE qa.shipment_id=$1 ORDER BY qai.created_at DESC`,
    [shipmentId],
  );
}

export function findShipmentEvents(orderId) {
  return pool.query(
    `SELECT ose.*,u.name AS actor_name
     FROM order_status_events ose LEFT JOIN users u ON u.id=ose.actor_id
     WHERE ose.order_id=$1 ORDER BY ose.created_at ASC`,
    [orderId],
  );
}

export async function findNotifications(userId) {
  return pool.query(
    `SELECT * FROM cold_hub_notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,
    [userId],
  );
}

export async function markNotificationsRead(userId) {
  return pool.query(
    `UPDATE cold_hub_notifications SET is_read=true WHERE user_id=$1`,
    [userId],
  );
}

export async function createDispute(shipmentId, raisedBy, reason) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const shipment = await client.query(
      `SELECT s.id,s.order_id,o.user_id,o.auction_id
       FROM cold_hub_shipments s JOIN orders o ON o.id=s.order_id
       WHERE s.id=$1 FOR UPDATE OF s`,
      [shipmentId],
    );
    if (shipment.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Shipment not found", status: 404 };
    }
    if (shipment.rows[0].user_id !== raisedBy) {
      await client.query("ROLLBACK");
      return { error: "Only the order buyer can open a dispute", status: 403 };
    }
    const pending = await client.query(
      `SELECT id FROM cold_hub_disputes
       WHERE shipment_id=$1 AND raised_by=$2 AND status='pending'`,
      [shipmentId, raisedBy],
    );
    if (pending.rowCount) {
      await client.query("ROLLBACK");
      return {
        error: "A dispute is already open for this shipment",
        status: 409,
      };
    }
    const result = await client.query(
      `INSERT INTO cold_hub_disputes(shipment_id,raised_by,reason,status)
       VALUES($1,$2,$3,'pending') RETURNING id`,
      [shipmentId, raisedBy, reason],
    );
    await client.query(
      `INSERT INTO cold_hub_notifications(user_id,shipment_id,title,message)
       SELECT s.seller_id,$1,'Buyer opened a delivery dispute',$2
       FROM cold_hub_shipments s WHERE s.id=$1`,
      [shipmentId, reason],
    );
    if (shipment.rows[0].auction_id) {
      await client.query(
        `INSERT INTO auction_notifications(user_id,auction_id,title,message)
         SELECT f.user_id,$1,'Auction order dispute opened','The buyer opened a dispute for the auction shipment.'
         FROM orders o JOIN farmers f ON f.id=o.farmer_id WHERE o.id=$2`,
        [shipment.rows[0].auction_id, shipment.rows[0].order_id],
      );
    }
    await client.query("COMMIT");
    return {
      success: true,
      disputeId: result.rows[0].id,
      orderId: shipment.rows[0].order_id,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function findBuyerDisputes(orderId, buyerId) {
  return pool.query(
    `SELECT d.id,d.reason,d.status,d.resolution,d.created_at,d.updated_at
     FROM cold_hub_disputes d
     JOIN cold_hub_shipments s ON s.id=d.shipment_id
     JOIN orders o ON o.id=s.order_id
     WHERE o.id=$1 AND o.user_id=$2
     ORDER BY d.created_at DESC`,
    [orderId, buyerId],
  );
}

export function findBuyerFulfillmentAdjustments(orderId, buyerId) {
  return pool.query(
    `SELECT fa.id,fa.remedy,fa.quantity,fa.refund_amount,fa.status,fa.details,
            fa.created_at,fa.resolved_at,si.product_name
     FROM order_fulfillment_adjustments fa
     JOIN orders o ON o.id=fa.order_id
     JOIN shipment_items si ON si.id=fa.shipment_item_id
     WHERE fa.order_id=$1 AND o.user_id=$2
     ORDER BY fa.created_at DESC`,
    [orderId, buyerId],
  );
}

export function findBuyerQualityItems(orderId, buyerId) {
  return pool.query(
    `SELECT si.product_name,si.unit,qai.quantity_received,qai.quantity_accepted,
            qai.quantity_rejected,qai.findings
     FROM orders o
     JOIN cold_hub_shipments s ON s.order_id=o.id
     JOIN quality_assurances qa ON qa.shipment_id=s.id
     JOIN quality_assurance_items qai ON qai.quality_assurance_id=qa.id
     JOIN shipment_items si ON si.id=qai.shipment_item_id
     WHERE o.id=$1 AND o.user_id=$2
     ORDER BY qai.id`,
    [orderId, buyerId],
  );
}

export function findPendingFulfillmentReviews() {
  return pool.query(
    `SELECT 'dispute' AS review_type,d.id,d.reason,d.status,d.created_at,
            d.shipment_id,o.id AS order_id,o.auction_id,a.title AS auction_title,
            buyer.name AS buyer_name,seller.name AS seller_name
     FROM cold_hub_disputes d
     JOIN cold_hub_shipments s ON s.id=d.shipment_id
     JOIN orders o ON o.id=s.order_id
     JOIN users buyer ON buyer.id=o.user_id
     JOIN users seller ON seller.id=s.seller_id
     LEFT JOIN auctions a ON a.id=o.auction_id
     WHERE d.status='pending'
     ORDER BY d.created_at ASC`,
  );
}

export function findPendingRefundAdjustments() {
  return pool.query(
    `SELECT fa.id,fa.order_id,fa.quantity,fa.refund_amount,fa.details,fa.created_at,
            o.auction_id,a.title AS auction_title,buyer.name AS buyer_name,
            si.product_name,si.unit
     FROM order_fulfillment_adjustments fa
     JOIN orders o ON o.id=fa.order_id
     JOIN shipment_items si ON si.id=fa.shipment_item_id
     LEFT JOIN auctions a ON a.id=o.auction_id
     JOIN users buyer ON buyer.id=o.user_id
     WHERE fa.remedy='refund' AND fa.status='pending'
     ORDER BY fa.created_at ASC`,
  );
}

export async function resolveDispute(
  disputeId,
  adminId,
  resolution,
  status = "resolved",
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const dispute = await client.query(
      `UPDATE cold_hub_disputes d
       SET status=$1,resolution=$2,resolved_by=$3,resolved_at=NOW(),updated_at=NOW()
       FROM cold_hub_shipments s,orders o
       WHERE d.id=$4 AND d.status='pending' AND s.id=d.shipment_id AND o.id=s.order_id
       RETURNING d.id,d.shipment_id,o.id AS order_id,o.user_id,o.auction_id,o.farmer_id`,
      [status, resolution, adminId, disputeId],
    );
    if (dispute.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Pending dispute not found", status: 404 };
    }
    const entry = dispute.rows[0];
    await client.query(
      `INSERT INTO cold_hub_notifications(user_id,shipment_id,title,message)
       VALUES($1,$2,'Delivery dispute resolved',$3)`,
      [entry.user_id, entry.shipment_id, resolution],
    );
    if (entry.auction_id) {
      await client.query(
        `INSERT INTO auction_notifications(user_id,auction_id,title,message)
         VALUES($1,$2,'Auction order dispute resolved',$3)`,
        [entry.user_id, entry.auction_id, resolution],
      );
    }
    await client.query("COMMIT");
    return { success: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function resolveFulfillmentAdjustment(
  adjustmentId,
  sellerUserId,
  details = "",
) {
  const result = await pool.query(
    `UPDATE order_fulfillment_adjustments fa
     SET status='replacement_sent',details=$1,updated_at=NOW()
     FROM orders o JOIN farmers f ON f.id=o.farmer_id
     WHERE fa.id=$2 AND fa.order_id=o.id AND f.user_id=$3
       AND fa.remedy='replacement' AND fa.status='pending'
     RETURNING fa.order_id,o.user_id,o.auction_id`,
    [details.slice(0, 500), adjustmentId, sellerUserId],
  );
  if (!result.rowCount) {
    return { error: "Pending replacement request not found", status: 404 };
  }
  await pool.query(
    `INSERT INTO cold_hub_notifications(user_id,title,message)
     VALUES($1,'Replacement dispatched',$2)`,
    [
      result.rows[0].user_id,
      details || "The seller marked replacement units as dispatched.",
    ],
  );
  return { success: true };
}

export async function resolveRefundAdjustment(
  adjustmentId,
  adminId,
  details = "",
) {
  const result = await pool.query(
    `UPDATE order_fulfillment_adjustments fa
     SET status='refund_processed',details=$1,resolved_by=$2,resolved_at=NOW(),updated_at=NOW()
     FROM orders o
     WHERE fa.id=$3 AND fa.order_id=o.id AND fa.remedy='refund' AND fa.status='pending'
     RETURNING fa.order_id,o.user_id,o.auction_id,fa.refund_amount`,
    [details.slice(0, 500), adminId, adjustmentId],
  );
  if (!result.rowCount) {
    return { error: "Pending refund request not found", status: 404 };
  }
  await pool.query(
    `INSERT INTO cold_hub_notifications(user_id,title,message)
     VALUES($1,'Refund processed',$2)`,
    [
      result.rows[0].user_id,
      details ||
        `Refund of ${Number(result.rows[0].refund_amount).toFixed(2)} processed.`,
    ],
  );
  return { success: true };
}

export async function findBuyerTracking(orderNumber, userId) {
  const orderId = parseInt(orderNumber, 10);
  if (!Number.isInteger(orderId) || orderId <= 0)
    return { rowCount: 0, rows: [] };

  return pool.query(
    `SELECT o.id,o.status,o.auction_id,o.total_price,o.delivery_address,
          o.tracking_number,o.quality_status,a.title AS auction_title,
          a.winner_price,
            o.current_location,o.estimated_delivery_at,o.created_at,
            s.id AS shipment_id,s.shipment_number,s.status AS shipment_status,
            s.received_at,s.ready_at,s.handed_at,s.courier_provider,
            s.courier_invoice,s.courier_consignment_id,s.courier_tracking_code,
            s.courier_status,s.courier_booking_state,s.courier_picked_up_at,
            h.hub_name,h.address AS hub_address,
            qa.decision AS qa_decision,qa.temperature,qa.freshness_rating,
            qa.appearance_status,qa.packaging_status,qa.notes,qa.confirmed_at,
            qa.employee_id
     FROM orders o
    LEFT JOIN auctions a ON a.id=o.auction_id
     LEFT JOIN cold_hub_shipments s ON s.order_id=o.id
     LEFT JOIN cold_hubs h ON h.id=s.cold_hub_id
     LEFT JOIN quality_assurances qa ON qa.shipment_id=s.id
     WHERE o.id=$1 AND o.user_id=$2`,
    [orderId, userId],
  );
}

export async function findTrackingEvents(orderId) {
  return pool.query(
    `SELECT ose.*,u.name AS actor_name
     FROM order_status_events ose LEFT JOIN users u ON u.id=ose.actor_id
     WHERE ose.order_id=$1 ORDER BY ose.created_at ASC`,
    [orderId],
  );
}

export async function findTrackingImages(shipmentId) {
  if (!shipmentId) return { rows: [] };
  return pool.query(
    `SELECT qai.*,u.name AS uploader_name
     FROM quality_assurance_images qai
     JOIN quality_assurances qa ON qa.id=qai.quality_assurance_id
     JOIN users u ON u.id=qai.uploaded_by
     WHERE qa.shipment_id=$1 ORDER BY qai.created_at DESC`,
    [shipmentId],
  );
}

export function findShipmentItems(shipmentId) {
  return pool.query(
    `SELECT si.*,COALESCE(si.product_name,p.name) AS product_name,p.image_url
     FROM shipment_items si
     LEFT JOIN products p ON p.id=si.product_id
     WHERE si.shipment_id=$1
     ORDER BY si.id`,
    [shipmentId],
  );
}
