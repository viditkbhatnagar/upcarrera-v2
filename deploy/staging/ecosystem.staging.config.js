/**
 * PM2 process for the upCarrera CRM TEST site (see deploy/staging/README.md).
 *
 * Runs beside the live API on the same droplet: its own checkout, its own port and
 * its own name. Never reuse the live name 'upcarrera-api' here.
 *
 *   pm2 start /opt/upcarrera-staging/deploy/staging/ecosystem.staging.config.js
 *
 * Secrets live in /opt/upcarrera-staging/apps/api/.env (git-ignored).
 */
module.exports = {
  apps: [
    {
      name: 'upcarrera-api-staging',
      cwd: '/opt/upcarrera-staging/apps/api',
      script: 'dist/main.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      max_memory_restart: '384M',
      kill_timeout: 5000,
      env: {
        NODE_ENV: 'production',
        PORT: '3001',
        HOST: '127.0.0.1',
      },
    },
  ],
};
