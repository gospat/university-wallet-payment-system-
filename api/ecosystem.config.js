/*
 * =============================================================================
 * ⚠️  LEGACY / NOT THE PRODUCTION PROCESS MODEL — DO NOT USE FOR PRODUCTION
 * =============================================================================
 * Production for the Bells Payment Portal API is managed by systemd:
 *
 *     Unit:     bells-payment-api.service
 *     Status:   systemctl status bells-payment-api
 *     Logs:     journalctl -u bells-payment-api
 *     Restart:  sudo systemctl restart bells-payment-api
 *
 * PM2 (this file) is retained ONLY for historical reference. `deploy.sh` no
 * longer references PM2 and will not start or reload a PM2 process. Do not
 * `pm2 start`/`pm2 reload` this file against production — doing so would run a
 * second, unmanaged copy of the API that competes for DB/Redis and is invisible
 * to systemd-based health checks and monitoring.
 *
 * Kept in-tree deliberately (not deleted) so the legacy deployment history is
 * traceable. If you believe PM2 is still authoritative in some environment,
 * stop and confirm before using this file.
 * =============================================================================
 */
module.exports = {
  apps: [
    {
      name: 'bells-api',
      script: './dist/server.js',
      cwd: '/var/www/bells-payment/api',
      instances: 2,
      exec_mode: 'cluster',
      max_memory_restart: '800M',
      node_args: '--max-old-space-size=768',
      env: {
        NODE_ENV: 'production',
        PORT: 3001,
        CORS_ORIGIN: 'https://payment.bellsuniversity.edu.ng',
        PUBLIC_URL: 'https://payment.bellsuniversity.edu.ng',
        PUBLIC_API_URL: 'https://paymentapi.bellsuniversity.edu.ng/api/v1',
      },
      error_file: '/var/log/bells-payment/api-error.log',
      out_file: '/var/log/bells-payment/api-out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      combine_logs: true,
      merge_logs: true,
      time: true,
      max_restarts: 20,
      min_uptime: '10s',
      listen_timeout: 15000,
      kill_timeout: 5000,
      wait_ready: true,
      autorestart: true,
      restart_delay: 2500,
    },
  ],

  deploy: {
    production: {
      user: 'deploy',
      host: ['bells-prod-vps'],
      ref: 'origin/main',
      repo: 'git@github.com:gospat/university-wallet-payment-system-.git',
      path: '/var/www/bells-payment',
      'post-deploy':
        'chmod +x ./deploy.sh && bash ./deploy.sh',
    },
  },
};
