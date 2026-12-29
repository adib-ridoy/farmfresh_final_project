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

async function login(email, password) {
  const response = await fetch(`${baseUrl}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ email, password }),
    redirect: "manual",
  });
  const setCookie = response.headers.get("set-cookie");
  if (!setCookie) throw new Error(`Login failed for ${email}`);
  return setCookie.split(";")[0];
}

const client = await pool.connect();
try {
  await client.query("BEGIN");

  const passwordHash = await bcrypt.hash("Phase4Password123", 10);
  const buyerOne = (
    await client.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
     VALUES($1,$2,$3,$4,'buyer',true)
     ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
      [
        "Phase 4 Buyer One",
        "phase4-buyer1@example.test",
        passwordHash,
        "01700000401",
      ],
    )
  ).rows[0];

  const buyerTwo = (
    await client.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
     VALUES($1,$2,$3,$4,'buyer',true)
     ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
      [
        "Phase 4 Buyer Two",
        "phase4-buyer2@example.test",
        passwordHash,
        "01700000402",
      ],
    )
  ).rows[0];

  const seller = (
    await client.query(
      `INSERT INTO users(name,email,password,phone,role,is_verified)
     VALUES($1,$2,$3,$4,'seller',true)
     ON CONFLICT(email) DO UPDATE SET name=EXCLUDED.name RETURNING id`,
      [
        "Phase 4 Seller",
        "phase4-seller@example.test",
        passwordHash,
        "01700000403",
      ],
    )
  ).rows[0];

  const farmer = (
    await client.query(
      `INSERT INTO farmers(user_id,farm_name,district,address,is_verified)
     VALUES($1,$2,$3,$4,true)
     ON CONFLICT(user_id) DO UPDATE SET farm_name=EXCLUDED.farm_name RETURNING id`,
      [seller.id, "Phase4 Authorization Farm", "Dhaka", "Phase4 address"],
    )
  ).rows[0];

  const product = (
    await client.query(
      `INSERT INTO products(farmer_id,name,category,price,stock_quantity,unit,is_verified)
     VALUES($1,$2,$3,$4,$5,$6,true) RETURNING id`,
      [farmer.id, "Phase4 Authorization Product", "vegetables", 25, 20, "kg"],
    )
  ).rows[0];

  await client.query("DELETE FROM cart WHERE user_id=$1", [buyerOne.id]);
  await client.query("DELETE FROM cart WHERE user_id=$1", [buyerTwo.id]);
  const otherCart = (
    await client.query(
      "INSERT INTO cart(user_id,product_id,quantity) VALUES($1,$2,2) RETURNING id",
      [buyerTwo.id, product.id],
    )
  ).rows[0];

  await client.query("DELETE FROM reviews WHERE user_id=$1 AND product_id=$2", [
    buyerOne.id,
    product.id,
  ]);
  await client.query("DELETE FROM reviews WHERE user_id=$1 AND product_id=$2", [
    buyerTwo.id,
    product.id,
  ]);
  await client.query(
    "INSERT INTO reviews(user_id,product_id,farmer_id,rating,comment) VALUES($1,$2,$3,4,$4)",
    [buyerTwo.id, product.id, farmer.id, "Buyer two comment"],
  );

  await client.query("COMMIT");

  const buyerCookie = await login(
    "phase4-buyer1@example.test",
    "Phase4Password123",
  );
  const sellerCookie = await login(
    "phase4-seller@example.test",
    "Phase4Password123",
  );

  const unauthenticatedCart = await fetch(`${baseUrl}/cart/add`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ productId: product.id, quantity: 1 }),
  });

  const buyerSellerPage = await fetch(`${baseUrl}/seller/orders`, {
    headers: { Cookie: buyerCookie },
    redirect: "manual",
  });

  const sellerPage = await fetch(`${baseUrl}/seller/orders`, {
    headers: { Cookie: sellerCookie },
  });

  const crossAccountCart = await fetch(`${baseUrl}/cart/update`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: buyerCookie },
    body: JSON.stringify({ cartId: otherCart.id, quantity: 3 }),
  });

  const crossAccountComment = await fetch(
    `${baseUrl}/product/${product.id}/comment`,
    {
      method: "DELETE",
      headers: { Cookie: buyerCookie },
    },
  );

  const buyerTwoReview = await client.query(
    "SELECT comment FROM reviews WHERE user_id=$1 AND product_id=$2",
    [buyerTwo.id, product.id],
  );

  console.log(
    JSON.stringify(
      {
        unauthenticatedCartStatus: unauthenticatedCart.status,
        buyerSellerPageStatus: buyerSellerPage.status,
        sellerPageStatus: sellerPage.status,
        crossAccountCartStatus: crossAccountCart.status,
        crossAccountCommentStatus: crossAccountComment.status,
        buyerTwoReviewPreserved:
          buyerTwoReview.rows[0]?.comment === "Buyer two comment",
      },
      null,
      2,
    ),
  );
} finally {
  client.release();
  await pool.end();
}
