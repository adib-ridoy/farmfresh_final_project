import pool from "../config/database.js";

export async function findAuctions(status) {
  const where = status ? "WHERE a.status = $1" : "";
  const params = status ? [status] : [];
  return pool.query(
    `SELECT a.*, f.farm_name,
            u.name AS highest_bidder_name
     FROM auctions a
     JOIN farmers f ON f.id = a.farmer_id
     LEFT JOIN users u ON u.id = a.highest_bidder_id
     ${where}
     ORDER BY CASE WHEN a.status = 'live' THEN 0
                   WHEN a.status = 'scheduled' THEN 1
                   ELSE 2 END,
              a.ends_at ASC, a.created_at DESC`,
    params,
  );
}

export function findAuctionById(id) {
  return pool.query(
    `SELECT a.*, f.farm_name, f.location, f.district,
            u.name AS highest_bidder_name
     FROM auctions a
     JOIN farmers f ON f.id = a.farmer_id
     LEFT JOIN users u ON u.id = a.highest_bidder_id
     WHERE a.id = $1`,
    [id],
  );
}

export function findAuctionBids(id, limit = 50) {
  return pool.query(
    `SELECT b.id, b.bid_amount, b.bid_time, u.name AS bidder_name
     FROM bids b JOIN users u ON u.id = b.user_id
     WHERE b.auction_id = $1
     ORDER BY b.bid_amount DESC, b.bid_time ASC
     LIMIT $2`,
    [id, limit],
  );
}

export function findAuctionMessages(id, limit = 100) {
  return pool.query(
    `SELECT m.id, m.message, m.created_at, u.name AS user_name
     FROM auction_messages m JOIN users u ON u.id = m.user_id
     WHERE m.auction_id = $1
     ORDER BY m.created_at ASC LIMIT $2`,
    [id, limit],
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
     ORDER BY status_rank ASC,a.ends_at DESC,a.id DESC`,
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
  const result = await pool.query(
    `INSERT INTO auctions
     (farmer_id, product_id, title, description, category, quantity, unit,
      image_url, starting_price, reserve_price, minimum_increment,
      delivery_location, registration_starts_at, starts_at, ends_at,
      status, anti_sniping_minutes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING id`,
    [
      farmerId,
      values.productId || null,
      values.title,
      values.description || null,
      values.category || null,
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
      values.status,
      values.antiSnipingMinutes,
    ],
  );
  return result.rows[0];
}

export async function placeBid(auctionId, userId, bidAmount) {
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

    const now = new Date();
    if (now >= new Date(auction.ends_at)) {
      await client.query("ROLLBACK");
      return { error: "Auction has ended", status: 400 };
    }

    const minimum = Math.max(
      Number(auction.starting_price),
      Number(auction.current_bid) + Number(auction.minimum_increment),
    );
    if (Number(bidAmount) < minimum) {
      await client.query("ROLLBACK");
      return { error: `Minimum bid is ${minimum}`, status: 400 };
    }

    await client.query(
      `INSERT INTO bids (auction_id, user_id, bid_amount, bid_time)
       VALUES ($1, $2, $3, NOW())`,
      [auctionId, userId, bidAmount],
    );

    let newEnd = new Date(auction.ends_at);
    const antiSnipingWindow = new Date(
      now.getTime() + Number(auction.anti_sniping_minutes) * 60000,
    );
    if (antiSnipingWindow > newEnd) {
      newEnd = antiSnipingWindow;
    }

    await client.query(
      `UPDATE auctions
       SET current_bid = $1, highest_bidder_id = $2, total_bids = total_bids + 1,
           ends_at = $3, status = 'live', updated_at = NOW()
       WHERE id = $4`,
      [bidAmount, userId, newEnd, auctionId],
    );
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
    await client.query("COMMIT");

    return { success: true, bidAmount: Number(bidAmount), endsAt: newEnd };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function postAuctionMessage(auctionId, userId, message) {
  const auction = await pool.query("SELECT status FROM auctions WHERE id=$1", [
    auctionId,
  ]);
  if (auction.rowCount === 0)
    return { error: "Auction not found", status: 404 };
  if (auction.rows[0].status !== "live") {
    return { error: "Auction chat is unavailable", status: 400 };
  }
  const result = await pool.query(
    `INSERT INTO auction_messages (auction_id,user_id,message)
     VALUES ($1,$2,$3) RETURNING id,created_at`,
    [auctionId, userId, message],
  );
  return { success: true, message: result.rows[0] };
}

export async function runAuctionLifecycle() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    await client.query(
      `UPDATE auctions SET status='live', updated_at=NOW()
       WHERE status='scheduled' AND starts_at<=NOW() AND ends_at>NOW()`,
    );

    const expiredRes = await client.query(
      `SELECT * FROM auctions
       WHERE status='live' AND ends_at<=NOW()
       FOR UPDATE`,
    );

    for (const auction of expiredRes.rows) {
      const winnerRes = await client.query(
        `SELECT user_id,bid_amount FROM bids
         WHERE auction_id=$1
         ORDER BY bid_amount DESC,bid_time ASC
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
           ON CONFLICT (auction_id) DO UPDATE SET
             winner_id=EXCLUDED.winner_id,
             winning_bid=EXCLUDED.winning_bid,
             payment_status='pending'
           RETURNING id`,
          [auction.id, winner.user_id, winner.bid_amount],
        );
        await client.query(
          `INSERT INTO auction_notifications (user_id,auction_id,title,message)
           VALUES ($1,$2,'Auction won','You won the auction. Create your order before the payment deadline.')`,
          [winner.user_id, auction.id],
        );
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
        await client.query(
          `UPDATE auctions SET status='ended', winner_id=NULL, winner_price=NULL, updated_at=NOW()
           WHERE id=$1`,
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

    await client.query("COMMIT");
    return expiredRes.rows;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function createAuctionWinnerOrder(auctionId, userId, values) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const winnerRes = await client.query(
      `SELECT w.*, a.farmer_id,a.product_id,a.quantity,a.unit,a.status
       FROM auction_winners w JOIN auctions a ON a.id=w.auction_id
       WHERE w.auction_id=$1 AND w.winner_id=$2 FOR UPDATE`,
      [auctionId, userId],
    );
    if (winnerRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return { error: "You are not the winning bidder", status: 403 };
    }
    const winner = winnerRes.rows[0];
    if (winner.payment_status === "paid") {
      await client.query("ROLLBACK");
      return { error: "Auction order already created", status: 400 };
    }

    if (winner.product_id) {
      const productRes = await client.query(
        `SELECT stock_quantity FROM products WHERE id=$1 FOR UPDATE`,
        [winner.product_id],
      );
      if (
        productRes.rowCount === 0 ||
        Number(productRes.rows[0].stock_quantity) < Number(winner.quantity)
      ) {
        await client.query("ROLLBACK");
        return { error: "Insufficient product stock", status: 400 };
      }
      await client.query(
        `UPDATE products SET stock_quantity=stock_quantity-$1,updated_at=NOW() WHERE id=$2`,
        [winner.quantity, winner.product_id],
      );
    }

    const orderRes = await client.query(
      `INSERT INTO orders
       (user_id,farmer_id,auction_id,total_price,delivery_address,status,payment_method,is_paid)
       VALUES ($1,$2,$3,$4,$5,'Pending',$6,false) RETURNING id`,
      [
        userId,
        winner.farmer_id,
        auctionId,
        winner.winning_bid,
        values.deliveryAddress,
        values.paymentMethod,
      ],
    );
    await client.query(
      `INSERT INTO order_items (order_id,product_id,quantity,price,subtotal)
       VALUES ($1,$2,$3,$4,$5)`,
      [
        orderRes.rows[0].id,
        winner.product_id,
        winner.quantity,
        winner.winning_bid,
        winner.winning_bid,
      ],
    );
    await client.query(
      `UPDATE auction_winners SET payment_status='order_created',order_id=$1 WHERE auction_id=$2`,
      [orderRes.rows[0].id, auctionId],
    );
    await client.query(
      `UPDATE auctions SET winner_order_id=$1,updated_at=NOW() WHERE id=$2`,
      [orderRes.rows[0].id, auctionId],
    );
    await client.query("COMMIT");
    return { success: true, orderId: orderRes.rows[0].id };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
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
      await client.query(`SELECT product_id FROM auctions WHERE id=$1`, [
        auctionId,
      ])
    ).rows[0];
    if (editableAuction?.product_id) {
      const stock = await client.query(
        `SELECT stock_quantity FROM products WHERE id=$1 FOR UPDATE`,
        [editableAuction.product_id],
      );
      if (
        stock.rowCount === 0 ||
        Number(stock.rows[0].stock_quantity) < Number(values.quantity)
      ) {
        await client.query("ROLLBACK");
        return { error: "Auction quantity exceeds product stock", status: 400 };
      }
    }

    await client.query(
      `UPDATE auctions SET title=$1,description=$2,category=$3,quantity=$4,
       unit=$5,image_url=COALESCE($6,image_url),starting_price=$7,reserve_price=$8,
       minimum_increment=$9,delivery_location=$10,starts_at=$11,ends_at=$12,
       anti_sniping_minutes=$13,status=$14,updated_at=NOW()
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

export async function cancelAuction(auctionId, userId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE auctions a SET status='cancelled',cancelled_at=NOW(),updated_at=NOW()
       WHERE a.id=$1 AND a.status IN ('draft','scheduled')
         AND EXISTS (SELECT 1 FROM farmers f WHERE f.id=a.farmer_id AND f.user_id=$2)
       RETURNING id`,
      [auctionId, userId],
    );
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

export async function findWinnerForOrder(auctionId, userId) {
  return pool.query(
    `SELECT a.*,w.order_id,w.payment_status,w.payment_deadline
     FROM auction_winners w JOIN auctions a ON a.id=w.auction_id
     WHERE w.auction_id=$1 AND w.winner_id=$2`,
    [auctionId, userId],
  );
}
