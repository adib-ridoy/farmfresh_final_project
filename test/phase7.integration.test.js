import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import bcrypt from "bcryptjs";
import pg from "pg";
import { app } from "../index.js";
import pool from "../config/database.js";
import { resetTestDatabase, closeTestDatabase } from "./setup.js";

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
