import multer from "multer";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

export const uploadSingleImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMAGE_BYTES, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      cb(new Error("Only JPG, PNG, WebP or GIF images are allowed"));
    } else {
      cb(null, true);
    }
  },
}).single("image");

// The upload endpoint must stay reachable before signup (profile photo),
// so instead of requiring auth it is rate-limited per IP. Single-process
// in-memory buckets; behind multiple instances each process limits
// independently (swap for a shared store if ever scaled out).
const UPLOAD_WINDOW_MS = 60 * 60 * 1000;
const UPLOAD_MAX = Math.max(
  1,
  parseInt(process.env.UPLOAD_RATE_LIMIT_MAX || "30", 10) || 30
);
const uploadBuckets = new Map();

export const uploadRateLimit = (req, res, next) => {
  const key = req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  const bucket = uploadBuckets.get(key);
  if (!bucket || now - bucket.start >= UPLOAD_WINDOW_MS) {
    uploadBuckets.set(key, { start: now, count: 1 });
    return next();
  }
  bucket.count += 1;
  if (bucket.count > UPLOAD_MAX) {
    return res.status(429).json({
      success: false,
      message: "Too many image uploads. Please try again later.",
    });
  }
  next();
};

export const handleUploadError = (err, req, res, next) => {
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ success: false, message: "Image must be 5MB or smaller" });
  }
  if (err) {
    return res.status(400).json({ success: false, message: err.message || "Invalid image upload" });
  }
  next();
};

// POST /api/upload/image  (multipart field: image)
// Used before signup for the profile picture and by vendors for product
// images, so it cannot require an existing session. The ImgBB key stays
// server-side only.
export const uploadImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "No image file provided" });
    }
    if (!ALLOWED_MIME.has(req.file.mimetype)) {
      return res.status(400).json({ success: false, message: "Only JPG, PNG, WebP or GIF images are allowed" });
    }
    const apiKey = process.env.IMGBB_API_KEY || process.env.IMG_API_KEY;
    if (!apiKey) {
      return res.status(503).json({
        success: false,
        message: "Image hosting is not configured on the server (set IMGBB_API_KEY)",
      });
    }
    const form = new FormData();
    const blob = new Blob([req.file.buffer], { type: req.file.mimetype });
    form.append("image", blob, req.file.originalname || "image");
    if (req.body?.name) form.append("name", String(req.body.name).slice(0, 100));

    const upstream = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
      method: "POST",
      body: form,
    });
    const payload = await upstream.json().catch(() => null);
    if (!upstream.ok || !payload?.success || !payload?.data?.url) {
      return res.status(502).json({
        success: false,
        message: payload?.error?.message || "Image upload failed",
      });
    }
    return res.status(200).json({
      success: true,
      data: {
        url: payload.data.url,
        displayUrl: payload.data.display_url || payload.data.url,
        thumbUrl: payload.data.thumb?.url || null,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Image upload failed" });
  }
};
