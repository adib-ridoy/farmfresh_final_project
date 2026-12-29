import "dotenv/config.js";
import pg from "pg";
import bcrypt from "bcryptjs";

const baseUrl = process.env.TEST_BASE_URL || "http://localhost:3000";
const pool = new pg.Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || "farmfresh",
});

async function seedFixtures(client) {
  await client.query("BEGIN");

  const buyerPassword = await bcrypt.hash("Phase2Buyer123", 10);
  const sellerPassword = await bcrypt.hash("Phase2Seller123", 10);

  const buyer = (
    await client.query(
      `INSERT INTO users (name, email, password, phone, role, is_verified)
         VALUES ($1, $2, $3, $4, 'buyer', true)
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
      [
        "Phase 2 Buyer",
        "phase2-buyer@example.test",
        buyerPassword,
        "01700000001",
      ],
    )
  ).rows[0];

  const sellers = [];
  for (const index of [1, 2]) {
    const seller = (
      await client.query(
        `INSERT INTO users (name, email, password, phone, role, is_verified)
             VALUES ($1, $2, $3, $4, 'seller', true)
             ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
             RETURNING id`,
        [
          `Phase 2 Seller ${index}`,
          `phase2-seller${index}@example.test`,
          sellerPassword,
          `0170000000${index + 1}`,
        ],
      )
    ).rows[0];

    const farmer = (
      await client.query(
        `INSERT INTO farmers (user_id, farm_name, district, address, is_verified)
             VALUES ($1, $2, $3, $4, true)
             ON CONFLICT (user_id) DO UPDATE SET farm_name = EXCLUDED.farm_name
             RETURNING id`,
        [seller.id, `Phase2 Farm ${index}`, "Dhaka", `Test address ${index}`],
      )
    ).rows[0];

    const product = (
      await client.query(
        `INSERT INTO products
             (farmer_id, name, description, category, price, stock_quantity, unit, is_verified)
             VALUES ($1, $2, $3, $4, $5, $6, $7, true)
             RETURNING id`,
        [
          farmer.id,
          index === 1 ? "Phase2 Tomato" : "Phase2 Rice",
          "Phase 2 test product",
          index === 1 ? "vegetables" : "grains",
          index === 1 ? 40 : 60,
          index === 1 ? 10 : 8,
          "kg",
        ],
      )
    ).rows[0];

    sellers.push({ seller, farmer, product });
  }

  await client.query("DELETE FROM cart WHERE user_id = $1", [buyer.id]);
  await client.query("COMMIT");
  return { buyer, sellers };
}

async function login() {
  const response = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      email: "phase2-buyer@example.test",
      password: "Phase2Buyer123",
    }),
    redirect: "manual",
  });

  const cookies = response.headers.getSetCookie?.() || [];
  const cookie =
    cookies.map((value) => value.split(";")[0]).join("; ") ||
    response.headers.get("set-cookie")?.split(";")[0];

  if (!cookie) throw new Error("Login did not create a session cookie");
  return cookie;
}

async function setCart(client, buyerId, items) {
  await client.query("DELETE FROM cart WHERE user_id = $1", [buyerId]);
  for (const item of items) {
    await client.query(
      "INSERT INTO cart (user_id, product_id, quantity) VALUES ($1, $2, $3)",
      [buyerId, item.productId, item.quantity],
    );
  }
}

async function checkout(cookie) {
  const response = await fetch(`${baseUrl}/checkout`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify({
      deliveryAddress: "Phase 2 Test Address",
      phoneNumber: "01700000001",
      paymentMethod: "cod",
    }),
  });
  return { status: response.status, body: await response.json() };
}

async function inspect(client, buyerId) {
  const cart = await client.query("SELECT * FROM cart WHERE user_id = $1", [
    buyerId,
  ]);
  const orders = await client.query(
    `SELECT id, user_id, farmer_id, total_price, status, payment_method, is_paid
         FROM orders WHERE user_id = $1 ORDER BY id DESC LIMIT 2`,
    [buyerId],
  );

  const itemIds = orders.rows.map((order) => order.id);
  const items = itemIds.length
    ? await client.query(
        `SELECT oi.order_id, oi.product_id, oi.quantity, oi.price, oi.subtotal,
                    p.farmer_id
             FROM order_items oi
             JOIN products p ON p.id = oi.product_id
             WHERE oi.order_id = ANY($1::int[]) ORDER BY oi.order_id, oi.product_id`,
        [itemIds],
      )
    : { rows: [] };

  return { cart: cart.rows, orders: orders.rows, orderItems: items.rows };
}

const client = await pool.connect();
try {
  const fixtures = await seedFixtures(client);
  const cookie = await login();

  await setCart(client, fixtures.buyer.id, [
    { productId: fixtures.sellers[0].product.id, quantity: 2 },
  ]);
  const oneSellerCheckout = await checkout(cookie);

  await setCart(client, fixtures.buyer.id, [
    { productId: fixtures.sellers[0].product.id, quantity: 1 },
    { productId: fixtures.sellers[1].product.id, quantity: 2 },
  ]);
  const twoSellerCheckout = await checkout(cookie);

  await setCart(client, fixtures.buyer.id, [
    { productId: fixtures.sellers[0].product.id, quantity: 100 },
  ]);
  const rollbackCheckout = await checkout(cookie);
  const rollbackDatabase = await inspect(client, fixtures.buyer.id);

  await setCart(client, fixtures.buyer.id, []);

  console.log(
    JSON.stringify(
      {
        oneSellerCheckout,
        twoSellerCheckout,
        rollbackCheckout,
        rollbackDatabase,
        database: await inspect(client, fixtures.buyer.id),
      },
      null,
      2,
    ),
  );
} finally {
  client.release();
  await pool.end();
}
