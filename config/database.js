import "dotenv/config.js";
import pg from "pg";
const { Pool } = pg;

const requiredEnvironmentVariables = ["DB_PASSWORD", "SESSION_SECRET"];
const missingEnvironmentVariables = requiredEnvironmentVariables.filter(
  (name) => !process.env[name],
);

if (missingEnvironmentVariables.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnvironmentVariables.join(", ")}`,
  );
}

// Create a pool of database connections
const pool = new Pool({
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD,
  host: process.env.DB_HOST || "localhost",
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || "farmfresh",
  ssl: process.env.DB_SSL === "true" ? { rejectUnauthorized: true } : false,
});

// Handle pool connection errors
pool.on("error", (err) => {
  console.error("Unexpected error on idle client", err);
});

export default pool;
