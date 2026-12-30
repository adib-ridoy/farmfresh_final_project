import pool from "../config/database.js";

export async function findLatestProducts(limit) {
  return pool.query(
    `SELECT p.id, p.name, p.price, p.market_price, p.unit, p.image_url, p.is_verified,
            p.total_reviews, p.rating, p.category, p.stock_quantity,
            f.farm_name, f.id AS farmer_id
     FROM products p
     LEFT JOIN farmers f ON p.farmer_id = f.id
    WHERE p.is_verified=TRUE AND p.is_active=TRUE AND p.stock_quantity>0
     ORDER BY p.created_at DESC
     LIMIT $1`,
    [limit],
  );
}

export function countFarmers() {
  return pool.query("SELECT COUNT(*) FROM farmers");
}

export function findFarmers(pageSize, offset) {
  return pool.query(
    `SELECT f.id, f.farm_name, f.location, f.district, f.address,
            f.rating, f.total_reviews, f.is_verified, f.created_at,
            COUNT(p.id) AS product_count,
            COALESCE((
              SELECT json_agg(recent_product)
              FROM (
                SELECT id, name, category, price, market_price, stock_quantity,
                       unit, image_url, is_verified
                FROM products
                  WHERE farmer_id = f.id AND is_verified=TRUE AND is_active=TRUE AND stock_quantity>0
                ORDER BY created_at DESC
                LIMIT 6
              ) AS recent_product
            ), '[]'::json) AS products
     FROM farmers f
     LEFT JOIN products p ON f.id = p.farmer_id
       AND p.is_verified=TRUE AND p.is_active=TRUE AND p.stock_quantity>0
     GROUP BY f.id
     ORDER BY f.is_verified DESC, f.rating DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset],
  );
}

export function findFarmerById(id) {
  return pool.query(
    `SELECT id, farm_name, location, district, address, rating, total_reviews,
            is_verified, created_at, products
     FROM farmers
     WHERE id = $1`,
    [id],
  );
}

export function findFarmerContact(id) {
  return pool.query(
    `SELECT f.id, f.farm_name, f.location, f.district, f.address, f.farm_size,
            f.products, f.experience, f.rating, f.total_reviews, f.is_verified,
            f.created_at, f.mobile_banking_provider, f.mobile_banking_number,
            u.name as owner_name, u.email, u.phone
     FROM farmers f
     JOIN users u ON f.user_id = u.id
     WHERE f.id = $1`,
    [id],
  );
}

export function findFarmerProducts(id) {
  return pool.query(
    `SELECT id, name, description, category, price, market_price, stock_quantity,
            unit, image_url, is_verified, created_at
     FROM products
    WHERE farmer_id = $1 AND is_verified=TRUE AND is_active=TRUE AND stock_quantity>0
     ORDER BY created_at DESC`,
    [id],
  );
}

export function countSearchResults(searchTerm) {
  return pool.query(
    `SELECT
       (SELECT COUNT(*) FROM products p
        LEFT JOIN farmers f ON p.farmer_id = f.id
          WHERE p.is_verified=TRUE AND p.is_active=TRUE AND p.stock_quantity>0
           AND (LOWER(p.name) LIKE LOWER($1)
           OR LOWER(p.category) LIKE LOWER($1)
           OR LOWER(f.farm_name) LIKE LOWER($1)
            OR LOWER(p.description) LIKE LOWER($1)))
     +
       (SELECT COUNT(*) FROM farmers f
        WHERE LOWER(f.farm_name) LIKE LOWER($1)
           OR LOWER(f.district) LIKE LOWER($1)
           OR LOWER(f.address) LIKE LOWER($1)) AS count`,
    [searchTerm],
  );
}

export function searchProducts(searchTerm, pageSize, offset) {
  return pool.query(
    `SELECT p.id, p.name, p.description, p.category, p.price, p.market_price,
            p.stock_quantity, p.unit, p.image_url, p.is_verified, p.created_at,
            p.rating, p.total_reviews,
            f.farm_name, f.district, f.id AS farmer_id
     FROM products p
     LEFT JOIN farmers f ON p.farmer_id = f.id
      WHERE p.is_verified=TRUE AND p.is_active=TRUE AND p.stock_quantity>0
       AND (LOWER(p.name) LIKE LOWER($1)
        OR LOWER(p.category) LIKE LOWER($1)
        OR LOWER(f.farm_name) LIKE LOWER($1)
        OR LOWER(p.description) LIKE LOWER($1))
     ORDER BY p.created_at DESC
     LIMIT $2 OFFSET $3`,
    [searchTerm, pageSize, offset],
  );
}

export function searchFarmers(searchTerm, pageSize, offset) {
  return pool.query(
    `SELECT f.id, f.farm_name, f.location, f.district, f.address,
            f.rating, f.total_reviews, f.is_verified, f.created_at, f.products,
            COUNT(p.id) AS product_count
     FROM farmers f
     LEFT JOIN products p ON f.id = p.farmer_id
     WHERE LOWER(f.farm_name) LIKE LOWER($1)
        OR LOWER(f.district) LIKE LOWER($1)
        OR LOWER(f.address) LIKE LOWER($1)
     GROUP BY f.id
     ORDER BY f.is_verified DESC, f.rating DESC
     LIMIT $2 OFFSET $3`,
    [searchTerm, pageSize, offset],
  );
}

export function countProducts() {
  return pool.query(
    "SELECT COUNT(*) FROM products WHERE is_verified=TRUE AND is_active=TRUE AND stock_quantity>0",
  );
}

export function findProducts(pageSize, offset) {
  return pool.query(
    `SELECT p.id, p.name, p.description, p.category, p.price, p.market_price,
            p.stock_quantity, p.unit, p.image_url, p.is_verified, p.created_at,
            p.rating, p.total_reviews,
            f.farm_name, f.district, f.id AS farmer_id
     FROM products p
     LEFT JOIN farmers f ON p.farmer_id = f.id
    WHERE p.is_verified=TRUE AND p.is_active=TRUE AND p.stock_quantity>0
     ORDER BY p.created_at DESC
     LIMIT $1 OFFSET $2`,
    [pageSize, offset],
  );
}

export function findProductById(id) {
  return pool.query(
    `SELECT p.id, p.name, p.description, p.category, p.price, p.market_price,
            p.stock_quantity, p.unit, p.image_url, p.is_verified, p.created_at,
            p.rating, p.total_reviews,
            f.id as farmer_id, f.farm_name, f.district,
            f.rating as farmer_rating, f.total_reviews as farmer_total_reviews
     FROM products p
     LEFT JOIN farmers f ON p.farmer_id = f.id
    WHERE p.id = $1 AND p.is_verified=TRUE AND p.is_active=TRUE AND p.stock_quantity>0`,
    [id],
  );
}

export function findUserReview(userId, productId) {
  return pool.query(
    "SELECT id, rating, comment FROM reviews WHERE user_id = $1 AND product_id = $2",
    [userId, productId],
  );
}

export function findProductReviews(productId) {
  return pool.query(
    `SELECT r.id, r.rating, r.comment, r.created_at, r.updated_at,
            u.name as user_name, u.email as user_email
     FROM reviews r
     JOIN users u ON r.user_id = u.id
     WHERE r.product_id = $1
     ORDER BY r.created_at DESC`,
    [productId],
  );
}

export function findProductForRating(productId) {
  return pool.query("SELECT id, farmer_id FROM products WHERE id = $1", [
    productId,
  ]);
}

export function findReviewByUserAndProduct(userId, productId) {
  return pool.query(
    "SELECT id FROM reviews WHERE user_id = $1 AND product_id = $2",
    [userId, productId],
  );
}

export function updateReview(reviewId, rating) {
  return pool.query(
    "UPDATE reviews SET rating = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
    [rating, reviewId],
  );
}

export function insertReview(userId, productId, farmerId, rating) {
  return pool.query(
    "INSERT INTO reviews (user_id, product_id, farmer_id, rating, comment) VALUES ($1, $2, $3, $4, NULL)",
    [userId, productId, farmerId, rating],
  );
}

export function getProductRatingAggregate(productId) {
  return pool.query(
    "SELECT AVG(rating)::numeric(3,2) AS avg_rating, COUNT(*) AS total_reviews FROM reviews WHERE product_id = $1",
    [productId],
  );
}

export function updateProductRating(productId, average, total) {
  return pool.query(
    "UPDATE products SET rating = $1, total_reviews = $2 WHERE id = $3",
    [average, total, productId],
  );
}

export function getFarmerRatingAggregate(farmerId) {
  return pool.query(
    "SELECT AVG(rating)::numeric(3,2) AS avg_rating, COUNT(*) AS total_reviews FROM reviews WHERE farmer_id = $1",
    [farmerId],
  );
}

export function updateFarmerRating(farmerId, average, total) {
  return pool.query(
    "UPDATE farmers SET rating = $1, total_reviews = $2 WHERE id = $3",
    [average, total, farmerId],
  );
}

export function updateReviewComment(reviewId, comment) {
  return pool.query(
    "UPDATE reviews SET comment = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2",
    [comment, reviewId],
  );
}

export function deleteReviewComment(reviewId) {
  return pool.query(
    "UPDATE reviews SET comment = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1",
    [reviewId],
  );
}
