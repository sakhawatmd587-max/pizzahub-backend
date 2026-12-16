import express from "express";
import {
  getAllUsers,
  getAllVendors,
  getAllCustomers,
  getAdminStats,
  setUserBlocked,
} from "../controllers/adminController.js";

const router = express.Router();

// Router is mounted behind authenticate + authorizeRoles("admin") in server.js.

router.get("/users", getAllUsers);
router.get("/vendors", getAllVendors);
router.get("/customers", getAllCustomers);
router.get("/stats", getAdminStats);
router.patch("/users/:id/block", setUserBlocked);

export default router;
