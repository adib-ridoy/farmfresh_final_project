# Deployment and Rollback Checklist

## Before Deployment

- Run `npm test`.
- Run `npm audit --omit=dev --audit-level=high`.
- Confirm `.env` is not tracked and contains no test credentials.
- Set `NODE_ENV=production`.
- Generate a strong `SESSION_SECRET`.
- Set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, and `DB_SSL`.
- Set `DELIVERY_FEE` to the approved amount.
- Set the production Google OAuth ID, secret, and callback URL.
- Back up the database and verify that the backup can be restored.
- Back up persistent uploads.
- Build the Docker image and scan it for vulnerabilities.

## Deploy

1. Create the database and role with least-privilege access.
2. Run `npm run db:init` or execute the container startup migration.
3. Start the app with Docker Compose or PM2.
4. Verify `GET /health` returns `200`.
5. Configure HTTPS through a reverse proxy or platform load balancer.
6. Update DNS to the production host.
7. Update Google OAuth callback URLs to the HTTPS domain.
8. Verify login, cart, checkout, order history, seller upload, and logout.

## Monitoring

- Monitor `/health` every minute.
- Alert on repeated `503` health responses.
- Retain JSON HTTP logs and application errors.
- Monitor PostgreSQL connections, disk, memory, and CPU.
- Monitor upload volume and database backup completion.

## Database Backup

Use PostgreSQL-native backups:

```bash
pg_dump -h <host> -U <user> -d farmfresh -Fc -f farmfresh-backup.dump
```

Store backups outside the application host, encrypt them, and test restoration monthly.

## Rollback

1. Stop accepting new traffic or enable maintenance mode.
2. Restore the previous application container or Git commit.
3. Do not restore an older database dump unless its schema is compatible.
4. Restart the application.
5. Verify `/health`, login, browse, cart, and checkout.
6. Restore database or uploads from the pre-deployment backup if required.
7. Record the cause and recovery steps.

## Docker

```bash
DB_PASSWORD=<password> SESSION_SECRET=<secret> npm run docker:up
npm run docker:logs
npm run docker:down
```

Docker builds run with `NODE_ENV=production`; a `.env` file is not copied into the image.

## PM2

Install PM2 on the host and configure environment variables securely:

```bash
npm install --global pm2
npm run pm2:start
npm run pm2:restart
npm run pm2:logs
npm run pm2:stop
pm2 save
pm2 startup
```
