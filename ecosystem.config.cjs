module.exports = {
  apps: [
    {
      name: "auction-worker",
      script: "scripts/auction-worker.js",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
      },
      max_memory_restart: "256M",
      restart_delay: 3000,
    },
    {
      name: "farmfresh",
      script: "index.js",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
      },
      max_memory_restart: "512M",
      restart_delay: 3000,
    },
  ],
};
