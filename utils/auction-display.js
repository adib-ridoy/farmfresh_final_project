export function prepareAuctionForDisplay(auction, now = Date.now()) {
  const state =
    auction.approval_status === "rejected" ? "rejected" : auction.status;
  const displayStatus = state === "scheduled" ? "upcoming" : state;
  const targetDate = new Date(
    auction.status === "scheduled" ? auction.starts_at : auction.ends_at,
  );
  const remaining = targetDate.getTime() - now;
  let countdownText = "Time unavailable";
  if (Number.isFinite(remaining)) {
    if (remaining <= 0) {
      countdownText = auction.status === "scheduled" ? "Starting now" : "Ended";
    } else {
      const totalSeconds = Math.floor(remaining / 1000);
      const days = Math.floor(totalSeconds / 86400);
      const hours = Math.floor((totalSeconds % 86400) / 3600);
      const minutes = Math.floor((totalSeconds % 3600) / 60);
      const seconds = totalSeconds % 60;
      countdownText = days
        ? `${days}d ${hours}h ${minutes}m ${seconds}s`
        : `${hours}h ${minutes}m ${seconds}s`;
    }
  }
  return {
    ...auction,
    displayStatus,
    statusLabel:
      {
        live: "Live",
        scheduled: "Upcoming",
        ended: "Ended",
        cancelled: "Cancelled",
        rejected: "Rejected",
      }[state] || state,
    countdownText,
    countdownTarget: Number.isFinite(targetDate.getTime())
      ? targetDate.toISOString()
      : "",
    countdownMode: auction.status === "scheduled" ? "starts" : "ends",
  };
}
