import "dotenv/config.js";
import { initializeDatabase, pool } from "../config/schema.js";
import { runAuctionLifecycle } from "../models/auction.repository.js";
import { syncDueSteadfastShipments } from "../models/steadfast.repository.js";

let timer;
let running = null;
let consecutiveFailures = 0;

async function tick() {
  if (running) return;
  running = (async () => {
    let runId = null;
    try {
      const run = await pool.query(
        `INSERT INTO auction_worker_runs(status) VALUES('running') RETURNING id`,
      );
      runId = run.rows[0].id;
      const processed = await runAuctionLifecycle();
      try {
        await syncDueSteadfastShipments();
      } catch (error) {
        console.error(
          JSON.stringify({
            level: "error",
            event: "steadfast_tracking_sync_failed",
            message: error.message,
          }),
        );
      }
      await pool.query(
        `UPDATE auction_worker_runs SET status='succeeded',processed_count=$1,
         finished_at=NOW() WHERE id=$2`,
        [Array.isArray(processed) ? processed.length : 0, runId],
      );
      if (consecutiveFailures > 0) {
        console.log(
          JSON.stringify({
            level: "info",
            event: "auction_worker_recovered",
            previousFailures: consecutiveFailures,
          }),
        );
      }
      consecutiveFailures = 0;
    } catch (error) {
      consecutiveFailures += 1;
      if (runId) {
        await pool
          .query(
            `UPDATE auction_worker_runs SET status='failed',finished_at=NOW(),error_message=$1 WHERE id=$2`,
            [String(error.message || error).slice(0, 4000), runId],
          )
          .catch(() => {});
      }
      console.error(
        JSON.stringify({
          level: "error",
          event: "auction_lifecycle_error",
          consecutiveFailures,
          retryInMs: 5000,
          message: error.message,
        }),
      );
    }
  })();
  try {
    await running;
  } finally {
    running = null;
  }
}

async function shutdown(signal) {
  if (timer) clearInterval(timer);
  if (running) await running.catch(() => {});
  await pool.end();
  console.log(
    JSON.stringify({ level: "info", event: "auction_worker_shutdown", signal }),
  );
  process.exit(0);
}

try {
  await initializeDatabase();
  await tick();
  timer = setInterval(tick, 5000);
  timer.unref?.();
  console.log(
    JSON.stringify({
      level: "info",
      event: "auction_worker_started",
      intervalMs: 5000,
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      level: "fatal",
      event: "auction_worker_start_failed",
      message: error.message,
    }),
  );
  await pool.end();
  process.exit(1);
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));
