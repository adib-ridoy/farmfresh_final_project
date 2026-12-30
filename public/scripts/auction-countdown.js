function formatAuctionTimeRemaining(milliseconds) {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return days
    ? `${days}d ${hours}h ${minutes}m ${seconds}s`
    : `${hours}h ${minutes}m ${seconds}s`;
}

function updateAuctionCountdowns() {
  document.querySelectorAll("[data-auction-countdown]").forEach((timer) => {
    const target = new Date(timer.dataset.target).getTime();
    const remaining = target - Date.now();
    if (!Number.isFinite(target) || remaining <= 0) {
      timer.textContent =
        timer.dataset.mode === "starts" ? "Starting now" : "Ended";
      return;
    }
    timer.textContent = `${timer.dataset.mode === "starts" ? "Starts in" : "Ends in"} ${formatAuctionTimeRemaining(remaining)}`;
  });
}

updateAuctionCountdowns();
setInterval(updateAuctionCountdowns, 1000);
