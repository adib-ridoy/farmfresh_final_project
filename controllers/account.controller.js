import bcrypt from "bcryptjs";
import { appConfig } from "../config/app.js";
import * as account from "../models/account.repository.js";
import * as cart from "../models/cart.repository.js";

export async function register(req, res) {
  const {
    firstName,
    lastName,
    email,
    phone,
    password,
    confirmPassword,
    userType,
  } = req.body;
  if (password !== confirmPassword)
    return res.status(400).send("Passwords do not match");
  const name = `${firstName ?? ""} ${lastName ?? ""}`.trim();
  const role = userType === "seller" ? "seller" : "buyer";
  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    await account.insertUser({
      name,
      email,
      password: hashedPassword,
      phone,
      role,
    });
    res.redirect("/login");
  } catch (error) {
    if (error.code === "23505")
      return res.status(400).send("Email already registered");
    console.error("Registration error", error);
    res.status(500).send("Registration failed");
  }
}

export async function login(req, res) {
  const { email, password } = req.body;
  try {
    const result = await account.findUserByEmail(email);
    if (result.rowCount === 0)
      return res.status(401).send("Invalid email or password");
    const user = result.rows[0];
    const ok = await bcrypt.compare(password, user.password);
    if (!ok) return res.status(401).send("Invalid email or password");
    req.session.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    };
    if (user.role === "seller") {
      const farmerRes = await account.findFarmerByUserId(user.id);
      if (farmerRes.rowCount === 0) return res.redirect("/create-shop");
    }
    res.redirect("/");
  } catch (err) {
    console.error("Login error", err);
    res.status(500).send("Login failed");
  }
}

export function logout(req, res) {
  req.session.destroy(() => res.redirect("/"));
}

export async function viewCart(req, res) {
  try {
    const cartRes = await cart.findCart(req.session.user.id);
    const cartItems = cartRes.rows;
    let totalPrice = 0;
    cartItems.forEach((item) => {
      item.subtotal = item.price * item.quantity;
      totalPrice += item.subtotal;
    });
    res.render("cart.ejs", {
      cartItems,
      totalPrice,
      deliveryFee: appConfig.deliveryFee,
      cartCount: cartItems.length,
    });
  } catch (err) {
    console.error("Cart view error", err);
    res.status(500).send("Failed to load cart");
  }
}

export async function addToCart(req, res) {
  try {
    const productId = req.body.productId;
    const qty = parseInt(req.body.quantity) || 1;
    const userId = req.session.user.id;
    const productRes = await cart.findProductStock(productId);
    if (productRes.rowCount === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Product not found" });
    }
    if (productRes.rows[0].stock_quantity < qty) {
      return res
        .status(400)
        .json({ success: false, message: "Insufficient stock" });
    }
    const existingRes = await cart.findCartItem(userId, productId);
    let isNewItem = false;
    if (existingRes.rowCount > 0) {
      const newQty = existingRes.rows[0].quantity + qty;
      if (newQty > productRes.rows[0].stock_quantity) {
        return res
          .status(400)
          .json({
            success: false,
            message: "Quantity exceeds available stock",
          });
      }
      await cart.updateCartQuantity(existingRes.rows[0].id, newQty);
    } else {
      await cart.insertCartItem(userId, productId, qty);
      isNewItem = true;
    }
    res.json({ success: true, message: "Product added to cart", isNewItem });
  } catch (err) {
    console.error("Add to cart error", err);
    res.status(500).json({ success: false, message: "Failed to add to cart" });
  }
}

export async function updateCart(req, res) {
  try {
    const cartId = req.body.cartId;
    const qty = parseInt(req.body.quantity) || 1;
    const userId = req.session.user.id;
    if (qty <= 0)
      return res
        .status(400)
        .json({ success: false, message: "Quantity must be greater than 0" });
    const cartRes = await cart.findCartItemForUser(cartId, userId);
    if (cartRes.rowCount === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Cart item not found" });
    }
    const productRes = await cart.findProductStock(cartRes.rows[0].product_id);
    if (qty > productRes.rows[0].stock_quantity) {
      return res
        .status(400)
        .json({ success: false, message: "Quantity exceeds available stock" });
    }
    await cart.updateCartQuantity(cartId, qty);
    res.json({ success: true, message: "Cart updated" });
  } catch (err) {
    console.error("Update cart error", err);
    res.status(500).json({ success: false, message: "Failed to update cart" });
  }
}

export async function removeCart(req, res) {
  try {
    const cartRes = await cart.removeCartItem(
      req.params.cartId,
      req.session.user.id,
    );
    if (cartRes.rowCount === 0) {
      return res
        .status(404)
        .json({ success: false, message: "Cart item not found" });
    }
    res.json({ success: true, message: "Item removed from cart" });
  } catch (err) {
    console.error("Remove from cart error", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to remove from cart" });
  }
}

export async function checkout(req, res) {
  try {
    const result = await cart.checkout(
      req.session.user.id,
      req.body.deliveryAddress,
      req.body.phoneNumber,
      req.body.paymentMethod,
      appConfig.deliveryFee,
    );
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error("Checkout error:", err);
    res.status(500).json({ success: false, message: "Failed to place order" });
  }
}

export async function myOrders(req, res) {
  try {
    const ordersRes = await account.findMyOrders(req.session.user.id);
    const orders = ordersRes.rows;
    const itemsByOrder = {};
    if (orders.length) {
      const orderIds = orders.map((order) => order.id);
      const itemsRes = await account.findMyOrderItems(orderIds);
      for (const row of itemsRes.rows) {
        if (!itemsByOrder[row.order_id]) itemsByOrder[row.order_id] = [];
        itemsByOrder[row.order_id].push(row);
      }
    }
    res.render("my-orders.ejs", { orders, itemsByOrder });
  } catch (err) {
    console.error("My orders error", err);
    res.status(500).send("Failed to load orders");
  }
}
