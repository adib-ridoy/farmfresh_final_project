import pool from "../config/database.js";
import { recordOrderEvent } from "./cold-hub-workflow.repository.js";
import {
  createSteadfastOrder,
  getSteadfastStatusByInvoice,
  isSteadfastConfigured,
  normalizeSteadfastPhone,
} from "../utils/steadfast-courier.js";

const approvedQualityStatuses = new Set([
  "Fully Approved",
  "Partially Approved",
]);

function providerOrderStatus(providerStatus, currentStatus) {
  switch (providerStatus) {
    case "in_review":
    case "pending":
      return ["Quality Approved", "Quality Partially Approved"].includes(
        currentStatus,
      )
        ? "Ready for Delivery"
        : currentStatus;
    case "delivered":
      return "Delivered";
    case "partial_delivered":
    case "cancelled":
    case "hold":
    case "unknown":
    case "unknown_approval_pending":
    case "delivered_approval_pending":
    case "partial_delivered_approval_pending":
    case "cancelled_approval_pending":
      return "Delivery Exception";
    default:
      return currentStatus;
  }
}

export async function bookSteadfastShipment(shipmentId, coldHubId, employeeId) {
  if (!isSteadfastConfigured()) {
    return {
      error:
        "SteadFast is not configured. Add both API credentials to the app environment.",
      status: 503,
    };
  }

  const client = await pool.connect();
  let booking;
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT s.*,o.id AS order_id,o.payment_method,o.total_price,o.delivery_address,
              o.status AS order_status,buyer.name AS buyer_name,buyer.phone AS buyer_phone
       FROM cold_hub_shipments s
       JOIN orders o ON o.id=s.order_id
       JOIN users buyer ON buyer.id=o.user_id
       WHERE s.id=$1 AND s.cold_hub_id=$2 FOR UPDATE OF s,o`,
      [shipmentId, coldHubId],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Shipment not found", status: 404 };
    }

    const shipment = result.rows[0];
    if (shipment.courier_booking_state === "booked") {
      await client.query("COMMIT");
      return {
        success: true,
        alreadyBooked: true,
        trackingCode: shipment.courier_tracking_code,
      };
    }
    if (["booking", "needs_review"].includes(shipment.courier_booking_state)) {
      await client.query("ROLLBACK");
      return {
        error: `A booking attempt already exists. Check SteadFast using invoice ${shipment.courier_invoice} before retrying.`,
        status: 409,
      };
    }
    if (!approvedQualityStatuses.has(shipment.quality_status)) {
      await client.query("ROLLBACK");
      return {
        error: "Shipment must pass quality assurance first",
        status: 400,
      };
    }

    let recipientPhone;
    try {
      recipientPhone = normalizeSteadfastPhone(shipment.buyer_phone);
    } catch (error) {
      await client.query("ROLLBACK");
      return { error: error.message, status: 400 };
    }
    const recipientName = String(shipment.buyer_name || "").trim();
    const recipientAddress = String(shipment.delivery_address || "").trim();
    if (!recipientName || recipientName.length > 100) {
      await client.query("ROLLBACK");
      return { error: "Recipient name must be 1-100 characters", status: 400 };
    }
    if (!recipientAddress || recipientAddress.length > 250) {
      await client.query("ROLLBACK");
      return {
        error: "Recipient address must be 1-250 characters for SteadFast",
        status: 400,
      };
    }
    const total = Number(shipment.total_price);
    if (!Number.isFinite(total) || total < 0) {
      await client.query("ROLLBACK");
      return { error: "Order total is not a valid COD amount", status: 400 };
    }

    booking = {
      invoice: `FF-${shipment.order_id}`,
      recipientName,
      recipientPhone,
      recipientAddress,
      codAmount: shipment.payment_method === "cod" ? total : 0,
      note: String(shipment.shipment_notes || "").slice(0, 480),
      orderId: shipment.order_id,
    };
    await client.query(
      `UPDATE cold_hub_shipments SET courier_provider='steadfast',courier_invoice=$1,
       courier_booking_state='booking',courier_booking_error=NULL,updated_at=NOW()
       WHERE id=$2`,
      [booking.invoice, shipmentId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  let consignment;
  try {
    consignment = await createSteadfastOrder(booking);
  } catch (error) {
    const state = error.uncertain ? "needs_review" : "failed";
    await pool.query(
      `UPDATE cold_hub_shipments SET courier_booking_state=$1,courier_booking_error=$2,
       updated_at=NOW() WHERE id=$3 AND courier_invoice=$4 AND courier_booking_state='booking'`,
      [
        state,
        String(error.message || "SteadFast booking failed").slice(0, 500),
        shipmentId,
        booking.invoice,
      ],
    );
    return {
      error:
        state === "needs_review"
          ? `Booking outcome is uncertain. Check SteadFast for invoice ${booking.invoice} before retrying.`
          : String(error.message || "SteadFast booking failed"),
      status: error.code === "STEADFAST_API_ERROR" ? 502 : 400,
    };
  }

  const saveClient = await pool.connect();
  try {
    await saveClient.query("BEGIN");
    const current = await saveClient.query(
      `SELECT s.courier_booking_state,o.status AS order_status,o.user_id
       FROM cold_hub_shipments s JOIN orders o ON o.id=s.order_id
       WHERE s.id=$1 AND s.cold_hub_id=$2 FOR UPDATE OF s,o`,
      [shipmentId, coldHubId],
    );
    if (
      !current.rowCount ||
      current.rows[0].courier_booking_state !== "booking"
    ) {
      throw new Error("SteadFast booking could not be matched to its shipment");
    }
    const providerStatus = String(
      consignment.status || "in_review",
    ).toLowerCase();
    await saveClient.query(
      `UPDATE cold_hub_shipments SET courier_booking_state='booked',
       courier_consignment_id=$1,courier_tracking_code=$2,courier_status=$3,
       courier_booked_at=NOW(),courier_last_checked_at=NOW(),courier_booking_error=NULL,
       status='Ready for Delivery',ready_at=COALESCE(ready_at,NOW()),updated_at=NOW()
       WHERE id=$4`,
      [
        String(consignment.consignment_id),
        consignment.tracking_code,
        providerStatus,
        shipmentId,
      ],
    );
    await saveClient.query(
      `UPDATE orders SET status='Ready for Delivery',current_location='Cold Hub - awaiting courier pickup',
       tracking_number=$1,updated_at=NOW() WHERE id=$2`,
      [consignment.tracking_code, booking.orderId],
    );
    await recordOrderEvent(saveClient, {
      orderId: booking.orderId,
      oldStatus: current.rows[0].order_status,
      newStatus: "Ready for Delivery",
      actorRole: "cold_hub_employee",
      actorId: employeeId,
      location: "Cold Hub",
      note: `SteadFast parcel booked. Invoice ${booking.invoice}; tracking ${consignment.tracking_code}. Awaiting physical pickup.`,
    });
    await saveClient.query(
      `INSERT INTO cold_hub_notifications(user_id,shipment_id,title,message)
       VALUES($1,$2,'Courier parcel booked',$3)`,
      [
        current.rows[0].user_id,
        shipmentId,
        `SteadFast tracking code: ${consignment.tracking_code}`,
      ],
    );
    await saveClient.query("COMMIT");
    return {
      success: true,
      invoice: booking.invoice,
      trackingCode: consignment.tracking_code,
    };
  } catch (error) {
    await saveClient.query("ROLLBACK");
    await pool.query(
      `UPDATE cold_hub_shipments SET courier_booking_state='needs_review',
       courier_booking_error='Courier created parcel; local save failed. Reconcile by invoice.',updated_at=NOW()
       WHERE id=$1 AND courier_invoice=$2`,
      [shipmentId, booking.invoice],
    );
    throw error;
  } finally {
    saveClient.release();
  }
}

export async function confirmSteadfastPickup(
  shipmentId,
  coldHubId,
  employeeId,
  receiptImageUrl = null,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT s.courier_booking_state,s.courier_picked_up_at,s.courier_tracking_code,
              s.courier_invoice,o.id AS order_id,o.status AS order_status
       FROM cold_hub_shipments s JOIN orders o ON o.id=s.order_id
       WHERE s.id=$1 AND s.cold_hub_id=$2 FOR UPDATE OF s,o`,
      [shipmentId, coldHubId],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Shipment not found", status: 404 };
    }
    const shipment = result.rows[0];
    if (shipment.courier_booking_state !== "booked") {
      await client.query("ROLLBACK");
      return {
        error: "Book the SteadFast parcel before confirming pickup",
        status: 400,
      };
    }
    if (shipment.courier_picked_up_at) {
      await client.query("COMMIT");
      return { success: true, alreadyPickedUp: true };
    }
    await client.query(
      `INSERT INTO cold_hub_handoffs
       (shipment_id,employee_id,handoff_method,delivery_provider,
        shipment_or_parcel_reference,receipt_image_url,handoff_at)
       VALUES($1,$2,'Courier pickup confirmed','SteadFast',$3,$4,NOW())`,
      [
        shipmentId,
        employeeId,
        shipment.courier_tracking_code || shipment.courier_invoice,
        receiptImageUrl,
      ],
    );
    await client.query(
      `UPDATE cold_hub_shipments SET courier_picked_up_at=NOW(),handed_at=NOW(),
       status='Handed to Delivery System',updated_at=NOW() WHERE id=$1`,
      [shipmentId],
    );
    await client.query(
      `UPDATE orders SET status='Handed to Delivery System',current_location='SteadFast courier',updated_at=NOW()
       WHERE id=$1`,
      [shipment.order_id],
    );
    await recordOrderEvent(client, {
      orderId: shipment.order_id,
      oldStatus: shipment.order_status,
      newStatus: "Handed to Delivery System",
      actorRole: "cold_hub_employee",
      actorId: employeeId,
      location: "Cold Hub",
      note: "Cold Hub confirmed physical SteadFast pickup.",
      imageUrl: receiptImageUrl,
    });
    await client.query("COMMIT");
    return { success: true };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function findDueSteadfastShipments(limit = 25) {
  return pool.query(
    `SELECT id,courier_invoice FROM cold_hub_shipments
     WHERE courier_provider='steadfast' AND courier_booking_state IN ('booked','needs_review')
       AND (courier_status IS NULL OR courier_status NOT IN ('delivered','partial_delivered','cancelled'))
       AND (courier_last_checked_at IS NULL OR courier_last_checked_at < NOW()-INTERVAL '5 minutes')
     ORDER BY courier_last_checked_at NULLS FIRST,id LIMIT $1`,
    [limit],
  );
}

export async function syncSteadfastStatus(
  shipmentId,
  invoice,
  statusFetcher = getSteadfastStatusByInvoice,
) {
  let providerStatus;
  try {
    providerStatus = String(await statusFetcher(invoice))
      .trim()
      .toLowerCase();
  } catch (error) {
    await pool.query(
      `UPDATE cold_hub_shipments SET courier_last_checked_at=NOW(),
       courier_booking_error=$1,updated_at=NOW() WHERE id=$2 AND courier_invoice=$3`,
      [
        String(error.message || "Status check failed").slice(0, 500),
        shipmentId,
        invoice,
      ],
    );
    return { error: error.message };
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT s.courier_status,s.courier_booking_state,s.status AS shipment_status,
              o.id AS order_id,o.status AS order_status,o.user_id
       FROM cold_hub_shipments s JOIN orders o ON o.shipment_id=s.id
       WHERE s.id=$1 AND s.courier_invoice=$2 AND s.courier_booking_state IN ('booked','needs_review')
       FOR UPDATE OF s,o`,
      [shipmentId, invoice],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Booked parcel not found" };
    }
    const current = result.rows[0];
    const nextOrderStatus = providerOrderStatus(
      providerStatus,
      current.order_status,
    );
    const changed =
      current.courier_status !== providerStatus ||
      current.order_status !== nextOrderStatus;
    await client.query(
      `UPDATE cold_hub_shipments SET courier_booking_state='booked',courier_status=$1,
       courier_booked_at=COALESCE(courier_booked_at,NOW()),courier_last_checked_at=NOW(),
       courier_booking_error=NULL,status=$2,updated_at=NOW() WHERE id=$3`,
      [providerStatus, nextOrderStatus, shipmentId],
    );
    await client.query(
      `UPDATE orders SET status=$1,current_location=$2,updated_at=NOW() WHERE id=$3`,
      [nextOrderStatus, `SteadFast: ${providerStatus}`, current.order_id],
    );
    if (changed) {
      await recordOrderEvent(client, {
        orderId: current.order_id,
        oldStatus: current.order_status,
        newStatus: nextOrderStatus,
        actorRole: "steadfast",
        actorId: null,
        location: `SteadFast: ${providerStatus}`,
        note: `Courier status updated to ${providerStatus}.`,
      });
      await client.query(
        `INSERT INTO cold_hub_notifications(user_id,shipment_id,title,message)
         VALUES($1,$2,$3,$4)`,
        [
          current.user_id,
          shipmentId,
          nextOrderStatus === "Delivered"
            ? "Order delivered"
            : "Delivery status updated",
          `SteadFast status: ${providerStatus}`,
        ],
      );
    }
    await client.query("COMMIT");
    return { success: true, providerStatus, orderStatus: nextOrderStatus };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function syncDueSteadfastShipments(limit = 25) {
  if (!isSteadfastConfigured()) return { skipped: true, synced: 0 };
  const due = await findDueSteadfastShipments(limit);
  let synced = 0;
  for (const shipment of due.rows) {
    const result = await syncSteadfastStatus(
      shipment.id,
      shipment.courier_invoice,
    );
    if (result.success) synced += 1;
  }
  return { skipped: false, checked: due.rowCount, synced };
}
