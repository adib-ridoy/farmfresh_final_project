import { randomUUID } from "node:crypto";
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
    if (user.role === "hub_admin") {
      return res.redirect("/admin/login");
    }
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
    const sellerCount = new Set(cartItems.map((item) => item.farmer_id)).size;
    const deliveryTotal = sellerCount * appConfig.deliveryFee;
    const sellerBreakdown = new Map();
    for (const item of cartItems) {
      if (!sellerBreakdown.has(item.farmer_id)) {
        sellerBreakdown.set(item.farmer_id, {
          farmerId: item.farmer_id,
          farmName: item.farm_name,
          subtotal: 0,
          deliveryFee: appConfig.deliveryFee,
        });
      }
      sellerBreakdown.get(item.farmer_id).subtotal += Number(item.subtotal);
    }
    const checkoutAllowed = cartItems.every(
      (item) =>
        item.is_verified &&
        item.is_active &&
        Number(item.quantity) <= Number(item.stock_quantity),
    );
    res.render("cart.ejs", {
      cartItems,
      totalPrice,
      sellerCount,
      deliveryFee: appConfig.deliveryFee,
      deliveryTotal,
      sellerBreakdown: Array.from(sellerBreakdown.values()),
      checkoutTotal: totalPrice + deliveryTotal,
      checkoutAllowed,
      cartCount: cartItems.length,
    });
  } catch (err) {
    console.error("Cart view error", err);
    res.status(500).send("Failed to load cart");
  }
}

export async function addToCart(req, res) {
  try {
    const result = await cart.addCartItem(
      req.session.user.id,
      parseInt(req.body.productId, 10),
      parseInt(req.body.quantity, 10),
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json({
      success: true,
      message: "Product added to cart",
      isNewItem: result.isNewItem,
    });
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
    const result = await cart.updateCartItemForUser(userId, cartId, qty);
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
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
      req.get("Idempotency-Key") || randomUUID(),
    );
    res.status(result.status).json(result.body);
  } catch (err) {
    console.error("Checkout error:", err);
    res.status(500).json({ success: false, message: "Failed to place order" });
  }
}

export async function cancelOrder(req, res) {
  try {
    const result = await cart.cancelUnshippedOrder(
      req.session.user.id,
      parseInt(req.params.id, 10),
    );
    if (result.error) {
      return res
        .status(result.status)
        .json({ success: false, message: result.error });
    }
    res.json({ success: true });
  } catch (error) {
    console.error("Cancel marketplace order error:", error);
    res.status(500).json({ success: false, message: "Failed to cancel order" });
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
