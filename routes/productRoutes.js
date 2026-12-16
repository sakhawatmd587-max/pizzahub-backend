import express from "express";
import {
  getPublicProducts,
  getProductLocations,
  getProductById,
  createProduct,
  getMyProducts,
  updateProduct,
  deleteProduct,
  getAdminProducts,
  getPendingProducts,
  setProductStatus,
} from "../controllers/productController.js";
import { authenticate, optionalAuthenticate } from "../middleware/authenticate.js";
import authorizeRoles from "../middleware/authorizeRoles.js";

const router = express.Router();

// Admin-only (registered before /:id so they are never captured by it)
router.get("/admin/all", authenticate, authorizeRoles("admin"), getAdminProducts);
router.get("/admin/pending", authenticate, authorizeRoles("admin"), getPendingProducts);
router.patch("/:id/status", authenticate, authorizeRoles("admin"), setProductStatus);

// Vendor-only
router.get("/vendor/mine", authenticate, authorizeRoles("vendor"), getMyProducts);
router.post("/", authenticate, authorizeRoles("vendor"), createProduct);
router.patch("/:id", authenticate, authorizeRoles("vendor", "admin"), updateProduct);
router.delete("/:id", authenticate, authorizeRoles("vendor", "admin"), deleteProduct);

// Public (registered before /:id so "locations" is not captured as an id)
router.get("/", getPublicProducts);
router.get("/locations", getProductLocations);
router.get("/:id", optionalAuthenticate, getProductById);

export default router;
