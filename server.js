import "dotenv/config";

import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";

import { connectDB, getDB } from "./config/db.js";
import createAuth from "./config/auth.js";
import { getTrustedOrigins } from "./config/urls.js";
import { ensureAdmin } from "./utils/adminBootstrap.js";
import { authenticate } from "./middleware/authenticate.js";
import { setAuthInstance } from "./middleware/authInstance.js";
import authorizeRoles from "./middleware/authorizeRoles.js";
import menuRoutes from "./routes/menuRoutes.js";
import productRoutes from "./routes/productRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import stripeRoutes from "./routes/stripeRoutes.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import { handleStripeWebhook } from "./controllers/stripeController.js";

const app = express();

// Behind Vercel / reverse proxies so req.ip (upload rate limiting) is the
// real client address rather than the proxy's.
app.set("trust proxy", 1);

// Credentialed CORS for the Next.js frontend. Same origin list as Better
// Auth trustedOrigins (FRONTEND_URL/CLIENT_URL + production frontend,
// localhost only outside Vercel) — see config/urls.js.
const corsOptions = {
  origin: getTrustedOrigins(),
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"],
  exposedHeaders: ["set-auth-jwt"],
};

app.use(cors(corsOptions));


let auth = null;

// Better Auth owns /api/auth/* on this Express server and must be mounted
// before express.json() so it can read the raw request stream.
app.use("/api/auth", (req, res, next) => {
  if (!auth) return res.status(503).json({ success: false, message: "Auth is not ready" });
  return toNodeHandler(auth)(req, res, next);
});

// Stripe webhook: MUST receive the exact raw bytes for signature
// verification, so it is mounted before express.json() and without
// session auth (Stripe signs the request instead).
app.post(
  "/api/stripe/webhook",
  express.raw({ type: "application/json" }),
  handleStripeWebhook
);

app.use(express.json());

// Public image upload (used by the pre-signup profile picture and vendor
// product images). The ImgBB key never leaves the server.
app.use("/api/upload", uploadRoutes);

// Legacy PizzaHub menu CRUD — public reads; writes are authenticated
// vendor/admin with per-item ownership checks in the controller.
app.use("/api/menu", menuRoutes);

// Marketplace APIs — protected routes verify the Better Auth session on
// the server; roles/premium are read from MongoDB. Per-route role guards
// live in each router file.
app.use("/api/products", productRoutes);
app.use("/api/orders", authenticate, orderRoutes);
app.use("/api/stripe", authenticate, stripeRoutes);
app.use("/api/users", authenticate, userRoutes);
app.use("/api/dashboard", authenticate, dashboardRoutes);
app.use("/api/admin", authenticate, authorizeRoles("admin"), adminRoutes);

// Test Route
app.get("/", (req, res) => {
  res.send("PizzaHub Server is Running!");
});

// Start Server
const PORT = process.env.PORT || 5000;

const ensureIndexes = async () => {
  const db = getDB();
  await Promise.all([
    db.collection("products").createIndex({ status: 1, category: 1, createdAt: -1 }),
    db.collection("products").createIndex({ vendorId: 1, status: 1 }),
    // Browse filters/sorts: approved+active base, then location / price.
    db.collection("products").createIndex({ status: 1, location: 1, price: 1 }),
    db.collection("products").createIndex({ status: 1, price: 1, createdAt: -1 }),
    db.collection("orders").createIndex({ customerId: 1, createdAt: -1 }),
    db.collection("orders").createIndex({ vendorId: 1, status: 1, createdAt: -1 }),
    db.collection("payments").createIndex({ stripeSessionId: 1 }, { unique: true }),
    db.collection("payments").createIndex({ userId: 1, createdAt: -1 }),
    // Duplicate webhook deliveries must not double-process: one
    // transaction per Stripe event id (sparse: legacy docs unaffected).
    db.collection("transactions").createIndex(
      { stripeEventId: 1 },
      { unique: true, sparse: true }
    ),
    db.collection("transactions").createIndex({ userId: 1, createdAt: -1 }),
  ]);
};

const startServer = async () => {
  try {
    const db = await connectDB();
    auth = createAuth(db);
    setAuthInstance(auth);
    // Admin bootstrap from server-only env (ADMIN_EMAIL + ADMIN_PASSWORD).
    // Skipped silently when the variables are not configured.
    try {
      await ensureAdmin(auth);
    } catch (error) {
      console.error("Admin bootstrap failed:", error?.message || error);
    }
    await ensureIndexes();

    app.listen(PORT, () => {
      console.log(`PizzaHub Server running on port ${PORT}`);
    });
  } catch (error) {
    console.error("Server startup failed:", error);
  }
};

startServer();
