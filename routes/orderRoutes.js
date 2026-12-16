import express from "express";
import {
  createOrder,
  getMyOrders,
  getVendorOrders,
  cancelOrder,
  acceptOrder,
  completeOrder,
  getAdminOrders,
} from "../controllers/orderController.js";
import authorizeRoles from "../middleware/authorizeRoles.js";

const router = express.Router();

// Router is mounted behind `authenticate` in server.js.

router.get("/admin/all", authorizeRoles("admin"), getAdminOrders);
router.get("/my", getMyOrders);
router.get("/vendor/incoming", authorizeRoles("vendor"), getVendorOrders);
router.post("/", authorizeRoles("user", "vendor"), createOrder);
router.patch("/:id/cancel", authorizeRoles("user", "vendor"), cancelOrder);
router.patch("/:id/accept", authorizeRoles("vendor"), acceptOrder);
router.patch("/:id/complete", authorizeRoles("vendor"), completeOrder);

export default router;
