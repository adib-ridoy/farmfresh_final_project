# FarmFresh

FarmFresh is a Node.js and PostgreSQL marketplace for buyers and sellers. It includes local authentication, seller onboarding, product management, shopping cart, checkout, order history, farmer profiles, and product reviews.

## Technology

- Node.js and Express
- EJS templates
- PostgreSQL with `pg`
- express-session and Passport Google OAuth
- bcryptjs
- Helmet, express-rate-limit, and express-validator
- Multer disk uploads

## Requirements

- Node.js 20 or newer
- PostgreSQL 12 or newer
- A local `.env` file based on `.env.example`

## Setup

```bash
npm install
Copy-Item .env.example .env
npm run db:init
npm start
```

Open `http://localhost:3000`.

## Environment Variables

```env
DB_USER=postgres
DB_PASSWORD=your_password
DB_HOST=localhost
DB_PORT=5432
DB_NAME=farmfresh
PORT=3000
NODE_ENV=development
SESSION_SECRET=replace_with_a_random_secret
ADMIN_SETUP_KEY=replace_with_a_long_random_one_time_registration_key
DELIVERY_FEE=50
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_CALLBACK_URL=http://localhost:3000/auth/google/callback
```

Never commit `.env`. Generate a session secret with:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

Admin registration is linked in the footer and limited to one account. Set
`ADMIN_SETUP_KEY` to a long private random value before initial setup. The first
authorized registration claims the admin slot permanently; after an admin
exists, registration reports that it is unavailable. Existing `admin` accounts
are migrated to the restricted `hub_admin` role, which only manages Cold Hub
approval.

## Database

Create a PostgreSQL database named `farmfresh`, then run:

```bash
npm run db:init
```

The startup process also initializes the schema. PostgreSQL migrations include checkout and seller ownership changes.

## Commands

```bash
npm start
npm run dev
npm run db:init
npm run test:phase2
npm run test:phase4
npm audit
```

## Development Structure

- `index.js` - application entry point and route composition
- `config/` - database, application configuration, and schema
- `middleware/` - authentication, security, validation, uploads, and errors
- `routes/` - route modules
- `controllers/` - request handlers
- `models/` - database repository functions
- `views/` - EJS templates
- `public/` - static assets and uploads
- `scripts/` - repeatable verification scripts

## Security

Phase 3 security controls include Helmet headers, secure session settings, login and registration limits, origin protection, server-side validation, upload restrictions, and centralized error handling.

## Production Notes

Set `NODE_ENV=production`, use HTTPS, generate a strong `SESSION_SECRET`, set PostgreSQL SSL credentials when required, configure the deployed Google OAuth callback, and restrict database access to the application host.

## Auctions

Farmers can create and manage auctions from `/create-auction` and `/seller/auctions`. Auctions automatically transition to live and ended status, accept atomic bids, support auction chat through Socket.IO, and convert winning bids into orders in My Orders.

## Seller Verification

- A platform admin reviews registered Cold Hubs at `/admin/cold-hubs`. Only active, approved hubs can review sellers; active hub employees are reviewers and do not receive platform-admin permissions.
- After creating a shop, a seller selects an approved hub from `/my-farm` and submits their existing farm details. An optional application note can explain a correction or appeal. Uploaded verification documents are not supported.
- Hub reviewers use `/cold-hub/seller-verifications` to approve or reject assigned applications, or revoke an approval. Rejection and revocation require a reason. Sellers and hub reviewers receive in-app notifications; actions are recorded in `admin_audit_logs`.
- Rejected or revoked sellers can edit their details and resubmit to an approved hub. A seller can change hubs; an already approved seller must be reviewed again after changing hubs. Changes to an assigned, approved seller's name, phone, farm name, district, or address also require re-review.
- Seller verification gates auction creation and editing. Product approval and marketplace sales remain separate; existing auctions, products, and orders are not automatically canceled when verification changes.
- Existing verified sellers retain their verification during migration. An existing verified seller without an assigned hub can select their first hub without losing approval. Unverified existing sellers must submit an application.
- Back up the database before deploying and test the schema initializer against a copy first. Although the verification migration preserves existing seller access, the existing initializer also modifies other constraints and triggers at startup; it is not a versioned production migration system.

## Test Accounts

Verification scripts create isolated test records with `@example.test` addresses and should not be used against a production database.

## Continuous Integration

GitHub Actions runs `.github/workflows/ci.yml` on pushes and pull requests to `main`. It validates JavaScript syntax, initializes PostgreSQL `farmfresh_test`, runs Vitest/Supertest integration tests, audits production dependencies, and validates Docker Compose configuration.
