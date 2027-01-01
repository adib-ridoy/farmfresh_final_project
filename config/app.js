import "dotenv/config.js";

const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const deliveryFee = Number(process.env.DELIVERY_FEE || 50);
const pageSize = 12;

const requiredEnvironmentVariables = ["DB_PASSWORD", "SESSION_SECRET"];
if (isProduction) {
  requiredEnvironmentVariables.push("DB_HOST", "DB_NAME");
}
const missingEnvironmentVariables = requiredEnvironmentVariables.filter(
  (name) => !process.env[name],
);

if (missingEnvironmentVariables.length > 0) {
  throw new Error(
    `Missing required environment variables: ${missingEnvironmentVariables.join(", ")}`,
  );
}

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port");
}

if (!Number.isFinite(deliveryFee) || deliveryFee < 0) {
  throw new Error("DELIVERY_FEE must be a non-negative number");
}

export const appConfig = {
  port,
  isProduction,
  deliveryFee,
  pageSize,
  sessionSecret: process.env.SESSION_SECRET,
  databaseSsl: process.env.DB_SSL === "true",
  steadfastApiKey: process.env.STEADFAST_API_KEY || "",
  steadfastSecretKey: process.env.STEADFAST_SECRET_KEY || "",
  steadfastApiBaseUrl:
    process.env.STEADFAST_API_BASE_URL || "https://portal.packzy.com/api/v1",
};
