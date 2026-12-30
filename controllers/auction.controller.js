import * as auctions from "../models/auction.repository.js";
import pool from "../config/database.js";

export async function listAuctions(req, res) {
  try {
    await auctions.runAuctionLifecycle();
    const status = ["scheduled", "live", "ended"].includes(req.query.status)
      ? req.query.status
      : null;
    const result = await auctions.findAuctions(status);
    res.render("auctions.ejs", { auctions: result.rows, status });
  } catch (error) {
    console.error("Auction list error:", error);
    res.status(500).send("Failed to load auctions");
  }
}

export async function auctionDetail(req, res) {
  try {
    await auctions.runAuctionLifecycle();
    const auctionRes = await auctions.findAuctionById(req.params.id);
    if (auctionRes.rowCount === 0)
      return res.status(404).send("Auction not found");

    const [bids, messages] = await Promise.all([
      auctions.findAuctionBids(req.params.id),
      auctions.findAuctionMessages(req.params.id),
    ]);

    res.render("auction-detail.ejs", {
      auction: auctionRes.rows[0],
      bids: bids.rows,
      messages: messages.rows,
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

    const now = new Date();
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
    const result = await pool.query(
      `SELECT * FROM auctions WHERE farmer_id=$1 ORDER BY created_at DESC`,
      [farmer.rows[0].id],
    );
    res.render("seller-auctions.ejs", { auctions: result.rows });
  } catch (error) {
    console.error("Seller auctions error:", error);
    res.status(500).send("Failed to load seller auctions");
  }
}

export async function placeBid(req, res) {
  try {
    const bidAmount = parseFloat(req.body.bidAmount);
    if (!Number.isFinite(bidAmount) || bidAmount <= 0)
      return res
        .status(400)
        .json({ success: false, message: "Invalid bid amount" });

    const result = await auctions.placeBid(
      parseInt(req.params.id, 10),
      req.session.user.id,
      bidAmount,
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });

    req.app.locals.io?.to(`auction:${req.params.id}`).emit("bid:update", {
      auctionId: Number(req.params.id),
      bidAmount: result.bidAmount,
      bidderName: req.session.user.name,
      endsAt: result.endsAt,
    });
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
    });
    res.json({ success: true });
  } catch (error) {
    console.error("Auction message error:", error);
    res.status(500).json({ success: false, message: "Failed to send message" });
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
        status: startsAt <= new Date() ? "live" : "scheduled",
      },
    );
    if (result.error)
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    res.redirect(`/auction/${req.params.id}`);
  } catch (error) {
    console.error("Update auction error:", error);
    res.status(500).send("Failed to update auction");
  }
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
    const [winning, attended] = await Promise.all([
      auctions.findWinningAuctions(req.session.user.id),
      auctions.findAttendedAuctions(req.session.user.id),
    ]);
    res.render("auction-history.ejs", {
      winningAuctions: winning.rows,
      attendedAuctions: attended.rows,
    });
  } catch (error) {
    console.error("Auction history error:", error);
    res.status(500).send("Failed to load auction history");
  }
}

export async function auctionNotifications(req, res) {
  try {
    const result = await pool.query(
      `SELECT * FROM auction_notifications
       WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,
      [req.session.user.id],
    );
    res.json({ notifications: result.rows });
  } catch (error) {
    res
      .status(500)
      .json({ success: false, message: "Failed to load notifications" });
  }
}
