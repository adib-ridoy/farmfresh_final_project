import * as seller from "../models/seller.repository.js";
import pool from "../config/database.js";
import * as verification from "../models/seller-verification.repository.js";

export function createShopPage(req, res) {
  if (!req.session.user || req.session.user.role !== "seller") {
    return res.redirect("/register?userType=seller");
  }
  res.render("create-shop.ejs");
}

export async function createShop(req, res) {
  const body = req.body;
  const productValues = body.products ?? body["products[]"];
  const products = Array.isArray(productValues)
    ? productValues.join(", ")
    : productValues || null;
  try {
    const created = await seller.createShop(req.session.user.id, {
      farmName: body.farmName,
      address: body.address,
      district: body.district,
      farmSize: body.farmSize,
      products,
      experience: body.experience,
      bankName: body.bankName,
      accountNumber: body.accountNumber,
      accountName: body.accountName,
      mobileBanking: body.mobileBanking,
      mobileNumber: body.mobileNumber,
    });
    if (!created) return res.redirect("/");
    res.redirect("/my-farm");
  } catch (err) {
    console.error("Create shop error", err);
    res.status(500).send("Create shop failed");
  }
}

export async function profile(req, res) {
  if (!req.session.user) return res.redirect("/login");
  try {
    const userRes = await seller.findUserForProfile(req.session.user.id);
    const fullUser = userRes.rows[0];
    let farmer = null;
    if (fullUser && fullUser.role === "seller") {
      const farmerRes = await seller.findFarmerForProfile(fullUser.id);
      farmer = farmerRes.rowCount ? farmerRes.rows[0] : null;
    }
    res.render("profile.ejs", { user: req.session.user, fullUser, farmer });
  } catch (err) {
    console.error("Profile fetch error", err);
    res.status(500).send("Failed to load profile");
  }
}

export async function editProfilePage(req, res) {
  try {
    const userRes = await seller.findUserForEdit(req.session.user.id);
    const userData = userRes.rows[0];
    let farmer = null;
    if (userData.role === "seller") {
      const farmerRes = await seller.findFarmerForEdit(userData.id);
      farmer = farmerRes.rowCount ? farmerRes.rows[0] : null;
    }
    res.render("edit-profile.ejs", {
      user: req.session.user,
      userData,
      farmer,
    });
  } catch (err) {
    console.error("Edit profile load error", err);
    res.status(500).send("Failed to load edit profile");
  }
}

export async function updateProfile(req, res) {
  const body = req.body;
  try {
    await seller.updateProfile(
      req.session.user.id,
      req.session.user.role,
      body.name,
      body.phone,
      {
        farmName: body.farm_name,
        district: body.district,
        address: body.address,
        farmSize: body.farm_size,
      },
    );
    req.session.user.name = body.name;
    res.redirect("/profile");
  } catch (err) {
    console.error("Edit profile save error", err);
    res.status(500).send("Failed to save profile");
  }
}

export function addProductPage(req, res) {
  res.render("add-product.ejs");
}

export async function myFarm(req, res) {
  try {
    const [farmerRes, hubsRes, verificationRes] = await Promise.all([
      seller.findFarm(req.session.user.id),
      verification.findAvailableHubs(),
      verification.findVerificationForSeller(req.session.user.id),
    ]);
    const farm = farmerRes.rowCount ? farmerRes.rows[0] : null;
    let products = [];
    if (farm) {
      const prodRes = await seller.findFarmProducts(farm.id);
      products = prodRes.rows;
    }
    res.render("my-farm.ejs", {
      farm,
      products,
      hubs: hubsRes.rows,
      verification: verificationRes.rows[0] || null,
    });
  } catch (err) {
    console.error("My farm load error", err);
    res.status(500).send("Failed to load farm details");
  }
}

export async function editFarmPage(req, res) {
  try {
    const farmerRes = await seller.findFarmForEdit(req.session.user.id);
    if (farmerRes.rowCount === 0) return res.redirect("/create-shop");
    res.render("edit-farm.ejs", { farm: farmerRes.rows[0] });
  } catch (err) {
    console.error("Edit farm load error", err);
    res.status(500).send("Failed to load farm edit page");
  }
}

export async function editFarm(req, res) {
  const body = req.body;
  const productValues = body.products ?? body["products[]"];
  const products = Array.isArray(productValues)
    ? productValues.join(", ")
    : productValues || null;
  try {
    const exists = await seller.findFarmerId(req.session.user.id);
    if (exists.rowCount === 0) return res.redirect("/create-shop");
    await seller.updateFarm(req.session.user.id, {
      farmName: body.farmName,
      location: body.location,
      district: body.district,
      address: body.address,
      farmSize: body.farmSize,
      products,
      experience: body.experience,
      bankName: body.bankName,
      accountNumber: body.accountNumber,
      accountName: body.accountName,
      mobileBanking: body.mobileBanking,
      mobileNumber: body.mobileNumber,
    });
    res.redirect("/my-farm");
  } catch (err) {
    console.error("Edit farm save error", err);
    res.status(500).send("Failed to update farm");
  }
}

export async function addProduct(req, res) {
  const body = req.body;
  try {
    const farmerRes = await seller.findFarmerId(req.session.user.id);
    if (farmerRes.rowCount === 0)
      return res.status(400).send("No farmer profile found");
    const imagePath = req.file
      ? `/uploads/${req.file.filename}`
      : body.image_url || null;
    await seller.insertProduct(farmerRes.rows[0].id, {
      name: body.name,
      description: body.description,
      category: body.category,
      unit: body.unit,
      price: body.price,
      stock_quantity: body.stock_quantity,
      imagePath,
    });
    res.redirect("/products");
  } catch (err) {
    console.error("Add product error", err);
    res.status(500).send("Failed to add product");
  }
}

export async function editProductPage(req, res) {
  try {
    const farmer = await seller.findFarmerId(req.session.user.id);
    if (!farmer.rowCount) return res.redirect("/create-shop");
    const product = await seller.findSellerProduct(
      parseInt(req.params.id, 10),
      farmer.rows[0].id,
    );
    if (!product.rowCount) return res.status(404).send("Product not found");
    res.render("edit-product.ejs", { product: product.rows[0] });
  } catch (error) {
    console.error("Edit product page error:", error);
    res.status(500).send("Failed to load product editor");
  }
}

export async function updateProduct(req, res) {
  try {
    const farmer = await seller.findFarmerId(req.session.user.id);
    if (!farmer.rowCount) return res.redirect("/create-shop");
    const result = await seller.updateSellerProduct(
      parseInt(req.params.id, 10),
      farmer.rows[0].id,
      {
        name: req.body.name,
        description: req.body.description,
        category: req.body.category,
        price: Number(req.body.price),
        stockQuantity: Number(req.body.stock_quantity),
        unit: req.body.unit,
        imagePath: req.file ? `/uploads/${req.file.filename}` : null,
      },
    );
    if (!result.rowCount)
      return res.status(404).send("Active product not found");
    res.redirect("/my-farm");
  } catch (error) {
    console.error("Product update error:", error);
    res.status(500).send("Failed to update product");
  }
}

export async function deactivateProduct(req, res) {
  try {
    const farmer = await seller.findFarmerId(req.session.user.id);
    if (!farmer.rowCount) return res.redirect("/create-shop");
    const result = await seller.deactivateSellerProduct(
      parseInt(req.params.id, 10),
      farmer.rows[0].id,
    );
    if (!result.rowCount)
      return res.status(404).send("Active product not found");
    res.redirect("/my-farm");
  } catch (error) {
    console.error("Product deactivation error:", error);
    res.status(500).send("Failed to deactivate product");
  }
}

export async function reactivateProduct(req, res) {
  try {
    const farmer = await seller.findFarmerId(req.session.user.id);
    if (!farmer.rowCount) return res.redirect("/create-shop");
    const result = await seller.reactivateSellerProduct(
      parseInt(req.params.id, 10),
      farmer.rows[0].id,
    );
    if (!result.rowCount)
      return res.status(404).send("Inactive product not found");
    res.redirect("/my-farm");
  } catch (error) {
    console.error("Product reactivation error:", error);
    res.status(500).send("Failed to reactivate product");
  }
}

export async function sellerOrders(req, res) {
  try {
    const sellerRes = await sellerRepository(req.session.user.id);
    if (sellerRes.rowCount === 0) {
      return res.status(403).send("Only sellers can view placed orders");
    }
    const farmerId = sellerRes.rows[0].id;
    const ordersRes = await findOrders(farmerId);
    const orders = ordersRes.rows;
    const itemsByOrder = {};
    if (orders.length) {
      const orderIds = orders.map((order) => order.id);
      const itemsRes = await findItems(orderIds, farmerId);
      for (const row of itemsRes.rows) {
        if (!itemsByOrder[row.order_id]) itemsByOrder[row.order_id] = [];
        itemsByOrder[row.order_id].push(row);
      }
    }
    const hubsRes = await pool.query(
      "SELECT id,hub_name,district,address FROM cold_hubs WHERE is_active=true AND is_verified=true ORDER BY hub_name",
    );
    res.render("seller-orders.ejs", {
      orders,
      itemsByOrder,
      hubs: hubsRes.rows,
    });
  } catch (err) {
    console.error("Seller orders error", err);
    res.status(500).send("Failed to load orders");
  }
}

async function sellerRepository(userId) {
  return seller.findFarmerId(userId);
}

function findOrders(farmerId) {
  return seller.findSellerOrders(farmerId);
}

function findItems(orderIds, farmerId) {
  return seller.findSellerOrderItems(orderIds, farmerId);
}
