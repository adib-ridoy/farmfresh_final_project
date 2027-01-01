import pool from "../config/database.js";

const allowedStatuses = new Set([
  "Pending",
  "Processing",
  "Shipped by Farmer",
  "Pending Hub Receipt",
  "Received at Cold Hub",
  "Quality Assurance Pending",
  "Quality Approved",
  "Quality Partially Approved",
  "Quality Rejected",
  "Needs Resubmission",
  "Ready for Delivery",
  "Handed to Delivery System",
  "Out for Delivery",
  "Delivery Exception",
  "Delivered",
  "Cancelled",
]);

export function canTransitionStatus(oldStatus, newStatus) {
  if (!allowedStatuses.has(newStatus)) return false;
  if (oldStatus === newStatus) return false;
  return true;
}

export async function recordOrderEvent(client, values) {
  await client.query(
    `INSERT INTO order_status_events
     (order_id,old_status,new_status,actor_role,actor_id,location,note,image_url)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      values.orderId,
      values.oldStatus,
      values.newStatus,
      values.actorRole,
      values.actorId,
      values.location || null,
      values.note || null,
      values.imageUrl || null,
    ],
  );
}

export async function createShipment(orderId, sellerId, values) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const order = await client.query(
      `SELECT o.* FROM orders o WHERE o.id=$1 FOR UPDATE`,
      [orderId],
    );
    if (order.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Order not found", status: 404 };
    }
    const ownership = await client.query(
      `SELECT 1 FROM orders o
       WHERE o.id=$1 AND (
         o.farmer_id=(SELECT f.id FROM farmers f WHERE f.user_id=$2)
         OR EXISTS (
           SELECT 1 FROM order_items oi
           JOIN products p ON p.id=oi.product_id
           JOIN farmers f ON f.id=p.farmer_id
           WHERE oi.order_id=o.id AND f.user_id=$2
         )
       )`,
      [orderId, sellerId],
    );
    if (ownership.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "You do not own this order", status: 403 };
    }

    if (order.rows[0].payment_method !== "cod" && !order.rows[0].is_paid) {
      await client.query("ROLLBACK");
      return {
        error: "Prepaid orders must be paid before shipment",
        status: 400,
      };
    }

    const hub = await client.query(
      `SELECT id,is_active FROM cold_hubs WHERE id=$1`,
      [values.coldHubId],
    );
    if (hub.rowCount === 0 || !hub.rows[0].is_active) {
      await client.query("ROLLBACK");
      return { error: "Cold Hub is unavailable", status: 400 };
    }

    const existing = await client.query(
      "SELECT id FROM cold_hub_shipments WHERE order_id=$1",
      [orderId],
    );
    if (existing.rowCount > 0) {
      await client.query("ROLLBACK");
      return { error: "Shipment already exists", status: 400 };
    }

    const shipmentNumber = `CH-${orderId}-${Date.now().toString(36).toUpperCase()}`;
    const shipment = await client.query(
      `INSERT INTO cold_hub_shipments
       (shipment_number,order_id,seller_id,cold_hub_id,status,package_count,
        shipment_notes,seller_image_url,estimated_arrival)
       VALUES($1,$2,$3,$4,'Pending Hub Receipt',$5,$6,$7,$8)
       RETURNING id,shipment_number`,
      [
        shipmentNumber,
        orderId,
        sellerId,
        values.coldHubId,
        values.packageCount,
        values.shipmentNotes,
        values.sellerImageUrl,
        values.estimatedArrival,
      ],
    );

    const items = await client.query(
      `SELECT oi.id,oi.product_id,oi.quantity,
              COALESCE(oi.item_name,p.name) AS name,
              COALESCE(oi.unit,p.unit) AS unit
       FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id
      WHERE oi.order_id=$1
      ORDER BY oi.id`,
      [orderId],
    );
    for (const item of items.rows) {
      await client.query(
        `INSERT INTO shipment_items
         (shipment_id,order_item_id,product_id,product_name,quantity,unit)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          shipment.rows[0].id,
          item.id,
          item.product_id,
          item.name,
          item.quantity,
          item.unit,
        ],
      );
    }

    const oldStatus = order.rows[0].status;
    await client.query(
      `UPDATE orders SET cold_hub_id=$1,shipment_id=$2,status='Shipped by Farmer',current_location=$3,estimated_delivery_at=$4,updated_at=NOW()
       WHERE id=$5`,
      [
        values.coldHubId,
        shipment.rows[0].id,
        "Farmer shipment in progress",
        values.estimatedArrival,
        orderId,
      ],
    );

    await recordOrderEvent(client, {
      orderId,
      oldStatus,
      newStatus: "Shipped by Farmer",
      actorRole: "seller",
      actorId: sellerId,
      location: values.shippingLocation,
      note: values.shipmentNotes,
      imageUrl: values.sellerImageUrl,
    });

    await client.query(
      `INSERT INTO cold_hub_notifications (user_id,shipment_id,title,message)
       VALUES($1,$2,'Order shipped','The seller marked the order as shipped and it is awaiting Cold Hub receipt.')`,
      [order.rows[0].user_id, shipment.rows[0].id],
    );

    await client.query("COMMIT");
    return {
      success: true,
      shipmentId: shipment.rows[0].id,
      shipmentNumber: shipment.rows[0].shipment_number,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function receiveShipment(shipmentId, coldHubId, employeeId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const shipment = await client.query(
      `SELECT s.*,o.status AS order_status,o.id AS order_id,o.user_id,
          o.auction_id,o.farmer_id
       FROM cold_hub_shipments s JOIN orders o ON o.id=s.order_id
       WHERE s.id=$1 AND s.cold_hub_id=$2 FOR UPDATE`,
      [shipmentId, coldHubId],
    );
    if (shipment.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Shipment not found", status: 404 };
    }
    if (shipment.rows[0].status !== "Pending Hub Receipt") {
      await client.query("ROLLBACK");
      return { error: "Shipment is not awaiting receipt", status: 400 };
    }

    await client.query(
      `UPDATE cold_hub_shipments
       SET status='Quality Assurance Pending',received_at=NOW(),received_by=$1,quality_status='Pending',updated_at=NOW()
       WHERE id=$2`,
      [employeeId, shipmentId],
    );
    await client.query(
      `UPDATE orders SET status='Quality Assurance Pending',quality_status='Pending',current_location='Cold Hub',updated_at=NOW() WHERE id=$1`,
      [shipment.rows[0].order_id],
    );
    await recordOrderEvent(client, {
      orderId: shipment.rows[0].order_id,
      oldStatus: shipment.rows[0].order_status,
      newStatus: "Quality Assurance Pending",
      actorRole: "cold_hub_employee",
      actorId: employeeId,
      location: "Cold Hub",
      note: "Shipment received and awaiting quality assurance",
    });

    await client.query(
      `INSERT INTO cold_hub_notifications (user_id,shipment_id,title,message)
       SELECT o.user_id,$1,'Shipment received','The Cold Hub confirmed receipt and started quality assurance.'
       FROM orders o WHERE o.id=$2`,
      [shipmentId, shipment.rows[0].order_id],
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

export async function handoffShipment(
  shipmentId,
  coldHubId,
  employeeId,
  values,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const shipment = await client.query(
      `SELECT s.*,o.status AS order_status,o.id AS order_id
       FROM cold_hub_shipments s JOIN orders o ON o.id=s.order_id
       WHERE s.id=$1 AND s.cold_hub_id=$2 FOR UPDATE`,
      [shipmentId, coldHubId],
    );
    if (shipment.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Shipment not found", status: 404 };
    }

    const qaStatus = shipment.rows[0].quality_status;
    if (!["Fully Approved", "Partially Approved"].includes(qaStatus)) {
      await client.query("ROLLBACK");
      return {
        error: "Shipment must pass quality assurance first",
        status: 400,
      };
    }

    await client.query(
      `INSERT INTO cold_hub_handoffs
       (shipment_id,employee_id,handoff_method,delivery_provider,
        shipment_or_parcel_reference,receipt_image_url,handoff_at)
       VALUES($1,$2,$3,$4,$5,$6,NOW())`,
      [
        shipmentId,
        employeeId,
        values.handoffMethod,
        values.deliveryProvider,
        values.shipmentOrParcelReference,
        values.receiptImageUrl,
      ],
    );

    await client.query(
      `UPDATE cold_hub_shipments SET status='Handed to Delivery System',handed_at=NOW(),handoff_reference=$1,updated_at=NOW() WHERE id=$2`,
      [values.shipmentOrParcelReference, shipmentId],
    );
    await client.query(
      `UPDATE orders SET status='Handed to Delivery System',current_location='Delivery System',updated_at=NOW() WHERE id=$1`,
      [shipment.rows[0].order_id],
    );

    await recordOrderEvent(client, {
      orderId: shipment.rows[0].order_id,
      oldStatus: shipment.rows[0].order_status,
      newStatus: "Handed to Delivery System",
      actorRole: "cold_hub_employee",
      actorId: employeeId,
      location: "Cold Hub",
      note: values.handoffMethod,
      imageUrl: values.receiptImageUrl,
    });

    await client.query(
      `INSERT INTO cold_hub_notifications (user_id,shipment_id,title,message)
       SELECT o.user_id,$1,'Shipment handed off','The shipment passed quality assurance and was handed to the delivery system.'
       FROM orders o WHERE o.id=$2`,
      [shipmentId, shipment.rows[0].order_id],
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

export async function submitQualityAssurance(
  shipmentId,
  coldHubId,
  employeeId,
  values,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const shipment = await client.query(
      `SELECT s.*,o.status AS order_status,o.id AS order_id
       FROM cold_hub_shipments s JOIN orders o ON o.id=s.order_id
       WHERE s.id=$1 AND s.cold_hub_id=$2 FOR UPDATE`,
      [shipmentId, coldHubId],
    );
    if (shipment.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Shipment not found", status: 404 };
    }

    const allowed = new Set([
      "Fully Approved",
      "Partially Approved",
      "Rejected",
      "Needs Resubmission",
    ]);
    if (!allowed.has(values.decision)) {
      await client.query("ROLLBACK");
      return { error: "Invalid quality decision", status: 400 };
    }

    const qa = await client.query(
      `INSERT INTO quality_assurances
       (shipment_id,employee_id,decision,temperature,freshness_rating,appearance_status,
        packaging_status,moisture_status,odor_status,expiry_or_harvest_date,defects,
        rejection_reason,notes,digital_confirmation,confirmed_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())
       ON CONFLICT (shipment_id) DO UPDATE SET
         employee_id=EXCLUDED.employee_id,decision=EXCLUDED.decision,
         temperature=EXCLUDED.temperature,notes=EXCLUDED.notes,
         digital_confirmation=true,confirmed_at=NOW()
       RETURNING id`,
      [
        shipmentId,
        employeeId,
        values.decision,
        values.temperature,
        values.freshnessRating,
        values.appearanceStatus,
        values.packagingStatus,
        values.moistureStatus,
        values.odorStatus,
        values.expiryOrHarvestDate,
        values.defects,
        values.rejectionReason,
        values.notes,
        values.digitalConfirmation === true,
      ],
    );

    const status =
      values.decision === "Fully Approved"
        ? "Quality Approved"
        : values.decision === "Partially Approved"
          ? "Quality Partially Approved"
          : values.decision === "Rejected"
            ? "Quality Rejected"
            : "Needs Resubmission";

    await client.query(
      `UPDATE cold_hub_shipments SET status=$1,quality_status=$2,updated_at=NOW() WHERE id=$3`,
      [status, values.decision, shipmentId],
    );
    await client.query(
      `UPDATE orders SET status=$1,quality_status=$2,updated_at=NOW() WHERE id=$3`,
      [status, values.decision, shipment.rows[0].order_id],
    );
    await recordOrderEvent(client, {
      orderId: shipment.rows[0].order_id,
      oldStatus: shipment.rows[0].order_status,
      newStatus: status,
      actorRole: "cold_hub_employee",
      actorId: employeeId,
      location: "Cold Hub",
      note: values.notes,
    });

    await client.query(
      "DELETE FROM quality_assurance_items WHERE quality_assurance_id=$1",
      [qa.rows[0].id],
    );
    await client.query(
      "DELETE FROM order_fulfillment_adjustments WHERE quality_assurance_id=$1",
      [qa.rows[0].id],
    );
    const shipmentItems = await client.query(
      `SELECT si.id,si.quantity,oi.price
       FROM shipment_items si
       LEFT JOIN order_items oi ON oi.id=si.order_item_id
       WHERE si.shipment_id=$1`,
      [shipmentId],
    );
    for (const item of shipmentItems.rows) {
      const quantityField = (key, fallback) => {
        const raw = values.itemQuantities?.[`${key}_${item.id}`];
        return raw === undefined || raw === "" ? fallback : Number(raw);
      };
      const received = quantityField("received", item.quantity);
      const accepted = quantityField(
        "accepted",
        values.decision === "Fully Approved" ? item.quantity : 0,
      );
      const rejected = quantityField("rejected", received - accepted);
      if (
        ![received, accepted, rejected].every(Number.isInteger) ||
        received < 0 ||
        received > Number(item.quantity) ||
        accepted < 0 ||
        rejected < 0 ||
        accepted + rejected !== received
      ) {
        await client.query("ROLLBACK");
        return {
          error:
            "Received, accepted, and rejected quantities must be valid and balance",
          status: 400,
        };
      }
      const remedy = String(
        values.itemQuantities?.[`remedy_${item.id}`] || "none",
      );
      if (rejected > 0 && !["replacement", "refund"].includes(remedy)) {
        await client.query("ROLLBACK");
        return {
          error: "Choose replacement or refund for rejected quantities",
          status: 400,
        };
      }
      await client.query(
        `INSERT INTO quality_assurance_items
         (quality_assurance_id,shipment_item_id,quantity_received,quantity_accepted,quantity_rejected,findings)
         VALUES($1,$2,$3,$4,$5,$6)
         ON CONFLICT DO NOTHING`,
        [
          qa.rows[0].id,
          item.id,
          received,
          accepted,
          rejected,
          values.notes || null,
        ],
      );
      await client.query(
        `UPDATE shipment_items SET accepted_quantity=$1,rejected_quantity=$2 WHERE id=$3`,
        [accepted, rejected, item.id],
      );
      if (rejected > 0) {
        const refundAmount =
          remedy === "refund" ? Number(item.price || 0) * rejected : 0;
        await client.query(
          `INSERT INTO order_fulfillment_adjustments
           (order_id,shipment_id,shipment_item_id,quality_assurance_id,remedy,
            quantity,refund_amount,status,details)
           VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8)
           ON CONFLICT(quality_assurance_id,shipment_item_id) DO UPDATE SET
             remedy=EXCLUDED.remedy,quantity=EXCLUDED.quantity,
             refund_amount=EXCLUDED.refund_amount,status='pending',
             details=EXCLUDED.details,resolved_by=NULL,resolved_at=NULL,updated_at=NOW()`,
          [
            shipment.rows[0].order_id,
            shipmentId,
            item.id,
            qa.rows[0].id,
            remedy,
            rejected,
            refundAmount,
            values.notes || values.rejectionReason || null,
          ],
        );
      }
    }

    await client.query(
      `INSERT INTO cold_hub_notifications (user_id,shipment_id,title,message)
       SELECT o.user_id,$1,'Quality Assurance updated',$2 FROM orders o WHERE o.id=$3`,
      [
        shipmentId,
        `Quality assurance result: ${status}`,
        shipment.rows[0].order_id,
      ],
    );

    const adjustments = await client.query(
      `SELECT remedy,quantity,refund_amount FROM order_fulfillment_adjustments
       WHERE quality_assurance_id=$1`,
      [qa.rows[0].id],
    );
    if (adjustments.rowCount > 0) {
      const refundTotal = adjustments.rows.reduce(
        (total, adjustment) => total + Number(adjustment.refund_amount),
        0,
      );
      await client.query(
        `INSERT INTO cold_hub_notifications(user_id,shipment_id,title,message)
         SELECT o.user_id,$1,'Partial fulfillment action required',$2
         FROM orders o WHERE o.id=$3`,
        [
          shipmentId,
          `QA rejected units. Refund requested: ${refundTotal.toFixed(2)}; replacement units: ${adjustments.rows.filter((item) => item.remedy === "replacement").reduce((sum, item) => sum + item.quantity, 0)}.`,
          shipment.rows[0].order_id,
        ],
      );
      if (shipment.rows[0].auction_id && shipment.rows[0].farmer_id) {
        await client.query(
          `INSERT INTO auction_notifications(user_id,auction_id,title,message)
           SELECT user_id,$1,'Partial auction fulfillment required',$2
           FROM farmers WHERE id=$3`,
          [
            shipment.rows[0].auction_id,
            "Cold Hub QA recorded rejected units. Review the replacement/refund adjustment.",
            shipment.rows[0].farmer_id,
          ],
        );
      }
    }

    await client.query("COMMIT");
    return { success: true, qaId: qa.rows[0].id, status };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
