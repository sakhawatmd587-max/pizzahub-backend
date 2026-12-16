import express from "express";
import { getMe, updateMyProfile } from "../controllers/userController.js";

const router = express.Router();

router.get("/me", getMe);
router.patch("/me/profile", updateMyProfile);

export default router;
