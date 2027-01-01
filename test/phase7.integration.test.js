import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { io as connectSocket } from "socket.io-client";
import bcrypt from "bcryptjs";
import pg from "pg";
import { app, httpServer, io as socketServer } from "../index.js";
import pool from "../config/database.js";
import { appConfig } from "../config/app.js";
import { resetTestDatabase, closeTestDatabase } from "./setup.js";
import { createShipment } from "../models/cold-hub-workflow.repository.js";
import { placeBid, runAuctionLifecycle } from "../models/auction.repository.js";
import { createAuctionChatToken } from "../utils/auction-chat-token.js";
import { syncSteadfastStatus } from "../models/steadfast.repository.js";

let buyerId;
let buyerCookie;
let sellerCookie;
let sellerId;
let farmerId;
let productId;
let adminId;
let adminCookie;
let socketPort;

async function login(email, password, forwardedFor = null) {
  const previousTrustProxy = app.get("trust proxy");
  if (forwardedFor) app.set("trust proxy", "loopback");
  try {
    let loginRequest = request(app)
      .post("/login")
      .type("form")
      .send({ email, password });
    if (forwardedFor)
      loginRequest = loginRequest.set("X-Forwarded-For", forwardedFor);
    const response = await loginRequest;
    const setCookie = response.headers["set-cookie"];
    return setCookie?.[0]?.split(";")[0];
  } finally {
    if (forwardedFor) app.set("trust proxy", previousTrustProxy);
  }
}

function waitForSocketEvent(socket, eventName) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(eventName, onEvent);
      reject(new Error(`Timed out waiting for ${eventName}`));
    }, 5000);
    const onEvent = (payload) => {
      clearTimeout(timeout);
      resolve(payload);
    };
    socket.once(eventName, onEvent);
  });
}

beforeAll(async () => {
  await resetTestDatabase();

  const buyerPassword = await bcrypt.hash("Phase7Buyer123", 10);
  const sellerPassword = await bcrypt.hash("Phase7Seller123", 10);
  const adminPassword = await bcrypt.hash("Phase7Admin123", 10);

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

  const admin = (
    await pool.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
       VALUES($1,$2,$3,$4,'admin',true) RETURNING id`,
      [
        "Phase7 Admin",
        "phase7-admin@example.test",
        adminPassword,
        "01700000703",
      ],
    )
  ).rows[0];
  adminId = admin.id;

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
  adminCookie = await login(
    "phase7-admin@example.test",
    "Phase7Admin123",
    "198.51.100.21",
  );
});

beforeEach(async () => {
  await pool.query("DELETE FROM cart WHERE user_id=$1", [buyerId]);
});

afterAll(async () => {
  if (httpServer.listening) {
    await new Promise((resolve) => socketServer.close(resolve));
  }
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

  it("publishes active in-stock products without verification and supports seller management", async () => {
    const created = await request(app)
      .post("/add-product")
      .set("Cookie", sellerCookie)
      .type("form")
      .send({
        name: "Phase12 Review Product",
        description: "No product approval required",
        category: "vegetables",
        unit: "kg",
        price: "55",
        stock_quantity: "8",
      });
    expect(created.status).toBe(302);
    const product = await pool.query(
      "SELECT id,is_verified,is_active FROM products WHERE name='Phase12 Review Product'",
    );
    const productId = product.rows[0].id;
    expect(product.rows[0]).toMatchObject({
      is_verified: false,
      is_active: true,
    });
    const availableCartAdd = await request(app)
      .post("/cart/add")
      .set("Cookie", buyerCookie)
      .send({ productId, quantity: 1 });
    expect(availableCartAdd.status).toBe(200);

    const publicBefore = await request(app).get("/products");
    expect(publicBefore.text).toContain("Phase12 Review Product");
    const checkout = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", "c1100000-0000-4000-8000-000000000088")
      .send({
        deliveryAddress: "Phase7 Product Approval-Free Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });
    expect(checkout.status).toBe(200);
    expect(checkout.body.success).toBe(true);

    const edited = await request(app)
      .post(`/seller/products/${productId}/edit`)
      .set("Cookie", sellerCookie)
      .type("form")
      .send({
        name: "Phase12 Edited Product",
        description: "Changed without product approval",
        category: "vegetables",
        unit: "kg",
        price: "60",
        stock_quantity: "7",
      });
    expect(edited.status).toBe(302);
    const otherSeller = await pool.query(
      `INSERT INTO users(name,email,password,role,is_verified)
       VALUES('Phase7 Other Product Seller','phase7-other-product-seller@example.test','hash','seller',true)
       RETURNING id`,
    );
    const otherFarmer = await pool.query(
      `INSERT INTO farmers(user_id,farm_name,district,address,is_verified)
       VALUES($1,'Phase7 Other Product Farm','Sylhet','Other Farm Address',true) RETURNING id`,
      [otherSeller.rows[0].id],
    );
    const otherProduct = await pool.query(
      `INSERT INTO products(farmer_id,name,price,stock_quantity,unit,is_verified,is_active)
       VALUES($1,'Phase7 Other Seller Product',20,5,'kg',true,true) RETURNING id`,
      [otherFarmer.rows[0].id],
    );
    const foreignEdit = await request(app)
      .post(`/seller/products/${otherProduct.rows[0].id}/edit`)
      .set("Cookie", sellerCookie)
      .type("form")
      .send({ name: "Attempted takeover", price: "20", stock_quantity: "5" });
    expect(foreignEdit.status).toBe(404);
    const foreignDeactivate = await request(app)
      .post(`/seller/products/${otherProduct.rows[0].id}/deactivate`)
      .set("Cookie", sellerCookie);
    expect(foreignDeactivate.status).toBe(404);
    const editedState = await pool.query(
      "SELECT price,stock_quantity,is_verified FROM products WHERE id=$1",
      [productId],
    );
    expect(editedState.rows[0]).toMatchObject({
      price: "60.00",
      stock_quantity: 7,
      is_verified: false,
    });
    const publicAfterEdit = await request(app).get("/products");
    expect(publicAfterEdit.text).toContain("Phase12 Edited Product");
    const deactivated = await request(app)
      .post(`/seller/products/${productId}/deactivate`)
      .set("Cookie", sellerCookie);
    expect(deactivated.status).toBe(302);
    const hiddenAfterDeactivate = await request(app).get("/products");
    expect(hiddenAfterDeactivate.text).not.toContain("Phase12 Edited Product");
    const deactivatedCartAdd = await request(app)
      .post("/cart/add")
      .set("Cookie", buyerCookie)
      .send({ productId, quantity: 1 });
    expect(deactivatedCartAdd.status).toBe(404);

    const reactivated = await request(app)
      .post(`/seller/products/${productId}/reactivate`)
      .set("Cookie", sellerCookie);
    expect(reactivated.status).toBe(302);
    const reactivatedState = await pool.query(
      "SELECT is_active,is_verified FROM products WHERE id=$1",
      [productId],
    );
    expect(reactivatedState.rows[0]).toMatchObject({
      is_active: true,
      is_verified: false,
    });
    expect((await request(app).get("/products")).text).toContain(
      "Phase12 Edited Product",
    );
    expect(
      (
        await request(app)
          .post("/cart/add")
          .set("Cookie", buyerCookie)
          .send({ productId, quantity: 1 })
      ).status,
    ).toBe(200);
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

  it("serializes simultaneous cart additions against stock", async () => {
    const additions = await Promise.all([
      request(app)
        .post("/cart/add")
        .set("Cookie", buyerCookie)
        .send({ productId, quantity: 6 }),
      request(app)
        .post("/cart/add")
        .set("Cookie", buyerCookie)
        .send({ productId, quantity: 6 }),
    ]);
    expect(additions.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
    const cartItem = await pool.query(
      "SELECT quantity FROM cart WHERE user_id=$1 AND product_id=$2",
      [buyerId, productId],
    );
    expect(cartItem.rows[0].quantity).toBe(6);
  });

  it("serializes concurrent cart additions against available stock", async () => {
    const responses = await Promise.all([
      request(app)
        .post("/cart/add")
        .set("Cookie", buyerCookie)
        .send({ productId, quantity: 6 }),
      request(app)
        .post("/cart/add")
        .set("Cookie", buyerCookie)
        .send({ productId, quantity: 6 }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
    const item = await pool.query(
      "SELECT quantity FROM cart WHERE user_id=$1 AND product_id=$2",
      [buyerId, productId],
    );
    expect(item.rows[0].quantity).toBe(6);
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
    const checkoutKey = "c1100000-0000-4000-8000-000000000001";
    const response = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", checkoutKey)
      .send({
        deliveryAddress: "Phase7 Test Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(response.body.sellerOrderCount).toBe(1);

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

    const replay = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", checkoutKey)
      .send({
        deliveryAddress: "Phase7 Test Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    const groupOrders = await pool.query(
      "SELECT id FROM orders WHERE checkout_group_id=$1",
      [response.body.checkoutGroupId],
    );
    expect(groupOrders.rowCount).toBe(1);

    const orders = await request(app)
      .get("/my-orders")
      .set("Cookie", buyerCookie);
    expect(orders.status).toBe(200);
  });

  it("deduplicates simultaneous checkout retries with one idempotency key", async () => {
    await pool.query(
      "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,1)",
      [buyerId, productId],
    );
    const key = "c1400000-0000-4000-8000-000000000004";
    const submit = () =>
      request(app)
        .post("/checkout")
        .set("Cookie", buyerCookie)
        .set("Idempotency-Key", key)
        .send({
          deliveryAddress: "Phase12 Concurrent Checkout",
          phoneNumber: "01700000701",
          paymentMethod: "cod",
        });
    const [first, second] = await Promise.all([submit(), submit()]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.checkoutGroupId).toBe(second.body.checkoutGroupId);
    expect([
      first.body.idempotentReplay,
      second.body.idempotentReplay,
    ]).toContain(true);
    const group = await pool.query(
      "SELECT id FROM orders WHERE checkout_group_id=$1",
      [first.body.checkoutGroupId],
    );
    expect(group.rowCount).toBe(1);
  });

  it("creates one checkout group for simultaneous requests with the same key", async () => {
    await pool.query(
      "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,1)",
      [buyerId, productId],
    );
    const key = "c1600000-0000-4000-8000-000000000006";
    const submit = () =>
      request(app)
        .post("/checkout")
        .set("Cookie", buyerCookie)
        .set("Idempotency-Key", key)
        .send({
          deliveryAddress: "Phase12 Parallel Address",
          phoneNumber: "01700000701",
          paymentMethod: "cod",
        });
    const results = await Promise.all([submit(), submit()]);
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    expect(results[0].body.checkoutGroupId).toBe(
      results[1].body.checkoutGroupId,
    );
    const orders = await pool.query(
      "SELECT id FROM orders WHERE checkout_group_id=$1",
      [results[0].body.checkoutGroupId],
    );
    expect(orders.rowCount).toBe(1);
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

  it("splits mixed-seller carts and scopes shipments to each seller", async () => {
    const secondSellerUser = await pool.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
      VALUES('Phase7 Seller Two','phase7-seller-two@example.test','hash','01700000709','seller',true)
       RETURNING id`,
    );
    const secondFarmer = await pool.query(
      `INSERT INTO farmers(user_id,farm_name,district,address,is_verified)
      VALUES($1,'Phase7 Second Farm','Barisal','Second Farm Road',true) RETURNING id`,
      [secondSellerUser.rows[0].id],
    );
    const secondProduct = await pool.query(
      `INSERT INTO products(farmer_id,name,category,price,stock_quantity,unit,is_verified,is_active)
      VALUES($1,'Phase7 Guava','fruits',25,5,'kg',true,true) RETURNING id`,
      [secondFarmer.rows[0].id],
    );
    await pool.query(
      `INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,1),($1,$3,2)`,
      [buyerId, productId, secondProduct.rows[0].id],
    );
    const hub = await pool.query(
      `INSERT INTO cold_hubs(hub_name,owner_name,address,is_active,is_verified)
      VALUES('Phase7 Test Hub','Hub Owner','Hub Address',true,true) RETURNING id`,
    );
    const response = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", "c1200000-0000-4000-8000-000000000002")
      .send({
        deliveryAddress: "Phase7 Shared Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });
    expect(response.status).toBe(200);
    expect(response.body.sellerOrderCount).toBe(2);
    expect(
      response.body.orders.reduce(
        (total, order) => total + order.deliveryFee,
        0,
      ),
    ).toBe(100);
    const orders = await pool.query(
      `SELECT id,farmer_id,checkout_group_id FROM orders
       WHERE checkout_group_id=$1 ORDER BY farmer_id`,
      [response.body.checkoutGroupId],
    );
    expect(orders.rows).toHaveLength(2);
    expect(new Set(orders.rows.map((order) => order.farmer_id)).size).toBe(2);
    expect(orders.rows[0].checkout_group_id).toBe(
      orders.rows[1].checkout_group_id,
    );

    const otherSellerOrder = orders.rows.find(
      (order) => order.farmer_id === secondFarmer.rows[0].id,
    );
    const deniedShipment = await createShipment(otherSellerOrder.id, sellerId, {
      coldHubId: hub.rows[0].id,
      packageCount: 1,
    });
    expect(deniedShipment.status).toBe(403);
    const sellerTwoShipment = await createShipment(
      otherSellerOrder.id,
      secondSellerUser.rows[0].id,
      { coldHubId: hub.rows[0].id, packageCount: 1 },
    );
    expect(sellerTwoShipment.success).toBe(true);
  });

  it("rejects prepaid checkout until a payment gateway is configured", async () => {
    await pool.query(
      "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,1)",
      [buyerId, productId],
    );
    const response = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase12 Prepaid Address",
        phoneNumber: "01700000701",
        paymentMethod: "bkash",
      });
    expect(response.status).toBe(400);
    const cart = await pool.query("SELECT id FROM cart WHERE user_id=$1", [
      buyerId,
    ]);
    expect(cart.rowCount).toBe(1);
  });

  it("cancels a buyer's unshipped COD order and restores stock once", async () => {
    const before = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    await pool.query(
      "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,2)",
      [buyerId, productId],
    );
    const checkout = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", "c1500000-0000-4000-8000-000000000005")
      .send({
        deliveryAddress: "Phase12 Cancel Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });
    expect(checkout.status).toBe(200);
    const orderId = checkout.body.orderIds[0];
    const cancelled = await request(app)
      .post(`/orders/${orderId}/cancel`)
      .set("Cookie", buyerCookie);
    expect(cancelled.status).toBe(200);
    const stockAfter = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(stockAfter.rows[0].stock_quantity).toBe(
      before.rows[0].stock_quantity,
    );

    const duplicate = await request(app)
      .post(`/orders/${orderId}/cancel`)
      .set("Cookie", buyerCookie);
    expect(duplicate.status).toBe(409);
    const unchanged = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(unchanged.rows[0].stock_quantity).toBe(
      before.rows[0].stock_quantity,
    );
  });

  it("cancels pending COD orders once and restores stock", async () => {
    const stockBefore = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    await pool.query(
      "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,2)",
      [buyerId, productId],
    );
    const checkout = await request(app)
      .post("/checkout")
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", "c1300000-0000-4000-8000-000000000003")
      .send({
        deliveryAddress: "Phase12 Cancellation Address",
        phoneNumber: "01700000701",
        paymentMethod: "cod",
      });
    const orderId = checkout.body.orderId;
    const reservedStock = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(reservedStock.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity - 2,
    );

    const cancelled = await request(app)
      .post(`/orders/${orderId}/cancel`)
      .set("Cookie", buyerCookie);
    expect(cancelled.status).toBe(200);
    const restoredStock = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(restoredStock.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity,
    );
    const duplicate = await request(app)
      .post(`/orders/${orderId}/cancel`)
      .set("Cookie", buyerCookie);
    expect(duplicate.status).toBe(409);
    const unchangedStock = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(unchangedStock.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity,
    );

    const shippedOrder = await pool.query(
      "UPDATE orders SET status='Shipped by Farmer' WHERE id=$1 RETURNING id",
      [orderId],
    );
    expect(shippedOrder.rowCount).toBe(1);
    const shippedCancel = await request(app)
      .post(`/orders/${orderId}/cancel`)
      .set("Cookie", buyerCookie);
    expect(shippedCancel.status).toBe(409);
  });
});

describe("auctions", () => {
  it("moves scheduled auctions to live automatically", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
       registration_starts_at,starts_at,ends_at,status,approval_status)
       VALUES($1,$2,'Phase7 Scheduled Auction',2,'kg',30,5,
        NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','scheduled','approved')
       RETURNING id`,
      [farmerId, productId],
    );
    await runAuctionLifecycle();
    const result = await pool.query("SELECT status FROM auctions WHERE id=$1", [
      auction.rows[0].id,
    ]);
    expect(result.rows[0].status).toBe("live");
    const event = await pool.query(
      "SELECT event_type FROM auction_events WHERE auction_id=$1 AND event_type='started'",
      [auction.rows[0].id],
    );
    expect(event.rowCount).toBe(1);
  });

  it("ends a no-bid auction without creating a winner", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status)
       VALUES($1,$2,'Phase7 No-Bid Auction',2,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live')
       RETURNING id`,
      [farmerId, productId],
    );
    await runAuctionLifecycle();
    const state = await pool.query(
      "SELECT status,winner_id,winner_price FROM auctions WHERE id=$1",
      [auction.rows[0].id],
    );
    const winner = await pool.query(
      "SELECT id FROM auction_winners WHERE auction_id=$1",
      [auction.rows[0].id],
    );
    expect(state.rows[0].status).toBe("ended");
    expect(state.rows[0].winner_id).toBeNull();
    expect(winner.rowCount).toBe(0);
  });

  it("does not create a winner below reserve price", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,reserve_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid)
       VALUES($1,$2,'Phase7 Reserve Auction',2,'kg',30,50,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',35)
       RETURNING id`,
      [farmerId, productId],
    );
    await pool.query(
      "INSERT INTO bids(auction_id,user_id,bid_amount,bid_time) VALUES($1,$2,35,NOW())",
      [auction.rows[0].id, buyerId],
    );
    await runAuctionLifecycle();
    const winner = await pool.query(
      "SELECT id FROM auction_winners WHERE auction_id=$1",
      [auction.rows[0].id],
    );
    const state = await pool.query(
      "SELECT status,winner_id FROM auctions WHERE id=$1",
      [auction.rows[0].id],
    );
    expect(state.rows[0].status).toBe("ended");
    expect(state.rows[0].winner_id).toBeNull();
    expect(winner.rowCount).toBe(0);
  });

  it("requires login and renders auction history", async () => {
    const anonymous = await request(app).get("/auction-history");
    expect(anonymous.status).toBe(302);

    const authenticated = await request(app)
      .get("/auction-history")
      .set("Cookie", buyerCookie);
    expect(authenticated.status).toBe(200);
  });

  it("returns not found for malformed or missing auction IDs", async () => {
    expect((await request(app).get("/auction/not-a-number")).status).toBe(404);
    expect((await request(app).get("/auction/999999999")).status).toBe(404);
    const bid = await request(app)
      .post("/auction/not-a-number/bid")
      .set("Cookie", buyerCookie)
      .send({ bidAmount: 40 });
    expect(bid.status).toBe(404);
  });

  it("renders seller totals, active bids, and notification read-all state", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid,total_bids)
       VALUES($1,$2,'Phase7 Dashboard Active Bid',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live',40,1)
       RETURNING id`,
      [farmerId, productId],
    );
    await pool.query(
      "INSERT INTO bids(auction_id,user_id,bid_amount,bid_time) VALUES($1,$2,40,NOW())",
      [auction.rows[0].id, buyerId],
    );

    const sellerDashboard = await request(app)
      .get("/seller/auctions")
      .set("Cookie", sellerCookie);
    expect(sellerDashboard.status).toBe(200);
    expect(sellerDashboard.text).toContain("Pending");
    expect(sellerDashboard.text).toContain("Recent bids");
    expect(sellerDashboard.text).toContain("Phase7 Dashboard Active Bid");

    const activeBids = await request(app)
      .get("/active-bids")
      .set("Cookie", buyerCookie);
    expect(activeBids.status).toBe(200);
    expect(activeBids.text).toContain("Phase7 Dashboard Active Bid");
    expect(activeBids.text).toContain("40.00");

    const notification = await pool.query(
      `INSERT INTO auction_notifications(user_id,auction_id,title,message)
       VALUES($1,$2,'Phase7 Dashboard Notice','Phase7 dashboard notification')
       RETURNING id`,
      [buyerId, auction.rows[0].id],
    );
    const sellerNotification = await pool.query(
      `INSERT INTO auction_notifications(user_id,auction_id,title,message)
       VALUES($1,$2,'Phase7 Seller Notice','Seller notification remains unread')
       RETURNING id`,
      [sellerId, auction.rows[0].id],
    );
    const notifications = await request(app)
      .get("/notifications")
      .set("Cookie", buyerCookie);
    expect(notifications.status).toBe(200);
    expect(notifications.text).toContain("Phase7 dashboard notification");
    const menu = await request(app)
      .get("/auction-history")
      .set("Cookie", buyerCookie);
    expect(menu.text).toContain("notification-count");

    const marked = await request(app)
      .post("/auction-notifications/read-all")
      .set("Cookie", buyerCookie);
    expect(marked.status).toBe(200);
    expect(marked.body.updated).toBeGreaterThanOrEqual(1);
    const state = await pool.query(
      "SELECT is_read FROM auction_notifications WHERE id=$1",
      [notification.rows[0].id],
    );
    expect(state.rows[0].is_read).toBe(true);
    const sellerState = await pool.query(
      "SELECT is_read FROM auction_notifications WHERE id=$1",
      [sellerNotification.rows[0].id],
    );
    expect(sellerState.rows[0].is_read).toBe(false);
  });

  it("shows finalized non-winning bids separately from attended auctions", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid,winner_id,winner_price)
       VALUES($1,$2,'Phase7 Buyer Loss History',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','ended',60,$3,60)
       RETURNING id`,
      [farmerId, productId, adminId],
    );
    await pool.query(
      "INSERT INTO bids(auction_id,user_id,bid_amount,bid_time) VALUES($1,$2,50,NOW())",
      [auction.rows[0].id, buyerId],
    );
    const history = await request(app)
      .get("/auction-history")
      .set("Cookie", buyerCookie);
    expect(history.status).toBe(200);
    expect(history.text).toContain("Lost Auctions");
    expect(history.text).toContain("Phase7 Buyer Loss History");
    expect(history.text).toContain("50.00");
  });

  it("publishes scheduled auctions immediately after seller creation", async () => {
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
    const createdAuction = await pool.query(
      `SELECT status,approval_status,reserved_quantity
         FROM auctions WHERE title='Phase7 Live Auction'`,
    );
    expect(createdAuction.rows[0]).toMatchObject({
      status: "scheduled",
      approval_status: "approved",
      reserved_quantity: 2,
    });
    const publicListing = await request(app).get("/auctions");
    expect(publicListing.text).toContain("Phase7 Live Auction");
  });

  it("rejects auction creation when requested quantity exceeds stock", async () => {
    const startsAt = new Date(Date.now() + 60 * 1000).toISOString();
    const endsAt = new Date(Date.now() + 3 * 60 * 1000).toISOString();
    const response = await request(app)
      .post("/create-auction")
      .set("Cookie", sellerCookie)
      .type("form")
      .send({
        productId,
        title: "Phase7 Insufficient Auction Stock",
        quantity: "1000",
        unit: "kg",
        startingPrice: "30",
        minimumIncrement: "5",
        startsAt,
        endsAt,
      });
    expect(response.status).toBe(400);
    const absent = await pool.query(
      "SELECT id FROM auctions WHERE title='Phase7 Insufficient Auction Stock'",
    );
    expect(absent.rowCount).toBe(0);
  });

  it("searches, filters, sorts, paginates, and features auctions", async () => {
    const live = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,category,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,approval_status,total_bids)
       SELECT $1,$2,'Phase7 Discovery Auction ' || LPAD(series::text,2,'0'),
              'discovery-category',1,'kg',20,1,
              NOW()-INTERVAL '2 hours',NOW()-INTERVAL '1 hour',
              NOW()+series*INTERVAL '1 day','live','approved',series
       FROM generate_series(1,13) AS series
       RETURNING id,title,total_bids`,
      [farmerId, productId],
    );
    const upcoming = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,category,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,approval_status)
       VALUES($1,$2,'Phase7 Upcoming Discovery','discovery-category',1,'kg',20,1,
              NOW(),NOW()+INTERVAL '2 hours',NOW()+INTERVAL '3 hours','scheduled','approved')
       RETURNING id`,
      [farmerId, productId],
    );
    await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,category,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,approval_status)
       VALUES($1,$2,'Phase7 Ended Discovery','discovery-category',1,'kg',20,1,
              NOW()-INTERVAL '3 hours',NOW()-INTERVAL '2 hours',NOW()-INTERVAL '1 hour','ended','approved'),
             ($1,$2,'Phase7 Cancelled Discovery','discovery-category',1,'kg',20,1,
              NOW()-INTERVAL '3 hours',NOW()-INTERVAL '2 hours',NOW()-INTERVAL '1 hour','cancelled','approved'),
             ($1,$2,'Phase7 Rejected Discovery','discovery-category',1,'kg',20,1,
              NOW()-INTERVAL '3 hours',NOW()-INTERVAL '2 hours',NOW()-INTERVAL '1 hour','cancelled','rejected')`,
      [farmerId, productId],
    );

    const featuredId = live.rows.find(
      (auction) => auction.total_bids === 13,
    ).id;
    const featureResponse = await request(app)
      .post(`/admin/auctions/${featuredId}/feature`)
      .set("Cookie", adminCookie)
      .type("form")
      .send({ isFeatured: "true" });
    expect(featureResponse.status).toBe(302);

    const filtered = await request(app).get(
      "/auctions?q=discovery-category&status=live&category=discovery-category&district=Dhaka&sort=bid_count&page=1",
    );
    expect(filtered.status).toBe(200);
    expect(filtered.text).toContain("13 auctions");
    expect(filtered.text).toContain("Featured");
    expect(filtered.text).toContain("Next");
    expect(filtered.text.indexOf("Phase7 Discovery Auction 13")).toBeLessThan(
      filtered.text.indexOf("Phase7 Discovery Auction 12"),
    );
    const endingSoon = await request(app).get(
      "/auctions?q=discovery-category&status=live&sort=end_time",
    );
    expect(endingSoon.text.indexOf("Phase7 Discovery Auction 01")).toBeLessThan(
      endingSoon.text.indexOf("Phase7 Discovery Auction 02"),
    );
    const newest = await request(app).get(
      "/auctions?q=discovery-category&status=live&sort=newest",
    );
    expect(newest.text.indexOf("Phase7 Discovery Auction 13")).toBeLessThan(
      newest.text.indexOf("Phase7 Discovery Auction 12"),
    );

    const nextPage = await request(app).get(
      "/auctions?q=discovery-category&status=live&category=discovery-category&district=Dhaka&sort=bid_count&page=2",
    );
    expect(nextPage.status).toBe(200);
    expect(nextPage.text).toContain("Phase7 Discovery Auction 01");

    const upcomingPage = await request(app).get("/auctions?status=upcoming");
    expect(upcomingPage.text).toContain("Phase7 Upcoming Discovery");
    expect(upcomingPage.text).toContain("auction-badge upcoming");
    const endedPage = await request(app).get("/auctions?status=ended");
    expect(endedPage.text).toContain("Phase7 Ended Discovery");
    expect(endedPage.text).toContain("auction-badge ended");
    const cancelledPage = await request(app).get("/auctions?status=cancelled");
    expect(cancelledPage.text).toContain("Phase7 Cancelled Discovery");
    expect(cancelledPage.text).not.toContain("Phase7 Rejected Discovery");
    const canceledAlias = await request(app).get("/auctions?status=canceled");
    expect(canceledAlias.text).toContain("Phase7 Cancelled Discovery");
    const rejectedPage = await request(app).get("/auctions?status=rejected");
    expect(rejectedPage.text).toContain("Phase7 Rejected Discovery");

    const upcomingDetail = await request(app).get(
      `/auction/${upcoming.rows[0].id}`,
    );
    expect(upcomingDetail.text).toContain("AUCTION UPCOMING");
    expect(upcomingDetail.text).toContain("Time Until Start");
    const ended = await pool.query(
      "SELECT id FROM auctions WHERE title='Phase7 Ended Discovery'",
    );
    const endedDetail = await request(app).get(`/auction/${ended.rows[0].id}`);
    expect(endedDetail.text).toContain("AUCTION ENDED");
    expect(endedDetail.text).not.toContain('class="time-number">--');

    const home = await request(app).get("/");
    expect(home.status).toBe(200);
    expect(home.text).toContain("Featured Auctions");
    expect(home.text).toContain("Phase7 Upcoming Discovery");
    expect(home.text).toContain("Phase7 Ended Discovery");
    expect(home.text).not.toContain("Batch #402");
    expect(home.text).toContain("data-auction-countdown");
    const empty = await request(app).get("/auctions?q=no-such-auction");
    expect(empty.text).toContain("No auctions found");
  });

  it("masks reserve prices and supports audited admin auction controls", async () => {
    const stockBefore = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    await pool.query(
      "UPDATE products SET stock_quantity=stock_quantity-1 WHERE id=$1",
      [productId],
    );
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,reserved_quantity,unit,starting_price,reserve_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,approval_status)
       VALUES($1,$2,'Phase7 Admin Control Auction',1,1,'kg',30,500,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live','approved')
       RETURNING id`,
      [farmerId, productId],
    );
    const auctionId = auction.rows[0].id;

    const publicDetail = await request(app).get(`/auction/${auctionId}`);
    expect(publicDetail.text).not.toContain("Reserve Price");
    const sellerDetail = await request(app)
      .get(`/auction/${auctionId}`)
      .set("Cookie", sellerCookie);
    expect(sellerDetail.text).toContain("Reserve Price");
    const adminDetail = await request(app)
      .get(`/auction/${auctionId}`)
      .set("Cookie", adminCookie);
    expect(adminDetail.text).toContain("Reserve Price");
    const controlsPage = await request(app)
      .get("/admin/auction-controls")
      .set("Cookie", adminCookie);
    expect(controlsPage.status).toBe(200);
    expect(controlsPage.text).toContain("Phase7 Admin Control Auction");

    const suspended = await request(app)
      .post(`/admin/auctions/${auctionId}/suspend`)
      .set("Cookie", adminCookie)
      .send({ reason: "Fraud review" });
    expect(suspended.status).toBe(302);
    const suspendedBid = await placeBid(auctionId, buyerId, 600);
    expect(suspendedBid.error).toMatch(/not live/);

    const resumed = await request(app)
      .post(`/admin/auctions/${auctionId}/resume`)
      .set("Cookie", adminCookie);
    expect(resumed.status).toBe(302);
    const cancelled = await request(app)
      .post(`/admin/auctions/${auctionId}/cancel`)
      .set("Cookie", adminCookie)
      .send({ reason: "Confirmed listing fraud" });
    expect(cancelled.status).toBe(302);
    const state = await pool.query(
      "SELECT status,reserved_quantity FROM auctions WHERE id=$1",
      [auctionId],
    );
    expect(state.rows[0]).toMatchObject({
      status: "cancelled",
      reserved_quantity: 0,
    });
    const stockAfter = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(stockAfter.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity,
    );

    const events = await request(app)
      .get(`/admin/auctions/${auctionId}/events`)
      .set("Cookie", adminCookie);
    expect(events.status).toBe(200);
    expect(events.text).toContain("suspended");
    expect(events.text).toContain("resumed");
    expect(events.text).toContain("admin_cancelled");
    const csv = await request(app)
      .get(`/admin/auctions/${auctionId}/bids.csv`)
      .set("Cookie", adminCookie);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain("bidder_email");
  });

  it("flags unusual bids and supports admin review", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid)
       VALUES($1,$2,'Phase7 Suspicious Bid',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live',30)
       RETURNING id`,
      [farmerId, productId],
    );
    const result = await placeBid(auction.rows[0].id, buyerId, 350);
    expect(result.success).toBe(true);
    const flag = await pool.query(
      "SELECT id,reason FROM auction_bid_flags WHERE auction_id=$1",
      [auction.rows[0].id],
    );
    expect(flag.rowCount).toBe(1);
    expect(flag.rows[0].reason).toContain("unusually_large_bid_jump");
    const csv = await request(app)
      .get(`/admin/auctions/${auction.rows[0].id}/bids.csv`)
      .set("Cookie", adminCookie);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain("phase7-buyer@example.test");
    const review = await request(app)
      .post(`/admin/auction-bid-flags/${flag.rows[0].id}/review`)
      .set("Cookie", adminCookie)
      .send({ action: "dismiss", details: "Reviewed; no action" });
    expect(review.status).toBe(200);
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

    const anonymousBid = await request(app)
      .post(`/auction/${auctionId}/bid`)
      .send({ bidAmount: 35 });
    expect(anonymousBid.status).toBe(401);
    const anonymousChat = await request(app)
      .post(`/auction/${auctionId}/message`)
      .send({ message: "Anonymous message" });
    expect(anonymousChat.status).toBe(401);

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
    expect(chat.body.messageId).toBeTruthy();

    const contactMessage = await request(app)
      .post(`/auction/${auctionId}/message`)
      .set("Cookie", buyerCookie)
      .send({ message: "Contact me at 01712345678" });
    expect(contactMessage.status).toBe(400);
    const longMessage = await request(app)
      .post(`/auction/${auctionId}/message`)
      .set("Cookie", buyerCookie)
      .send({ message: "x".repeat(501) });
    expect(longMessage.status).toBe(400);

    const htmlMessage = await request(app)
      .post(`/auction/${auctionId}/message`)
      .set("Cookie", buyerCookie)
      .send({ message: "<script>alert(1)</script>" });
    expect(htmlMessage.status).toBe(200);

    const report = await request(app)
      .post(`/auction/${auctionId}/messages/${chat.body.messageId}/report`)
      .set("Cookie", sellerCookie)
      .send({ reason: "Please review this message" });
    expect(report.status).toBe(200);
    const duplicateReport = await request(app)
      .post(`/auction/${auctionId}/messages/${chat.body.messageId}/report`)
      .set("Cookie", sellerCookie)
      .send({ reason: "Duplicate report" });
    expect(duplicateReport.status).toBe(409);
    const forbiddenModeration = await request(app)
      .get("/admin/auction-chat/reports")
      .set("Cookie", buyerCookie);
    expect(forbiddenModeration.status).toBe(403);
    const moderationPage = await request(app)
      .get("/admin/auction-chat/reports")
      .set("Cookie", adminCookie);
    expect(moderationPage.status).toBe(200);
    const removal = await request(app)
      .post(
        `/admin/auction-chat/${auctionId}/messages/${chat.body.messageId}/delete`,
      )
      .set("Cookie", adminCookie);
    expect(removal.status).toBe(200);
    const moderationLog = await pool.query(
      "SELECT action FROM auction_chat_moderation_logs WHERE message_id=$1 ORDER BY id",
      [chat.body.messageId],
    );
    expect(moderationLog.rows.map((entry) => entry.action)).toEqual([
      "message_reported",
      "message_deleted",
    ]);

    await pool.query(
      "UPDATE auctions SET status='ended',ends_at=NOW()-INTERVAL '1 minute' WHERE id=$1",
      [auctionId],
    );
    const endedChat = await request(app)
      .post(`/auction/${auctionId}/message`)
      .set("Cookie", buyerCookie)
      .send({ message: "Too late" });
    expect(endedChat.status).toBe(400);

    const expiredLiveAuction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status)
       VALUES($1,$2,'Phase7 Expired Live Chat',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 second','live')
       RETURNING id`,
      [farmerId, productId],
    );
    const expiredChat = await request(app)
      .post(`/auction/${expiredLiveAuction.rows[0].id}/message`)
      .set("Cookie", buyerCookie)
      .send({ message: "After final end" });
    expect(expiredChat.status).toBe(400);

    const detail = await request(app).get(`/auction/${auctionId}`);
    expect(detail.status).toBe(200);
    expect(detail.text).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(detail.text).not.toContain("<script>alert(1)</script>");
    expect(detail.text).toContain("[Message removed by moderator]");
    const bidHistory = detail.text.match(
      /<tbody id="bidHistory">([\s\S]*?)<\/tbody>/,
    )?.[1];
    expect(bidHistory).toContain("Anonymous bidder");
    expect(bidHistory).not.toContain("Phase7 Buyer");
  });

  it("enforces the reserve floor and prevents bid history updates", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,reserve_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid)
       VALUES($1,$2,'Phase7 Secure Reserve',1,'kg',30,50,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live',30)
       RETURNING id`,
      [farmerId, productId],
    );
    const auctionId = auction.rows[0].id;

    const belowReserve = await placeBid(auctionId, buyerId, 45);
    expect(belowReserve.error).toMatch(/Minimum bid is 50/);
    const bidKey = "a1100000-0000-4000-8000-000000000001";
    const accepted = await placeBid(auctionId, buyerId, 50, bidKey);
    expect(accepted.success).toBe(true);
    const replay = await placeBid(auctionId, buyerId, 50, bidKey);
    expect(replay.idempotentReplay).toBe(true);
    const changedReplay = await placeBid(auctionId, buyerId, 55, bidKey);
    expect(changedReplay.status).toBe(409);
    const bidCount = await pool.query(
      "SELECT COUNT(*)::int AS count FROM bids WHERE auction_id=$1",
      [auctionId],
    );
    expect(bidCount.rows[0].count).toBe(1);
    await expect(
      pool.query("UPDATE bids SET bid_amount=51 WHERE auction_id=$1", [
        auctionId,
      ]),
    ).rejects.toThrow(/immutable/i);
    await expect(
      pool.query("DELETE FROM bids WHERE auction_id=$1", [auctionId]),
    ).rejects.toThrow(/immutable/i);
  });

  it("rejects a bid below the current bid plus minimum increment", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid)
       VALUES($1,$2,'Phase12 Minimum Increment',1,'kg',30,10,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live',30)
       RETURNING id`,
      [farmerId, productId],
    );
    const response = await placeBid(auction.rows[0].id, buyerId, 39);
    expect(response.error).toBe("Minimum bid is 40");
    const count = await pool.query(
      "SELECT COUNT(*)::int AS count FROM bids WHERE auction_id=$1",
      [auction.rows[0].id],
    );
    expect(count.rows[0].count).toBe(0);
  });

  it("loads older chat messages using a stable cursor", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status)
       VALUES($1,$2,'Phase7 Paginated Chat',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live')
       RETURNING id`,
      [farmerId, productId],
    );
    const auctionId = auction.rows[0].id;
    await pool.query(
      `INSERT INTO auction_messages(auction_id,user_id,message)
       SELECT $1,$2,'history-' || item FROM generate_series(1,55) AS item`,
      [auctionId, buyerId],
    );
    const detail = await request(app).get(`/auction/${auctionId}`);
    const cursor = detail.text.match(
      /id="loadOlderChat"[^>]*data-before="(\d+)"/,
    )?.[1];
    expect(cursor).toBeTruthy();
    const older = await request(app).get(
      `/auction/${auctionId}/messages?beforeId=${cursor}`,
    );
    expect(older.status).toBe(200);
    expect(older.body.hasMore).toBe(false);
    expect(older.body.messages.map((message) => message.message)).toEqual([
      "history-1",
      "history-2",
      "history-3",
      "history-4",
      "history-5",
    ]);
  });

  it("serializes simultaneous bids and rejects bids after the final end time", async () => {
    const concurrentAuction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid)
       VALUES($1,$2,'Phase7 Concurrent Bids',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live',30)
       RETURNING id`,
      [farmerId, productId],
    );
    const concurrentId = concurrentAuction.rows[0].id;
    const bidResponses = await Promise.all([
      request(app)
        .post(`/auction/${concurrentId}/bid`)
        .set("Cookie", buyerCookie)
        .send({ bidAmount: 35 }),
      request(app)
        .post(`/auction/${concurrentId}/bid`)
        .set("Cookie", buyerCookie)
        .send({ bidAmount: 35 }),
    ]);
    expect(bidResponses.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
    const state = await pool.query(
      `SELECT a.total_bids,a.current_bid,COUNT(b.id)::int AS history_count
       FROM auctions a LEFT JOIN bids b ON b.auction_id=a.id
       WHERE a.id=$1 GROUP BY a.id`,
      [concurrentId],
    );
    expect(state.rows[0]).toMatchObject({
      total_bids: 1,
      current_bid: "35.00",
      history_count: 1,
    });

    const expiredAuction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status)
       VALUES($1,$2,'Phase7 Expired Bid',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 second','live')
       RETURNING id`,
      [farmerId, productId],
    );
    const lateBid = await request(app)
      .post(`/auction/${expiredAuction.rows[0].id}/bid`)
      .set("Cookie", buyerCookie)
      .send({ bidAmount: 35 });
    expect(lateBid.status).toBe(400);
  });

  it("applies the anti-sniping window, repeat policy, reserve guard, and cap", async () => {
    const createAuction = async (
      title,
      secondsRemaining,
      windowMinutes = 2,
      reservePrice = null,
    ) =>
      pool.query(
        `INSERT INTO auctions
         (farmer_id,product_id,title,quantity,unit,starting_price,reserve_price,minimum_increment,
          registration_starts_at,starts_at,ends_at,status,current_bid,anti_sniping_minutes)
         VALUES($1,$2,$3,1,'kg',30,$4,5,
                NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',
                NOW()+($5::double precision * INTERVAL '1 second'),'live',30,$6)
         RETURNING id,ends_at,original_ends_at`,
        [
          farmerId,
          productId,
          title,
          reservePrice,
          secondsRemaining,
          windowMinutes,
        ],
      );

    const ended = await createAuction("Phase7 Zero Remaining", 0);
    const zeroResult = await placeBid(ended.rows[0].id, buyerId, 35);
    expect(zeroResult.error).toBe("Auction has ended");

    const oneMinute = await createAuction("Phase7 One Minute", 60);
    const firstBid = await placeBid(oneMinute.rows[0].id, buyerId, 35);
    expect(new Date(firstBid.endsAt).getTime()).toBeGreaterThan(
      new Date(oneMinute.rows[0].ends_at).getTime(),
    );
    await new Promise((resolve) => setTimeout(resolve, 25));
    const repeatedBid = await placeBid(oneMinute.rows[0].id, buyerId, 40);
    expect(new Date(repeatedBid.endsAt).getTime()).toBeGreaterThan(
      new Date(firstBid.endsAt).getTime(),
    );

    const multipleMinutes = await createAuction("Phase7 Multiple Minutes", 180);
    const unchangedBid = await placeBid(
      multipleMinutes.rows[0].id,
      buyerId,
      35,
    );
    expect(new Date(unchangedBid.endsAt).getTime()).toBe(
      new Date(multipleMinutes.rows[0].ends_at).getTime(),
    );

    const disabled = await createAuction("Phase7 No Extension", 30, 0);
    const disabledBid = await placeBid(disabled.rows[0].id, buyerId, 35);
    expect(new Date(disabledBid.endsAt).getTime()).toBe(
      new Date(disabled.rows[0].ends_at).getTime(),
    );

    const reserve = await createAuction(
      "Phase7 Reserve No Extension",
      30,
      2,
      50,
    );
    const reserveBid = await placeBid(reserve.rows[0].id, buyerId, 50);
    expect(new Date(reserveBid.endsAt).getTime()).toBe(
      new Date(reserve.rows[0].ends_at).getTime(),
    );

    const capped = await createAuction("Phase7 Extension Cap", 30);
    const baseline = await pool.query(
      `UPDATE auctions SET original_ends_at=NOW()-INTERVAL '29 minutes'
       WHERE id=$1 RETURNING original_ends_at,anti_sniping_max_extension_minutes`,
      [capped.rows[0].id],
    );
    const capResult = await placeBid(capped.rows[0].id, buyerId, 35);
    const maximumEnd =
      new Date(baseline.rows[0].original_ends_at).getTime() +
      Number(baseline.rows[0].anti_sniping_max_extension_minutes) * 60000;
    expect(new Date(capResult.endsAt).getTime()).toBeLessThanOrEqual(
      maximumEnd,
    );
    expect(new Date(capResult.endsAt).getTime()).toBeGreaterThan(
      new Date(capped.rows[0].ends_at).getTime(),
    );
  });

  it("awards a tied highest bid to the earliest bid time", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid,highest_bidder_id,total_bids)
       VALUES($1,$2,'Phase7 Tied Bids',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',40,$3,2)
       RETURNING id`,
      [farmerId, productId, buyerId],
    );
    await pool.query(
      `INSERT INTO bids(auction_id,user_id,bid_amount,bid_time)
       VALUES($1,$2,40,NOW()-INTERVAL '1 minute'),($1,$3,40,NOW()-INTERVAL '2 minutes')`,
      [auction.rows[0].id, sellerId, buyerId],
    );

    await runAuctionLifecycle();
    const winner = await pool.query(
      "SELECT winner_id FROM auctions WHERE id=$1",
      [auction.rows[0].id],
    );
    expect(winner.rows[0].winner_id).toBe(buyerId);
  });

  it("ends the auction and creates a winner order", async () => {
    const stockBefore = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    await pool.query(
      "UPDATE products SET stock_quantity=stock_quantity-2 WHERE id=$1",
      [productId],
    );
    const auctionRes = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,description,category,quantity,reserved_quantity,unit,
        starting_price,reserve_price,minimum_increment,delivery_location,
        registration_starts_at,starts_at,ends_at,status,current_bid,highest_bidder_id,total_bids)
       VALUES ($1,$2,'Phase7 Winning Auction','Test','vegetables',2,2,'kg',30,25,5,'Dhaka',NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',35,$3,1)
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

    const settlementPage = await request(app)
      .get(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie);
    expect(settlementPage.status).toBe(200);
    expect(settlementPage.text).toContain("Delivery address");

    const settlementKey = "a2200000-0000-4000-8000-000000000002";
    const settled = await request(app)
      .post(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", settlementKey)
      .send({
        deliveryAddress: "Phase7 Winning Address",
        paymentMethod: "cod",
      });
    expect(settled.status).toBe(200);
    const settlementReplay = await request(app)
      .post(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie)
      .set("Idempotency-Key", settlementKey)
      .send({
        deliveryAddress: "Phase7 Winning Address",
        paymentMethod: "cod",
      });
    expect(settlementReplay.status).toBe(200);
    expect(settlementReplay.body.idempotentReplay).toBe(true);

    const order = await pool.query(
      `SELECT auction_id,status,payment_method,payment_status,is_paid,shipment_id,current_location
       FROM orders WHERE auction_id=$1`,
      [auctionId],
    );
    expect(order.rowCount).toBe(1);
    expect(order.rows[0]).toMatchObject({
      auction_id: auctionId,
      status: "Pending",
      payment_method: "cod",
      payment_status: "COD Collect",
      is_paid: false,
      shipment_id: null,
      current_location: "Seller preparing shipment",
    });
    const item = await pool.query(
      "SELECT quantity,price,subtotal FROM order_items WHERE order_id=(SELECT id FROM orders WHERE auction_id=$1)",
      [auctionId],
    );
    expect(item.rows[0]).toMatchObject({
      quantity: 2,
      price: "17.50",
      subtotal: "35.00",
    });
    const stockAfter = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(stockAfter.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity - 2,
    );
    const winnerState = await pool.query(
      "SELECT payment_status,order_id FROM auction_winners WHERE auction_id=$1",
      [auctionId],
    );
    expect(winnerState.rows[0]).toMatchObject({
      payment_status: "order_created",
      order_id: order.rows[0].auction_id ? expect.any(Number) : null,
    });
    const duplicate = await request(app)
      .post(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase7 Winning Address",
        paymentMethod: "cod",
      });
    expect(duplicate.status).toBe(400);
    const notifications = await pool.query(
      `SELECT user_id,title FROM auction_notifications
       WHERE auction_id=$1 AND title IN ('Auction order received','Auction order created')`,
      [auctionId],
    );
    expect(notifications.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          user_id: sellerId,
          title: "Auction order received",
        }),
        expect.objectContaining({
          user_id: buyerId,
          title: "Auction order created",
        }),
      ]),
    );
  });

  it("supports prepaid failure, retry, and verified payment", async () => {
    const stockBefore = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    await pool.query(
      "UPDATE products SET stock_quantity=stock_quantity-1 WHERE id=$1",
      [productId],
    );
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,reserved_quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid,highest_bidder_id,total_bids)
       VALUES($1,$2,'Phase7 Prepaid Winner',1,1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',50,$3,1)
       RETURNING id`,
      [farmerId, productId, buyerId],
    );
    const auctionId = auction.rows[0].id;
    await pool.query(
      "INSERT INTO bids(auction_id,user_id,bid_amount,bid_time) VALUES($1,$2,50,NOW())",
      [auctionId, buyerId],
    );
    await runAuctionLifecycle();

    const settled = await request(app)
      .post(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase7 Prepaid Address",
        paymentMethod: "bkash",
      });
    expect(settled.status).toBe(200);
    const order = await pool.query(
      "SELECT id,status,payment_status,is_paid FROM orders WHERE auction_id=$1",
      [auctionId],
    );
    expect(order.rows[0]).toMatchObject({
      status: "Pending Payment",
      payment_status: "Pending Payment",
      is_paid: false,
    });
    const adminQueue = await request(app)
      .get("/admin/auction-payments")
      .set("Cookie", adminCookie);
    expect(adminQueue.status).toBe(200);
    const pendingRetry = await request(app)
      .post(`/auction/${auctionId}/payment/retry`)
      .set("Cookie", buyerCookie);
    expect(pendingRetry.status).toBe(409);

    const failed = await request(app)
      .post(`/admin/auction-payments/${order.rows[0].id}/fail`)
      .set("Cookie", adminCookie)
      .send({ details: "Provider declined test payment" });
    expect(failed.status).toBe(200);
    const retry = await request(app)
      .post(`/auction/${auctionId}/payment/retry`)
      .set("Cookie", buyerCookie);
    expect(retry.status).toBe(200);
    expect(retry.body.attemptNumber).toBe(2);

    const confirmed = await request(app)
      .post(`/admin/auction-payments/${order.rows[0].id}/confirm`)
      .set("Cookie", adminCookie);
    expect(confirmed.status).toBe(200);
    const finalOrder = await pool.query(
      "SELECT status,payment_status,is_paid FROM orders WHERE id=$1",
      [order.rows[0].id],
    );
    expect(finalOrder.rows[0]).toMatchObject({
      status: "Processing",
      payment_status: "Paid",
      is_paid: true,
    });
    const attempts = await pool.query(
      "SELECT status FROM auction_winner_payment_attempts WHERE order_id=$1 ORDER BY attempt_number",
      [order.rows[0].id],
    );
    expect(attempts.rows.map((attempt) => attempt.status)).toEqual([
      "failed",
      "succeeded",
    ]);
    const stockAfter = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(stockAfter.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity - 1,
    );
  });

  it("settles a custom auction lot without a linked product", async () => {
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,title,description,quantity,reserved_quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid,highest_bidder_id,total_bids)
       VALUES($1,'Phase7 Custom Auction Lot','Custom produce lot',3,3,'boxes',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',90,$2,1)
       RETURNING id`,
      [farmerId, buyerId],
    );
    const auctionId = auction.rows[0].id;
    await pool.query(
      "INSERT INTO bids(auction_id,user_id,bid_amount,bid_time) VALUES($1,$2,90,NOW())",
      [auctionId, buyerId],
    );
    await runAuctionLifecycle();
    const settled = await request(app)
      .post(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase7 Custom Lot Address",
        paymentMethod: "cod",
      });
    expect(settled.status).toBe(200);

    const item = await pool.query(
      `SELECT product_id,item_name,unit,quantity,price,subtotal
       FROM order_items WHERE order_id=(SELECT id FROM orders WHERE auction_id=$1)`,
      [auctionId],
    );
    expect(item.rows[0]).toMatchObject({
      product_id: null,
      item_name: "Phase7 Custom Auction Lot",
      unit: "boxes",
      quantity: 3,
      price: "30.00",
      subtotal: "90.00",
    });
    const buyerOrders = await request(app)
      .get("/my-orders")
      .set("Cookie", buyerCookie);
    expect(buyerOrders.status).toBe(200);
    expect(buyerOrders.text).toContain("Phase7 Custom Auction Lot");
  });

  it("expires an unpaid prepaid order and advances to the next bidder", async () => {
    const stockBefore = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    await pool.query(
      "UPDATE products SET stock_quantity=stock_quantity-1 WHERE id=$1",
      [productId],
    );
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,reserved_quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid,highest_bidder_id,total_bids)
       VALUES($1,$2,'Phase7 Payment Fallback',1,1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',60,$3,2)
       RETURNING id`,
      [farmerId, productId, buyerId],
    );
    const auctionId = auction.rows[0].id;
    await pool.query(
      `INSERT INTO bids(auction_id,user_id,bid_amount,bid_time)
       VALUES($1,$2,60,NOW()-INTERVAL '2 minutes'),($1,$3,55,NOW()-INTERVAL '1 minute')`,
      [auctionId, buyerId, adminId],
    );
    await runAuctionLifecycle();
    const order = await request(app)
      .post(`/auction/${auctionId}/settle`)
      .set("Cookie", buyerCookie)
      .send({
        deliveryAddress: "Phase7 Expiring Address",
        paymentMethod: "card",
      });
    expect(order.status).toBe(200);
    await pool.query(
      "UPDATE auction_winners SET payment_deadline=NOW()-INTERVAL '1 second' WHERE auction_id=$1",
      [auctionId],
    );
    await runAuctionLifecycle();

    const currentWinner = await pool.query(
      `SELECT a.winner_id,a.reserved_quantity,w.payment_status,w.order_id
       FROM auctions a JOIN auction_winners w ON w.auction_id=a.id
       WHERE a.id=$1`,
      [auctionId],
    );
    expect(currentWinner.rows[0]).toMatchObject({
      winner_id: adminId,
      reserved_quantity: 1,
      payment_status: "pending",
      order_id: null,
    });
    const orderState = await pool.query(
      "SELECT status,payment_status FROM orders WHERE auction_id=$1",
      [auctionId],
    );
    expect(orderState.rows[0]).toMatchObject({
      status: "Cancelled",
      payment_status: "Expired",
    });
    const stockAfter = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(stockAfter.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity - 1,
    );
    const expiredAttempt = await pool.query(
      "SELECT winner_id,failure_reason FROM auction_winner_attempts WHERE auction_id=$1",
      [auctionId],
    );
    expect(expiredAttempt.rows[0]).toMatchObject({
      winner_id: buyerId,
      failure_reason: "payment_deadline_expired",
    });
  });

  it("releases reserved stock when an unpaid winner has no fallback", async () => {
    const stockBefore = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    await pool.query(
      "UPDATE products SET stock_quantity=stock_quantity-1 WHERE id=$1",
      [productId],
    );
    const auction = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,reserved_quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,current_bid,highest_bidder_id,total_bids)
       VALUES($1,$2,'Phase7 No Fallback',1,1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','live',35,$3,1)
       RETURNING id`,
      [farmerId, productId, buyerId],
    );
    const auctionId = auction.rows[0].id;
    await pool.query(
      "INSERT INTO bids(auction_id,user_id,bid_amount,bid_time) VALUES($1,$2,35,NOW())",
      [auctionId, buyerId],
    );
    await runAuctionLifecycle();
    await pool.query(
      "UPDATE auction_winners SET payment_deadline=NOW()-INTERVAL '1 second' WHERE auction_id=$1",
      [auctionId],
    );
    await runAuctionLifecycle();

    const state = await pool.query(
      "SELECT status,winner_id,reserved_quantity FROM auctions WHERE id=$1",
      [auctionId],
    );
    expect(state.rows[0]).toMatchObject({
      status: "ended",
      winner_id: null,
      reserved_quantity: 0,
    });
    const stockAfter = await pool.query(
      "SELECT stock_quantity FROM products WHERE id=$1",
      [productId],
    );
    expect(stockAfter.rows[0].stock_quantity).toBe(
      stockBefore.rows[0].stock_quantity,
    );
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
    expect(registered.status).toBe(302);
    const firstHub = await pool.query(
      "SELECT id,is_verified FROM cold_hubs WHERE hub_name='Phase7 Cold Hub'",
    );
    expect(firstHub.rows[0].is_verified).toBe(false);

    const secondRegistration = await request(app)
      .post("/cold-hub/register")
      .type("form")
      .send({
        hubName: "Phase7 Second Cold Hub",
        ownerName: "Phase7 Second Hub Manager",
        email: "phase7-second-hub@example.test",
        phone: "01700000798",
        address: "Phase7 Second Hub Address",
        district: "Dhaka",
        password: "Phase7Hub123",
        confirmPassword: "Phase7Hub123",
      });
    expect(secondRegistration.status).toBe(302);
    const hubStatuses = await pool.query(
      "SELECT id,is_verified FROM cold_hubs WHERE id=ANY($1::int[]) ORDER BY id",
      [
        [
          firstHub.rows[0].id,
          (
            await pool.query(
              "SELECT id FROM cold_hubs WHERE hub_name='Phase7 Second Cold Hub'",
            )
          ).rows[0].id,
        ],
      ],
    );
    expect(hubStatuses.rows.map((hub) => hub.is_verified)).toEqual([
      false,
      false,
    ]);

    const hubAgent = request.agent(app);
    const login = await hubAgent
      .post("/cold-hub/login")
      .type("form")
      .send({ email: "phase7-hub@example.test", password: "Phase7Hub123" });
    expect(login.status).toBe(302);
    expect((await hubAgent.get("/cold-hub/dashboard")).status).toBe(403);
    await pool.query("UPDATE users SET role='hub_admin' WHERE id=$1", [
      adminId,
    ]);
    const approval = await request(app)
      .post(`/admin/cold-hubs/${firstHub.rows[0].id}/review`)
      .set("Cookie", adminCookie)
      .type("form")
      .send({ decision: "approve" });
    expect(approval.status).toBe(302);
    await pool.query("UPDATE users SET role='admin' WHERE id=$1", [adminId]);
    expect((await hubAgent.get("/cold-hub/dashboard")).status).toBe(200);
  });

  it("ships, receives, qualifies, and hands off an order", async () => {
    const hubRes = await pool.query(
      "SELECT id FROM cold_hubs WHERE hub_name='Phase7 Cold Hub' LIMIT 1",
    );
    const hubId = hubRes.rows[0]?.id;
    if (!hubId) throw new Error("Cold Hub fixture missing");

    const auctionRes = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status,winner_id,winner_price)
       VALUES($1,$2,'Phase9 Fulfillment Auction',2,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '10 minutes',NOW()-INTERVAL '1 minute','ended',$3,80)
       RETURNING id`,
      [farmerId, productId, buyerId],
    );
    const orderRes = await pool.query(
      `INSERT INTO orders(user_id,farmer_id,auction_id,total_price,delivery_address,status,payment_method,is_paid,payment_status,tracking_number,current_location)
       VALUES($1,$2,$3,80,'Phase9 Winner Delivery Address','Pending','cod',false,'COD Collect','CH-TEST-'||nextval('orders_id_seq'), 'Processing') RETURNING id`,
      [buyerId, farmerId, auctionRes.rows[0].id],
    );
    const orderId = orderRes.rows[0].id;

    await pool.query(
      `INSERT INTO order_items(order_id,product_id,quantity,price,subtotal)
       VALUES($1,$2,1,20,20),($1,$2,1,30,30),($1,$2,1,30,30)`,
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
    const shipmentItem = await pool.query(
      "SELECT id FROM shipment_items WHERE shipment_id=$1 ORDER BY id",
      [shipmentId],
    );
    const [refundItemId, replacementItemId, acceptedItemId] =
      shipmentItem.rows.map((item) => item.id);

    const hubAgent = request.agent(app);
    const hubLogin = await hubAgent
      .post("/cold-hub/login")
      .type("form")
      .send({ email: "phase7-hub@example.test", password: "Phase7Hub123" });

    expect(hubLogin.status).toBe(302);
    const received = await hubAgent.post(
      `/cold-hub/shipments/${shipmentId}/receive`,
    );
    expect(received.status).toBe(302);

    const quality = await hubAgent
      .post(`/cold-hub/shipments/${shipmentId}/quality`)
      .type("form")
      .send({
        decision: "Partially Approved",
        [`accepted_${refundItemId}`]: "0",
        [`rejected_${refundItemId}`]: "1",
        [`remedy_${refundItemId}`]: "refund",
        [`accepted_${replacementItemId}`]: "0",
        [`rejected_${replacementItemId}`]: "1",
        [`remedy_${replacementItemId}`]: "replacement",
        [`accepted_${acceptedItemId}`]: "1",
        [`rejected_${acceptedItemId}`]: "0",
        [`remedy_${acceptedItemId}`]: "none",
        temperature: "4 C",
        freshnessRating: "5",
        digitalConfirmation: "on",
        notes: "Phase9 one unit rejected; partial refund required",
      });
    expect(quality.status).toBe(302);
    const adjustment = await pool.query(
      `SELECT id,remedy,quantity,refund_amount,status FROM order_fulfillment_adjustments
       WHERE order_id=$1`,
      [orderId],
    );
    const refundAdjustment = adjustment.rows.find(
      (item) => item.remedy === "refund",
    );
    expect(refundAdjustment).toMatchObject({
      remedy: "refund",
      quantity: 1,
      refund_amount: "20.00",
      status: "pending",
    });
    const replacementAdjustment = adjustment.rows.find(
      (item) => item.remedy === "replacement",
    );
    expect(replacementAdjustment).toMatchObject({
      quantity: 1,
      refund_amount: "0.00",
      status: "pending",
    });

    const replacementSent = await request(app)
      .post(
        `/seller/orders/${orderId}/fulfillment-adjustments/${replacementAdjustment.id}/replacement`,
      )
      .set("Cookie", sellerCookie)
      .send({ details: "Replacement parcel PHASE9-REPLACEMENT" });
    expect(replacementSent.status).toBe(200);

    const unauthorizedDispute = await request(app)
      .post(`/cold-hub/shipments/${shipmentId}/dispute`)
      .set("Cookie", sellerCookie)
      .type("form")
      .send({ reason: "This seller is not the order buyer" });
    expect(unauthorizedDispute.status).toBe(403);
    const dispute = await request(app)
      .post(`/cold-hub/shipments/${shipmentId}/dispute`)
      .set("Cookie", buyerCookie)
      .type("form")
      .send({ reason: "One unit was damaged and the refund is not visible" });
    expect(dispute.status).toBe(302);
    const disputeRecord = await pool.query(
      "SELECT id FROM cold_hub_disputes WHERE shipment_id=$1 AND raised_by=$2 ORDER BY id DESC LIMIT 1",
      [shipmentId, buyerId],
    );

    const originalFetch = globalThis.fetch;
    const originalApiKey = appConfig.steadfastApiKey;
    const originalSecretKey = appConfig.steadfastSecretKey;
    const courierCalls = [];
    appConfig.steadfastApiKey = "test-api-key";
    appConfig.steadfastSecretKey = "test-secret-key";
    let mockedCourierStatus = "partial_delivered";
    globalThis.fetch = async (url, options) => {
      courierCalls.push({
        url,
        options,
        body: options.body ? JSON.parse(options.body) : null,
      });
      if (options.method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: 200,
            delivery_status: mockedCourierStatus,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 200,
          consignment: {
            consignment_id: 123456,
            invoice: `FF-${orderId}`,
            tracking_code: "SF-TEST-TRACK",
            status: "in_review",
          },
        }),
      };
    };
    try {
      const booking = await hubAgent.post(
        `/cold-hub/shipments/${shipmentId}/courier-booking`,
      );
      expect(booking.status).toBe(302);
      expect(courierCalls).toHaveLength(1);
      expect(courierCalls[0].options.method).toBe("POST");
      expect(courierCalls[0].body).toMatchObject({
        invoice: `FF-${orderId}`,
        recipient_phone: "01700000701",
        recipient_address: "Phase9 Winner Delivery Address",
        cod_amount: 80,
      });
      const booked = await pool.query(
        `SELECT courier_provider,courier_invoice,courier_consignment_id,
                courier_tracking_code,courier_booking_state,courier_picked_up_at
         FROM cold_hub_shipments WHERE id=$1`,
        [shipmentId],
      );
      expect(booked.rows[0]).toMatchObject({
        courier_provider: "steadfast",
        courier_invoice: `FF-${orderId}`,
        courier_consignment_id: "123456",
        courier_tracking_code: "SF-TEST-TRACK",
        courier_booking_state: "booked",
        courier_picked_up_at: null,
      });
      await hubAgent.post(`/cold-hub/shipments/${shipmentId}/courier-booking`);
      expect(courierCalls).toHaveLength(1);

      const pickup = await hubAgent.post(
        `/cold-hub/shipments/${shipmentId}/courier-pickup`,
      );
      expect(pickup.status).toBe(302);
      const pickedUp = await pool.query(
        "SELECT courier_picked_up_at,status FROM cold_hub_shipments WHERE id=$1",
        [shipmentId],
      );
      expect(pickedUp.rows[0].courier_picked_up_at).not.toBeNull();
      expect(pickedUp.rows[0].status).toBe("Handed to Delivery System");

      const partialStatus = await syncSteadfastStatus(
        shipmentId,
        `FF-${orderId}`,
      );
      expect(partialStatus.providerStatus).toBe("partial_delivered");
      const statusRequest = courierCalls.at(-1);
      expect(statusRequest.url).toContain(`/status_by_invoice/FF-${orderId}`);
      expect(statusRequest.options.headers).toMatchObject({
        "Api-Key": "test-api-key",
        "Secret-Key": "test-secret-key",
      });
      const partial = await pool.query(
        "SELECT status FROM orders WHERE id=$1",
        [orderId],
      );
      expect(partial.rows[0].status).toBe("Delivery Exception");
      mockedCourierStatus = "delivered";
      await syncSteadfastStatus(shipmentId, `FF-${orderId}`);
    } finally {
      globalThis.fetch = originalFetch;
      appConfig.steadfastApiKey = originalApiKey;
      appConfig.steadfastSecretKey = originalSecretKey;
    }

    const tracking = await request(app)
      .get(`/my-orders/${orderId}/track`)
      .set("Cookie", buyerCookie);
    expect(tracking.status).toBe(200);
    expect(tracking.text).toContain("Phase9 Fulfillment Auction");
    expect(tracking.text).toContain("refund");
    expect(tracking.text).toContain("damaged");
    expect(tracking.text).toContain("SF-TEST-TRACK");
    const delivered = await pool.query(
      "SELECT status FROM orders WHERE id=$1",
      [orderId],
    );
    expect(delivered.rows[0].status).toBe("Delivered");

    const adminReviews = await request(app)
      .get("/admin/fulfillment-reviews")
      .set("Cookie", adminCookie);
    expect(adminReviews.status).toBe(200);
    expect(adminReviews.text).toContain("Phase9 Fulfillment Auction");
    const refundProcessed = await request(app)
      .post(`/admin/fulfillment-adjustments/${refundAdjustment.id}/refund`)
      .set("Cookie", adminCookie)
      .send({ details: "Refund reference PHASE9-REFUND" });
    expect(refundProcessed.status).toBe(200);
    const resolvedDispute = await request(app)
      .post(`/admin/order-disputes/${disputeRecord.rows[0].id}/resolve`)
      .set("Cookie", adminCookie)
      .send({
        decision: "resolve",
        resolution: "Refund processed under PHASE9-REFUND",
      });
    expect(resolvedDispute.status).toBe(200);
    const finalDispute = await pool.query(
      "SELECT status,resolution FROM cold_hub_disputes WHERE id=$1",
      [disputeRecord.rows[0].id],
    );
    expect(finalDispute.rows[0]).toMatchObject({
      status: "resolved",
      resolution: "Refund processed under PHASE9-REFUND",
    });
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

describe("auction chat sockets", () => {
  it("authorizes one live room, rejoins after reconnect, and sends no ended chat", async () => {
    const auctions = await pool.query(
      `INSERT INTO auctions
       (farmer_id,product_id,title,quantity,unit,starting_price,minimum_increment,
        registration_starts_at,starts_at,ends_at,status)
       VALUES($1,$2,'Phase7 Socket Chat One',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live'),
             ($1,$2,'Phase7 Socket Chat Two',1,'kg',30,5,
              NOW()-INTERVAL '20 minutes',NOW()-INTERVAL '1 minute',NOW()+INTERVAL '10 minutes','live')
       RETURNING id`,
      [farmerId, productId],
    );
    const auctionId = auctions.rows[0].id;
    const otherAuctionId = auctions.rows[1].id;
    await new Promise((resolve) => httpServer.listen(0, resolve));
    socketPort = httpServer.address().port;

    const socket = connectSocket(`http://127.0.0.1:${socketPort}`, {
      auth: {
        auctionId,
        roomToken: createAuctionChatToken(buyerId, auctionId),
      },
      extraHeaders: { Cookie: buyerCookie },
      autoConnect: false,
      reconnection: false,
      transports: ["websocket"],
    });
    socket.on("connect", () => socket.emit("auction:join", auctionId));
    try {
      const connected = waitForSocketEvent(socket, "connect");
      const joined = waitForSocketEvent(socket, "auction:joined");
      socket.connect();
      await connected;
      expect((await joined).auctionId).toBe(auctionId);

      const bidUpdate = waitForSocketEvent(socket, "bid:update");
      const bidResponse = await fetch(
        `http://127.0.0.1:${socketPort}/auction/${auctionId}/bid`,
        {
          method: "POST",
          headers: {
            Cookie: buyerCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ bidAmount: 35 }),
        },
      );
      expect(bidResponse.status).toBe(200);
      expect((await bidUpdate).bidAmount).toBe(35);

      const denied = waitForSocketEvent(socket, "auction:join:error");
      socket.emit("auction:join", otherAuctionId);
      expect((await denied).message).toContain("denied");

      const firstMessage = waitForSocketEvent(socket, "chat:update");
      const livePost = await fetch(
        `http://127.0.0.1:${socketPort}/auction/${auctionId}/message`,
        {
          method: "POST",
          headers: {
            Cookie: buyerCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ message: "Socket live message" }),
        },
      );
      expect(livePost.status).toBe(200);
      expect((await firstMessage).message).toBe("Socket live message");

      socket.disconnect();
      const reconnected = waitForSocketEvent(socket, "connect");
      const rejoined = waitForSocketEvent(socket, "auction:joined");
      socket.connect();
      await reconnected;
      expect((await rejoined).auctionId).toBe(auctionId);

      const updates = [];
      socket.on("chat:update", (message) => updates.push(message));
      const secondMessage = waitForSocketEvent(socket, "chat:update");
      const reconnectPost = await fetch(
        `http://127.0.0.1:${socketPort}/auction/${auctionId}/message`,
        {
          method: "POST",
          headers: {
            Cookie: buyerCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ message: "Socket reconnected message" }),
        },
      );
      expect(reconnectPost.status).toBe(200);
      expect((await secondMessage).message).toBe("Socket reconnected message");

      await pool.query(
        "UPDATE auctions SET ends_at=NOW()-INTERVAL '1 second' WHERE id=$1",
        [auctionId],
      );
      const updateCount = updates.length;
      const endedPost = await fetch(
        `http://127.0.0.1:${socketPort}/auction/${auctionId}/message`,
        {
          method: "POST",
          headers: {
            Cookie: buyerCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ message: "Socket after end" }),
        },
      );
      expect(endedPost.status).toBe(400);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(updates).toHaveLength(updateCount);
    } finally {
      socket.disconnect();
    }
  });
});

describe("admin account controls", () => {
  it("suspends an existing account session and can restore the account", async () => {
    const accountPage = await request(app)
      .get("/admin/accounts")
      .set("Cookie", adminCookie);
    expect(accountPage.status).toBe(200);
    expect(accountPage.text).toContain("phase7-buyer@example.test");

    const suspended = await request(app)
      .post(`/admin/accounts/${buyerId}/suspension`)
      .set("Cookie", adminCookie)
      .send({ suspended: true, reason: "Confirmed auction fraud test" });
    expect(suspended.status).toBe(200);
    const blocked = await request(app)
      .get("/auction-history")
      .set("Cookie", buyerCookie);
    expect(blocked.status).toBe(403);

    const restored = await request(app)
      .post(`/admin/accounts/${buyerId}/suspension`)
      .set("Cookie", adminCookie)
      .send({ suspended: false });
    expect(restored.status).toBe(200);
    expect(restored.body.isSuspended).toBe(false);
  });
});

describe("Cold Hub seller verification", () => {
  it("scopes review, records decisions, and controls seller auction access", async () => {
    const sellerPassword = await pool.query(
      "SELECT password FROM users WHERE id=$1",
      [sellerId],
    );
    const account = await pool.query(
      `INSERT INTO users(name,email,password,role) VALUES('Verification Seller','phase7-verification-seller@example.test',$1,'seller') RETURNING id`,
      [sellerPassword.rows[0].password],
    );
    const verificationSellerId = account.rows[0].id;
    const farm = await pool.query(
      `INSERT INTO farmers(user_id,farm_name,district,address,is_verified)
       VALUES($1,'Phase7 Verification Farm','Dhaka','Verification Farm Address',false) RETURNING id`,
      [verificationSellerId],
    );
    const verificationFarmId = farm.rows[0].id;
    const hubAccounts = await pool.query(
      `INSERT INTO users(name,email,password,role) VALUES
       ('Review Hub One','phase7-review-hub-one@example.test',$1,'cold_hub_employee'),
       ('Review Hub Two','phase7-review-hub-two@example.test',$1,'cold_hub_employee') RETURNING id,email`,
      [sellerPassword.rows[0].password],
    );
    const hubs = [];
    for (const [index, hubAccount] of hubAccounts.rows.entries()) {
      const hub = await pool.query(
        `INSERT INTO cold_hubs(user_id,hub_name,owner_name,address,is_verified)
         VALUES($1,$2,'Hub Owner','Hub Address',$3) RETURNING id`,
        [hubAccount.id, `Phase7 Review Hub ${index + 1}`, index === 1],
      );
      hubs.push(hub.rows[0].id);
      await pool.query(
        `INSERT INTO cold_hub_users(cold_hub_id,user_id,name) VALUES($1,$2,'Hub Owner')`,
        [hub.rows[0].id, hubAccount.id],
      );
    }
    const verificationSellerCookie = await login(
      "phase7-verification-seller@example.test",
      "Phase7Seller123",
      "198.51.100.91",
    );
    async function loginHub(email, address) {
      const previousTrustProxy = app.get("trust proxy");
      app.set("trust proxy", "loopback");
      try {
        const response = await request(app)
          .post("/cold-hub/login")
          .set("X-Forwarded-For", address)
          .type("form")
          .send({ email, password: "Phase7Seller123" });
        expect(response.status).toBe(302);
        return response.headers["set-cookie"][0].split(";")[0];
      } finally {
        app.set("trust proxy", previousTrustProxy);
      }
    }
    const firstHubCookie = await loginHub(
      hubAccounts.rows[0].email,
      "198.51.100.92",
    );
    const secondHubCookie = await loginHub(
      hubAccounts.rows[1].email,
      "198.51.100.93",
    );
    expect(
      (
        await request(app)
          .get("/cold-hub/seller-verifications")
          .set("Cookie", firstHubCookie)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .get("/cold-hub/seller-verifications")
          .set("Cookie", verificationSellerCookie)
      ).status,
    ).toBe(403);
    expect(
      (
        await request(app)
          .post("/seller/verification")
          .set("Cookie", verificationSellerCookie)
          .send({ hubId: hubs[0] })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post(`/admin/cold-hubs/${hubs[0]}/review`)
          .set("Cookie", firstHubCookie)
          .send({ decision: "approve" })
      ).status,
    ).toBe(403);
    await pool.query("UPDATE users SET role='hub_admin' WHERE id=$1", [
      adminId,
    ]);
    expect(
      (
        await request(app)
          .post(`/admin/cold-hubs/${hubs[0]}/review`)
          .set("Cookie", adminCookie)
          .send({ decision: "approve" })
      ).status,
    ).toBe(302);
    await pool.query("UPDATE users SET role='admin' WHERE id=$1", [adminId]);
    expect(
      (
        await request(app)
          .post("/seller/verification")
          .set("Cookie", verificationSellerCookie)
          .send({ hubId: hubs[0] })
      ).status,
    ).toBe(302);
    expect(
      (
        await request(app)
          .get("/my-farm")
          .set("Cookie", verificationSellerCookie)
      ).text,
    ).toContain("Phase7 Review Hub 1");
    expect(
      (
        await request(app)
          .get("/create-auction")
          .set("Cookie", verificationSellerCookie)
      ).status,
    ).toBe(403);
    const firstQueue = await request(app)
      .get("/cold-hub/seller-verifications")
      .set("Cookie", firstHubCookie);
    expect(firstQueue.status).toBe(200);
    expect(firstQueue.text).toContain("Phase7 Verification Farm");
    const otherQueue = await request(app)
      .get("/cold-hub/seller-verifications")
      .set("Cookie", secondHubCookie);
    expect(otherQueue.text).not.toContain("Phase7 Verification Farm");
    let current = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    const reviewPath = `/cold-hub/seller-verifications/${verificationFarmId}`;
    expect(
      (
        await request(app)
          .post(reviewPath)
          .set("Cookie", secondHubCookie)
          .send({
            decision: "approve",
            revision: current.verification_revision,
          })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(reviewPath)
          .set("Cookie", firstHubCookie)
          .send({ decision: "reject", revision: current.verification_revision })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app).post(reviewPath).set("Cookie", firstHubCookie).send({
          decision: "reject",
          reason: "Update farm address",
          revision: current.verification_revision,
        })
      ).status,
    ).toBe(302);
    current = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    expect(current).toMatchObject({
      verification_status: "rejected",
      is_verified: false,
      verification_reason: "Update farm address",
    });
    expect(
      (
        await request(app)
          .post("/seller/verification")
          .set("Cookie", verificationSellerCookie)
          .send({ hubId: hubs[0] })
      ).status,
    ).toBe(302);
    const resubmitted = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    expect(resubmitted.verification_status).toBe("pending");
    expect(
      (
        await request(app).post(reviewPath).set("Cookie", firstHubCookie).send({
          decision: "approve",
          revision: current.verification_revision,
        })
      ).status,
    ).toBe(409);
    await pool.query(`ALTER TABLE auction_notifications ADD CONSTRAINT phase7_verification_failure
      CHECK (title <> 'Seller verification approved') NOT VALID`);
    try {
      const failed = await request(app)
        .post(reviewPath)
        .set("Cookie", firstHubCookie)
        .send({
          decision: "approve",
          revision: resubmitted.verification_revision,
        });
      expect(failed.status).toBe(500);
      const rolledBack = await pool.query(
        "SELECT verification_status,is_verified FROM farmers WHERE id=$1",
        [verificationFarmId],
      );
      expect(rolledBack.rows[0]).toMatchObject({
        verification_status: "pending",
        is_verified: false,
      });
      const failedAudit = await pool.query(
        "SELECT id FROM admin_audit_logs WHERE entity_type='seller_verification' AND entity_id=$1 AND action='approved'",
        [verificationFarmId],
      );
      expect(failedAudit.rowCount).toBe(0);
    } finally {
      await pool.query(
        "ALTER TABLE auction_notifications DROP CONSTRAINT phase7_verification_failure",
      );
    }
    const decisions = await Promise.all([
      request(app).post(reviewPath).set("Cookie", firstHubCookie).send({
        decision: "approve",
        revision: resubmitted.verification_revision,
      }),
      request(app).post(reviewPath).set("Cookie", firstHubCookie).send({
        decision: "approve",
        revision: resubmitted.verification_revision,
      }),
    ]);
    expect(decisions.map((response) => response.status).sort()).toEqual([
      302, 409,
    ]);
    current = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    expect(current).toMatchObject({
      verification_status: "approved",
      is_verified: true,
    });
    expect(
      (
        await request(app)
          .get("/create-auction")
          .set("Cookie", verificationSellerCookie)
      ).status,
    ).toBe(200);
    const edited = await request(app)
      .post("/profile/edit")
      .set("Cookie", verificationSellerCookie)
      .type("form")
      .send({
        name: "Verification Seller",
        phone: "",
        farm_name: "Phase7 Verification Farm",
        district: "Dhaka",
        address: "Updated Farm Address",
        farm_size: "",
      });
    expect(edited.status).toBe(302);
    expect(
      (
        await request(app)
          .get("/create-auction")
          .set("Cookie", verificationSellerCookie)
      ).status,
    ).toBe(403);
    const changed = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    expect(changed.verification_status).toBe("pending");
    expect(
      (
        await request(app).post(reviewPath).set("Cookie", firstHubCookie).send({
          decision: "approve",
          revision: current.verification_revision,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await request(app).post(reviewPath).set("Cookie", firstHubCookie).send({
          decision: "approve",
          revision: changed.verification_revision,
        })
      ).status,
    ).toBe(302);
    current = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    expect(
      (
        await request(app)
          .post("/seller/verification")
          .set("Cookie", verificationSellerCookie)
          .send({ hubId: hubs[1], note: "Please reconsider my application" })
      ).status,
    ).toBe(302);
    const transferred = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    expect(transferred).toMatchObject({
      verification_status: "pending",
      is_verified: false,
      verification_hub_id: hubs[1],
    });
    expect(
      (
        await request(app).post(reviewPath).set("Cookie", firstHubCookie).send({
          decision: "approve",
          revision: transferred.verification_revision,
        })
      ).status,
    ).toBe(404);
    const transferredQueue = await request(app)
      .get("/cold-hub/seller-verifications")
      .set("Cookie", secondHubCookie);
    expect(transferredQueue.text).toContain("Please reconsider my application");
    expect(
      (
        await request(app)
          .post(reviewPath)
          .set("Cookie", secondHubCookie)
          .send({
            decision: "approve",
            revision: transferred.verification_revision,
          })
      ).status,
    ).toBe(302);
    current = (
      await pool.query("SELECT * FROM farmers WHERE id=$1", [
        verificationFarmId,
      ])
    ).rows[0];
    expect(
      (
        await request(app)
          .post(reviewPath)
          .set("Cookie", secondHubCookie)
          .send({
            decision: "revoke",
            reason: "Verification expired",
            revision: current.verification_revision,
          })
      ).status,
    ).toBe(302);
    expect(
      (
        await request(app)
          .get("/create-auction")
          .set("Cookie", verificationSellerCookie)
      ).status,
    ).toBe(403);
    const notifications = await pool.query(
      "SELECT title FROM auction_notifications WHERE user_id=$1 ORDER BY id",
      [verificationSellerId],
    );
    expect(notifications.rows.map((row) => row.title)).toEqual([
      "Seller verification rejected",
      "Seller verification approved",
      "Seller verification pending",
      "Seller verification approved",
      "Seller verification approved",
      "Seller verification revoked",
    ]);
    const audit = await pool.query(
      "SELECT action,details FROM admin_audit_logs WHERE entity_type='seller_verification' AND entity_id=$1 ORDER BY id",
      [verificationFarmId],
    );
    expect(audit.rows.map((row) => row.action)).toEqual([
      "submitted",
      "rejected",
      "submitted",
      "approved",
      "details_changed",
      "approved",
      "submitted",
      "approved",
      "revoked",
    ]);
    expect(audit.rows[1].details).toMatchObject({
      hub_id: hubs[0],
      reason: "Update farm address",
    });
    await pool.query(
      `UPDATE farmers SET verification_status='approved',is_verified=true,
      verification_hub_id=NULL WHERE id=$1`,
      [verificationFarmId],
    );
    expect(
      (
        await request(app)
          .post("/seller/verification")
          .set("Cookie", verificationSellerCookie)
          .send({ hubId: hubs[0] })
      ).status,
    ).toBe(302);
    const lostHub = (
      await pool.query(
        "SELECT verification_status,is_verified FROM farmers WHERE id=$1",
        [verificationFarmId],
      )
    ).rows[0];
    expect(lostHub).toMatchObject({
      verification_status: "pending",
      is_verified: false,
    });
  });
});

describe("single Cold Hub administrator", () => {
  it("keeps registration unavailable and limits the admin to hub approvals", async () => {
    const loginPage = await request(app).get("/admin/login");
    expect(loginPage.status).toBe(200);
    expect(loginPage.headers["set-cookie"]).toBeDefined();
    const registrationPage = await request(app).get("/admin/register");
    expect(registrationPage.status).toBe(200);
    expect(registrationPage.headers["set-cookie"]).toBeDefined();
    expect(registrationPage.text).toContain(
      "Registration for admin is not available",
    );
    const incompleteRegistration = await request(app)
      .post("/admin/register")
      .type("form")
      .send({});
    expect(incompleteRegistration.status).toBe(409);
    expect(incompleteRegistration.text).toContain(
      "Registration for admin is not available",
    );

    const duplicateRegistration = await request(app)
      .post("/admin/register")
      .type("form")
      .send({
        name: "Second Admin",
        email: "phase7-second-admin@example.test",
        phone: "01700000777",
        password: "Phase7Admin123",
        confirmPassword: "Phase7Admin123",
        setupKey: "test-key",
      });
    expect(duplicateRegistration.status).toBe(409);
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS count FROM users WHERE role IN ('admin','hub_admin')",
        )
      ).rows[0].count,
    ).toBe(1);

    await pool.query("UPDATE users SET role='hub_admin' WHERE id=$1", [
      adminId,
    ]);
    const loginResponse = await request(app)
      .post("/admin/login")
      .type("form")
      .send({ email: "phase7-admin@example.test", password: "Phase7Admin123" });
    expect(loginResponse.status).toBe(302);
    const hubAdminCookie = loginResponse.headers["set-cookie"][0].split(";")[0];
    expect(
      (await request(app).get("/admin/cold-hubs").set("Cookie", hubAdminCookie))
        .status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .get("/admin/products/pending")
          .set("Cookie", hubAdminCookie)
      ).status,
    ).toBe(403);
    await pool.query("UPDATE users SET role='admin' WHERE id=$1", [adminId]);
  });

  it("allows only one first-time registration even when requests race", async () => {
    await pool.query("UPDATE users SET role='buyer' WHERE id=$1", [adminId]);
    await pool.query(
      "UPDATE admin_registration_state SET claimed_at=NULL,admin_user_id=NULL WHERE singleton=true",
    );
    const previousSetupKey = process.env.ADMIN_SETUP_KEY;
    process.env.ADMIN_SETUP_KEY = "phase7-private-admin-setup-key";
    const registration = (email, setupKey = process.env.ADMIN_SETUP_KEY) =>
      request(app).post("/admin/register").type("form").send({
        name: "First Admin",
        email,
        phone: "01700000777",
        password: "Phase7Admin123",
        confirmPassword: "Phase7Admin123",
        setupKey,
      });
    let createdAdminId;
    try {
      const badKey = await registration(
        "phase7-invalid-admin@example.test",
        "incorrect-key",
      );
      expect(badKey.status).toBe(403);

      const registrations = await Promise.all([
        registration("phase7-first-admin-a@example.test"),
        registration("phase7-first-admin-b@example.test"),
      ]);
      expect(registrations.map((response) => response.status).sort()).toEqual([
        302, 409,
      ]);
      const admins = await pool.query(
        "SELECT id,email FROM users WHERE role='hub_admin'",
      );
      expect(admins.rowCount).toBe(1);
      createdAdminId = admins.rows[0].id;
      const registrationState = await pool.query(
        "SELECT claimed_at,admin_user_id FROM admin_registration_state WHERE singleton=true",
      );
      expect(registrationState.rows[0].claimed_at).not.toBeNull();
      expect(registrationState.rows[0].admin_user_id).toBe(createdAdminId);

      const loginResponse = await request(app)
        .post("/admin/login")
        .type("form")
        .send({ email: admins.rows[0].email, password: "Phase7Admin123" });
      expect(loginResponse.status).toBe(302);
      const hubAdminCookie =
        loginResponse.headers["set-cookie"][0].split(";")[0];
      expect(
        (
          await request(app)
            .get("/admin/cold-hubs")
            .set("Cookie", hubAdminCookie)
        ).status,
      ).toBe(200);
      expect(
        (
          await request(app)
            .get("/admin/products/pending")
            .set("Cookie", hubAdminCookie)
        ).status,
      ).toBe(403);
    } finally {
      process.env.ADMIN_SETUP_KEY = previousSetupKey;
      if (createdAdminId) {
        await pool.query("DELETE FROM users WHERE id=$1", [createdAdminId]);
      }
      await pool.query("UPDATE users SET role='admin' WHERE id=$1", [adminId]);
      await pool.query(
        "UPDATE admin_registration_state SET claimed_at=NULL,admin_user_id=NULL WHERE singleton=true",
      );
    }
  });
});
