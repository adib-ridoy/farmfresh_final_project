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

const client = await pool.connect();
try {
  await client.query("BEGIN");
  const buyerHash = await bcrypt.hash("Phase2Buyer123", 10);
  const sellerHash = await bcrypt.hash("Phase2Seller123", 10);

  const buyer = (
    await client.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
     VALUES($1,$2,$3,$4,'buyer',true)
     ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
      ["Phase 2 Buyer", "phase2-buyer@example.test", buyerHash, "01700000001"],
    )
  ).rows[0];

  const farmerIds = [];
  const productIds = [];
  for (let index = 1; index <= 2; index += 1) {
    const seller = (
      await client.query(
        `INSERT INTO users(name,email,password,phone,role,is_verified)
       VALUES($1,$2,$3,$4,'seller',true)
       ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
        [
          `Phase 2 Seller ${index}`,
          `phase2-seller${index}@example.test`,
          sellerHash,
          `0170000000${index + 1}`,
        ],
      )
    ).rows[0];

    const farmer = (
      await client.query(
        `INSERT INTO farmers(user_id,farm_name,district,address,is_verified)
       VALUES($1,$2,$3,$4,true)
       ON CONFLICT(user_id) DO UPDATE SET farm_name=EXCLUDED.farm_name RETURNING id`,
        [seller.id, `Phase2 Farm ${index}`, "Dhaka", `Test address ${index}`],
      )
    ).rows[0];

    const product = (
      await client.query(
        `INSERT INTO products(farmer_id,name,description,category,price,stock_quantity,unit,is_verified)
       VALUES($1,$2,$3,$4,$5,$6,'kg',true) RETURNING id`,
        [
          farmer.id,
          index === 1 ? "Phase2 Tomato" : "Phase2 Rice",
          "Phase 2 test product",
          index === 1 ? "vegetables" : "grains",
          index === 1 ? 40 : 60,
          index === 1 ? 10 : 8,
        ],
      )
    ).rows[0];

    farmerIds.push(farmer.id);
    productIds.push(product.id);
  }

  await client.query("DELETE FROM cart WHERE user_id=$1", [buyer.id]);
  await client.query("COMMIT");

  const login = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      email: "phase2-buyer@example.test",
      password: "Phase2Buyer123",
    }),
    redirect: "manual",
  });
  const setCookie = login.headers.get("set-cookie");
  if (!setCookie) throw new Error("Login did not create a session cookie");
  const cookie = setCookie.split(";")[0];

  await client.query("DELETE FROM cart WHERE user_id=$1", [buyer.id]);
  await client.query(
    "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,2),($1,$3,2)",
    [buyer.id, productIds[0], productIds[1]],
  );

  const checkout = await fetch(`${baseUrl}/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      deliveryAddress: "Phase 2 Test Address",
      phoneNumber: "01700000001",
      paymentMethod: "cod",
    }),
  });

  const cartCount = (
    await client.query(
      "SELECT COUNT(*)::int AS count FROM cart WHERE user_id=$1",
      [buyer.id],
    )
  ).rows[0].count;
  console.log(
    JSON.stringify(
      {
        checkoutStatus: checkout.status,
        checkoutResult: await checkout.json(),
        cartCountAfterCheckout: cartCount,
        farmerIds,
        productIds,
      },
      null,
      2,
    ),
  );
} finally {
  client.release();
  await pool.end();
}
