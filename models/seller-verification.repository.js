import pool from "../config/database.js";

export function findAvailableHubs() {
  return pool.query(
    `SELECT id,hub_name,district,address FROM cold_hubs
     WHERE is_active=true AND is_verified=true ORDER BY hub_name,id`,
  );
}

export function findVerificationForSeller(userId) {
  return pool.query(
    `SELECT f.verification_status,f.verification_reason,f.verification_hub_id,f.verification_was_assigned,
            h.hub_name FROM farmers f LEFT JOIN cold_hubs h ON h.id=f.verification_hub_id
     WHERE f.user_id=$1`,
    [userId],
  );
}

export function findAuthorizedReviewer(userId) {
  return pool.query(
    `SELECT h.id,h.hub_name FROM cold_hubs h JOIN cold_hub_users cu ON cu.cold_hub_id=h.id
     JOIN users u ON u.id=cu.user_id
     WHERE cu.user_id=$1 AND cu.is_active=true AND h.is_active=true AND h.is_verified=true
       AND u.role='cold_hub_employee' AND u.is_suspended=false`,
    [userId],
  );
}

export function findHubApplications(hubId) {
  return pool.query(
    `SELECT f.id,f.farm_name,f.district,f.address,f.farm_size,f.products,f.experience,
            f.verification_status,f.verification_reason,f.verification_application_note,f.verification_revision,
            f.verification_submitted_at,f.verification_reviewed_at,
            u.name AS seller_name,u.email,u.phone
     FROM farmers f JOIN users u ON u.id=f.user_id
     WHERE f.verification_hub_id=$1
     ORDER BY CASE WHEN f.verification_status='pending' THEN 0 ELSE 1 END,
              f.verification_submitted_at DESC NULLS LAST,f.id DESC`,
    [hubId],
  );
}

export async function submitApplication(userId, hubId, note = "") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hub = await client.query(
      "SELECT id,hub_name FROM cold_hubs WHERE id=$1 AND is_active=true AND is_verified=true FOR SHARE",
      [hubId],
    );
    if (!hub.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Choose an active, approved Cold Hub", status: 400 };
    }
    const farm = await client.query(
      "SELECT * FROM farmers WHERE user_id=$1 FOR UPDATE",
      [userId],
    );
    if (!farm.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Create a shop first", status: 404 };
    }
    const current = farm.rows[0];
    if (
      current.verification_status === "approved" &&
      current.verification_hub_id === hubId
    ) {
      await client.query("ROLLBACK");
      return {
        error: "The seller is already verified with this Cold Hub",
        status: 409,
      };
    }
    const legacyApproved =
      current.verification_status === "approved" &&
      current.is_verified &&
      !current.verification_hub_id &&
      !current.verification_was_assigned;
    await client.query(
      `UPDATE farmers SET verification_hub_id=$1,verification_status=$2,verification_was_assigned=true,
      is_verified=$3,verification_reason=NULL,verification_application_note=$5,verification_submitted_at=NOW(),
       verification_reviewed_at=CASE WHEN $3 THEN verification_reviewed_at ELSE NULL END,
       verification_reviewed_by=CASE WHEN $3 THEN verification_reviewed_by ELSE NULL END,
       verification_revision=verification_revision+1,updated_at=NOW() WHERE id=$4`,
      [
        hubId,
        legacyApproved ? "approved" : "pending",
        legacyApproved,
        current.id,
        note || null,
      ],
    );
    await client.query(
      `INSERT INTO admin_audit_logs(admin_id,entity_type,entity_id,action,details)
       VALUES(NULL,'seller_verification',$1,$2,$3::jsonb)`,
      [
        current.id,
        legacyApproved ? "hub_assigned" : "submitted",
        JSON.stringify({
          actor_user_id: userId,
          hub_id: hubId,
          previous_hub_id: current.verification_hub_id,
        }),
      ],
    );
    if (!legacyApproved) {
      await client.query(
        `INSERT INTO auction_notifications(user_id,title,message)
         SELECT user_id,'Seller verification submitted',$2 FROM cold_hub_users
         WHERE cold_hub_id=$1 AND is_active=true`,
        [hubId, `${current.farm_name} submitted a verification application.`],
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

export async function reviewApplication(
  hubId,
  reviewerId,
  farmId,
  decision,
  reason,
  revision,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const reviewer = await client.query(
      `SELECT h.id FROM cold_hubs h JOIN cold_hub_users cu ON cu.cold_hub_id=h.id
       JOIN users u ON u.id=cu.user_id
       WHERE h.id=$1 AND cu.user_id=$2 AND h.is_active=true AND h.is_verified=true
         AND cu.is_active=true AND u.role='cold_hub_employee' AND u.is_suspended=false
       FOR SHARE OF h,cu,u`,
      [hubId, reviewerId],
    );
    if (!reviewer.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Cold Hub reviewer access is unavailable", status: 403 };
    }
    const farm = await client.query(
      "SELECT id,user_id,farm_name,verification_status,verification_revision FROM farmers WHERE id=$1 AND verification_hub_id=$2 FOR UPDATE",
      [farmId, hubId],
    );
    if (!farm.rowCount) {
      await client.query("ROLLBACK");
      return { error: "Application not found", status: 404 };
    }
    const current = farm.rows[0];
    const expectedStatus = decision === "revoke" ? "approved" : "pending";
    if (
      current.verification_status !== expectedStatus ||
      current.verification_revision !== revision
    ) {
      await client.query("ROLLBACK");
      return {
        error: "Application changed; reload before reviewing",
        status: 409,
      };
    }
    const status =
      decision === "approve"
        ? "approved"
        : decision === "reject"
          ? "rejected"
          : "revoked";
    await client.query(
      `UPDATE farmers SET verification_status=$1,is_verified=$2,verification_reason=$3,
       verification_reviewed_at=NOW(),verification_reviewed_by=$4,
       verification_revision=verification_revision+1,updated_at=NOW() WHERE id=$5`,
      [status, status === "approved", reason || null, reviewerId, farmId],
    );
    await client.query(
      `INSERT INTO admin_audit_logs(admin_id,entity_type,entity_id,action,details)
       VALUES($1,'seller_verification',$2,$3,$4::jsonb)`,
      [reviewerId, farmId, status, JSON.stringify({ hub_id: hubId, reason })],
    );
    await client.query(
      `INSERT INTO auction_notifications(user_id,title,message) VALUES($1,$2,$3)`,
      [
        current.user_id,
        `Seller verification ${status}`,
        `${current.farm_name}: verification ${status}.${reason ? ` Reason: ${reason}` : ""}`,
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

export function findHubsForAdmin() {
  return pool.query(
    `SELECT id,hub_name,owner_name,phone,district,address,license_details,certification_details,
          covered_delivery_areas,is_active,is_verified,created_at
     FROM cold_hubs ORDER BY is_verified ASC,created_at DESC`,
  );
}

export async function reviewHub(hubId, adminId, approve, reason) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const hub = await client.query(
      `UPDATE cold_hubs SET is_verified=$1,updated_at=NOW()
       WHERE id=$2 AND is_verified IS DISTINCT FROM $1 RETURNING user_id,hub_name`,
      [approve, hubId],
    );
    if (!hub.rowCount) {
      await client.query("ROLLBACK");
      return {
        error: "Cold Hub not found or already in that state",
        status: 409,
      };
    }
    await client.query(
      `INSERT INTO admin_audit_logs(admin_id,entity_type,entity_id,action,details)
       VALUES($1,'cold_hub',$2,$3,$4::jsonb)`,
      [
        adminId,
        hubId,
        approve ? "approved" : "revoked",
        JSON.stringify({ reason }),
      ],
    );
    if (hub.rows[0].user_id) {
      await client.query(
        "INSERT INTO auction_notifications(user_id,title,message) VALUES($1,$2,$3)",
        [
          hub.rows[0].user_id,
          `Cold Hub approval ${approve ? "granted" : "revoked"}`,
          `${hub.rows[0].hub_name}.${reason ? ` Reason: ${reason}` : ""}`,
        ],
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
