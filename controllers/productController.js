import { ObjectId } from "mongodb";
import { getCollections } from "../utils/collections.js";

const CATEGORIES = ["Chotpoti", "Fuska"];

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const ok = (res, status, data, extra = {}) =>
  res.status(status).json({ success: true, data, ...extra });

const parsePrice = (value) => {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
};

// Literal (non-regex) matching for user-supplied search text: escape all
// regex metacharacters so input like "(" or "a+b" searches literally
// instead of erroring or behaving as a pattern.
const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ALLOWED_SORTS = ["newest", "featured", "price-asc", "price-desc"];

const validateProductInput = (body, { partial = false } = {}) => {
  const errors = [];
  const data = {};
  if (!partial || body.name !== undefined) {
    if (!String(body.name || "").trim()) errors.push("Product name is required");
    else data.name = String(body.name).trim().slice(0, 120);
  }
  if (!partial || body.description !== undefined) {
    if (!String(body.description || "").trim()) errors.push("Description is required");
    else data.description = String(body.description).trim().slice(0, 1000);
  }
  if (!partial || body.price !== undefined) {
    const price = parsePrice(body.price);
    if (price === null) errors.push("A valid positive price is required");
    else data.price = Math.round(price * 100) / 100;
  }
  if (!partial || body.category !== undefined) {
    if (!CATEGORIES.includes(body.category)) errors.push("Category must be Chotpoti or Fuska");
    else data.category = body.category;
  }
  if (body.location !== undefined) {
    data.location = body.location ? String(body.location).trim().slice(0, 80) : "";
  }
  if (body.image !== undefined) {
    data.image = body.image ? String(body.image).slice(0, 2000) : "";
  }
  return { data, errors };
};

// GET /api/products — public Browse Menu API.
// Only approved + active items are ever returned. All filtering/sorting
// happens here on the server (never trusted to the client):
//   ?search=     literal case-insensitive match on name/description
//   ?category=   Chotpoti | Fuska
//   ?location=   case-insensitive exact location (see /locations)
//   ?minPrice=&maxPrice=  inclusive price range (numbers >= 0, min <= max)
//   ?sort=       newest (default) | featured | price-asc | price-desc
//   ?page=&limit= pagination (limit capped at 60)
// Invalid sort/category/price/page values → 400. Empty matches →
// { data: [], pagination: { total: 0, ... } }.
export const getPublicProducts = async (req, res) => {
  try {
    const { products } = getCollections();

    // --- validate query parameters ---
    const sort = req.query.sort || "newest";
    if (!ALLOWED_SORTS.includes(sort)) {
      return fail(res, 400, `Invalid sort value. Use one of: ${ALLOWED_SORTS.join(", ")}`);
    }

    let category = null;
    if (req.query.category && String(req.query.category).toLowerCase() !== "all") {
      if (!CATEGORIES.includes(req.query.category)) {
        return fail(res, 400, "Invalid category. Use Chotpoti or Fuska");
      }
      category = req.query.category;
    }

    const parseNonNegative = (value, label) => {
      if (value === undefined || value === "") return null;
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) return "invalid";
      return n;
    };
    const minPrice = parseNonNegative(req.query.minPrice, "minPrice");
    const maxPrice = parseNonNegative(req.query.maxPrice, "maxPrice");
    if (minPrice === "invalid") return fail(res, 400, "minPrice must be a non-negative number");
    if (maxPrice === "invalid") return fail(res, 400, "maxPrice must be a non-negative number");
    if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
      return fail(res, 400, "minPrice cannot be greater than maxPrice");
    }

    const pageRaw = parseInt(req.query.page ?? "1", 10);
    const limitRaw = parseInt(req.query.limit ?? "12", 10);
    if (!Number.isInteger(pageRaw) || pageRaw < 1) {
      return fail(res, 400, "page must be a positive integer");
    }
    if (!Number.isInteger(limitRaw) || limitRaw < 1) {
      return fail(res, 400, "limit must be a positive integer");
    }
    const page = pageRaw;
    const limit = Math.min(limitRaw, 60);

    const search = req.query.search ? String(req.query.search).trim().slice(0, 100) : "";
    const location = req.query.location
      ? String(req.query.location).trim().slice(0, 100)
      : "";

    // --- build the Mongo query (approved + active only) ---
    const query = { status: "approved", available: { $ne: false } };

    if (search) {
      const pattern = escapeRegExp(search);
      query.$or = [
        { name: { $regex: pattern, $options: "i" } },
        { description: { $regex: pattern, $options: "i" } },
      ];
    }
    if (category) query.category = category;
    if (location) {
      query.location = { $regex: `^${escapeRegExp(location)}$`, $options: "i" };
    }
    if (minPrice !== null || maxPrice !== null) {
      query.price = {};
      if (minPrice !== null) query.price.$gte = minPrice;
      if (maxPrice !== null) query.price.$lte = maxPrice;
    }

    const sortSpec =
      sort === "featured"
        ? { vendorPremium: -1, createdAt: -1 }
        : sort === "price-asc"
          ? { price: 1, createdAt: -1 }
          : sort === "price-desc"
            ? { price: -1, createdAt: -1 }
            : { createdAt: -1 };

    const [data, total] = await Promise.all([
      products.find(query).sort(sortSpec).skip((page - 1) * limit).limit(limit).toArray(),
      products.countDocuments(query),
    ]);
    return ok(res, 200, data, {
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/products/locations — distinct locations of approved+active
// items, for the public filter dropdown. Sorted A→Z.
export const getProductLocations = async (req, res) => {
  try {
    const { products } = getCollections();
    // Aggregation (not the distinct command, which API Version 1 forbids).
    const rows = await products
      .aggregate([
        {
          $match: {
            status: "approved",
            available: { $ne: false },
            location: { $nin: [null, ""] },
          },
        },
        { $group: { _id: "$location" } },
        { $sort: { _id: 1 } },
      ])
      .toArray();
    const locations = [...new Set(rows.map((r) => String(r._id).trim()).filter(Boolean))].sort(
      (a, b) => a.localeCompare(b)
    );
    return ok(res, 200, locations);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/products/:id — public if approved; owner/admin may see any status
export const getProductById = async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return fail(res, 400, "Invalid product ID");
    const { products } = getCollections();
    const product = await products.findOne({ _id: new ObjectId(req.params.id) });
    if (!product) return fail(res, 404, "Product not found");
    const isOwner = req.user && product.vendorId === req.user.id;
    const isAdmin = req.user?.role === "admin";
    if (product.status !== "approved" && !isOwner && !isAdmin) {
      return fail(res, 404, "Product not found");
    }
    return ok(res, 200, product);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// POST /api/products — free vendors may keep at most 3 active
// (pending/approved) items; Premium vendors are unlimited. The check
// uses the server-trusted DB user (premium already expiry-adjusted).
export const FREE_ACTIVE_LIMIT = 3;
export const createProduct = async (req, res) => {
  try {
    const { products } = getCollections();
    if (req.user.premium !== true) {
      const activeCount = await products.countDocuments({
        vendorId: req.user.id,
        status: { $in: ["pending", "approved"] },
      });
      if (activeCount >= FREE_ACTIVE_LIMIT) {
        return fail(
          res,
          403,
          `Free vendors can have at most ${FREE_ACTIVE_LIMIT} active menu items. Upgrade to Premium for unlimited items.`
        );
      }
    }
    const { data, errors } = validateProductInput(req.body || {});
    if (errors.length) return fail(res, 400, errors.join(". "));
    const now = new Date();
    const product = {
      ...data,
      image: data.image || "",
      location: data.location || "",
      vendorId: req.user.id,
      vendorName: req.user.name,
      vendorEmail: req.user.email,
      // Snapshot for featured placement/badges; expiry is rechecked
      // server-side for gated actions, this flag drives display order.
      vendorPremium: req.user.premium === true,
      status: "pending", // never trust a client-supplied status
      createdAt: now,
      updatedAt: now,
    };
    const result = await products.insertOne(product);
    return ok(res, 201, { ...product, _id: result.insertedId }, {});
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/products/vendor/mine — vendor's own products (all statuses)
export const getMyProducts = async (req, res) => {
  try {
    const { products } = getCollections();
    const data = await products
      .find({ vendorId: req.user.id })
      .sort({ createdAt: -1 })
      .toArray();
    return ok(res, 200, data);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// PATCH /api/products/:id — vendor owns it; edits to an approved product go back to pending
export const updateProduct = async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return fail(res, 400, "Invalid product ID");
    const { data, errors } = validateProductInput(req.body || {}, { partial: true });
    if (errors.length) return fail(res, 400, errors.join(". "));
    if (!Object.keys(data).length) return fail(res, 400, "No valid fields to update");

    const { products } = getCollections();
    const existing = await products.findOne({ _id: new ObjectId(req.params.id) });
    if (!existing) return fail(res, 404, "Product not found");
    if (existing.vendorId !== req.user.id && req.user.role !== "admin") {
      return fail(res, 403, "You can only edit your own products");
    }
    const meaningfulChange = Object.keys(data).some(
      (key) => String(existing[key] ?? "") !== String(data[key] ?? "")
    );
    const updates = { ...data, updatedAt: new Date() };
    if (existing.status === "approved" && meaningfulChange && req.user.role !== "admin") {
      updates.status = "pending";
    }
    const result = await products.findOneAndUpdate(
      { _id: existing._id },
      { $set: updates },
      { returnDocument: "after" }
    );
    return ok(res, 200, result);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// DELETE /api/products/:id — owner (or admin) only
export const deleteProduct = async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return fail(res, 400, "Invalid product ID");
    const { products } = getCollections();
    const existing = await products.findOne({ _id: new ObjectId(req.params.id) });
    if (!existing) return fail(res, 404, "Product not found");
    if (existing.vendorId !== req.user.id && req.user.role !== "admin") {
      return fail(res, 403, "You can only delete your own products");
    }
    await products.deleteOne({ _id: existing._id });
    return ok(res, 200, { deleted: true });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/products/admin/all — admin, any status
export const getAdminProducts = async (req, res) => {
  try {
    const { products } = getCollections();
    const query = {};
    if (["pending", "approved", "rejected"].includes(req.query.status)) {
      query.status = req.query.status;
    }
    if (req.query.search) {
      query.name = { $regex: escapeRegExp(String(req.query.search)), $options: "i" };
    }
    const data = await products.find(query).sort({ createdAt: -1 }).limit(200).toArray();
    return ok(res, 200, data);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/products/admin/pending
export const getPendingProducts = async (req, res) => {
  try {
    const { products } = getCollections();
    const data = await products.find({ status: "pending" }).sort({ createdAt: -1 }).toArray();
    return ok(res, 200, data);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// PATCH /api/products/:id/status — admin approve/reject
export const setProductStatus = async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return fail(res, 400, "Invalid product ID");
    const status = req.body?.status;
    if (!["approved", "rejected"].includes(status)) {
      return fail(res, 400, "Status must be approved or rejected");
    }
    const { products } = getCollections();
    const result = await products.findOneAndUpdate(
      { _id: new ObjectId(req.params.id) },
      { $set: { status, updatedAt: new Date() } },
      { returnDocument: "after" }
    );
    if (!result) return fail(res, 404, "Product not found");
    return ok(res, 200, result);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};
