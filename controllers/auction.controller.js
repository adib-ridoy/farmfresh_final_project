import { randomUUID } from "node:crypto";
import * as auctions from "../models/auction.repository.js";
import pool from "../config/database.js";
import { createAuctionChatToken } from "../utils/auction-chat-token.js";
import { appConfig } from "../config/app.js";
import { prepareAuctionForDisplay } from "../utils/auction-display.js";

export async function listAuctions(req, res) {
  try {
    const allowedStatuses = [
      "live",
      "upcoming",
      "ended",
      "cancelled",
      "canceled",
      "rejected",
    ];
    const requestedStatus = allowedStatuses.includes(req.query.status)
      ? req.query.status
      : "";
    const status =
      requestedStatus === "canceled" ? "cancelled" : requestedStatus;
    const query = String(req.query.q || "")
      .trim()
      .slice(0, 100);
    const category = String(req.query.category || "")
      .trim()
      .slice(0, 100);
    const district = String(req.query.district || "")
      .trim()
      .slice(0, 100);
    const sort = ["end_time", "bid_count", "newest"].includes(req.query.sort)
      ? req.query.sort
      : "recommended";
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const [result, facets] = await Promise.all([
      auctions.findAuctionDiscovery({
        status,
        query,
        category,
        district,
        sort,
        limit: appConfig.pageSize,
        offset: (page - 1) * appConfig.pageSize,
      }),
      auctions.findAuctionDiscoveryFacets(),
    ]);
    const totalPages = Math.max(
      Math.ceil(result.totalCount / appConfig.pageSize),
      1,
    );
    const filters = { status, query, category, district, sort };
    const pageUrl = (pageNumber) => {
      const params = new URLSearchParams();
      if (status) params.set("status", status);
      if (query) params.set("q", query);
      if (category) params.set("category", category);
      if (district) params.set("district", district);
      if (sort !== "recommended") params.set("sort", sort);
      params.set("page", String(pageNumber));
      return `/auctions?${params.toString()}`;
    };
    const listedAuctions = result.rows.map((auction) => {
      if (req.session.user?.role !== "admin") delete auction.reserve_price;
      return prepareAuctionForDisplay(auction);
    });
    res.render("auctions.ejs", {
      auctions: listedAuctions,
      filters,
      categories: facets.categories,
      districts: facets.districts,
      page,
      totalPages,
      total: result.totalCount,
      previousUrl: page > 1 ? pageUrl(page - 1) : null,
      nextUrl: page < totalPages ? pageUrl(page + 1) : null,
    });
  } catch (error) {
    console.error("Auction list error:", error);
    res.status(500).send("Failed to load auctions");
  }
}

export async function setFeaturedAuction(req, res) {
  try {
    const result = await auctions.setAuctionFeatured(
      parseInt(req.params.id, 10),
      req.body.isFeatured === true || req.body.isFeatured === "true",
    );
    if (result.error) {
      if (req.accepts("html"))
        return res.status(result.status).send(result.error);
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    if (req.accepts("html"))
      return res.redirect(req.get("referer") || "/auctions");
    res.json(result);
  } catch (error) {
    console.error("Feature auction error:", error);
    res.status(500).send("Failed to update featured auction");
  }
}

export async function auctionDetail(req, res) {
  try {
    const auctionId = Number(req.params.id);
    if (!Number.isSafeInteger(auctionId) || auctionId <= 0)
      return res.status(404).send("Auction not found");
    const auctionRes = await auctions.findAuctionById(auctionId);
    if (auctionRes.rowCount === 0)
      return res.status(404).send("Auction not found");

    const [bids, messages, images] = await Promise.all([
      auctions.findAuctionBids(req.params.id),
      auctions.findAuctionMessages(req.params.id),
      pool.query(
        "SELECT image_url FROM auction_images WHERE auction_id=$1 ORDER BY sort_order,id",
        [req.params.id],
      ),
    ]);

    const hasMoreMessages = messages.rows.length > 50;
    const visibleMessages = hasMoreMessages
      ? messages.rows.slice(1)
      : messages.rows;
    const auction = auctionRes.rows[0];
    const canSeeReserve =
      req.session.user?.role === "admin" ||
      req.session.user?.id === auction.farmer_user_id;
    if (!canSeeReserve) delete auction.reserve_price;
    res.render("auction-detail.ejs", {
      auction: prepareAuctionForDisplay(auction),
      bids: bids.rows,
      messages: visibleMessages,
      hasMoreMessages,
      oldestMessageId: visibleMessages[0]?.id || null,
      chatRoomToken: req.session.user
        ? createAuctionChatToken(req.session.user.id, req.params.id)
        : null,
      images: images.rows.map((image) => image.image_url),
    });
  } catch (error) {
    console.error("Auction detail error:", error);
    res.status(500).send("Failed to load auction");
  }
}

export async function createAuctionPage(req, res) {
  try {
    const farmer = await auctions.findFarmerId(req.session.user.id);
    if (farmer.rowCount === 0) return res.redirect("/create-shop");
    const products = await auctions.findFarmerProducts(farmer.rows[0].id);
    res.render("create-auction.ejs", { products: products.rows });
  } catch (error) {
    console.error("Create auction page error:", error);
    res.status(500).send("Failed to load auction form");
  }
}

export async function createAuction(req, res) {
  try {
    const farmer = await auctions.findFarmerId(req.session.user.id);
    if (farmer.rowCount === 0)
      return res.status(400).send("No farmer profile found");

    const quantity = parseInt(req.body.quantity, 10);
    const startingPrice = parseFloat(req.body.startingPrice);
    const reservePrice = req.body.reservePrice
      ? parseFloat(req.body.reservePrice)
      : null;
    const minimumIncrement = parseFloat(req.body.minimumIncrement || 1);
    const startsAt = new Date(req.body.startsAt);
    const endsAt = new Date(req.body.endsAt);
    const registrationStartsAt = req.body.registrationStartsAt
      ? new Date(req.body.registrationStartsAt)
      : new Date();

    if (
      !req.body.title ||
      !req.body.unit ||
      !Number.isInteger(quantity) ||
      quantity <= 0
    )
      return res.status(400).send("Invalid auction fields");
    if (!Number.isFinite(startingPrice) || startingPrice <= 0)
      return res.status(400).send("Starting price must be positive");
    if (!Number.isFinite(minimumIncrement) || minimumIncrement <= 0)
      return res.status(400).send("Minimum increment must be positive");
    if (
      !Number.isFinite(startsAt.getTime()) ||
      !Number.isFinite(endsAt.getTime()) ||
      startsAt >= endsAt
    )
      return res.status(400).send("Start and end times are invalid");
    const now = new Date();
    if (endsAt <= now)
      return res.status(400).send("Auction end time must be in the future");

    if (req.body.productId) {
      const product = await pool.query(
        "SELECT stock_quantity,image_url,category,unit FROM products WHERE id=$1 AND farmer_id=$2",
        [req.body.productId, farmer.rows[0].id],
      );
      if (product.rowCount === 0)
        return res.status(400).send("Invalid product");
      if (quantity > product.rows[0].stock_quantity)
        return res.status(400).send("Auction quantity exceeds product stock");

      req.body.category ||= product.rows[0].category;
      req.body.unit ||= product.rows[0].unit;
      req.body.imageUrl ||= product.rows[0].image_url;
    }

    const status = startsAt <= now ? "live" : "scheduled";
    const created = await auctions.createAuction(farmer.rows[0].id, {
      productId: req.body.productId ? parseInt(req.body.productId, 10) : null,
      title: req.body.title,
      description: req.body.description,
      category: req.body.category,
      quantity,
      unit: req.body.unit,
      imageUrl: req.body.imageUrl,
      startingPrice,
      reservePrice,
      minimumIncrement,
      deliveryLocation: req.body.deliveryLocation,
      registrationStartsAt,
      startsAt,
      endsAt,
      status,
      antiSnipingMinutes: parseInt(req.body.antiSnipingMinutes || 2, 10),
    });

    if (req.body.imageUrls?.length) {
      for (const [index, imageUrl] of req.body.imageUrls.entries()) {
        await pool.query(
          "INSERT INTO auction_images(auction_id,image_url,sort_order) VALUES($1,$2,$3)",
          [created.id, imageUrl, index],
        );
      }
    }
    res.redirect(`/auction/${created.id}`);
  } catch (error) {
    console.error("Create auction error:", error);
    res.status(500).send("Failed to create auction");
  }
}

export async function sellerAuctions(req, res) {
  try {
    const farmer = await auctions.findFarmerId(req.session.user.id);
    if (farmer.rowCount === 0) return res.redirect("/create-shop");
    const [result, totals] = await Promise.all([
      auctions.findSellerAuctionDashboard(farmer.rows[0].id),
      auctions.findSellerAuctionStatusTotals(farmer.rows[0].id),
    ]);
    res.render("seller-auctions.ejs", {
      auctions: result.rows,
      totals: totals.rows[0],
    });
  } catch (error) {
    console.error("Seller auctions error:", error);
    res.status(500).send("Failed to load seller auctions");
  }
}

export async function adminAuctions(req, res) {
  try {
    const result = await pool.query(
      `SELECT a.id,a.title,a.quantity,a.unit,a.created_at,f.farm_name,u.name AS seller_name
       FROM auctions a
       JOIN farmers f ON f.id=a.farmer_id
       JOIN users u ON u.id=f.user_id
       WHERE a.approval_status='pending' AND a.status='draft'
       ORDER BY a.created_at ASC`,
    );
    res.render("admin-auctions.ejs", { auctions: result.rows });
  } catch (error) {
    console.error("Admin auctions error:", error);
    res.status(500).send("Failed to load auction approvals");
  }
}

export async function adminAuctionControls(req, res) {
  try {
    const [auctionRows, bidFlags, auditLogs] = await Promise.all([
      auctions.findAdminAuctions(),
      auctions.findPendingAuctionBidFlags(),
      auctions.findAdminAuditLog(50),
    ]);
    res.render("admin-auction-controls.ejs", {
      auctions: auctionRows.rows,
      bidFlags: bidFlags.rows,
      auditLogs: auditLogs.rows,
    });
  } catch (error) {
    console.error("Admin auction controls error:", error);
    res.status(500).send("Failed to load auction controls");
  }
}

export async function adminAuctionEvents(req, res) {
  try {
    const [auctionResult, events] = await Promise.all([
      auctions.findAuctionById(req.params.id),
      auctions.findAuctionEventHistory(parseInt(req.params.id, 10)),
    ]);
    if (!auctionResult.rowCount)
      return res.status(404).send("Auction not found");
    res.render("admin-auction-events.ejs", {
      auction: auctionResult.rows[0],
      events: events.rows,
    });
  } catch (error) {
    console.error("Auction event history error:", error);
    res.status(500).send("Failed to load auction events");
  }
}

export async function exportAuctionBids(req, res) {
  try {
    const auctionId = parseInt(req.params.id, 10);
    const result = await auctions.findAuctionBidAudit(auctionId);
    const escape = (value) => `"${String(value ?? "").replaceAll('"', '""')}"`;
    const rows = [
      [
        "auction_id",
        "bid_id",
        "bid_time",
        "user_id",
        "bidder_name",
        "bidder_email",
        "amount",
        "flag_reason",
        "flag_status",
      ],
      ...result.rows.map((row) => [
        auctionId,
        row.bid_id,
        row.bid_time,
        row.user_id,
        row.bidder_name,
        row.bidder_email,
        row.bid_amount,
        row.flag_reason,
        row.flag_status,
      ]),
    ];
    res.type("text/csv");
    res.attachment(`auction-${auctionId}-bid-audit.csv`);
    res.send(rows.map((row) => row.map(escape).join(",")).join("\r\n"));
  } catch (error) {
    console.error("Auction bid export error:", error);
    res.status(500).send("Failed to export bid audit");
  }
}

export async function suspendAdminAuction(req, res) {
  try {
    const result = await auctions.suspendAuction(
      parseInt(req.params.id, 10),
      req.session.user.id,
      (req.body.reason || "").trim(),
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/admin/auction-controls");
  } catch (error) {
    console.error("Auction suspension error:", error);
    res.status(500).send("Failed to suspend auction");
  }
}

export async function resumeAdminAuction(req, res) {
  try {
    const result = await auctions.resumeAuction(
      parseInt(req.params.id, 10),
      req.session.user.id,
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/admin/auction-controls");
  } catch (error) {
    console.error("Auction resume error:", error);
    res.status(500).send("Failed to resume auction");
  }
}

export async function cancelAdminAuction(req, res) {
  try {
    const result = await auctions.adminCancelAuction(
      parseInt(req.params.id, 10),
      req.session.user.id,
      (req.body.reason || "").trim(),
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/admin/auction-controls");
  } catch (error) {
    console.error("Admin auction cancellation error:", error);
    res.status(500).send("Failed to cancel auction");
  }
}

export async function reviewBidFlag(req, res) {
  try {
    const action = req.body.action;
    if (!["dismiss", "suspend"].includes(action)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid flag action" });
    }
    const result = await auctions.reviewAuctionBidFlag(
      parseInt(req.params.flagId, 10),
      req.session.user.id,
      action,
      (req.body.details || "").trim(),
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    if (action === "suspend") {
      for (const socket of req.app.locals.io?.sockets.sockets.values() || []) {
        if (socket.data.chatUserId === result.userId) socket.disconnect(true);
      }
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Bid flag review error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to review bid flag" });
  }
}

export async function adminAccounts(req, res) {
  try {
    const result = await auctions.findManageableAccounts();
    res.render("admin-accounts.ejs", { accounts: result.rows });
  } catch (error) {
    console.error("Admin account list error:", error);
    res.status(500).send("Failed to load accounts");
  }
}

export async function suspendAdminAccount(req, res) {
  try {
    const suspended =
      req.body.suspended === true || req.body.suspended === "true";
    const result = await auctions.suspendUserAccount(
      parseInt(req.params.userId, 10),
      req.session.user.id,
      suspended,
      (req.body.reason || "").trim(),
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    if (suspended) {
      for (const socket of req.app.locals.io?.sockets.sockets.values() || []) {
        if (socket.data.chatUserId === Number(req.params.userId))
          socket.disconnect(true);
      }
    }
    res.json({ success: true, isSuspended: result.isSuspended });
  } catch (error) {
    console.error("Account suspension error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to update account" });
  }
}

export async function placeBid(req, res) {
  try {
    const auctionId = Number(req.params.id);
    if (!Number.isSafeInteger(auctionId) || auctionId <= 0)
      return res
        .status(404)
        .json({ success: false, message: "Auction not found" });
    const bidAmount = parseFloat(req.body.bidAmount);
    if (!Number.isFinite(bidAmount) || bidAmount <= 0)
      return res
        .status(400)
        .json({ success: false, message: "Invalid bid amount" });

    const result = await auctions.placeBid(
      auctionId,
      req.session.user.id,
      bidAmount,
      (req.get("idempotency-key") || randomUUID()).toLowerCase(),
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });

    if (!result.idempotentReplay) {
      req.app.locals.io?.to(`auction:${req.params.id}`).emit("bid:update", {
        auctionId: Number(req.params.id),
        bidAmount: result.bidAmount,
        bidderName: "Anonymous bidder",
        endsAt: result.endsAt,
      });
    }
    res.json(result);
  } catch (error) {
    console.error("Place bid error:", error);
    res.status(500).json({ success: false, message: "Failed to place bid" });
  }
}

export async function postMessage(req, res) {
  try {
    const message = (req.body.message || "").trim();
    if (!message || message.length > 500)
      return res
        .status(400)
        .json({ success: false, message: "Message must be 1-500 characters" });

    const result = await auctions.postAuctionMessage(
      parseInt(req.params.id, 10),
      req.session.user.id,
      message,
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });

    req.app.locals.io?.to(`auction:${req.params.id}`).emit("chat:update", {
      auctionId: Number(req.params.id),
      id: result.message.id,
      message,
      userName: req.session.user.name,
      createdAt: result.message.created_at,
      isDeleted: false,
    });
    res.json({
      success: true,
      messageId: result.message.id,
      createdAt: result.message.created_at,
    });
  } catch (error) {
    console.error("Auction message error:", error);
    res.status(500).json({ success: false, message: "Failed to send message" });
  }
}

export async function messageHistory(req, res) {
  const beforeId = Number(req.query.beforeId);
  if (!Number.isInteger(beforeId) || beforeId < 1) {
    return res
      .status(400)
      .json({ success: false, message: "Valid message cursor is required" });
  }
  try {
    const result = await auctions.findAuctionMessages(req.params.id, {
      beforeId,
    });
    const hasMore = result.rows.length > 50;
    const messages = hasMore ? result.rows.slice(1) : result.rows;
    res.json({
      success: true,
      messages: messages.map((message) => ({
        id: message.id,
        message: message.message,
        userName: message.user_name,
        createdAt: message.created_at,
        isDeleted: message.is_deleted,
      })),
      hasMore,
      beforeId: messages[0]?.id || null,
    });
  } catch (error) {
    console.error("Auction message history error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to load chat history" });
  }
}

export async function reportMessage(req, res) {
  try {
    const result = await auctions.reportAuctionMessage(
      parseInt(req.params.id, 10),
      parseInt(req.params.messageId, 10),
      req.session.user.id,
      (req.body.reason || "").trim(),
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Auction message report error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to report message" });
  }
}

export async function adminAuctionChat(req, res) {
  try {
    const [reports, logs] = await Promise.all([
      auctions.findPendingAuctionMessageReports(),
      auctions.findAuctionChatModerationLogs(),
    ]);
    res.render("admin-auction-chat.ejs", {
      reports: reports.rows,
      moderationLogs: logs.rows,
    });
  } catch (error) {
    console.error("Auction chat moderation page error:", error);
    res.status(500).send("Failed to load chat moderation");
  }
}

export async function deleteAuctionMessage(req, res) {
  try {
    const result = await auctions.moderateAuctionMessage(
      parseInt(req.params.auctionId, 10),
      parseInt(req.params.messageId, 10),
      req.session.user.id,
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    req.app.locals.io
      ?.to(`auction:${result.auctionId}`)
      .emit("chat:moderated", {
        auctionId: result.auctionId,
        messageId: result.messageId,
      });
    res.json({ success: true });
  } catch (error) {
    console.error("Auction message moderation error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to remove message" });
  }
}

export async function resolveAuctionChatReport(req, res) {
  try {
    const decision = req.body.decision;
    if (!["dismiss", "resolve"].includes(decision)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid moderation decision" });
    }
    const result = await auctions.resolveAuctionMessageReport(
      parseInt(req.params.reportId, 10),
      req.session.user.id,
      decision,
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Auction report resolution error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to resolve report" });
  }
}

export async function joinAuction(req, res) {
  try {
    await pool.query(
      `INSERT INTO auction_participants (auction_id,user_id)
       VALUES ($1,$2) ON CONFLICT DO NOTHING`,
      [req.params.id, req.session.user.id],
    );
    res.json({ success: true });
  } catch (error) {
    console.error("Join auction error:", error);
    res.status(500).json({ success: false, message: "Failed to join auction" });
  }
}

export async function createWinnerOrder(req, res) {
  try {
    const result = await auctions.createAuctionWinnerOrder(
      parseInt(req.params.id, 10),
      req.session.user.id,
      req.body,
      (req.get("idempotency-key") || randomUUID()).toLowerCase(),
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    res.json(result);
  } catch (error) {
    console.error("Auction winner order error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to create auction order" });
  }
}

export async function winnerSettlementPage(req, res) {
  try {
    const auctionId = parseInt(req.params.id, 10);
    const winner = await auctions.findWinnerForOrder(
      auctionId,
      req.session.user.id,
    );
    if (winner.rowCount === 0)
      return res.status(403).send("Winner access required");
    const attempts = winner.rows[0].order_id
      ? await auctions.findAuctionWinnerPaymentAttempts(
          auctionId,
          req.session.user.id,
        )
      : { rows: [] };
    res.render("auction-winner-settlement.ejs", {
      winner: winner.rows[0],
      attempts: attempts.rows,
    });
  } catch (error) {
    console.error("Auction winner settlement page error:", error);
    res.status(500).send("Failed to load winner settlement");
  }
}

export async function retryWinnerPayment(req, res) {
  try {
    const result = await auctions.retryAuctionWinnerPayment(
      parseInt(req.params.id, 10),
      req.session.user.id,
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json(result);
  } catch (error) {
    console.error("Auction payment retry error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to retry payment" });
  }
}

export async function adminAuctionPayments(req, res) {
  try {
    const result = await auctions.findPendingAuctionPayments();
    res.render("admin-auction-payments.ejs", { payments: result.rows });
  } catch (error) {
    console.error("Admin auction payments error:", error);
    res.status(500).send("Failed to load auction payments");
  }
}

export async function failAuctionPayment(req, res) {
  try {
    const result = await auctions.markAuctionWinnerPaymentFailed(
      parseInt(req.params.orderId, 10),
      req.session.user.id,
      (req.body.details || "").trim(),
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Auction payment failure review error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to update payment" });
  }
}

export async function confirmAuctionPayment(req, res) {
  try {
    const result = await auctions.confirmAuctionWinnerPayment(
      parseInt(req.params.orderId, 10),
      req.session.user.id,
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Auction payment confirmation error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to confirm payment" });
  }
}

export async function editAuctionPage(req, res) {
  try {
    const result = await auctions.findEditableAuction(
      parseInt(req.params.id, 10),
      req.session.user.id,
    );
    if (result.rowCount === 0)
      return res.status(400).send("Auction cannot be edited");
    res.render("edit-auction.ejs", { auction: result.rows[0] });
  } catch (error) {
    console.error("Edit auction page error:", error);
    res.status(500).send("Failed to load auction editor");
  }
}

export async function updateAuction(req, res) {
  try {
    const startsAt = new Date(req.body.startsAt);
    const endsAt = new Date(req.body.endsAt);
    if (
      !Number.isFinite(startsAt.getTime()) ||
      !Number.isFinite(endsAt.getTime()) ||
      startsAt >= endsAt
    )
      return res.status(400).send("Start and end times are invalid");
    const now = new Date();
    if (endsAt <= now)
      return res.status(400).send("Auction end time must be in the future");

    const result = await auctions.updateAuction(
      parseInt(req.params.id, 10),
      req.session.user.id,
      {
        title: req.body.title,
        description: req.body.description,
        category: req.body.category,
        quantity: parseInt(req.body.quantity, 10),
        unit: req.body.unit,
        imageUrl: req.body.imageUrl || req.body.image_url || null,
        startingPrice: parseFloat(req.body.startingPrice),
        reservePrice: req.body.reservePrice
          ? parseFloat(req.body.reservePrice)
          : null,
        minimumIncrement: parseFloat(req.body.minimumIncrement || 1),
        deliveryLocation: req.body.deliveryLocation,
        startsAt,
        endsAt,
        antiSnipingMinutes: parseInt(req.body.antiSnipingMinutes || 2, 10),
        status: startsAt <= now ? "live" : "scheduled",
      },
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    if (req.body.imageUrls?.length) {
      await pool.query("DELETE FROM auction_images WHERE auction_id=$1", [
        req.params.id,
      ]);
      for (const [index, imageUrl] of req.body.imageUrls.entries()) {
        await pool.query(
          "INSERT INTO auction_images(auction_id,image_url,sort_order) VALUES($1,$2,$3)",
          [req.params.id, imageUrl, index],
        );
      }
    }
    res.redirect(`/auction/${req.params.id}`);
  } catch (error) {
    console.error("Update auction error:", error);
    res.status(500).send("Failed to update auction");
  }
}

export async function approveAuction(req, res) {
  const result = await auctions.approveAuction(
    parseInt(req.params.id, 10),
    req.session.user.id,
  );
  if (result.error)
    return res
      .status(result.status)
      .json({ success: false, message: result.error });
  res.json(result);
}

export async function rejectAuction(req, res) {
  const result = await auctions.rejectAuction(
    parseInt(req.params.id, 10),
    req.session.user.id,
  );
  if (result.error)
    return res
      .status(result.status)
      .json({ success: false, message: result.error });
  res.json(result);
}

export async function cancelAuction(req, res) {
  try {
    const result = await auctions.cancelAuction(
      parseInt(req.params.id, 10),
      req.session.user.id,
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    res.json(result);
  } catch (error) {
    console.error("Cancel auction error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to cancel auction" });
  }
}

export async function auctionHistory(req, res) {
  try {
    const [winning, lost, attended] = await Promise.all([
      auctions.findWinningAuctions(req.session.user.id),
      auctions.findLostAuctions(req.session.user.id),
      auctions.findAttendedAuctions(req.session.user.id),
    ]);
    res.render("auction-history.ejs", {
      winningAuctions: winning.rows,
      lostAuctions: lost.rows,
      attendedAuctions: attended.rows,
    });
  } catch (error) {
    console.error("Auction history error:", error);
    res.status(500).send("Failed to load auction history");
  }
}

export async function activeBids(req, res) {
  try {
    const result = await auctions.findActiveBidAuctions(req.session.user.id);
    res.render("active-bids.ejs", { auctions: result.rows });
  } catch (error) {
    console.error("Active auction bids error:", error);
    res.status(500).send("Failed to load active bids");
  }
}

export async function auctionNotificationsPage(req, res) {
  try {
    const result = await auctions.findAuctionNotifications(req.session.user.id);
    res.render("auction-notifications.ejs", { notifications: result.rows });
  } catch (error) {
    console.error("Auction notifications page error:", error);
    res.status(500).send("Failed to load notifications");
  }
}

export async function markAllAuctionNotificationsRead(req, res) {
  try {
    const result = await auctions.markAllAuctionNotificationsRead(
      req.session.user.id,
    );
    res.json({ success: true, updated: result.rowCount });
  } catch (error) {
    console.error("Mark auction notifications read error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to update notifications" });
  }
}

export async function auctionNotifications(req, res) {
  try {
    const result = await auctions.findAuctionNotifications(req.session.user.id);
    res.json({ notifications: result.rows });
  } catch (error) {
    res
      .status(500)
      .json({ success: false, message: "Failed to load notifications" });
  }
}
