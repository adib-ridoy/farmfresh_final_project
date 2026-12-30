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
  const shipment = await pool.query(
    "SELECT id FROM cold_hub_shipments WHERE id=$1",
    [shipmentId],
  );
  if (shipment.rowCount === 0)
    return { error: "Shipment not found", status: 404 };
  const result = await pool.query(
    `INSERT INTO cold_hub_disputes(shipment_id,raised_by,reason,status)
     VALUES($1,$2,$3,'pending') RETURNING id`,
    [shipmentId, raisedBy, reason],
  );
  return { success: true, disputeId: result.rows[0].id };
}

export async function findBuyerTracking(orderNumber, userId) {
  const orderId = parseInt(orderNumber, 10);
  if (!Number.isInteger(orderId) || orderId <= 0)
    return { rowCount: 0, rows: [] };

  return pool.query(
    `SELECT o.id,o.status,o.delivery_address,o.tracking_number,o.quality_status,
            o.current_location,o.estimated_delivery_at,o.created_at,
            s.id AS shipment_id,s.shipment_number,s.status AS shipment_status,
            s.received_at,s.ready_at,s.handed_at,
            h.hub_name,h.address AS hub_address,
            qa.decision AS qa_decision,qa.temperature,qa.freshness_rating,
            qa.appearance_status,qa.packaging_status,qa.notes,qa.confirmed_at,
            qa.employee_id
     FROM orders o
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
