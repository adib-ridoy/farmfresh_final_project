import { appConfig } from "../config/app.js";
import * as catalog from "../models/catalog.repository.js";
import * as auctions from "../models/auction.repository.js";
import * as sellerProducts from "../models/seller.repository.js";
import { prepareAuctionForDisplay } from "../utils/auction-display.js";

export async function home(req, res) {
  try {
    const [result, auctionSections] = await Promise.all([
      catalog.findLatestProducts(8),
      auctions.findHomeAuctionSections(),
    ]);
    res.render("index.ejs", {
      products: result.rows,
      featuredAuctions: auctionSections.featuredAuctions.map((auction) =>
        prepareAuctionForDisplay(auction),
      ),
      liveAuctions: auctionSections.liveAuctions.map((auction) =>
        prepareAuctionForDisplay(auction),
      ),
      upcomingAuctions: auctionSections.upcomingAuctions.map((auction) =>
        prepareAuctionForDisplay(auction),
      ),
      endedAuctions: auctionSections.endedAuctions.map((auction) =>
        prepareAuctionForDisplay(auction),
      ),
    });
  } catch (err) {
    console.error("Home products fetch error", err);
    res.render("index.ejs", {
      products: [],
      featuredAuctions: [],
      liveAuctions: [],
      upcomingAuctions: [],
      endedAuctions: [],
    });
  }
}

export function registerPage(req, res) {
  res.render("register.ejs");
}

export function loginPage(req, res) {
  res.render("login.ejs");
}

export async function listFarmers(req, res) {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const offset = (page - 1) * appConfig.pageSize;
    const countRes = await catalog.countFarmers();
    const total = parseInt(countRes.rows[0].count, 10);
    const totalPages = Math.max(Math.ceil(total / appConfig.pageSize), 1);
    const result = await catalog.findFarmers(appConfig.pageSize, offset);
    res.render("farmers.ejs", { farmers: result.rows, page, totalPages });
  } catch (err) {
    console.error("Farmers fetch error:", err);
    res.status(500).send("Failed to load farmers");
  }
}

export async function farmerProducts(req, res) {
  try {
    const farmerRes = await catalog.findFarmerById(req.params.id);
    if (!farmerRes.rows.length) return res.status(404).send("Farmer not found");
    const productsRes = await catalog.findFarmerProducts(req.params.id);
    res.render("farmer-products.ejs", {
      farmer: farmerRes.rows[0],
      products: productsRes.rows,
    });
  } catch (err) {
    console.error("Farmer products fetch error:", err);
    res.status(500).send("Failed to load farmer products");
  }
}

export async function farmerContact(req, res) {
  try {
    const farmerRes = await catalog.findFarmerContact(req.params.id);
    if (!farmerRes.rows.length) return res.status(404).send("Farmer not found");
    res.render("farmer-contact.ejs", { farmer: farmerRes.rows[0] });
  } catch (err) {
    console.error("Farmer contact fetch error:", err);
    res.status(500).send("Failed to load contact details");
  }
}

export async function search(req, res) {
  try {
    const query = (req.query.q || "").trim();
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    if (!query) {
      return res.render("search-results.ejs", {
        query: "",
        products: [],
        farmers: [],
        totalResults: 0,
        page,
        totalPages: 1,
      });
    }

    const searchTerm = `%${query}%`;
    const offset = (page - 1) * appConfig.pageSize;
    const countRes = await catalog.countSearchResults(searchTerm);
    const productsRes = await catalog.searchProducts(
      searchTerm,
      appConfig.pageSize,
      offset,
    );
    const farmersRes = await catalog.searchFarmers(
      searchTerm,
      appConfig.pageSize,
      offset,
    );
    const totalResults = parseInt(countRes.rows[0].count, 10);
    const totalPages = Math.max(
      Math.ceil(totalResults / appConfig.pageSize),
      1,
    );

    res.render("search-results.ejs", {
      query,
      products: productsRes.rows,
      farmers: farmersRes.rows,
      totalResults,
      page,
      totalPages,
    });
  } catch (err) {
    console.error("Search error:", err);
    res.status(500).send("Failed to perform search");
  }
}

export async function listProducts(req, res) {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const offset = (page - 1) * appConfig.pageSize;
    const countRes = await catalog.countProducts();
    const total = parseInt(countRes.rows[0].count, 10);
    const totalPages = Math.max(Math.ceil(total / appConfig.pageSize), 1);
    const result = await catalog.findProducts(appConfig.pageSize, offset);
    res.render("products.ejs", { products: result.rows, page, totalPages });
  } catch (err) {
    console.error("Products fetch error:", err);
    res.status(500).send("Failed to load products");
  }
}

export async function productDetail(req, res) {
  try {
    const result = await catalog.findProductById(req.params.id);
    if (!result.rows.length) return res.status(404).send("Product not found");

    const product = result.rows[0];
    let userRating = null;
    if (req.session.user) {
      const ratingRes = await catalog.findUserReview(
        req.session.user.id,
        req.params.id,
      );
      if (ratingRes.rowCount > 0) userRating = ratingRes.rows[0];
    }
    const allReviewsRes = await catalog.findProductReviews(req.params.id);
    res.render("product-detail.ejs", {
      product,
      userRating,
      allReviews: allReviewsRes.rows,
    });
  } catch (err) {
    console.error("Product detail fetch error:", err);
    res.status(500).send("Failed to load product details");
  }
}

export async function adminPendingProducts(req, res) {
  try {
    const result = await sellerProducts.findPendingProducts();
    res.render("admin-products.ejs", { products: result.rows });
  } catch (error) {
    console.error("Admin product review load error:", error);
    res.status(500).send("Failed to load products for review");
  }
}

export async function adminReviewProduct(req, res) {
  try {
    const result = await sellerProducts.reviewProduct(
      parseInt(req.params.id, 10),
      req.session.user.id,
      req.body.decision,
      (req.body.reason || "").trim(),
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Admin product review error:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to review product" });
  }
}

export async function rateProduct(req, res) {
  try {
    const userId = req.session.user.id;
    const productId = parseInt(req.params.id, 10);
    const rating = Number(req.body.rating);
    if (!productId || isNaN(productId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid product" });
    }

    const prodRes = await catalog.findProductForRating(productId);
    if (prodRes.rowCount === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    }
    const farmerId = prodRes.rows[0].farmer_id;
    const existingRes = await catalog.findReviewByUserAndProduct(
      userId,
      productId,
    );

    if (existingRes.rowCount > 0) {
      await catalog.updateReview(existingRes.rows[0].id, rating);
    } else {
      await catalog.insertReview(userId, productId, farmerId, rating);
    }

    const aggProd = await catalog.getProductRatingAggregate(productId);
    const prodAvg = parseFloat(aggProd.rows[0].avg_rating) || 0;
    const prodCount = parseInt(aggProd.rows[0].total_reviews, 10) || 0;
    await catalog.updateProductRating(productId, prodAvg, prodCount);

    const aggFarmer = await catalog.getFarmerRatingAggregate(farmerId);
    const farmerAvg = parseFloat(aggFarmer.rows[0].avg_rating) || 0;
    const farmerCount = parseInt(aggFarmer.rows[0].total_reviews, 10) || 0;
    await catalog.updateFarmerRating(farmerId, farmerAvg, farmerCount);

    return res.json({
      success: true,
      rating: prodAvg,
      totalReviews: prodCount,
    });
  } catch (err) {
    console.error("Rate product error", err);
    return res
      .status(500)
      .json({ success: false, message: "Failed to save rating" });
  }
}

export async function commentProduct(req, res) {
  try {
    const userId = req.session.user.id;
    const productId = parseInt(req.params.id, 10);
    const comment = (req.body.comment || "").trim();
    if (!productId || isNaN(productId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid product" });
    }
    const prodRes = await catalog.findProductForRating(productId);
    if (prodRes.rowCount === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    }
    const existingRes = await catalog.findReviewByUserAndProduct(
      userId,
      productId,
    );
    if (existingRes.rowCount === 0) {
      return res.status(400).json({
        success: false,
        message: "Please rate this product before commenting",
      });
    }
    await catalog.updateReviewComment(existingRes.rows[0].id, comment);
    return res.json({ success: true });
  } catch (err) {
    console.error("Comment product error", err);
    return res
      .status(500)
      .json({ success: false, message: "Failed to save comment" });
  }
}

export async function deleteComment(req, res) {
  try {
    const productId = parseInt(req.params.id, 10);
    if (!productId || isNaN(productId)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid product" });
    }
    const existingRes = await catalog.findReviewByUserAndProduct(
      req.session.user.id,
      productId,
    );
    if (existingRes.rowCount === 0) {
      return res
        .status(404)
        .json({ success: false, message: "No review found" });
    }
    await catalog.deleteReviewComment(existingRes.rows[0].id);
    return res.json({ success: true });
  } catch (err) {
    console.error("Delete comment error", err);
    return res
      .status(500)
      .json({ success: false, message: "Failed to delete comment" });
  }
}
