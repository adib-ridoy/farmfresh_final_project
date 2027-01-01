import pool from "./database.js";

// SQL schema for FarmFresh database
const schema = `
-- Users table
CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password VARCHAR(255) NOT NULL,
    phone VARCHAR(20),
    role VARCHAR(50) NOT NULL DEFAULT 'buyer',
    is_verified BOOLEAN DEFAULT FALSE,
    is_suspended BOOLEAN NOT NULL DEFAULT FALSE,
    suspended_at TIMESTAMP,
    suspension_reason TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_registration_state (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(singleton),
    claimed_at TIMESTAMP,
    admin_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL
);
INSERT INTO admin_registration_state(singleton) VALUES(TRUE) ON CONFLICT(singleton) DO NOTHING;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_single_admin
    ON users ((1)) WHERE role IN ('admin','hub_admin');
UPDATE admin_registration_state state
SET claimed_at=COALESCE(state.claimed_at,NOW()),
    admin_user_id=COALESCE(state.admin_user_id,existing.id)
FROM (SELECT id FROM users WHERE role IN ('admin','hub_admin')
      ORDER BY CASE WHEN role='hub_admin' THEN 0 ELSE 1 END,id LIMIT 1) existing
WHERE state.singleton=TRUE;
UPDATE users SET role='hub_admin' WHERE role='admin';

-- Farmers table
CREATE TABLE IF NOT EXISTS farmers (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    farm_name VARCHAR(255) NOT NULL,
    location VARCHAR(255),
    district VARCHAR(100),
    address TEXT,
    farm_size DECIMAL(10, 2),
    certification VARCHAR(255),
    products VARCHAR(255),
    experience VARCHAR(50),
    bank_name VARCHAR(255),
    account_number VARCHAR(100),
    account_holder_name VARCHAR(255),
    mobile_banking_provider VARCHAR(50),
    mobile_banking_number VARCHAR(20),
    is_verified BOOLEAN DEFAULT FALSE,
    rating DECIMAL(3, 2) DEFAULT 0,
    total_reviews INTEGER DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Products table
CREATE TABLE IF NOT EXISTS products (
    id SERIAL PRIMARY KEY,
    farmer_id INTEGER NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(100),
    price DECIMAL(10, 2) NOT NULL,
    market_price DECIMAL(10, 2),
    stock_quantity INTEGER DEFAULT 0,
    unit VARCHAR(50),
    image_url VARCHAR(500),
    is_organic BOOLEAN DEFAULT FALSE,
    is_verified BOOLEAN DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    rating DECIMAL(3, 2) DEFAULT 0,
    total_reviews INTEGER DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Orders table
-- Farmer ownership is determined by order_items -> products -> farmers so one
-- buyer order can contain products from multiple sellers.
CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    farmer_id INTEGER REFERENCES farmers(id) ON DELETE CASCADE,
    order_date TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    delivery_date TIMESTAMP,
    total_price DECIMAL(10, 2) NOT NULL,
    delivery_address TEXT NOT NULL,
    status VARCHAR(50) DEFAULT 'pending',
    payment_method VARCHAR(50),
    is_paid BOOLEAN DEFAULT FALSE,
    idempotency_key UUID,
    checkout_group_id UUID,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS checkout_requests (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    idempotency_key UUID NOT NULL,
    checkout_group_id UUID NOT NULL UNIQUE,
    order_ids INTEGER[] NOT NULL DEFAULT '{}',
    response JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id,idempotency_key)
);

-- Order Items table
CREATE TABLE IF NOT EXISTS order_items (
    id SERIAL PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id),
    quantity INTEGER NOT NULL,
    price DECIMAL(10, 2) NOT NULL,
    subtotal DECIMAL(10, 2) NOT NULL,
    item_name VARCHAR(255),
    unit VARCHAR(50)
);

-- Cold Hub accounts and facilities
CREATE TABLE IF NOT EXISTS cold_hubs (
    id SERIAL PRIMARY KEY,
    user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    hub_name VARCHAR(255) NOT NULL,
    owner_name VARCHAR(255) NOT NULL,
    phone VARCHAR(30),
    address TEXT NOT NULL,
    district VARCHAR(100),
    storage_capacity VARCHAR(255),
    temperature_range VARCHAR(100),
    covered_delivery_areas TEXT,
    license_details TEXT,
    certification_details TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    is_verified BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cold_hub_users (
    id SERIAL PRIMARY KEY,
    cold_hub_id INTEGER NOT NULL REFERENCES cold_hubs(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    role VARCHAR(50) NOT NULL DEFAULT 'cold_hub_employee',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cold_hub_shipments (
    id SERIAL PRIMARY KEY,
    shipment_number VARCHAR(50) NOT NULL UNIQUE,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    seller_id INTEGER NOT NULL REFERENCES users(id),
    cold_hub_id INTEGER REFERENCES cold_hubs(id) ON DELETE SET NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'Pending Hub Receipt',
    package_count INTEGER NOT NULL DEFAULT 1,
    shipment_notes TEXT,
    seller_image_url VARCHAR(500),
    estimated_arrival TIMESTAMP,
    received_at TIMESTAMP,
    received_by INTEGER REFERENCES users(id),
    quality_status VARCHAR(50),
    ready_at TIMESTAMP,
    handed_at TIMESTAMP,
    handoff_reference VARCHAR(100),
    courier_provider VARCHAR(50),
    courier_invoice VARCHAR(100),
    courier_consignment_id VARCHAR(100),
    courier_tracking_code VARCHAR(100),
    courier_status VARCHAR(100),
    courier_booking_state VARCHAR(30) NOT NULL DEFAULT 'not_booked',
    courier_booking_error TEXT,
    courier_booked_at TIMESTAMP,
    courier_last_checked_at TIMESTAMP,
    courier_picked_up_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_cold_hub_shipments_order_unique
    ON cold_hub_shipments(order_id);

CREATE TABLE IF NOT EXISTS shipment_items (
    id SERIAL PRIMARY KEY,
    shipment_id INTEGER NOT NULL REFERENCES cold_hub_shipments(id) ON DELETE CASCADE,
    order_item_id INTEGER REFERENCES order_items(id) ON DELETE SET NULL,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    product_name VARCHAR(255) NOT NULL,
    quantity INTEGER NOT NULL,
    unit VARCHAR(50),
    weight DECIMAL(10, 2),
    accepted_quantity INTEGER,
    rejected_quantity INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS quality_assurances (
    id SERIAL PRIMARY KEY,
    shipment_id INTEGER NOT NULL UNIQUE REFERENCES cold_hub_shipments(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES users(id),
    decision VARCHAR(50) NOT NULL,
    temperature VARCHAR(100),
    freshness_rating INTEGER CHECK (freshness_rating BETWEEN 1 AND 5),
    appearance_status VARCHAR(100),
    packaging_status VARCHAR(100),
    moisture_status VARCHAR(100),
    odor_status VARCHAR(100),
    expiry_or_harvest_date DATE,
    defects TEXT,
    rejection_reason TEXT,
    notes TEXT,
    digital_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
    confirmed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS quality_assurance_items (
    id SERIAL PRIMARY KEY,
    quality_assurance_id INTEGER NOT NULL REFERENCES quality_assurances(id) ON DELETE CASCADE,
    shipment_item_id INTEGER NOT NULL REFERENCES shipment_items(id) ON DELETE CASCADE,
    quantity_received INTEGER NOT NULL,
    quantity_accepted INTEGER NOT NULL,
    quantity_rejected INTEGER NOT NULL,
    findings TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS quality_assurance_images (
    id SERIAL PRIMARY KEY,
    quality_assurance_id INTEGER NOT NULL REFERENCES quality_assurances(id) ON DELETE CASCADE,
    uploaded_by INTEGER NOT NULL REFERENCES users(id),
    stage VARCHAR(100) NOT NULL,
    image_url VARCHAR(500) NOT NULL,
    description TEXT,
    mime_type VARCHAR(100),
    file_size INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS order_fulfillment_adjustments (
    id SERIAL PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    shipment_id INTEGER NOT NULL REFERENCES cold_hub_shipments(id) ON DELETE CASCADE,
    shipment_item_id INTEGER NOT NULL REFERENCES shipment_items(id) ON DELETE CASCADE,
    quality_assurance_id INTEGER NOT NULL REFERENCES quality_assurances(id) ON DELETE CASCADE,
    remedy VARCHAR(20) NOT NULL CHECK (remedy IN ('replacement','refund')),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    refund_amount DECIMAL(10,2) NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
    status VARCHAR(40) NOT NULL DEFAULT 'pending',
    details TEXT,
    resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    resolved_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (quality_assurance_id,shipment_item_id)
);

CREATE INDEX IF NOT EXISTS idx_fulfillment_adjustments_order ON order_fulfillment_adjustments(order_id,status);

CREATE TABLE IF NOT EXISTS order_status_events (
    id SERIAL PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    old_status VARCHAR(50),
    new_status VARCHAR(50) NOT NULL,
    actor_role VARCHAR(50) NOT NULL,
    actor_id INTEGER REFERENCES users(id),
    location VARCHAR(255),
    note TEXT,
    image_url VARCHAR(500),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cold_hub_handoffs (
    id SERIAL PRIMARY KEY,
    shipment_id INTEGER NOT NULL REFERENCES cold_hub_shipments(id) ON DELETE CASCADE,
    employee_id INTEGER NOT NULL REFERENCES users(id),
    handoff_method VARCHAR(100) NOT NULL,
    delivery_provider VARCHAR(255),
    shipment_or_parcel_reference VARCHAR(100),
    receipt_image_url VARCHAR(500),
    handoff_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cold_hub_notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    shipment_id INTEGER REFERENCES cold_hub_shipments(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS cold_hub_disputes (
    id SERIAL PRIMARY KEY,
    shipment_id INTEGER NOT NULL REFERENCES cold_hub_shipments(id) ON DELETE CASCADE,
    raised_by INTEGER NOT NULL REFERENCES users(id),
    reason TEXT NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'pending',
    resolution TEXT,
    resolved_by INTEGER REFERENCES users(id),
    resolved_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Cart table
CREATE TABLE IF NOT EXISTS cart (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    quantity INTEGER DEFAULT 1,
    added_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, product_id)
);

-- Reviews table
CREATE TABLE IF NOT EXISTS reviews (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
    farmer_id INTEGER REFERENCES farmers(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    comment TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Create indexes for better query performance
CREATE INDEX IF NOT EXISTS idx_products_farmer_id ON products(farmer_id);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_cart_user_id ON cart(user_id);

-- Auction lifecycle
CREATE TABLE IF NOT EXISTS auctions (
    id SERIAL PRIMARY KEY,
    farmer_id INTEGER NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(100),
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK (reserved_quantity >= 0),
    unit VARCHAR(50) NOT NULL,
    image_url VARCHAR(500),
    starting_price DECIMAL(10, 2) NOT NULL CHECK (starting_price > 0),
    reserve_price DECIMAL(10, 2),
    minimum_increment DECIMAL(10, 2) NOT NULL DEFAULT 1 CHECK (minimum_increment > 0),
    delivery_location VARCHAR(255),
    registration_starts_at TIMESTAMP NOT NULL,
    starts_at TIMESTAMP NOT NULL,
    ends_at TIMESTAMP NOT NULL,
    original_ends_at TIMESTAMP NOT NULL,
    status VARCHAR(50) NOT NULL DEFAULT 'draft',
    approval_status VARCHAR(50) NOT NULL DEFAULT 'approved',
    is_featured BOOLEAN NOT NULL DEFAULT FALSE,
    suspended_from_status VARCHAR(50),
    suspended_at TIMESTAMP,
    suspended_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    suspension_reason TEXT,
    current_bid DECIMAL(10, 2) NOT NULL DEFAULT 0,
    highest_bidder_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    total_bids INTEGER NOT NULL DEFAULT 0,
    winner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    winner_price DECIMAL(10, 2),
    winner_order_id INTEGER,
    anti_sniping_minutes INTEGER NOT NULL DEFAULT 2,
    anti_sniping_max_extension_minutes INTEGER NOT NULL DEFAULT 30,
    winner_paid_at TIMESTAMP,
    cancelled_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CHECK (starts_at < ends_at),
    CHECK (registration_starts_at <= starts_at),
    CHECK (anti_sniping_minutes >= 0),
    CHECK (anti_sniping_max_extension_minutes >= 0),
    CHECK (ends_at <= original_ends_at + anti_sniping_max_extension_minutes * INTERVAL '1 minute'),
    CHECK (status IN ('draft','scheduled','live','ended','cancelled','suspended')),
    CHECK (approval_status IN ('pending','approved','rejected'))
);

CREATE TABLE IF NOT EXISTS auction_images (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    image_url VARCHAR(500) NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS bids (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bid_amount DECIMAL(10, 2) NOT NULL CHECK (bid_amount > 0),
    bid_time TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    idempotency_key UUID,
    UNIQUE (auction_id, id)
);

CREATE TABLE IF NOT EXISTS auction_messages (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
    deleted_at TIMESTAMP,
    deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auction_message_reports (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES auction_messages(id) ON DELETE CASCADE,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason VARCHAR(500) NOT NULL DEFAULT '',
    status VARCHAR(30) NOT NULL DEFAULT 'pending',
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (message_id, reporter_id)
);

CREATE TABLE IF NOT EXISTS auction_chat_moderation_logs (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER REFERENCES auctions(id) ON DELETE SET NULL,
    message_id INTEGER REFERENCES auction_messages(id) ON DELETE SET NULL,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(50) NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auction_participants (
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (auction_id, user_id)
);

CREATE TABLE IF NOT EXISTS auction_winners (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL UNIQUE REFERENCES auctions(id) ON DELETE CASCADE,
    winner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    winning_bid DECIMAL(10, 2) NOT NULL,
    payment_status VARCHAR(50) NOT NULL DEFAULT 'pending',
    payment_deadline TIMESTAMP,
    order_id INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auction_winner_attempts (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    winner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    winning_bid DECIMAL(10, 2) NOT NULL,
    payment_status VARCHAR(50) NOT NULL,
    payment_deadline TIMESTAMP,
    order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
    failure_reason VARCHAR(100) NOT NULL,
    attempted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auction_winner_payment_attempts (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    winner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
    payment_method VARCHAR(50) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'pending',
    details VARCHAR(500) NOT NULL DEFAULT '',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (auction_id,winner_id,attempt_number)
);

CREATE TABLE IF NOT EXISTS auction_events (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    event_type VARCHAR(100) NOT NULL,
    event_data JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auction_worker_runs (
        id BIGSERIAL PRIMARY KEY,
        started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        finished_at TIMESTAMP,
        status VARCHAR(20) NOT NULL DEFAULT 'running'
            CHECK (status IN ('running','succeeded','skipped','failed')),
        processed_count INTEGER NOT NULL DEFAULT 0,
        error_message TEXT
);

CREATE TABLE IF NOT EXISTS auction_bid_flags (
    id SERIAL PRIMARY KEY,
    auction_id INTEGER NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
    bid_id INTEGER NOT NULL UNIQUE REFERENCES bids(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason VARCHAR(255) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'pending',
    reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
    id SERIAL PRIMARY KEY,
    admin_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    entity_type VARCHAR(50) NOT NULL,
    entity_id INTEGER,
    action VARCHAR(50) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS auction_notifications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    auction_id INTEGER REFERENCES auctions(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL,
    message TEXT NOT NULL,
    is_read BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_auctions_status ON auctions(status);
CREATE INDEX IF NOT EXISTS idx_auctions_starts_at ON auctions(starts_at);
CREATE INDEX IF NOT EXISTS idx_auctions_ends_at ON auctions(ends_at);
CREATE INDEX IF NOT EXISTS idx_bids_auction_id ON bids(auction_id, bid_time DESC);
CREATE INDEX IF NOT EXISTS idx_auction_bid_flags_status ON auction_bid_flags(status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_entity ON admin_audit_logs(entity_type,entity_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_auction_winner_attempts_auction ON auction_winner_attempts(auction_id,attempted_at DESC);
CREATE INDEX IF NOT EXISTS idx_auction_payment_attempts_order ON auction_winner_payment_attempts(order_id,attempt_number DESC);
CREATE INDEX IF NOT EXISTS idx_auction_messages_auction ON auction_messages(auction_id, created_at);
CREATE INDEX IF NOT EXISTS idx_auction_message_reports_status ON auction_message_reports(status,created_at);
CREATE INDEX IF NOT EXISTS idx_auction_chat_moderation_logs_created ON auction_chat_moderation_logs(created_at DESC);

ALTER TABLE auction_messages ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE auction_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
ALTER TABLE auction_messages ADD COLUMN IF NOT EXISTS deleted_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE auctions DROP CONSTRAINT IF EXISTS auctions_ends_at_check;
ALTER TABLE auctions ADD CONSTRAINT auctions_ends_at_check CHECK (ends_at > starts_at);

ALTER TABLE auctions ADD COLUMN IF NOT EXISTS reserved_quantity INTEGER NOT NULL DEFAULT 0;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS approval_status VARCHAR(50) NOT NULL DEFAULT 'approved';
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS is_featured BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS suspended_from_status VARCHAR(50);
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMP;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS suspended_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS suspension_reason TEXT;
ALTER TABLE auctions DROP CONSTRAINT IF EXISTS auctions_status_check;
ALTER TABLE auctions ADD CONSTRAINT auctions_status_check
    CHECK (status IN ('draft','scheduled','live','ended','cancelled','suspended'));
ALTER TABLE auctions DROP CONSTRAINT IF EXISTS auctions_approval_status_check;
ALTER TABLE auctions ADD CONSTRAINT auctions_approval_status_check
    CHECK (approval_status IN ('pending','approved','rejected'));
ALTER TABLE auctions ALTER COLUMN approval_status SET DEFAULT 'approved';
WITH pending_drafts AS MATERIALIZED (
    SELECT id,product_id,reserved_quantity,starts_at,ends_at
    FROM auctions
    WHERE approval_status='pending' AND status='draft'
    FOR UPDATE
), released_stock AS (
    UPDATE products p SET stock_quantity=p.stock_quantity+pending.reserved_quantity,
           updated_at=NOW()
    FROM pending_drafts pending
    WHERE pending.ends_at<=NOW() AND pending.product_id=p.id
      AND pending.reserved_quantity>0
    RETURNING pending.id
)
UPDATE auctions a SET approval_status='approved',
    status=CASE WHEN pending.ends_at<=NOW() THEN 'ended'
                WHEN pending.starts_at<=NOW() THEN 'live'
                ELSE 'scheduled' END,
    reserved_quantity=CASE WHEN pending.ends_at<=NOW() THEN 0
                           ELSE pending.reserved_quantity END,
    updated_at=NOW()
FROM pending_drafts pending WHERE a.id=pending.id;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_suspended BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMP;
ALTER TABLE users ADD COLUMN IF NOT EXISTS suspension_reason TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS idempotency_key UUID;
ALTER TABLE bids ADD COLUMN IF NOT EXISTS idempotency_key UUID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency
    ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bids_idempotency
    ON bids(auction_id,user_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS original_ends_at TIMESTAMP;
ALTER TABLE auctions ADD COLUMN IF NOT EXISTS anti_sniping_max_extension_minutes INTEGER NOT NULL DEFAULT 30;
UPDATE auctions SET original_ends_at=ends_at WHERE original_ends_at IS NULL;
ALTER TABLE auctions ALTER COLUMN original_ends_at SET NOT NULL;
ALTER TABLE auctions DROP CONSTRAINT IF EXISTS auctions_reserved_quantity_check;
ALTER TABLE auctions ADD CONSTRAINT auctions_reserved_quantity_check CHECK (reserved_quantity >= 0);
ALTER TABLE auctions DROP CONSTRAINT IF EXISTS auctions_anti_sniping_extension_check;
ALTER TABLE auctions ADD CONSTRAINT auctions_anti_sniping_extension_check
    CHECK (anti_sniping_minutes >= 0 AND anti_sniping_max_extension_minutes >= 0
                 AND ends_at <= original_ends_at + anti_sniping_max_extension_minutes * INTERVAL '1 minute');
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_auction_id_fkey;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS auction_id INTEGER REFERENCES auctions(id) ON DELETE SET NULL;

-- Existing installations: orders can contain products from multiple sellers.
ALTER TABLE orders ALTER COLUMN farmer_id DROP NOT NULL;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_method VARCHAR(50);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS is_paid BOOLEAN DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS cold_hub_id INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipment_id INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status VARCHAR(50) DEFAULT 'Pending';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_number VARCHAR(100);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS quality_status VARCHAR(50);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS current_location VARCHAR(255);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS estimated_delivery_at TIMESTAMP;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS checkout_group_id UUID;
ALTER TABLE products ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE order_items ALTER COLUMN product_id DROP NOT NULL;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS item_name VARCHAR(255);
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS unit VARCHAR(50);
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_provider VARCHAR(50);
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_invoice VARCHAR(100);
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_consignment_id VARCHAR(100);
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_tracking_code VARCHAR(100);
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_status VARCHAR(100);
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_booking_state VARCHAR(30) NOT NULL DEFAULT 'not_booked';
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_booking_error TEXT;
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_booked_at TIMESTAMP;
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_last_checked_at TIMESTAMP;
ALTER TABLE cold_hub_shipments ADD COLUMN IF NOT EXISTS courier_picked_up_at TIMESTAMP;
CREATE UNIQUE INDEX IF NOT EXISTS idx_cold_hub_shipments_courier_invoice
    ON cold_hub_shipments(courier_invoice) WHERE courier_invoice IS NOT NULL;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_hub_id INTEGER REFERENCES cold_hubs(id) ON DELETE SET NULL;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_was_assigned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_status VARCHAR(20);
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_reason TEXT;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_application_note TEXT;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_submitted_at TIMESTAMP;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_reviewed_at TIMESTAMP;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE farmers ADD COLUMN IF NOT EXISTS verification_revision INTEGER NOT NULL DEFAULT 0;
UPDATE farmers SET verification_status=CASE WHEN is_verified THEN 'approved' ELSE 'pending' END WHERE verification_status IS NULL;
UPDATE farmers SET verification_was_assigned=TRUE WHERE verification_hub_id IS NOT NULL AND verification_was_assigned=FALSE;
ALTER TABLE farmers ALTER COLUMN verification_status SET DEFAULT 'pending';
ALTER TABLE farmers ALTER COLUMN verification_status SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_farmers_verification_hub_status ON farmers(verification_hub_id,verification_status);

CREATE INDEX IF NOT EXISTS idx_cold_hub_shipments_order ON cold_hub_shipments(order_id);
CREATE INDEX IF NOT EXISTS idx_cold_hub_shipments_hub ON cold_hub_shipments(cold_hub_id,status);
CREATE INDEX IF NOT EXISTS idx_shipment_items_shipment ON shipment_items(shipment_id);
CREATE INDEX IF NOT EXISTS idx_quality_assurance_shipment ON quality_assurances(shipment_id);
CREATE INDEX IF NOT EXISTS idx_order_status_events_order ON order_status_events(order_id,created_at);
CREATE INDEX IF NOT EXISTS idx_cold_hub_notifications_user ON cold_hub_notifications(user_id,is_read);
`;

// Function to initialize database
async function initializeDatabase() {
  const client = await pool.connect();
  try {
    console.log("Initializing FarmFresh database schema...");

    // Split the schema into individual statements
    const statements = schema
      .split(";")
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);

    for (const statement of statements) {
      await client.query(statement);
    }

    await client.query(`
            CREATE OR REPLACE FUNCTION reject_bid_history_update()
            RETURNS trigger AS $$
            BEGIN
                RAISE EXCEPTION 'Bid history rows are immutable';
            END;
            $$ LANGUAGE plpgsql
        `);
    await client.query("DROP TRIGGER IF EXISTS bids_immutable_update ON bids");
    await client.query(`
            CREATE TRIGGER bids_immutable_update
            BEFORE UPDATE OR DELETE ON bids
            FOR EACH ROW EXECUTE FUNCTION reject_bid_history_update()
        `);
    await client.query(`
            CREATE OR REPLACE FUNCTION set_auction_original_end_time()
            RETURNS trigger AS $$
            BEGIN
                IF NEW.original_ends_at IS NULL THEN
                    NEW.original_ends_at := NEW.ends_at;
                END IF;
                RETURN NEW;
            END;
            $$ LANGUAGE plpgsql
        `);
    await client.query(
      "DROP TRIGGER IF EXISTS auctions_original_end_time ON auctions",
    );
    await client.query(`
            CREATE TRIGGER auctions_original_end_time
            BEFORE INSERT ON auctions
            FOR EACH ROW EXECUTE FUNCTION set_auction_original_end_time()
        `);

    console.log("✓ Database schema initialized successfully!");
  } catch (error) {
    console.error("Error initializing database:", error);
    throw error;
  } finally {
    client.release();
  }
}

export { initializeDatabase, pool };
