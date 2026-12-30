import bcrypt from "bcryptjs";
import * as coldHubWorkflow from "../models/cold-hub-workflow.repository.js";
import pool from "../config/database.js";
import * as coldHub from "../models/cold-hub.repository.js";

export function registerPage(req, res) {
  res.render("cold-hub-register.ejs");
}

export function loginPage(req, res) {
  res.render("cold-hub-login.ejs");
}

export async function register(req, res) {
  try {
    if (req.body.password !== req.body.confirmPassword)
      return res.status(400).send("Passwords do not match");

    const hashedPassword = await bcrypt.hash(req.body.password, 10);
    const result = await coldHub.registerColdHub(req.body, hashedPassword);
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/cold-hub/login");
  } catch (error) {
    console.error("Cold Hub registration error:", error);
    res.status(500).send("Cold Hub registration failed");
  }
}

export async function login(req, res) {
  try {
    const result = await coldHub.findHubUserByEmail(req.body.email);
    if (result.rowCount === 0)
      return res.status(401).send("Invalid email or password");

    const user = result.rows[0];
    if (!user.is_active)
      return res.status(403).send("Cold Hub account is inactive");

    const passwordMatches = await bcrypt.compare(
      req.body.password,
      user.password,
    );
    if (!passwordMatches)
      return res.status(401).send("Invalid email or password");

    req.session.user = {
      id: user.id,
      name: user.name,
      email: user.email,
      role: "cold_hub_employee",
    };
    res.redirect("/cold-hub/dashboard");
  } catch (error) {
    console.error("Cold Hub login error:", error);
    res.status(500).send("Cold Hub login failed");
  }
}

export async function dashboard(req, res) {
  try {
    const [counts, shipments] = await Promise.all([
      coldHub.findColdHubDashboard(req.coldHub.id),
      coldHub.findColdHubShipments(req.coldHub.id),
    ]);
    res.render("cold-hub-dashboard.ejs", {
      hub: req.coldHub,
      counts: counts.rows[0],
      shipments: shipments.rows,
    });
  } catch (error) {
    console.error("Cold Hub dashboard error:", error);
    res.status(500).send("Failed to load Cold Hub dashboard");
  }
}

export async function shipmentList(req, res) {
  try {
    const result = await coldHub.findColdHubShipments(
      req.coldHub.id,
      req.query.status,
    );
    res.render("cold-hub-shipments.ejs", {
      hub: req.coldHub,
      shipments: result.rows,
      status: req.query.status || "all",
    });
  } catch (error) {
    console.error("Cold Hub shipment list error:", error);
    res.status(500).send("Failed to load shipments");
  }
}

export async function shipOrder(req, res) {
  try {
    const sellerId = req.session.user.id;
    const result = await coldHubWorkflow.createShipment(
      parseInt(req.params.id, 10),
      sellerId,
      {
        coldHubId: parseInt(req.body.coldHubId, 10),
        packageCount: parseInt(req.body.packageCount, 10),
        shipmentNotes: req.body.shipmentNotes,
        estimatedArrival: req.body.estimatedArrival
          ? new Date(req.body.estimatedArrival)
          : null,
        shippingLocation: req.body.shippingLocation,
        sellerImageUrl: req.file ? `/uploads/${req.file.filename}` : null,
      },
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect("/seller/orders");
  } catch (error) {
    console.error("Ship order error:", error);
    res.status(500).send("Failed to mark order as shipped");
  }
}

export async function receiveShipment(req, res) {
  try {
    const result = await coldHubWorkflow.receiveShipment(
      parseInt(req.params.id, 10),
      req.coldHub.id,
      req.session.user.id,
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect(`/cold-hub/shipments/${req.params.id}`);
  } catch (error) {
    console.error("Receive shipment error:", error);
    res.status(500).send("Failed to receive shipment");
  }
}

export async function submitQuality(req, res) {
  try {
    const values = {
      decision: req.body.decision,
      temperature: req.body.temperature,
      freshnessRating: req.body.freshnessRating
        ? parseInt(req.body.freshnessRating, 10)
        : null,
      appearanceStatus: req.body.appearanceStatus,
      packagingStatus: req.body.packagingStatus,
      moistureStatus: req.body.moistureStatus,
      odorStatus: req.body.odorStatus,
      expiryOrHarvestDate: req.body.expiryOrHarvestDate,
      defects: req.body.defects,
      rejectionReason: req.body.rejectionReason,
      notes: req.body.notes,
      digitalConfirmation: req.body.digitalConfirmation === "on",
      itemQuantities: req.body,
    };
    const result = await coldHubWorkflow.submitQualityAssurance(
      parseInt(req.params.id, 10),
      req.coldHub.id,
      req.session.user.id,
      values,
    );
    if (result.error) return res.status(result.status).send(result.error);

    if (req.files?.length) {
      await Promise.all(
        req.files.map((file) =>
          pool.query(
            `INSERT INTO quality_assurance_images
         (quality_assurance_id,uploaded_by,stage,image_url,description,mime_type,file_size)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
            [
              result.qaId,
              req.session.user.id,
              req.body.imageStage || "inspection",
              `/uploads/${file.filename}`,
              req.body.imageDescription,
              file.mimetype,
              file.size,
            ],
          ),
        ),
      );
    }

    res.redirect(`/cold-hub/shipments/${req.params.id}`);
  } catch (error) {
    console.error("Submit quality error:", error);
    res.status(500).send("Failed to submit quality assurance");
  }
}

export async function handoffShipment(req, res) {
  try {
    const result = await coldHubWorkflow.handoffShipment(
      parseInt(req.params.id, 10),
      req.coldHub.id,
      req.session.user.id,
      {
        handoffMethod: req.body.handoffMethod,
        deliveryProvider: req.body.deliveryProvider,
        shipmentOrParcelReference: req.body.shipmentOrParcelReference,
        receiptImageUrl: req.file ? `/uploads/${req.file.filename}` : null,
      },
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect(`/cold-hub/shipments/${req.params.id}`);
  } catch (error) {
    console.error("Handoff shipment error:", error);
    res.status(500).send("Failed to hand off shipment");
  }
}

export async function notifications(req, res) {
  try {
    const result = await coldHub.findNotifications(req.session.user.id);
    res.json({ notifications: result.rows });
  } catch (error) {
    res
      .status(500)
      .json({ success: false, message: "Failed to load notifications" });
  }
}

export async function markNotificationsRead(req, res) {
  await coldHub.markNotificationsRead(req.session.user.id);
  res.json({ success: true });
}

export async function createDispute(req, res) {
  try {
    const reason = (req.body.reason || "").trim();
    if (!reason) return res.status(400).send("Dispute reason is required");
    const result = await coldHub.createDispute(
      parseInt(req.params.id, 10),
      req.session.user.id,
      reason,
    );
    if (result.error) return res.status(result.status).send(result.error);
    res.redirect(`/cold-hub/shipments/${req.params.id}`);
  } catch (error) {
    console.error("Cold Hub dispute error:", error);
    res.status(500).send("Failed to create dispute");
  }
}

export function logout(req, res) {
  req.session.destroy(() => res.redirect("/cold-hub/login"));
}

export async function buyerTracking(req, res) {
  try {
    const orderNumber = req.params.orderNumber || req.params.id;
    const tracking = await coldHub.findBuyerTracking(
      orderNumber,
      req.session.user.id,
    );
    if (tracking.rowCount === 0) return res.status(404).send("Order not found");

    const order = tracking.rows[0];
    const [events, images] = await Promise.all([
      coldHub.findTrackingEvents(order.id),
      coldHub.findTrackingImages(order.shipment_id),
    ]);
    res.render("track.ejs", {
      order,
      events: events.rows,
      qaImages: images.rows,
    });
  } catch (error) {
    console.error("Buyer tracking error:", error);
    res.status(500).send("Failed to load tracking information");
  }
}

export async function shipmentDetail(req, res) {
  try {
    const shipmentId = parseInt(req.params.id, 10);
    const shipment = await coldHub.findColdHubShipment(
      shipmentId,
      req.coldHub.id,
    );
    if (shipment.rowCount === 0)
      return res.status(404).send("Shipment not found");

    const [items, qa, qaImages, events] = await Promise.all([
      coldHub.findShipmentItems(shipmentId),
      coldHub.findShipmentQuality(shipmentId),
      coldHub.findShipmentQualityImages(shipmentId),
      coldHub.findShipmentEvents(shipment.rows[0].order_id),
    ]);
    res.render("cold-hub-shipment-detail.ejs", {
      hub: req.coldHub,
      shipment: shipment.rows[0],
      items: items.rows,
      qa: qa.rowCount ? qa.rows[0] : null,
      qaImages: qaImages.rows,
      events: events.rows,
    });
  } catch (error) {
    console.error("Cold Hub shipment detail error:", error);
    res.status(500).send("Failed to load shipment");
  }
}
