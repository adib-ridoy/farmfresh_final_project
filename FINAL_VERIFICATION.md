# Phase 9 Final Verification

## Automated Verification

- [x] `npm test` - 14/14 Vitest integration tests passed
- [x] `npm audit` - 0 vulnerabilities
- [x] Docker Compose configuration validated
- [x] JavaScript syntax and VS Code diagnostics passed
- [x] `.env` is ignored and no `.env` file is tracked

## Live Route Verification

- [x] `/health` returns `200` with database connected
- [x] `/products?page=1` returns `200`
- [x] Unauthenticated `/cart/add` returns `401`
- [x] Unauthenticated `/seller/orders` redirects with `302`
- [x] Invalid product ID returns `404`
- [x] Security headers are present

## Security Review

- [x] Credentials are excluded through `.gitignore`
- [x] Passwords use bcrypt
- [x] SQL queries use parameterized values
- [x] Sessions use HTTP-only, SameSite cookies
- [x] Helmet security headers are enabled
- [x] Login and registration are rate limited
- [x] State-changing cross-origin requests are rejected
- [x] Uploads are restricted by MIME type, extension, and size
- [x] Cart and review mutations are scoped to the logged-in user
- [x] Seller routes require seller role
- [ ] Full penetration test - not performed locally
- [ ] HTTPS certificate verification - requires deployed domain

## Secret History Review

- No `.env` file is tracked.
- The history scan found placeholder values and old weak session text, but no currently tracked secret file.
- Any credential exposed in an earlier commit must be rotated and the history rewritten or purged if it contains a real secret.

## Fresh-Machine Verification

- [ ] Clone repository on a clean machine
- [ ] Copy `.env.example` to `.env` and add local secrets
- [ ] Create `farmfresh_test` and `farmfresh` databases
- [ ] Run `npm install`, `npm run db:init`, `npm test`, and `npm start`
- [ ] Repeat buyer, seller, checkout, upload, and authorization workflows

## Desktop and Mobile Browser Verification

- [ ] Desktop Chrome: login, browse, cart, checkout, and order history
- [ ] Desktop Chrome: seller registration, shop, upload, and seller orders
- [ ] Mobile Chrome: navigation, product cards, cart, checkout, and forms
- [ ] Verify no overlapping UI, clipped text, or broken images

## Database Backup

- [ ] Create final pre-launch PostgreSQL backup
- [ ] Test backup restoration on a separate database
- [ ] Verify uploaded files are included or stored externally
- [ ] Store encrypted backups outside the application host

## Production Launch

- [ ] Set `NODE_ENV=production`
- [ ] Configure production secrets and database SSL
- [ ] Configure HTTPS and production domain
- [ ] Update Google OAuth callback URLs
- [ ] Configure DNS and reverse proxy/load balancer
- [ ] Deploy Docker or PM2 service
- [ ] Configure health monitoring and log alerts
- [ ] Verify `/health` on the public domain
- [ ] Monitor logs and database health during launch
- [ ] Preserve the previous deployment for rollback

## Rollback Trigger

Rollback if checkout fails, the database becomes unavailable, authentication fails, the health endpoint remains unavailable, or elevated error rates occur after deployment.
