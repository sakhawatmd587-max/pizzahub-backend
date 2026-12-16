import express from "express";
import {
  uploadRateLimit,
  uploadSingleImage,
  handleUploadError,
  uploadImage,
} from "../controllers/uploadController.js";

const router = express.Router();

// Intentionally reachable before signup (profile photo upload); the
// per-IP rate limit in uploadRateLimit guards the ImgBB quota.
router.post("/image", uploadRateLimit, uploadSingleImage, handleUploadError, uploadImage);

export default router;
