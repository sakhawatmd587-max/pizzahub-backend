import express from "express";

import {
  getMenuItems,
  getSingleMenuItem,
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
} from "../controllers/menuController.js";
import { authenticate } from "../middleware/authenticate.js";
import authorizeRoles from "../middleware/authorizeRoles.js";

const router = express.Router();

// Public reads; writes require a signed-in vendor/admin, and the
// controller additionally enforces per-item ownership (owner or admin).
router.get("/", getMenuItems);
router.get("/:id", getSingleMenuItem);
router.post("/", authenticate, authorizeRoles("vendor", "admin"), createMenuItem);
router.patch("/:id", authenticate, authorizeRoles("vendor", "admin"), updateMenuItem);
router.delete("/:id", authenticate, authorizeRoles("vendor", "admin"), deleteMenuItem);

export default router;
