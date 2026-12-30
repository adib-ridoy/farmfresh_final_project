import pool from "../config/database.js";

async function recordAdminAudit(
  client,
  adminId,
  entityType,
  entityId,
  action,
  details = {},
) {
  await client.query(
    `INSERT INTO admin_audit_logs(admin_id,entity_type,entity_id,action,details)
     VALUES($1,$2,$3,$4,$5::jsonb)`,
    [adminId, entityType, entityId, action, JSON.stringify(details)],
  );
}

export async function suspendAuction(auctionId, adminId, reason = "") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const auction = await client.query(
      "SELECT id,status,approval_status FROM auctions WHERE id=$1 FOR UPDATE",
      [auctionId],
    );
    if (auction.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction not found", status: 404 };
    }
    if (!["live", "scheduled", "draft"].includes(auction.rows[0].status)) {
      await client.query("ROLLBACK");
      return {
        error: "Auction cannot be suspended in its current state",
        status: 400,
      };
    }
    await client.query(
      `UPDATE auctions SET suspended_from_status=status,status='suspended',
       suspended_at=NOW(),suspended_by=$1,suspension_reason=$2,updated_at=NOW()
       WHERE id=$3`,
      [adminId, reason.slice(0, 1000), auctionId],
    );
    await client.query(
      `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
       VALUES($1,$2,'suspended',$3::jsonb)`,
      [auctionId, adminId, JSON.stringify({ reason })],
    );
    await recordAdminAudit(client, adminId, "auction", auctionId, "suspended", {
      reason,
    });
    await client.query("COMMIT");
    return { success: true, status: "suspended" };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function resumeAuction(auctionId, adminId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const auction = await client.query(
      `SELECT id,suspended_from_status,starts_at,ends_at,approval_status
       FROM auctions WHERE id=$1 AND status='suspended' FOR UPDATE`,
      [auctionId],
    );
    if (auction.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Suspended auction not found", status: 404 };
    }
    const prior = auction.rows[0].suspended_from_status || "draft";
    let status = prior;
    if (
      prior === "scheduled" &&
      new Date(auction.rows[0].starts_at) <= new Date()
    ) {
      status = "live";
    }
    if (prior === "live" && auction.rows[0].approval_status !== "approved") {
      status = "draft";
    }
    await client.query(
      `UPDATE auctions SET status=$1,suspended_from_status=NULL,suspended_at=NULL,
       suspended_by=NULL,suspension_reason=NULL,updated_at=NOW() WHERE id=$2`,
      [status, auctionId],
    );
    await client.query(
      `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
       VALUES($1,$2,'resumed',$3::jsonb)`,
      [auctionId, adminId, JSON.stringify({ status })],
    );
    await recordAdminAudit(client, adminId, "auction", auctionId, "resumed", {
      status,
    });
    await client.query("COMMIT");
    return { success: true, status };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function adminCancelAuction(auctionId, adminId, reason = "") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const auction = await client.query(
      `SELECT id,status,farmer_id,product_id,quantity,reserved_quantity,
              highest_bidder_id,winner_order_id
       FROM auctions WHERE id=$1 FOR UPDATE`,
      [auctionId],
    );
    if (auction.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction not found", status: 404 };
    }
    const current = auction.rows[0];
    if (
      !["draft", "scheduled", "live", "suspended"].includes(current.status) ||
      current.winner_order_id
    ) {
      await client.query("ROLLBACK");
      return {
        error: "Auction cannot be cancelled in its current state",
        status: 400,
      };
    }
    if (current.product_id) {
      const toRestore =
        Number(current.reserved_quantity) || Number(current.quantity);
      await client.query(
        "UPDATE products SET stock_quantity=stock_quantity+$1,updated_at=NOW() WHERE id=$2",
        [toRestore, current.product_id],
      );
    }
    await client.query(
      `UPDATE auctions SET status='cancelled',reserved_quantity=0,cancelled_at=NOW(),
       suspended_from_status=NULL,suspended_at=NULL,suspended_by=NULL,suspension_reason=NULL,
       updated_at=NOW() WHERE id=$1`,
      [auctionId],
    );
    await client.query(
      `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
       VALUES($1,$2,'admin_cancelled',$3::jsonb)`,
      [auctionId, adminId, JSON.stringify({ reason })],
    );
    await recordAdminAudit(client, adminId, "auction", auctionId, "cancelled", {
      reason,
    });
    const seller = await client.query(
      "SELECT user_id FROM farmers WHERE id=$1",
      [current.farmer_id],
    );
    for (const userId of [
      seller.rows[0]?.user_id,
      current.highest_bidder_id,
    ].filter(Boolean)) {
      await client.query(
        `INSERT INTO auction_notifications(user_id,auction_id,title,message)
         VALUES($1,$2,'Auction cancelled','An administrator cancelled this auction.')`,
        [userId, auctionId],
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

export async function suspendUserAccount(
  userId,
  adminId,
  suspended,
  reason = "",
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const user = await client.query(
      `UPDATE users SET is_suspended=$1,suspended_at=CASE WHEN $1 THEN NOW() ELSE NULL END,
       suspension_reason=CASE WHEN $1 THEN $2 ELSE NULL END,updated_at=NOW()
       WHERE id=$3 AND role<>'admin' RETURNING id,role,is_suspended`,
      [suspended, reason.slice(0, 1000), userId],
    );
    if (user.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Account not found or cannot be suspended", status: 404 };
    }
    await recordAdminAudit(
      client,
      adminId,
      "user",
      userId,
      suspended ? "suspended" : "unsuspended",
      { reason },
    );
    await client.query("COMMIT");
    return { success: true, isSuspended: user.rows[0].is_suspended };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function reviewAuctionBidFlag(
  flagId,
  adminId,
  action,
  details = "",
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const flag = await client.query(
      `UPDATE auction_bid_flags SET status=$1,reviewed_by=$2,reviewed_at=NOW()
       WHERE id=$3 AND status='pending' RETURNING auction_id,bid_id,user_id`,
      [action === "suspend" ? "actioned" : "dismissed", adminId, flagId],
    );
    if (flag.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Pending bid flag not found", status: 404 };
    }
    if (action === "suspend") {
      const user = await client.query(
        `UPDATE users SET is_suspended=TRUE,suspended_at=NOW(),suspension_reason=$1,
         updated_at=NOW() WHERE id=$2 AND role<>'admin' RETURNING id`,
        [
          details.slice(0, 1000) || "Suspicious auction bidding",
          flag.rows[0].user_id,
        ],
      );
      if (user.rowCount === 0) {
        await client.query("ROLLBACK");
        return { error: "Account cannot be suspended", status: 400 };
      }
    }
    await recordAdminAudit(client, adminId, "bid_flag", flagId, action, {
      auctionId: flag.rows[0].auction_id,
      bidId: flag.rows[0].bid_id,
      userId: flag.rows[0].user_id,
      details,
    });
    await client.query("COMMIT");
    return { success: true, userId: Number(flag.rows[0].user_id) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function findAuctionDiscovery(filters = {}) {
  const values = [];
  const clauses = [
    "(a.status IN ('live','scheduled','ended','cancelled') OR a.approval_status='rejected')",
  ];
  const bind = (value) => {
    values.push(value);
    return `$${values.length}`;
  };
  const status = filters.status === "scheduled" ? "upcoming" : filters.status;
  if (status === "live") clauses.push("a.status='live' AND a.ends_at>NOW()");
  else if (status === "upcoming") {
    clauses.push("a.status='scheduled' AND a.approval_status='approved'");
  } else if (status === "ended") clauses.push("a.status='ended'");
  else if (status === "cancelled") {
    clauses.push("a.status='cancelled' AND a.approval_status<>'rejected'");
  } else if (status === "rejected")
    clauses.push("a.approval_status='rejected'");

  if (filters.query) {
    const query = bind(`%${filters.query}%`);
    clauses.push(
      `(a.title ILIKE ${query} OR COALESCE(a.category,'') ILIKE ${query})`,
    );
  }
  if (filters.category) {
    clauses.push(
      `LOWER(COALESCE(a.category,''))=LOWER(${bind(filters.category)})`,
    );
  }
  if (filters.district) {
    clauses.push(
      `LOWER(COALESCE(f.district,''))=LOWER(${bind(filters.district)})`,
    );
  }
  if (filters.featuredOnly) {
    clauses.push("a.is_featured=TRUE AND a.status IN ('live','scheduled')");
  }

  const sortOrders = {
    end_time: "a.ends_at ASC,a.id DESC",
    bid_count: "a.total_bids DESC,a.ends_at ASC",
    newest: "a.created_at DESC,a.id DESC",
  };
  const recommendedOrder =
    "a.is_featured DESC,CASE WHEN a.status='live' THEN 0 WHEN a.status='scheduled' THEN 1 WHEN a.status='ended' THEN 2 ELSE 3 END,a.ends_at ASC,a.created_at DESC";
  const orderBy = sortOrders[filters.sort] || recommendedOrder;
  const where = clauses.join(" AND ");
  const count = await pool.query(
    `SELECT COUNT(*)::int AS total
     FROM auctions a JOIN farmers f ON f.id=a.farmer_id
     WHERE ${where}`,
    values,
  );
  const limit = Math.max(
    1,
    Math.min(Number.parseInt(filters.limit, 10) || 12, 50),
  );
  const offset = Math.max(Number.parseInt(filters.offset, 10) || 0, 0);
  const result = await pool.query(
    `SELECT a.*,f.farm_name,f.district,
            CASE WHEN a.highest_bidder_id IS NULL THEN NULL ELSE 'Anonymous bidder' END AS highest_bidder_name
     FROM auctions a JOIN farmers f ON f.id=a.farmer_id
     WHERE ${where}
    ORDER BY ${orderBy}
     LIMIT ${bind(limit)} OFFSET ${bind(offset)}`,
    values,
  );
  return { ...result, totalCount: count.rows[0].total };
}

export function findAuctions(status) {
  return findAuctionDiscovery({ status });
}

export async function setAuctionFeatured(auctionId, isFeatured) {
  const result = await pool.query(
    `UPDATE auctions SET is_featured=$2,updated_at=NOW()
     WHERE id=$1 AND ($2=FALSE OR (approval_status='approved' AND status IN ('live','scheduled')))
     RETURNING id,is_featured`,
    [auctionId, isFeatured],
  );
  return result.rowCount
    ? { success: true, isFeatured: result.rows[0].is_featured }
    : {
        error: "Only approved live or upcoming auctions can be featured",
        status: 400,
      };
}

export function findAdminAuctions() {
  return pool.query(
    `SELECT a.id,a.title,a.status,a.approval_status,a.is_featured,
            a.starts_at,a.ends_at,a.total_bids,a.current_bid,a.reserve_price,
            a.winner_id,a.winner_price,a.suspended_from_status,a.suspension_reason,
            f.farm_name,u.name AS seller_name
     FROM auctions a JOIN farmers f ON f.id=a.farmer_id
     JOIN users u ON u.id=f.user_id
     ORDER BY CASE WHEN a.status='suspended' THEN 0
                   WHEN a.approval_status='pending' THEN 1
                   WHEN a.status IN ('live','scheduled') THEN 2 ELSE 3 END,
              a.created_at DESC`,
  );
}

export function findAuctionEventHistory(auctionId, limit = 500) {
  return pool.query(
    `SELECT e.id,e.user_id,e.event_type,e.event_data,e.created_at,u.name AS actor_name
     FROM auction_events e LEFT JOIN users u ON u.id=e.user_id
     WHERE e.auction_id=$1 ORDER BY e.created_at DESC,e.id DESC LIMIT $2`,
    [auctionId, Math.max(1, Math.min(Number.parseInt(limit, 10) || 500, 1000))],
  );
}

export function findAuctionBidAudit(auctionId) {
  return pool.query(
    `SELECT b.id AS bid_id,b.bid_time,b.bid_amount,b.user_id,u.name AS bidder_name,
            u.email AS bidder_email,f.reason AS flag_reason,f.status AS flag_status
     FROM bids b JOIN users u ON u.id=b.user_id
     LEFT JOIN auction_bid_flags f ON f.bid_id=b.id
     WHERE b.auction_id=$1 ORDER BY b.bid_time ASC,b.id ASC`,
    [auctionId],
  );
}

export function findPendingAuctionBidFlags() {
  return pool.query(
    `SELECT f.id,f.reason,f.status,f.created_at,f.auction_id,f.bid_id,
            a.title AS auction_title,b.bid_amount,b.bid_time,u.id AS user_id,u.name AS bidder_name
     FROM auction_bid_flags f
     JOIN auctions a ON a.id=f.auction_id
     JOIN bids b ON b.id=f.bid_id
     JOIN users u ON u.id=f.user_id
     WHERE f.status='pending'
     ORDER BY f.created_at ASC`,
  );
}

export function findAdminAuditLog(limit = 100) {
  return pool.query(
    `SELECT l.*,u.name AS admin_name
     FROM admin_audit_logs l LEFT JOIN users u ON u.id=l.admin_id
     ORDER BY l.created_at DESC,l.id DESC LIMIT $1`,
    [Math.max(1, Math.min(Number.parseInt(limit, 10) || 100, 500))],
  );
}

export function findManageableAccounts() {
  return pool.query(
    `SELECT id,name,email,role,is_suspended,suspended_at,suspension_reason
     FROM users WHERE role<>'admin' ORDER BY is_suspended DESC,created_at DESC LIMIT 500`,
  );
}

export async function findAuctionDiscoveryFacets() {
  const [categories, districts] = await Promise.all([
    pool.query(
      `SELECT DISTINCT a.category FROM auctions a
       WHERE a.category IS NOT NULL AND a.category<>''
         AND (a.status IN ('live','scheduled','ended','cancelled') OR a.approval_status='rejected')
       ORDER BY a.category`,
    ),
    pool.query(
      `SELECT DISTINCT f.district FROM auctions a JOIN farmers f ON f.id=a.farmer_id
       WHERE f.district IS NOT NULL AND f.district<>''
         AND (a.status IN ('live','scheduled','ended','cancelled') OR a.approval_status='rejected')
       ORDER BY f.district`,
    ),
  ]);
  return {
    categories: categories.rows.map((row) => row.category),
    districts: districts.rows.map((row) => row.district),
  };
}

export async function findHomeAuctionSections() {
  const [featured, live, upcoming, ended] = await Promise.all([
    findAuctionDiscovery({ featuredOnly: true, limit: 3, sort: "end_time" }),
    findAuctionDiscovery({ status: "live", limit: 4, sort: "end_time" }),
    findAuctionDiscovery({ status: "upcoming", limit: 4, sort: "end_time" }),
    findAuctionDiscovery({ status: "ended", limit: 3, sort: "newest" }),
  ]);
  const featuredIds = new Set(featured.rows.map((auction) => auction.id));
  return {
    featuredAuctions: featured.rows,
    liveAuctions: live.rows.filter((auction) => !featuredIds.has(auction.id)),
    upcomingAuctions: upcoming.rows.filter(
      (auction) => !featuredIds.has(auction.id),
    ),
    endedAuctions: ended.rows,
  };
}

export function findAuctionById(id) {
  return pool.query(
    `SELECT a.*,f.user_id AS farmer_user_id,f.farm_name,f.location,f.district,
        CASE WHEN a.highest_bidder_id IS NULL THEN NULL ELSE 'Anonymous bidder' END AS highest_bidder_name,
        w.payment_status AS winner_payment_status,w.payment_deadline,w.order_id
     FROM auctions a
     JOIN farmers f ON f.id = a.farmer_id
     LEFT JOIN auction_winners w ON w.auction_id=a.id
     WHERE a.id = $1`,
    [id],
  );
}

export function findAuctionBids(id, limit = 50) {
  return pool.query(
    `SELECT b.id, b.bid_amount, b.bid_time, 'Anonymous bidder' AS bidder_name
     FROM bids b
     WHERE b.auction_id = $1
     ORDER BY b.bid_amount DESC, b.bid_time ASC, b.id ASC
     LIMIT $2`,
    [id, limit],
  );
}

export function findAuctionMessages(id, { beforeId = null, limit = 50 } = {}) {
  const pageSize = Math.max(1, Math.min(Number.parseInt(limit, 10) || 50, 50));
  const cursor =
    beforeId !== null &&
    beforeId !== undefined &&
    Number.isInteger(Number(beforeId))
      ? Number(beforeId)
      : null;
  return pool.query(
    `SELECT page.id,page.message,page.created_at,page.user_name,page.is_deleted
     FROM (
       SELECT m.id,
              CASE WHEN m.is_deleted THEN '[Message removed by moderator]' ELSE m.message END AS message,
              m.created_at,u.name AS user_name,m.is_deleted
       FROM auction_messages m JOIN users u ON u.id=m.user_id
       WHERE m.auction_id=$1 AND ($2::integer IS NULL OR m.id<$2)
       ORDER BY m.id DESC LIMIT $3
     ) page
     ORDER BY page.id ASC`,
    [id, cursor, pageSize + 1],
  );
}

export async function findWinningAuctions(userId) {
  return pool.query(
    `SELECT DISTINCT ON (a.id)
            a.id,a.title,a.status,a.quantity,a.unit,a.current_bid,a.starts_at,a.ends_at,
            a.image_url,a.winner_price,
            w.payment_status,w.payment_deadline,w.order_id,
            f.farm_name
     FROM auctions a
     JOIN farmers f ON f.id=a.farmer_id
     LEFT JOIN auction_winners w ON w.auction_id=a.id
     WHERE w.winner_id=$1 OR (w.id IS NULL AND a.winner_id=$1)
     ORDER BY a.id DESC,a.ends_at DESC`,
    [userId],
  );
}

export async function findAttendedAuctions(userId) {
  return pool.query(
    `SELECT a.id,a.title,a.status,a.quantity,a.unit,a.current_bid,a.starts_at,
            a.ends_at,a.image_url,a.highest_bidder_id,f.farm_name,
            CASE WHEN a.status='live' THEN 0
                 WHEN a.status='scheduled' THEN 1
                 ELSE 2 END AS status_rank
     FROM auctions a
     JOIN farmers f ON f.id=a.farmer_id
     WHERE (
       EXISTS (SELECT 1 FROM bids b WHERE b.auction_id=a.id AND b.user_id=$1)
       OR EXISTS (SELECT 1 FROM auction_participants p WHERE p.auction_id=a.id AND p.user_id=$1)
     )
     AND NOT EXISTS (
       SELECT 1 FROM auction_winners w
       WHERE w.auction_id=a.id AND w.winner_id=$1
     )
     AND NOT (
       a.status='ended'
       AND EXISTS (SELECT 1 FROM bids b WHERE b.auction_id=a.id AND b.user_id=$1)
     )
     ORDER BY status_rank ASC,a.ends_at DESC,a.id DESC`,
    [userId],
  );
}

export function findLostAuctions(userId) {
  return pool.query(
    `SELECT DISTINCT a.id,a.title,a.status,a.quantity,a.unit,a.current_bid,
            a.winner_price,a.starts_at,a.ends_at,a.image_url,f.farm_name,
            (SELECT MAX(b.bid_amount) FROM bids b
             WHERE b.auction_id=a.id AND b.user_id=$1) AS my_highest_bid
     FROM auctions a JOIN farmers f ON f.id=a.farmer_id
    WHERE a.status='ended'
       AND a.winner_id IS DISTINCT FROM $1
       AND EXISTS (SELECT 1 FROM bids b WHERE b.auction_id=a.id AND b.user_id=$1)
     ORDER BY a.ends_at DESC,a.id DESC`,
    [userId],
  );
}

export function findActiveBidAuctions(userId) {
  return pool.query(
    `SELECT a.id,a.title,a.status,a.quantity,a.unit,a.current_bid,a.starts_at,a.ends_at,
            a.image_url,a.total_bids,f.farm_name,
            MAX(b.bid_amount) AS my_highest_bid,MAX(b.bid_time) AS my_last_bid_at
     FROM auctions a JOIN farmers f ON f.id=a.farmer_id
     JOIN bids b ON b.auction_id=a.id AND b.user_id=$1
     WHERE a.status='live' AND a.ends_at>NOW()
     GROUP BY a.id,f.farm_name
     ORDER BY a.ends_at ASC,a.id DESC`,
    [userId],
  );
}

export function findSellerAuctionDashboard(farmerId) {
  return pool.query(
    `SELECT a.*,w.payment_status,w.payment_deadline,w.order_id,
            COALESCE((
              SELECT json_agg(json_build_object('bid_amount',recent.bid_amount,'bid_time',recent.bid_time)
                              ORDER BY recent.bid_time DESC,recent.id DESC)
              FROM (
                SELECT id,bid_amount,bid_time FROM bids WHERE auction_id=a.id
                ORDER BY bid_time DESC,id DESC LIMIT 5
              ) recent
            ),'[]'::json) AS recent_bids
     FROM auctions a
     LEFT JOIN auction_winners w ON w.auction_id=a.id
     WHERE a.farmer_id=$1
     ORDER BY a.created_at DESC,a.id DESC`,
    [farmerId],
  );
}

export function findSellerAuctionStatusTotals(farmerId) {
  return pool.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status='draft' AND approval_status='pending')::int AS pending,
            COUNT(*) FILTER (WHERE status='live')::int AS live,
            COUNT(*) FILTER (WHERE status='scheduled')::int AS upcoming,
            COUNT(*) FILTER (WHERE status='ended')::int AS ended,
            COUNT(*) FILTER (WHERE status='cancelled' AND approval_status<>'rejected')::int AS cancelled,
            COUNT(*) FILTER (WHERE approval_status='rejected')::int AS rejected
     FROM auctions WHERE farmer_id=$1`,
    [farmerId],
  );
}

export function findAuctionNotifications(userId, limit = 100) {
  return pool.query(
    `SELECT n.id,n.auction_id,n.title,n.message,n.is_read,n.created_at,a.title AS auction_title
     FROM auction_notifications n
     LEFT JOIN auctions a ON a.id=n.auction_id
     WHERE n.user_id=$1
     ORDER BY n.created_at DESC,n.id DESC
     LIMIT $2`,
    [userId, Math.max(1, Math.min(Number.parseInt(limit, 10) || 100, 200))],
  );
}

export function countUnreadAuctionNotifications(userId) {
  return pool.query(
    "SELECT COUNT(*)::int AS count FROM auction_notifications WHERE user_id=$1 AND is_read=FALSE",
    [userId],
  );
}

export function markAllAuctionNotificationsRead(userId) {
  return pool.query(
    "UPDATE auction_notifications SET is_read=TRUE WHERE user_id=$1 AND is_read=FALSE RETURNING id",
    [userId],
  );
}

export async function findFarmerId(userId) {
  return pool.query("SELECT id FROM farmers WHERE user_id = $1", [userId]);
}

export async function findFarmerProducts(farmerId) {
  return pool.query(
    `SELECT id, name, category, stock_quantity, unit, image_url
     FROM products WHERE farmer_id = $1 AND stock_quantity > 0
     ORDER BY created_at DESC`,
    [farmerId],
  );
}

export async function createAuction(farmerId, values) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    if (values.productId) {
      const stock = await client.query(
        `SELECT stock_quantity FROM products WHERE id=$1 AND farmer_id=$2 FOR UPDATE`,
        [values.productId, farmerId],
      );
      if (stock.rowCount === 0) {
        await client.query("ROLLBACK");
        return null;
      }
      if (Number(stock.rows[0].stock_quantity) < Number(values.quantity)) {
        await client.query("ROLLBACK");
        const error = new Error("Auction quantity exceeds product stock");
        error.statusCode = 400;
        throw error;
      }
      await client.query(
        `UPDATE products SET stock_quantity=stock_quantity-$1,updated_at=NOW() WHERE id=$2`,
        [values.quantity, values.productId],
      );
    }

    const result = await client.query(
      `INSERT INTO auctions
     (farmer_id, product_id, title, description, category, quantity, reserved_quantity, unit,
      image_url, starting_price, reserve_price, minimum_increment,
      delivery_location, registration_starts_at, starts_at, ends_at, original_ends_at,
      status, approval_status, anti_sniping_minutes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
     RETURNING id`,
      [
        farmerId,
        values.productId || null,
        values.title,
        values.description || null,
        values.category || null,
        values.quantity,
        values.quantity,
        values.unit,
        values.imageUrl || null,
        values.startingPrice,
        values.reservePrice || null,
        values.minimumIncrement,
        values.deliveryLocation || null,
        values.registrationStartsAt,
        values.startsAt,
        values.endsAt,
        values.endsAt,
        values.status,
        "pending",
        values.antiSnipingMinutes,
      ],
    );
    await client.query(
      `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
       VALUES($1,$2,'created',$3::jsonb)`,
      [
        result.rows[0].id,
        (
          await client.query("SELECT user_id FROM farmers WHERE id=$1", [
            farmerId,
          ])
        ).rows[0].user_id,
        JSON.stringify({ status: values.status }),
      ],
    );
    await client.query("COMMIT");
    return result.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function placeBid(
  auctionId,
  userId,
  bidAmount,
  idempotencyKey = null,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const auctionRes = await client.query(
      `SELECT * FROM auctions WHERE id = $1 FOR UPDATE`,
      [auctionId],
    );
    if (auctionRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction not found", status: 404 };
    }

    const auction = auctionRes.rows[0];
    if (idempotencyKey) {
      const priorBid = await client.query(
        `SELECT b.id,b.bid_amount,a.ends_at FROM bids b
         JOIN auctions a ON a.id=b.auction_id
         WHERE b.auction_id=$1 AND b.user_id=$2 AND b.idempotency_key=$3`,
        [auctionId, userId, idempotencyKey],
      );
      if (priorBid.rowCount > 0) {
        if (Number(priorBid.rows[0].bid_amount) !== Number(bidAmount)) {
          await client.query("ROLLBACK");
          return {
            error: "Idempotency key was already used for another bid",
            status: 409,
          };
        }
        await client.query("COMMIT");
        return {
          success: true,
          bidAmount: Number(priorBid.rows[0].bid_amount),
          endsAt: priorBid.rows[0].ends_at,
          idempotentReplay: true,
        };
      }
    }
    if (auction.status !== "live") {
      await client.query("ROLLBACK");
      return { error: "Auction is not live", status: 400 };
    }
    if (auction.farmer_id) {
      const farmer = await client.query(
        "SELECT user_id FROM farmers WHERE id = $1",
        [auction.farmer_id],
      );
      if (farmer.rows[0]?.user_id === userId) {
        await client.query("ROLLBACK");
        return { error: "Seller cannot bid on their own auction", status: 403 };
      }
    }

    const minimum = Math.max(
      Number(auction.starting_price),
      Number(auction.current_bid) + Number(auction.minimum_increment),
      Number(auction.reserve_price || 0),
    );
    if (Number(bidAmount) < minimum) {
      await client.query("ROLLBACK");
      return { error: `Minimum bid is ${minimum}`, status: 400 };
    }

    const recentBidCount = await client.query(
      `SELECT COUNT(*)::int AS count FROM bids
       WHERE auction_id=$1 AND user_id=$2
         AND bid_time >= clock_timestamp()-INTERVAL '1 minute'`,
      [auctionId, userId],
    );
    const suspiciousReasons = [];
    if (recentBidCount.rows[0].count >= 4) {
      suspiciousReasons.push("repeated_bids_within_one_minute");
    }
    const priceMultiple = Math.max(
      Number(auction.current_bid) * 5,
      Number(auction.starting_price) * 10,
    );
    if (Number(bidAmount) >= priceMultiple) {
      suspiciousReasons.push("unusually_large_bid_jump");
    }

    const bidResult = await client.query(
      `INSERT INTO bids (auction_id,user_id,bid_amount,bid_time,idempotency_key)
       VALUES ($1,$2,$3,clock_timestamp(),$4)
       RETURNING id, bid_time`,
      [auctionId, userId, bidAmount, idempotencyKey],
    );
    const timing = await client.query(
      `SELECT b.bid_time < a.ends_at AS before_end
       FROM bids b JOIN auctions a ON a.id=b.auction_id
       WHERE b.id=$1`,
      [bidResult.rows[0].id],
    );
    if (!timing.rows[0]?.before_end) {
      await client.query("ROLLBACK");
      return { error: "Auction has ended", status: 400 };
    }
    const placedAt = bidResult.rows[0].bid_time;

    let newEnd = new Date(auction.ends_at);
    const windowMinutes = Number(auction.anti_sniping_minutes);
    const reserveReached =
      auction.reserve_price !== null &&
      Number(bidAmount) >= Number(auction.reserve_price);
    const remainingMs = newEnd.getTime() - new Date(placedAt).getTime();
    if (
      windowMinutes > 0 &&
      !reserveReached &&
      remainingMs > 0 &&
      remainingMs <= windowMinutes * 60000
    ) {
      const originalEnd = new Date(auction.original_ends_at || auction.ends_at);
      const maxEnd = new Date(
        originalEnd.getTime() +
          Number(auction.anti_sniping_max_extension_minutes) * 60000,
      );
      const candidateEnd = new Date(
        new Date(placedAt).getTime() + windowMinutes * 60000,
      );
      const boundedEnd = new Date(
        Math.min(candidateEnd.getTime(), maxEnd.getTime()),
      );
      if (boundedEnd > newEnd) newEnd = boundedEnd;
    }

    const updatedAuction = await client.query(
      `UPDATE auctions
       SET current_bid = $1, highest_bidder_id = $2, total_bids = total_bids + 1,
           ends_at = $3, status = 'live', updated_at = NOW()
       WHERE id = $4 AND status = 'live'
       RETURNING ends_at`,
      [bidAmount, userId, newEnd, auctionId],
    );
    if (updatedAuction.rowCount === 0) {
      await client.query("ROLLBACK");
      return {
        error: "Auction status changed before the bid was applied",
        status: 400,
      };
    }
    await client.query(
      `INSERT INTO auction_participants (auction_id, user_id)
       VALUES ($1,$2)
       ON CONFLICT (auction_id,user_id) DO NOTHING`,
      [auctionId, userId],
    );
    await client.query(
      `INSERT INTO auction_events (auction_id,user_id,event_type,event_data)
       VALUES ($1,$2,'bid',$3::jsonb)`,
      [auctionId, userId, JSON.stringify({ amount: Number(bidAmount) })],
    );
    if (suspiciousReasons.length) {
      await client.query(
        `INSERT INTO auction_bid_flags(auction_id,bid_id,user_id,reason)
         VALUES($1,$2,$3,$4)`,
        [auctionId, bidResult.rows[0].id, userId, suspiciousReasons.join(",")],
      );
      await client.query(
        `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
         VALUES($1,$2,'suspicious_bid',$3::jsonb)`,
        [
          auctionId,
          userId,
          JSON.stringify({
            bidId: bidResult.rows[0].id,
            reasons: suspiciousReasons,
          }),
        ],
      );
    }
    await client.query("COMMIT");

    return {
      success: true,
      bidAmount: Number(bidAmount),
      endsAt: updatedAuction.rows[0].ends_at,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function postAuctionMessage(auctionId, userId, message) {
  const cleanMessage = String(message || "").trim();
  if (!cleanMessage || cleanMessage.length > 500) {
    return { error: "Message must be 1-500 characters", status: 400 };
  }
  const contactDetails =
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:https?:\/\/|www\.)\S+|(?:\+?\d[\d\s().-]{7,}\d)/i;
  if (contactDetails.test(cleanMessage)) {
    return {
      error: "Sharing contact details or external links is not allowed",
      status: 400,
    };
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const auction = await client.query(
      "SELECT status FROM auctions WHERE id=$1 FOR UPDATE",
      [auctionId],
    );
    if (auction.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction not found", status: 404 };
    }
    if (auction.rows[0].status !== "live") {
      await client.query("ROLLBACK");
      return { error: "Auction chat is unavailable", status: 400 };
    }
    const beforeEnd = await client.query(
      "SELECT ends_at > clock_timestamp() AS open FROM auctions WHERE id=$1",
      [auctionId],
    );
    if (!beforeEnd.rows[0].open) {
      await client.query("ROLLBACK");
      return { error: "Auction chat has ended", status: 400 };
    }
    const result = await client.query(
      `INSERT INTO auction_messages (auction_id,user_id,message)
       VALUES ($1,$2,$3) RETURNING id,created_at`,
      [auctionId, userId, cleanMessage],
    );
    await client.query("COMMIT");
    return { success: true, message: result.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function reportAuctionMessage(
  auctionId,
  messageId,
  userId,
  reason = "",
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const message = await client.query(
      `SELECT id FROM auction_messages
       WHERE id=$1 AND auction_id=$2 AND is_deleted=FALSE FOR SHARE`,
      [messageId, auctionId],
    );
    if (message.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Message not found", status: 404 };
    }
    const report = await client.query(
      `INSERT INTO auction_message_reports(auction_id,message_id,reporter_id,reason)
       VALUES($1,$2,$3,$4) ON CONFLICT(message_id,reporter_id) DO NOTHING
       RETURNING id`,
      [auctionId, messageId, userId, reason],
    );
    if (report.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "You have already reported this message", status: 409 };
    }
    await client.query(
      `INSERT INTO auction_chat_moderation_logs
       (auction_id,message_id,actor_id,action,details)
       VALUES($1,$2,$3,'message_reported',$4)`,
      [auctionId, messageId, userId, reason],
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

export async function moderateAuctionMessage(auctionId, messageId, adminId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const message = await client.query(
      `UPDATE auction_messages SET is_deleted=TRUE,deleted_at=NOW(),deleted_by=$3
       WHERE id=$1 AND auction_id=$2 AND is_deleted=FALSE
       RETURNING id,auction_id`,
      [messageId, auctionId, adminId],
    );
    if (message.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Message not found or already removed", status: 404 };
    }
    await client.query(
      `UPDATE auction_message_reports
       SET status='resolved',reviewed_by=$1,reviewed_at=NOW()
       WHERE message_id=$2 AND status='pending'`,
      [adminId, messageId],
    );
    await client.query(
      `INSERT INTO auction_chat_moderation_logs
       (auction_id,message_id,actor_id,action,details)
       VALUES($1,$2,$3,'message_deleted','Removed by administrator')`,
      [auctionId, messageId, adminId],
    );
    await client.query("COMMIT");
    return {
      success: true,
      auctionId: Number(message.rows[0].auction_id),
      messageId: Number(messageId),
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function resolveAuctionMessageReport(reportId, adminId, decision) {
  const status = decision === "dismiss" ? "dismissed" : "resolved";
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const report = await client.query(
      `UPDATE auction_message_reports
       SET status=$1,reviewed_by=$2,reviewed_at=NOW()
       WHERE id=$3 AND status='pending'
       RETURNING id,auction_id,message_id`,
      [status, adminId, reportId],
    );
    if (report.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Pending report not found", status: 404 };
    }
    await client.query(
      `INSERT INTO auction_chat_moderation_logs
       (auction_id,message_id,actor_id,action,details)
       VALUES($1,$2,$3,$4,$5)`,
      [
        report.rows[0].auction_id,
        report.rows[0].message_id,
        adminId,
        `report_${status}`,
        "Report reviewed",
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

export function findPendingAuctionMessageReports() {
  return pool.query(
    `SELECT r.id AS report_id,r.auction_id,r.message_id,r.reason,r.created_at,
            reporter.name AS reporter_name,a.title AS auction_title,
            m.message,m.is_deleted
     FROM auction_message_reports r
     JOIN users reporter ON reporter.id=r.reporter_id
     JOIN auctions a ON a.id=r.auction_id
     JOIN auction_messages m ON m.id=r.message_id
     WHERE r.status='pending'
     ORDER BY r.created_at ASC`,
  );
}

export function findAuctionChatModerationLogs(limit = 50) {
  return pool.query(
    `SELECT l.*,u.name AS actor_name
     FROM auction_chat_moderation_logs l
     LEFT JOIN users u ON u.id=l.actor_id
     ORDER BY l.created_at DESC LIMIT $1`,
    [Math.max(1, Math.min(Number.parseInt(limit, 10) || 50, 100))],
  );
}

export async function runAuctionLifecycle() {
  const client = await pool.connect();
  let advisoryLockHeld = false;
  try {
    const lock = await client.query(
      "SELECT pg_try_advisory_lock(1947110001) AS acquired",
    );
    if (!lock.rows[0].acquired) {
      return [];
    }
    advisoryLockHeld = true;

    await client.query("BEGIN");

    const started = await client.query(
      `UPDATE auctions SET status='live', updated_at=NOW()
       WHERE status='scheduled' AND approval_status='approved'
         AND starts_at<=NOW() AND ends_at>NOW()
       RETURNING id`,
    );
    for (const auction of started.rows) {
      await client.query(
        `INSERT INTO auction_events(auction_id,event_type,event_data)
         VALUES($1,'started','{"status":"live","source":"scheduler"}'::jsonb)`,
        [auction.id],
      );
    }

    const expiredRes = await client.query(
      `SELECT * FROM auctions
       WHERE status='live' AND ends_at<=NOW()
       FOR UPDATE`,
    );

    for (const auction of expiredRes.rows) {
      const winnerRes = await client.query(
        `SELECT user_id,bid_amount FROM bids
         WHERE auction_id=$1
         ORDER BY bid_amount DESC,bid_time ASC,id ASC
         LIMIT 1`,
        [auction.id],
      );
      const winner = winnerRes.rows[0];

      if (
        winner &&
        (!auction.reserve_price ||
          Number(winner.bid_amount) >= Number(auction.reserve_price))
      ) {
        await client.query(
          `UPDATE auctions
           SET status='ended',winner_id=$1,winner_price=$2,updated_at=NOW()
           WHERE id=$3`,
          [winner.user_id, winner.bid_amount, auction.id],
        );
        const winnerResInsert = await client.query(
          `INSERT INTO auction_winners
           (auction_id,winner_id,winning_bid,payment_status,payment_deadline)
           VALUES ($1,$2,$3,'pending',NOW()+INTERVAL '24 hours')
           ON CONFLICT (auction_id) DO NOTHING
           RETURNING id`,
          [auction.id, winner.user_id, winner.bid_amount],
        );
        if (winnerResInsert.rowCount > 0) {
          await client.query(
            `INSERT INTO auction_notifications (user_id,auction_id,title,message)
             VALUES ($1,$2,'Auction won','You won the auction. Create your order before the payment deadline.')`,
            [winner.user_id, auction.id],
          );
        }
        const sellerUser = await client.query(
          `SELECT f.user_id FROM farmers f WHERE f.id=$1`,
          [auction.farmer_id],
        );
        if (sellerUser.rowCount > 0) {
          await client.query(
            `INSERT INTO auction_notifications (user_id,auction_id,title,message)
             VALUES ($1,$2,'Auction won','Your auction has ended and a winner was selected.')`,
            [sellerUser.rows[0].user_id, auction.id],
          );
        }
      } else {
        if (auction.product_id && auction.reserved_quantity > 0) {
          await client.query(
            `UPDATE products SET stock_quantity=stock_quantity+$1,updated_at=NOW()
             WHERE id=$2`,
            [auction.reserved_quantity, auction.product_id],
          );
        }
        await client.query(
          `UPDATE auctions SET status='ended',winner_id=NULL,winner_price=NULL,
           reserved_quantity=0,updated_at=NOW() WHERE id=$1`,
          [auction.id],
        );
      }

      await client.query(
        `INSERT INTO auction_events (auction_id,user_id,event_type,event_data)
         VALUES ($1,$2,'ended',$3::jsonb)`,
        [
          auction.id,
          winner?.user_id || null,
          JSON.stringify({
            winner: winner?.user_id || null,
            winningBid: winner?.bid_amount || null,
          }),
        ],
      );
    }

    const expiredWinners = await client.query(
      `SELECT w.auction_id,w.winner_id,w.winning_bid,w.payment_status,
              w.payment_deadline,w.order_id,a.farmer_id,a.product_id,
              a.quantity,a.reserved_quantity,a.reserve_price
       FROM auction_winners w
       JOIN auctions a ON a.id=w.auction_id
       LEFT JOIN orders o ON o.id=w.order_id
       WHERE a.status='ended' AND w.payment_deadline<=clock_timestamp()
         AND ((w.order_id IS NULL AND w.payment_status='pending')
           OR (w.order_id IS NOT NULL AND w.payment_status='order_created'
               AND o.payment_method<>'cod' AND o.is_paid=FALSE))
       FOR UPDATE OF w,a`,
    );

    for (const expired of expiredWinners.rows) {
      let order = null;
      if (expired.order_id) {
        const orderRes = await client.query(
          "SELECT * FROM orders WHERE id=$1 FOR UPDATE",
          [expired.order_id],
        );
        order = orderRes.rows[0] || null;
        if (!order || order.is_paid || order.payment_method === "cod") continue;
        await client.query(
          `UPDATE orders SET status='Cancelled',payment_status='Expired',updated_at=NOW()
           WHERE id=$1`,
          [order.id],
        );
        await client.query(
          `INSERT INTO order_status_events
           (order_id,old_status,new_status,actor_role,note)
           VALUES($1,$2,'Cancelled','system','Auction winner payment deadline expired')`,
          [order.id, order.status],
        );
        await client.query(
          `UPDATE auction_winner_payment_attempts
           SET status='expired',details='Payment deadline expired',updated_at=NOW()
           WHERE order_id=$1 AND status='pending'`,
          [order.id],
        );
        if (expired.product_id) {
          await client.query(
            `UPDATE products SET stock_quantity=stock_quantity+$1,updated_at=NOW()
             WHERE id=$2`,
            [expired.quantity, expired.product_id],
          );
        }
      }

      await client.query(
        `INSERT INTO auction_winner_attempts
         (auction_id,winner_id,winning_bid,payment_status,payment_deadline,order_id,failure_reason)
         VALUES($1,$2,$3,'expired',$4,$5,'payment_deadline_expired')`,
        [
          expired.auction_id,
          expired.winner_id,
          expired.winning_bid,
          expired.payment_deadline,
          expired.order_id,
        ],
      );

      const nextWinner = await client.query(
        `SELECT b.user_id,b.bid_amount
         FROM bids b JOIN auctions a ON a.id=b.auction_id
         WHERE b.auction_id=$1
           AND (a.reserve_price IS NULL OR b.bid_amount>=a.reserve_price)
           AND NOT EXISTS (
             SELECT 1 FROM auction_winner_attempts wa
             WHERE wa.auction_id=b.auction_id AND wa.winner_id=b.user_id
           )
         ORDER BY b.bid_amount DESC,b.bid_time ASC,b.id ASC
         LIMIT 1`,
        [expired.auction_id],
      );

      if (nextWinner.rowCount > 0) {
        if (order?.id && expired.product_id) {
          await client.query(
            `UPDATE products SET stock_quantity=stock_quantity-$1,updated_at=NOW()
             WHERE id=$2`,
            [expired.quantity, expired.product_id],
          );
        }
        await client.query(
          `UPDATE auction_winners
           SET winner_id=$1,winning_bid=$2,payment_status='pending',
               payment_deadline=NOW()+INTERVAL '24 hours',order_id=NULL
           WHERE auction_id=$3`,
          [
            nextWinner.rows[0].user_id,
            nextWinner.rows[0].bid_amount,
            expired.auction_id,
          ],
        );
        await client.query(
          `UPDATE auctions SET winner_id=$1,winner_price=$2,
               winner_order_id=NULL,
               reserved_quantity=CASE WHEN product_id IS NULL THEN 0 ELSE quantity END,
               updated_at=NOW() WHERE id=$3`,
          [
            nextWinner.rows[0].user_id,
            nextWinner.rows[0].bid_amount,
            expired.auction_id,
          ],
        );
        await client.query(
          `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
           VALUES($1,$2,'winner_fallback_selected',$3::jsonb)`,
          [
            expired.auction_id,
            nextWinner.rows[0].user_id,
            JSON.stringify({
              previousWinner: expired.winner_id,
              winningBid: nextWinner.rows[0].bid_amount,
            }),
          ],
        );
        await client.query(
          `INSERT INTO auction_notifications(user_id,auction_id,title,message)
           VALUES($1,$2,'Auction payment expired','Your winner payment deadline expired. The next eligible bidder was selected.')`,
          [expired.winner_id, expired.auction_id],
        );
        await client.query(
          `INSERT INTO auction_notifications(user_id,auction_id,title,message)
           VALUES($1,$2,'Auction winner selected','You are the next eligible winner. Complete checkout within 24 hours.')`,
          [nextWinner.rows[0].user_id, expired.auction_id],
        );
        const seller = await client.query(
          "SELECT user_id FROM farmers WHERE id=$1",
          [expired.farmer_id],
        );
        if (seller.rowCount > 0) {
          await client.query(
            `INSERT INTO auction_notifications(user_id,auction_id,title,message)
             VALUES($1,$2,'New auction winner','The previous winner did not complete payment. A new winner was selected.')`,
            [seller.rows[0].user_id, expired.auction_id],
          );
        }
      } else {
        if (!order && expired.product_id) {
          await client.query(
            `UPDATE products SET stock_quantity=stock_quantity+$1,updated_at=NOW()
             WHERE id=$2`,
            [expired.reserved_quantity || expired.quantity, expired.product_id],
          );
        }
        await client.query(
          `UPDATE auction_winners SET payment_status='expired' WHERE auction_id=$1`,
          [expired.auction_id],
        );
        await client.query(
          `UPDATE auctions SET winner_id=NULL,winner_price=NULL,winner_order_id=NULL,reserved_quantity=0,
               updated_at=NOW() WHERE id=$1`,
          [expired.auction_id],
        );
        await client.query(
          `INSERT INTO auction_notifications(user_id,auction_id,title,message)
           VALUES($1,$2,'Auction payment expired','Your winner payment deadline expired and no fallback winner was available.')`,
          [expired.winner_id, expired.auction_id],
        );
        const seller = await client.query(
          "SELECT user_id FROM farmers WHERE id=$1",
          [expired.farmer_id],
        );
        if (seller.rowCount > 0) {
          await client.query(
            `INSERT INTO auction_notifications(user_id,auction_id,title,message)
             VALUES($1,$2,'Auction closed without settlement','The winner payment expired and no fallback winner was available. Reserved stock was released.')`,
            [seller.rows[0].user_id, expired.auction_id],
          );
        }
      }
    }

    await client.query("COMMIT");
    return expiredRes.rows;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    if (advisoryLockHeld) {
      await client
        .query("SELECT pg_advisory_unlock(1947110001)")
        .catch(() => {});
    }
    client.release();
  }
}

export async function createAuctionWinnerOrder(
  auctionId,
  userId,
  values,
  idempotencyKey = null,
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const winnerRes = await client.query(
      `SELECT w.*,a.farmer_id,a.product_id,a.quantity,a.unit,a.title,a.status,a.reserved_quantity,
          o.idempotency_key AS order_idempotency_key
       FROM auction_winners w JOIN auctions a ON a.id=w.auction_id
       LEFT JOIN orders o ON o.id=w.order_id
       WHERE w.auction_id=$1 AND w.winner_id=$2 FOR UPDATE OF w,a`,
      [auctionId, userId],
    );
    if (winnerRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "You are not the winning bidder", status: 403 };
    }
    const winner = winnerRes.rows[0];
    if (winner.order_id) {
      if (idempotencyKey && winner.order_idempotency_key === idempotencyKey) {
        await client.query("COMMIT");
        return {
          success: true,
          orderId: winner.order_id,
          paymentStatus: winner.payment_status,
          idempotentReplay: true,
        };
      }
      await client.query("ROLLBACK");
      return { error: "Auction order already created", status: 400 };
    }
    const deadline = await client.query(
      "SELECT payment_deadline > clock_timestamp() AS open FROM auction_winners WHERE auction_id=$1",
      [auctionId],
    );
    if (winner.payment_status === "expired" || !deadline.rows[0]?.open) {
      await client.query("ROLLBACK");
      return { error: "Winner payment deadline has expired", status: 410 };
    }
    if (
      winner.payment_status === "paid" ||
      winner.payment_status === "order_created"
    ) {
      await client.query("ROLLBACK");
      return { error: "Auction order already created", status: 400 };
    }
    if (winner.status !== "ended") {
      await client.query("ROLLBACK");
      return {
        error: "Auction is not ready for settlement",
        status: 400,
      };
    }

    const allowedPaymentMethods = ["cod", "bkash", "nagad", "card", "bank"];
    const paymentMethod = String(values.paymentMethod || "").toLowerCase();
    const deliveryAddress = String(values.deliveryAddress || "").trim();
    if (
      !allowedPaymentMethods.includes(paymentMethod) ||
      deliveryAddress.length < 5 ||
      deliveryAddress.length > 1000
    ) {
      await client.query("ROLLBACK");
      return {
        error: "A valid delivery address and payment method are required",
        status: 400,
      };
    }

    const isPrepaid = paymentMethod !== "cod";
    const orderStatus = isPrepaid ? "Pending Payment" : "Pending";
    const orderPaymentStatus = isPrepaid ? "Pending Payment" : "COD Collect";

    const orderRes = await client.query(
      `INSERT INTO orders
       (user_id,farmer_id,auction_id,total_price,delivery_address,status,
        payment_method,is_paid,payment_status,current_location,idempotency_key)
             VALUES ($1,$2,$3,$4,$5,$6,$7,false,$8,'Seller preparing shipment',$9)
       RETURNING id`,
      [
        userId,
        winner.farmer_id,
        auctionId,
        winner.winning_bid,
        deliveryAddress,
        orderStatus,
        paymentMethod,
        orderPaymentStatus,
        idempotencyKey,
      ],
    );
    await client.query(
      `INSERT INTO order_items
       (order_id,product_id,quantity,price,subtotal,item_name,unit)
       VALUES ($1,$2,$3,$4::numeric/NULLIF($5::numeric,0),$4,$6,$7)`,
      [
        orderRes.rows[0].id,
        winner.product_id,
        winner.quantity,
        winner.winning_bid,
        winner.quantity,
        winner.title,
        winner.unit,
      ],
    );
    await client.query(
      `INSERT INTO order_status_events
       (order_id,old_status,new_status,actor_role,actor_id,location,note)
       VALUES($1,NULL,$2,'buyer',$3,'Auction settlement','Auction winner order created')`,
      [orderRes.rows[0].id, orderStatus, userId],
    );
    await client.query(
      `UPDATE auction_winners SET payment_status='order_created',order_id=$1 WHERE auction_id=$2`,
      [orderRes.rows[0].id, auctionId],
    );
    await client.query(
      `UPDATE auctions SET winner_order_id=$1,reserved_quantity=0,updated_at=NOW() WHERE id=$2`,
      [orderRes.rows[0].id, auctionId],
    );
    if (isPrepaid) {
      await client.query(
        `INSERT INTO auction_winner_payment_attempts
         (auction_id,winner_id,order_id,attempt_number,payment_method,status)
         VALUES($1,$2,$3,1,$4,'pending')`,
        [auctionId, userId, orderRes.rows[0].id, paymentMethod],
      );
    }
    const seller = await client.query(
      "SELECT user_id FROM farmers WHERE id=$1",
      [winner.farmer_id],
    );
    await client.query(
      `INSERT INTO auction_notifications(user_id,auction_id,title,message)
       VALUES($1,$2,'Auction order created',$3)`,
      [
        userId,
        auctionId,
        isPrepaid
          ? "Your auction order was created. Complete prepaid checkout before the deadline."
          : "Your cash-on-delivery auction order was created.",
      ],
    );
    if (seller.rowCount > 0) {
      await client.query(
        `INSERT INTO auction_notifications(user_id,auction_id,title,message)
         VALUES($1,$2,'Auction order received','The winner completed checkout. Prepare the shipment.')`,
        [seller.rows[0].user_id, auctionId],
      );
    }
    await client.query("COMMIT");
    return {
      success: true,
      orderId: orderRes.rows[0].id,
      paymentStatus: orderPaymentStatus,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function findWinnerForOrder(auctionId, userId) {
  return pool.query(
    `SELECT a.*,w.winner_id,w.winning_bid,w.payment_status,w.payment_deadline,w.order_id,
            o.status AS order_status,o.payment_method,o.is_paid,
            o.payment_status AS order_payment_status,o.delivery_address,
            o.shipment_id,o.tracking_number,s.status AS shipment_status
     FROM auction_winners w
     JOIN auctions a ON a.id=w.auction_id
     LEFT JOIN orders o ON o.id=w.order_id
     LEFT JOIN cold_hub_shipments s ON s.id=o.shipment_id
     WHERE w.auction_id=$1 AND w.winner_id=$2`,
    [auctionId, userId],
  );
}

export function findAuctionWinnerPaymentAttempts(auctionId, userId) {
  return pool.query(
    `SELECT id,attempt_number,payment_method,status,details,created_at
     FROM auction_winner_payment_attempts
     WHERE auction_id=$1 AND winner_id=$2
     ORDER BY attempt_number DESC`,
    [auctionId, userId],
  );
}

export async function retryAuctionWinnerPayment(auctionId, userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT w.payment_deadline,w.payment_status,o.id AS order_id,
              o.payment_method,o.is_paid,o.status AS order_status
       FROM auction_winners w
       JOIN orders o ON o.id=w.order_id
       WHERE w.auction_id=$1 AND w.winner_id=$2
       FOR UPDATE OF w,o`,
      [auctionId, userId],
    );
    if (result.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction winner order not found", status: 404 };
    }
    const winner = result.rows[0];
    const deadline = await client.query(
      "SELECT $1::timestamp > clock_timestamp() AS open",
      [winner.payment_deadline],
    );
    if (
      !deadline.rows[0].open ||
      winner.payment_status !== "order_created" ||
      winner.payment_method === "cod" ||
      winner.is_paid ||
      winner.order_status === "Cancelled"
    ) {
      await client.query("ROLLBACK");
      return { error: "Payment retry is not available", status: 400 };
    }
    const previous = await client.query(
      `SELECT attempt_number,status FROM auction_winner_payment_attempts
       WHERE order_id=$1 ORDER BY attempt_number DESC LIMIT 1 FOR UPDATE`,
      [winner.order_id],
    );
    if (previous.rowCount === 0 || previous.rows[0].status === "pending") {
      await client.query("ROLLBACK");
      return {
        error: "Current payment attempt must finish before retrying",
        status: 409,
      };
    }
    if (previous.rows[0].status === "succeeded") {
      await client.query("ROLLBACK");
      return { error: "Payment is already complete", status: 409 };
    }
    const attemptNumber = previous.rows[0].attempt_number + 1;
    const attempt = await client.query(
      `INSERT INTO auction_winner_payment_attempts
       (auction_id,winner_id,order_id,attempt_number,payment_method,status)
       VALUES($1,$2,$3,$4,$5,'pending') RETURNING id`,
      [
        auctionId,
        userId,
        winner.order_id,
        attemptNumber,
        winner.payment_method,
      ],
    );
    await client.query(
      `UPDATE orders SET payment_status='Payment Retry Pending',updated_at=NOW()
       WHERE id=$1`,
      [winner.order_id],
    );
    await client.query("COMMIT");
    return { success: true, attemptId: attempt.rows[0].id, attemptNumber };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function markAuctionWinnerPaymentFailed(
  orderId,
  adminId,
  details = "",
) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await client.query(
      `SELECT o.*,w.winner_id,w.payment_deadline,w.payment_status AS winner_status,
          a.farmer_id,a.id AS auction_id,f.user_id AS seller_user_id
       FROM orders o JOIN auction_winners w ON w.order_id=o.id
       JOIN auctions a ON a.id=w.auction_id
       JOIN farmers f ON f.id=a.farmer_id
       WHERE o.id=$1 FOR UPDATE OF o,w`,
      [orderId],
    );
    if (order.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction payment order not found", status: 404 };
    }
    const payment = order.rows[0];
    const deadline = await client.query(
      "SELECT $1::timestamp > clock_timestamp() AS open",
      [payment.payment_deadline],
    );
    if (
      payment.payment_method === "cod" ||
      payment.is_paid ||
      payment.winner_status === "expired" ||
      !deadline.rows[0].open
    ) {
      await client.query("ROLLBACK");
      return { error: "Payment cannot be marked failed", status: 400 };
    }
    const attempt = await client.query(
      `UPDATE auction_winner_payment_attempts
       SET status='failed',details=$1,updated_at=NOW()
       WHERE id=(SELECT id FROM auction_winner_payment_attempts
                 WHERE order_id=$2 AND status='pending'
                 ORDER BY attempt_number DESC LIMIT 1)
       RETURNING id`,
      [details.slice(0, 500), orderId],
    );
    if (attempt.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "No pending payment attempt", status: 409 };
    }
    await client.query(
      `UPDATE orders SET payment_status='Payment Failed',updated_at=NOW() WHERE id=$1`,
      [orderId],
    );
    await client.query(
      `INSERT INTO auction_notifications(user_id,auction_id,title,message)
       VALUES($1,$2,'Prepaid payment failed','Your payment attempt failed. Retry before the winner deadline.')`,
      [payment.winner_id, payment.auction_id],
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

export async function confirmAuctionWinnerPayment(orderId, adminId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await client.query(
      `SELECT o.*,w.winner_id,w.payment_deadline,w.payment_status AS winner_status,
          a.farmer_id,a.id AS auction_id,f.user_id AS seller_user_id
       FROM orders o JOIN auction_winners w ON w.order_id=o.id
       JOIN auctions a ON a.id=w.auction_id
       JOIN farmers f ON f.id=a.farmer_id
       WHERE o.id=$1 FOR UPDATE OF o,w`,
      [orderId],
    );
    if (order.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction payment order not found", status: 404 };
    }
    const payment = order.rows[0];
    if (
      payment.payment_method === "cod" ||
      payment.is_paid ||
      payment.winner_status === "expired"
    ) {
      await client.query("ROLLBACK");
      return { error: "Payment cannot be confirmed", status: 400 };
    }
    const deadline = await client.query(
      "SELECT $1::timestamp > clock_timestamp() AS open",
      [payment.payment_deadline],
    );
    if (!deadline.rows[0].open) {
      await client.query("ROLLBACK");
      return { error: "Winner payment deadline has expired", status: 410 };
    }
    const attempt = await client.query(
      `UPDATE auction_winner_payment_attempts
       SET status='succeeded',updated_at=NOW()
       WHERE id=(SELECT id FROM auction_winner_payment_attempts
                 WHERE order_id=$1 AND status='pending'
                 ORDER BY attempt_number DESC LIMIT 1)
       RETURNING id`,
      [orderId],
    );
    if (attempt.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "No pending payment attempt", status: 409 };
    }
    await client.query(
      `UPDATE orders SET is_paid=TRUE,status='Processing',payment_status='Paid',updated_at=NOW()
       WHERE id=$1`,
      [orderId],
    );
    await client.query(
      `UPDATE auction_winners SET payment_status='paid' WHERE auction_id=$1`,
      [payment.auction_id],
    );
    await client.query(
      `INSERT INTO order_status_events
       (order_id,old_status,new_status,actor_role,actor_id,location,note)
       VALUES($1,$2,'Processing','admin',$3,'Auction payment','Prepaid payment verified')`,
      [orderId, payment.status, adminId],
    );
    await client.query(
      `INSERT INTO auction_notifications(user_id,auction_id,title,message)
       VALUES($1,$2,'Auction payment confirmed','Your prepaid auction order is confirmed and being prepared.')`,
      [payment.winner_id, payment.auction_id],
    );
    await client.query(
      `INSERT INTO auction_notifications(user_id,auction_id,title,message)
       VALUES($1,$2,'Prepaid auction order confirmed','The winning buyer payment was verified. Prepare the shipment.')`,
      [payment.seller_user_id, payment.auction_id],
    );
    await client.query("COMMIT");
    return { success: true, orderId: Number(orderId) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function findPendingAuctionPayments() {
  return pool.query(
    `SELECT o.id AS order_id,o.auction_id,o.total_price,o.payment_method,
            o.payment_status,o.created_at,u.name AS buyer_name,a.title AS auction_title,
            w.payment_deadline,pa.attempt_number,pa.status AS attempt_status,
            pa.details AS attempt_details
     FROM orders o
     JOIN auction_winners w ON w.order_id=o.id
     JOIN auctions a ON a.id=o.auction_id
     JOIN users u ON u.id=o.user_id
     LEFT JOIN LATERAL (
       SELECT attempt_number,status,details
       FROM auction_winner_payment_attempts
       WHERE order_id=o.id ORDER BY attempt_number DESC LIMIT 1
     ) pa ON TRUE
     WHERE o.payment_method<>'cod' AND o.is_paid=FALSE AND o.status<>'Cancelled'
     ORDER BY o.created_at ASC`,
  );
}

export async function findEditableAuction(auctionId, userId) {
  return pool.query(
    `SELECT a.* FROM auctions a
     JOIN farmers f ON f.id=a.farmer_id
     WHERE a.id=$1 AND f.user_id=$2
       AND a.status IN ('draft','scheduled')
       AND a.total_bids=0`,
    [auctionId, userId],
  );
}

export async function updateAuction(auctionId, userId, values) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const editable = await client.query(
      `SELECT a.id FROM auctions a JOIN farmers f ON f.id=a.farmer_id
       WHERE a.id=$1 AND f.user_id=$2
         AND a.status IN ('draft','scheduled') AND a.total_bids=0
       FOR UPDATE`,
      [auctionId, userId],
    );
    if (editable.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction cannot be edited", status: 400 };
    }

    const editableAuction = (
      await client.query(
        `SELECT product_id,quantity,reserved_quantity FROM auctions WHERE id=$1`,
        [auctionId],
      )
    ).rows[0];
    if (editableAuction?.product_id) {
      const stock = await client.query(
        `SELECT stock_quantity FROM products WHERE id=$1 FOR UPDATE`,
        [editableAuction.product_id],
      );
      if (stock.rowCount === 0) {
        await client.query("ROLLBACK");
        return { error: "Linked product was not found", status: 400 };
      }
      const availableWithOldReservation =
        Number(stock.rows[0].stock_quantity) +
        Number(editableAuction.reserved_quantity || 0);
      if (availableWithOldReservation < Number(values.quantity)) {
        await client.query("ROLLBACK");
        return { error: "Auction quantity exceeds product stock", status: 400 };
      }
    }

    if (editableAuction?.product_id) {
      const stockDelta =
        Number(values.quantity) -
        Number(editableAuction.reserved_quantity || 0);
      await client.query(
        `UPDATE products SET stock_quantity=stock_quantity-$1,updated_at=NOW()
         WHERE id=$2`,
        [stockDelta, editableAuction.product_id],
      );
    }

    await client.query(
      `UPDATE auctions SET title=$1,description=$2,category=$3,quantity=$4,reserved_quantity=$16,
      unit=$5,image_url=COALESCE($6,image_url),starting_price=$7,reserve_price=$8,
       minimum_increment=$9,delivery_location=$10,starts_at=$11,ends_at=$12,
          original_ends_at=$12,anti_sniping_minutes=$13,status=$14,approval_status='pending',updated_at=NOW()
      WHERE id=$15`,
      [
        values.title,
        values.description,
        values.category,
        values.quantity,
        values.unit,
        values.imageUrl,
        values.startingPrice,
        values.reservePrice,
        values.minimumIncrement,
        values.deliveryLocation,
        values.startsAt,
        values.endsAt,
        values.antiSnipingMinutes,
        values.status,
        auctionId,
        values.quantity,
      ],
    );
    await client.query(
      `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
       VALUES($1,$2,'edited',$3::jsonb)`,
      [
        auctionId,
        userId,
        JSON.stringify({ status: values.status, approvalStatus: "pending" }),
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

export async function approveAuction(auctionId, adminId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE auctions
       SET approval_status='approved',status=CASE WHEN starts_at<=NOW() THEN 'live' ELSE 'scheduled' END,updated_at=NOW()
       WHERE id=$1 AND status='draft'
       RETURNING id,status`,
      [auctionId],
    );
    if (result.rowCount) {
      await client.query(
        `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
         VALUES($1,$2,'approved',$3::jsonb)`,
        [auctionId, adminId, JSON.stringify({ status: result.rows[0].status })],
      );
      await recordAdminAudit(client, adminId, "auction", auctionId, "approved");
    }
    await client.query("COMMIT");
    return result.rowCount
      ? { success: true, status: result.rows[0].status }
      : { error: "Auction cannot be approved", status: 400 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function rejectAuction(auctionId, adminId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const auction = await client.query(
      `SELECT id,product_id,reserved_quantity FROM auctions WHERE id=$1 AND status='draft' FOR UPDATE`,
      [auctionId],
    );
    if (auction.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction cannot be rejected", status: 400 };
    }
    if (auction.rows[0].product_id && auction.rows[0].reserved_quantity > 0) {
      await client.query(
        `UPDATE products SET stock_quantity=stock_quantity+$1,updated_at=NOW() WHERE id=$2`,
        [auction.rows[0].reserved_quantity, auction.rows[0].product_id],
      );
    }
    const result = await client.query(
      `UPDATE auctions SET approval_status='rejected',status='cancelled',reserved_quantity=0,cancelled_at=NOW(),updated_at=NOW()
       WHERE id=$1 AND status='draft' RETURNING id`,
      [auctionId],
    );
    if (result.rowCount) {
      await client.query(
        `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
         VALUES($1,$2,'rejected',$3::jsonb)`,
        [
          auctionId,
          adminId,
          JSON.stringify({ reason: "Rejected by administrator" }),
        ],
      );
      await recordAdminAudit(client, adminId, "auction", auctionId, "rejected");
    }
    await client.query("COMMIT");
    return result.rowCount
      ? { success: true }
      : { error: "Auction cannot be rejected", status: 400 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function cancelAuction(auctionId, userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const auction = await client.query(
      `SELECT id,product_id,reserved_quantity FROM auctions
       WHERE id=$1 AND status IN ('draft','scheduled')
         AND EXISTS (SELECT 1 FROM farmers f WHERE f.id=(SELECT farmer_id FROM auctions WHERE id=$1) AND f.user_id=$2)
       FOR UPDATE`,
      [auctionId, userId],
    );
    if (auction.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "Auction cannot be cancelled", status: 400 };
    }

    if (auction.rows[0].product_id) {
      await client.query(
        `UPDATE products SET stock_quantity=stock_quantity+$1,updated_at=NOW() WHERE id=$2`,
        [auction.rows[0].reserved_quantity, auction.rows[0].product_id],
      );
    }

    const result = await client.query(
      `UPDATE auctions a SET status='cancelled',reserved_quantity=0,cancelled_at=NOW(),updated_at=NOW()
       WHERE a.id=$1 AND a.status IN ('draft','scheduled')
         AND EXISTS (SELECT 1 FROM farmers f WHERE f.id=a.farmer_id AND f.user_id=$2)
       RETURNING id`,
      [auctionId, userId],
    );
    if (result.rowCount > 0) {
      await client.query(
        `INSERT INTO auction_events(auction_id,user_id,event_type,event_data)
         VALUES($1,$2,'seller_cancelled','{}'::jsonb)`,
        [auctionId, userId],
      );
    }
    await client.query("COMMIT");
    return result.rowCount
      ? { success: true }
      : { error: "Auction cannot be cancelled", status: 400 };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
