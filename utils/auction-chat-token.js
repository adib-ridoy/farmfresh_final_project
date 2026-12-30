import { createHmac, timingSafeEqual } from "node:crypto";
import { appConfig } from "../config/app.js";

export function createAuctionChatToken(userId, auctionId) {
  return createHmac("sha256", appConfig.sessionSecret)
    .update(`${userId}:${auctionId}`)
    .digest("hex");
}

export function verifyAuctionChatToken(userId, auctionId, token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) return false;
  const expected = Buffer.from(
    createAuctionChatToken(userId, auctionId),
    "hex",
  );
  const supplied = Buffer.from(token, "hex");
  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}
