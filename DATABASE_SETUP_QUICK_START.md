# PostgreSQL Setup

## Requirements

- PostgreSQL 12 or newer
- Node.js 20 or newer

## Create the database

```bash
psql -U postgres
CREATE DATABASE farmfresh;
\q
```

## Configure the environment

Copy `.env.example` to `.env`, then set:

```env
DB_USER=postgres
DB_PASSWORD=your_password
DB_HOST=localhost
DB_PORT=5432
DB_NAME=farmfresh
SESSION_SECRET=replace_with_a_random_secret
DELIVERY_FEE=50
```

Generate a session secret:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

## Initialize and run

```bash
npm install
npm run db:init
npm start
```

The server initializes the schema at startup and is available at `http://localhost:3000`.

## Verify

```bash
npm run test:phase2
npm run test:phase4
npm audit
```

See [DATABASE_SETUP.md](DATABASE_SETUP.md) for troubleshooting and PostgreSQL commands.
