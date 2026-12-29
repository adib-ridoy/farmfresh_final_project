# FarmFresh
CSE-400 final year project

## Project Overview
FarmFresh is a marketplace web application that connects buyers with local farmers. It supports product browsing, search, filtering, cart management, checkout, farmer profiles, and seller features. The current implementation uses Node.js with Express, EJS templates, and PostgreSQL.

## The Quality of the Analysis
This section summarizes the analysis work that informs the system’s requirements and constraints.

### Stakeholders
- **Buyers**: discover and purchase farm products.
- **Sellers/Farmers**: list products, manage stock, and view orders.
- **Admins (future)**: verify farmers, moderate listings, and monitor activity.

### Core Functional Requirements
- User authentication (buyer/seller), including Google OAuth.
- Product catalog with search, filter, and sorting.
- Product detail view with ratings and comments.
- Cart operations (add, update quantity, remove).
- Checkout flow with delivery details and payment method selection.
- Seller onboarding (create shop) and product management.
- Farmer profile pages and contact details.

### Non-Functional Requirements
- **Performance**: responsive catalog and search results.
- **Security**: protect sessions, user data, and product uploads.
- **Usability**: clear stock feedback, simple checkout, and consistent UI.
- **Reliability**: stable cart and order updates.

### Constraints & Assumptions
- PostgreSQL is used as the primary database.
- EJS templates serve server-rendered pages.
- File uploads are stored on disk under `public/uploads/`.

### Current Gaps Identified
- Monolithic server file (`index.js`) with mixed concerns.
- Limited input validation and centralized error handling.
- Minimal documentation and testing coverage.

## Design
This section outlines the architectural and data design decisions.

### Architecture (Current)
- **Server**: Express app in a single entry point (`index.js`).
- **Views**: EJS templates located in `views/` with shared partials.
- **Static assets**: `public/` for CSS, JS, and uploads.
- **Database**: PostgreSQL schema defined in `config/schema.js`.

### Proposed MVC Structure (Recommended)
To improve maintainability, the project should be structured in MVC:

- **Models**: database access logic (e.g., `models/product.model.js`).
- **Views**: EJS pages (already in place).
- **Controllers**: request/response logic (e.g., `controllers/products.controller.js`).
- **Routes**: URL mapping (e.g., `routes/products.routes.js`).

### Data Design (Key Entities)
- **Users**: buyer/seller accounts, authentication, and profile details.
- **Farmers**: seller profiles and farm details.
- **Products**: listings with price, stock, category, and image URL.
- **Cart**: user-specific cart items.
- **Orders**: checkout records and order items.
- **Reviews**: ratings and comments tied to products.

### UI/UX Design Notes
- Product availability uses clear messaging (in-stock, low-stock, stock out).
- Cart quantity changes provide modal feedback rather than alerts.
- Filter and sorting interactions are applied consistently from the sidebar.

## Preliminary Development
This section describes the initial implementation status and key deliverables.

### Completed Features
- Authentication (local + Google OAuth)
- Product listing, search, and filtering
- Product detail page with ratings and comments
- Cart add/update/remove with stock checks
- Checkout workflow with delivery data
- Seller shop creation and product upload
- Farmer profiles with product previews

### In-Progress / Improvement Areas
- Refactor into MVC structure
- Add centralized validation and error handling
- Improve security (headers, rate limiting, CSRF protection)
- Add automated tests and documentation

### Implementation Notes
- Server entry: `index.js`
- Database schema: `config/schema.js`
- Views: `views/*.ejs`
- Public assets: `public/`

### Development Setup (Brief)
1. Install dependencies: `npm install`
2. Configure `.env` (see `.env.example`)
3. Initialize database: `npm run db:init`
4. Start server: `npm start`

## Project Status
This project is functional as a final-year prototype, with ongoing improvements planned for code structure, security, and test coverage.
