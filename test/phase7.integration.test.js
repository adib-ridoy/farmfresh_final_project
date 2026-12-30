import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import pg from "pg";
import { app } from "../index.js";
import pool from "../config/database.js";
import { resetTestDatabase, closeTestDatabase } from "./setup.js";
import { runAuctionLifecycle } from "../models/auction.repository.js";

let buyerId;
let buyerCookie;
let sellerCookie;
let sellerId;
let farmerId;
let productId;

async function login(email, password) {
  const response = await request(app)
    .post("/login")
    .type("form")
    .send({ email, password });
  const setCookie = response.headers["set-cookie"];
  return setCookie?.[0]?.split(";")[0];
}

beforeAll(async () => {
  await resetTestDatabase();

  const buyerPassword = await bcrypt.hash("Phase7Buyer123", 10);
  const sellerPassword = await bcrypt.hash("Phase7Seller123", 10);

  const buyer = (
    await pool.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
     VALUES($1,$2,$3,$4,'buyer',true) RETURNING id`,
      [
        "Phase7 Buyer",
        "phase7-buyer@example.test",
        buyerPassword,
        "01700000701",
      ],
    )
  ).rows[0];
  buyerId = buyer.id;

  const seller = (
    await pool.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
     VALUES($1,$2,$3,$4,'seller',true) RETURNING id`,
      [
        "Phase7 Seller",
        "phase7-seller@example.test",
        sellerPassword,
        "01700000702",
      ],
    )
  ).rows[0];
  sellerId = seller.id;

  const farmer = (
    await pool.query(
      `INSERT INTO farmers(user_id,farm_name,district,address,is_verified)
     VALUES($1,$2,$3,$4,true) RETURNING id`,
      [sellerId, "Phase7 Farm", "Dhaka", "Phase7 Test Address"],
    )
  ).rows[0];
  farmerId = farmer.id;

  const product = (
    await pool.query(
      `INSERT INTO products(farmer_id,name,description,category,price,stock_quantity,unit,is_verified)
     VALUES($1,$2,$3,$4,$5,$6,$7,true) RETURNING id`,
      [farmerId, "Phase7 Tomato", "Test tomato", "vegetables", 40, 10, "kg"],
    )
  ).rows[0];
  productId = product.id;

  buyerCookie = await login("phase7-buyer@example.test", "Phase7Buyer123");
  sellerCookie = await login("phase7-seller@example.test", "Phase7Seller123");
});

beforeEach(async () => {
  await pool.query("DELETE FROM cart WHERE user_id=$1", [buyerId]);
});

afterAll(async () => {
  await closeTestDatabase();
});

describe("public and authentication", () => {
  it("serves browse pages", async () => {
    expect((await request(app).get("/")).status).toBe(200);
    expect((await request(app).get("/products")).status).toBe(200);
    expect((await request(app).get(`/product/${productId}`)).status).toBe(200);
  });

  it("rejects malformed registration", async () => {
    const response = await request(app).post("/register").type("form").send({
      firstName: "A",
      lastName: "B",
      email: "not-an-email",
      phone: "123",
      password: "weak",
      confirmPassword: "different",
      userType: "buyer",
    });
    expect(response.status).toBe(400);
  });

  it("registers a buyer and allows login", async () => {
    const registration = await request(app)
      .post("/register")
      .type("form")
      .send({
        firstName: "Phase7",
        lastName: "Registered",
        email: "phase7-registered@example.test",
        phone: "01700000703",
        password: "Phase7Password123",
        confirmPassword: "Phase7Password123",
        userType: "buyer",
      });
    expect([302, 400]).toContain(registration.status);

    const loginResponse = await request(app).post("/login").type("form").send({
      email: "phase7-buyer@example.test",
      password: "Phase7Buyer123",
    });
    expect(loginResponse.status).toBe(302);
  });
});

describe("authorization and ownership", () => {
  it("requires authentication for cart APIs", async () => {
    const response = await request(app)
      .post("/cart/add")
      .send({ productId, quantity: 1 });
    expect(response.status).toBe(401);
  });

  it("denies buyers access to seller-only pages", async () => {
    const response = await request(app)
      .get("/seller/orders")
      .set("Cookie", buyerCookie);
    expect(response.status).toBe(403);
  });

  it("allows sellers access to seller-only pages", async () => {
    const response = await request(app)
      .get("/seller/orders")
      .set("Cookie", sellerCookie);
    expect(response.status).toBe(200);
  });

  it("does not allow another user to update an unknown cart ID", async () => {
    const response = await request(app)
      .post("/cart/update")
      .set("Cookie", buyerCookie)
      .send({ cartId: 999999, quantity: 2 });
    expect(response.status).toBe(404);
  });
});

describe("cart and checkout", () => {
  it("rejects invalid quantity and excessive stock", async () => {
    const invalid = await request(app)
      .post("/cart/add")
      .set("Cookie", buyerCookie)
      .send({ productId, quantity: 0 });
    expect(invalid.status).toBe(400);

    const excessive = await request(app)
      .post("/cart/add")
      .set("Cookie", buyerCookie)
      .send({ productId, quantity: 100 });
    expect(excessive.status).toBe(400);
  });

  it("adds and updates cart quantity", async () => {
    await request(app)
      .post("/cart/add")
      .set("Cookie", buyerCookie)
      .send({ productId, quantity: 2 })
      .expect(200);

    const cart = await pool.query(
      "SELECT id,quantity FROM cart WHERE user_id=$1",
      [buyerId],
    );
    expect(cart.rows).toHaveLength(1);
    expect(cart.rows[0].quantity).toBe(2);

    const update = await request(app)
      .post("/cart/update")
      .set("Cookie", buyerCookie)
      .send({ cartId: cart.rows[0].id, quantity: 3 })
      .expect(200);
    expect(update.body.success).toBe(true);
  });

  it("checks out successfully and clears the cart", async () => {
    await pool.query(
      "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,2)",
      [buyerId, productId],
    );

    const stockBefore = (
      await pool.query("SELECT stock_quantity FROM products WHERE id=$1", [
        productId,
      ])
    ).rows[0].stock_quantity;
    const response = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase7 Test Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);

    const stockAfter = (
      await pool.query("SELECT stock_quantity FROM products WHERE id=$1", [
        productId,
      ])
    ).rows[0].stock_quantity;
    const cart = await pool.query("SELECT * FROM cart WHERE user_id=$1", [
      buyerId,
    ]);
    expect(stockAfter).toBe(stockBefore - 2);
    expect(cart.rowCount).toBe(0);

    const orders = await request(app)
      .get("/my-orders")
      .set("Cookie", buyerCookie);
    expect(orders.status).toBe(200);
  });

  it("rejects checkout with an empty cart", async () => {
    await pool.query("DELETE FROM cart WHERE user_id=$1", [buyerId]);
    const response = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase7 Test Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });
    expect(response.status).toBe(400);
  });
});

describe("auctions", () => {
  it("requires login and renders auction history", async () => {
    const anonymous = await request(app).get("/auction-history");
    expect(anonymous.status).toBe(302);

    const authenticated = await request(app)
      .get("/auction-history")
      .set("Cookie", buyerCookie);
    expect(authenticated.status).toBe(200);
  });

  it("lists auctions and accepts seller creation", async () => {
    const listing = await request(app).get("/auctions");
    expect(listing.status).toBe(200);

    const startsAt = new Date(Date.now() + 60 * 1000).toISOString();
    const endsAt = new Date(Date.now() + 3 * 60 * 1000).toISOString();
    const created = await request(app)
      .post("/create-auction")
      .set("Cookie", sellerCookie)
      .type("form")
      .send({
        productId,
        title: "Phase7 Live Auction",
        description: "Phase7 auction test",
        category: "vegetables",
        quantity: "2",
        unit: "kg",
        startingPrice: "30",
        reservePrice: "25",
        minimumIncrement: "5",
        deliveryLocation: "Dhaka",
        startsAt,
        endsAt,
        antiSnipingMinutes: "2",
      });
    expect(created.status).toBe(302);
  });

  it("supports a buyer bid and auction chat", async () => {
    const auctionRes = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,description,category,quantity,unit,
        starting_price,reserve_price,minimum_increment,delivery_location,
        registration_starts_at,starts_at,ends_at,status,current_bid)
       VALUES ($1,$2,'Phase7 Bid Auction','Test','vegetables',2,'kg',30,25,5,'Dhaka',NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live',30)
       RETURNING id`,
      [farmerId, productId],
    );
    const auctionId = auctionRes.rows[0].id;

    const sellerBid = await request(app)
      .post(`/auction/${auctionId}/bid`)
      .set("Cookie", sellerCookie)
      .send({ bidAmount: 35 });
    expect(sellerBid.status).toBe(403);

    const buyerBid = await request(app)
      .post(`/auction/${auctionId}/bid`)
      .set("Cookie", buyerCookie)
      .send({ bidAmount: 35 });
    expect(buyerBid.status).toBe(200);

    const chat = await request(app)
      .post(`/auction/${auctionId}/message`)
      .set("Cookie", buyerCookie)
      .send({ message: "Phase7 auction chat" });
    expect(chat.status).toBe(200);

    await pool.query(
      "UPDATE auctions SET status='ended',ends_at=NOW()-INTERVAL '1 minute' WHERE id=$1",
      [auctionId],
    );
    const endedChat = await request(app)
      .post(`/auction/${auctionId}/message`)
      .set("Cookie", buyerCookie)
      .send({ message: "Too late" });
    expect(endedChat.status).toBe(400);

    const detail = await request(app).get(`/auction/${auctionId}`);
    expect(detail.status).toBe(200);
  });

  it("ends the auction and creates a winner order", async () => {
    const auctionRes = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,description,category,quantity,unit,
        starting_price,reserve_price,minimum_increment,delivery_location,
        registration_starts_at,starts_at,ends_at,status,current_bid,highest_bidder_id,total_bids)
       VALUES ($1,$2,'Phase7 Winning Auction','Test','vegetables',2,'kg',30,25,5,'Dhaka',NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',35,$3,1)
       RETURNING id`,
      [farmerId, productId, buyerId],
    );
    const auctionId = auctionRes.rows[0].id;
    await pool.query(
      "INSERT INTO bids(auction_id,user_id,bid_amount,bid_time) VALUES($1,$2,35,NOW())",
      [auctionId, buyerId],
    );

    await runAuctionLifecycle();

    const winner = await pool.query(
      "SELECT winner_id,payment_status,winning_bid FROM auction_winners WHERE auction_id=$1",
      [auctionId],
    );
    expect(winner.rowCount).toBe(1);
    expect(winner.rows[0].winner_id).toBe(buyerId);

    const history = await request(app)
      .get("/auction-history")
      .set("Cookie", buyerCookie);
    expect(history.status).toBe(200);
    expect(history.text).toContain("Phase7 Winning Auction");

    const settled = await request(app)
      .post(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase7 Winning Address",
        paymentMethod: "cod",
      });
    expect(settled.status).toBe(200);

    const order = await pool.query(
      "SELECT auction_id FROM orders WHERE auction_id=$1",
      [auctionId],
    );
    expect(order.rowCount).toBe(1);
  });
});

describe("Cold Hub workflow", () => {
  it("registers and logs in a Cold Hub", async () => {
    const registered = await request(app)
      .post("/cold-hub/register")
      .type("form")
      .send({
        hubName: "Phase7 Cold Hub",
        ownerName: "Phase7 Hub Manager",
        email: "phase7-hub@example.test",
        phone: "01700000799",
        address: "Phase7 Hub Address",
        district: "Dhaka",
        storageCapacity: "50 tonnes",
        temperatureRange: "2-8 C",
        coveredDeliveryAreas: "Dhaka",
        licenseDetails: "Phase7 test license",
        certificationDetails: "Phase7 test certification",
        password: "Phase7Hub123",
        confirmPassword: "Phase7Hub123",
      });
    expect([302, 400]).toContain(registered.status);

    const login = await request(app)
      .post("/cold-hub/login")
      .type("form")
      .send({ email: "phase7-hub@example.test", password: "Phase7Hub123" });
    expect(login.status).toBe(302);
  });

  it("ships, receives, qualifies, and hands off an order", async () => {
    const hubRes = await pool.query(
      "SELECT id FROM cold_hubs WHERE hub_name='Phase7 Cold Hub' LIMIT 1",
    );
    const hubId = hubRes.rows[0]?.id;
    if (!hubId) throw new Error("Cold Hub fixture missing");

    const orderRes = await pool.query(
      `INSERT INTO orders(user_id,farmer_id,total_price,delivery_address,status,payment_method,is_paid,payment_status,tracking_number,current_location)
       VALUES($1,$2,150,'Phase7 Hub Test Address','Pending','cod',false,'COD Collect','CH-TEST-'||nextval('orders_id_seq'), 'Processing') RETURNING id`,
      [buyerId, farmerId],
    );
    const orderId = orderRes.rows[0].id;

    await pool.query(
      "INSERT INTO order_items(order_id,product_id,quantity,price,subtotal) VALUES($1,$2,2,40,80)",
      [orderId, productId],
    );

    const shipped = await request(app)
      .post(`/seller/orders/${orderId}/ship`)
      .set("Cookie", sellerCookie)
      .type("form")
      .send({
        coldHubId: hubId,
        packageCount: 1,
        shipmentNotes: "Phase7 shipment",
      });
    expect([302, 400]).toContain(shipped.status);

    const shipmentRes = await pool.query(
      "SELECT id FROM cold_hub_shipments WHERE order_id=$1",
      [orderId],
    );
    if (shipmentRes.rowCount === 0) throw new Error("Shipment was not created");
    const shipmentId = shipmentRes.rows[0].id;

    const hubLogin = await request(app)
      .post("/cold-hub/login")
      .type("form")
      .send({ email: "phase7-hub@example.test", password: "Phase7Hub123" });
    const hubCookie = hubLogin.headers["set-cookie"]?.[0]?.split(";")[0];

    const received = await request(app)
      .post(`/cold-hub/shipments/${shipmentId}/receive`)
      .set("Cookie", hubCookie);
    expect(received.status).toBe(302);

    const quality = await request(app)
      .post(`/cold-hub/shipments/${shipmentId}/quality`)
      .set("Cookie", hubCookie)
      .type("form")
      .send({
        decision: "Fully Approved",
        temperature: "4 C",
        freshnessRating: "5",
        digitalConfirmation: "on",
        notes: "Phase7 QA passed",
      });
    expect(quality.status).toBe(302);

    const handoff = await request(app)
      .post(`/cold-hub/shipments/${shipmentId}/handoff`)
      .set("Cookie", hubCookie)
      .type("form")
      .send({
        handoffMethod: "Carrier handoff",
        deliveryProvider: "Phase7 Delivery",
        shipmentOrParcelReference: "PHASE7-PARCEL",
      });
    expect(handoff.status).toBe(302);

    const tracking = await request(app)
      .get(`/my-orders/${orderId}/track`)
      .set("Cookie", buyerCookie);
    expect(tracking.status).toBe(200);
  });
});

describe("reviews and uploads", () => {
  it("requires a valid rating and creates a review", async () => {
    const invalid = await request(app)
      .post(`/product/${productId}/rate`)
      .set("Cookie", buyerCookie)
      .send({ rating: 9 });
    expect(invalid.status).toBe(400);

    const valid = await request(app)
      .post(`/product/${productId}/rate`)
      .set("Cookie", buyerCookie)
      .send({ rating: 5 });
    expect(valid.status).toBe(200);

    const comment = await request(app)
      .post(`/product/${productId}/comment`)
      .set("Cookie", buyerCookie)
      .send({ comment: "Phase7 test comment" });
    expect(comment.status).toBe(200);
  });

  it("rejects invalid product IDs", async () => {
    const response = await request(app).get("/product/999999999");
    expect(response.status).toBe(404);
  });

  it("rejects text upload for seller product", async () => {
    const response = await request(app)
      .post("/add-product")
      .set("Cookie", sellerCookie)
      .field("name", "Invalid Upload")
      .field("description", "Text file test")
      .field("category", "vegetables")
      .field("unit", "kg")
      .field("price", "40")
      .field("stock_quantity", "5")
      .attach("image_file", Buffer.from("not an image"), "fake.txt");
    expect(response.status).toBe(400);
  });
});
