import { getCollections } from "../utils/collections.js";
import { findAuthUserById, normalizeRole, toPublicUser, userIdQuery } from "../utils/authUser.js";

const fail = (res, status, message) => res.status(status).json({ success: false, message });

const buildUserQuery = (req, forcedRole) => {
  const query = {};
  if (forcedRole) query.role = forcedRole;
  else if (["user", "vendor", "admin"].includes(req.query.role)) query.role = req.query.role;

  if (req.query.premium === "true") query.premium = true;
  if (req.query.premium === "false") query.premium = { $ne: true };

  if (req.query.search) {
    const rx = { $regex: String(req.query.search), $options: "i" };
    query.$or = [{ name: rx }, { email: rx }];
  }
  return query;
};

const listUsers = async (req, res, forcedRole) => {
  try {
    const { authUsers, products } = getCollections();
    const page = Math.max(1, parseInt(req.query.page || "1", 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || "20", 10) || 20));
    const query = buildUserQuery(req, forcedRole);
    const [docs, total] = await Promise.all([
      authUsers.find(query).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
      authUsers.countDocuments(query),
    ]);
    const data = docs.map((d) => ({ ...toPublicUser(d), _id: d._id }));
    if (forcedRole === "vendor") {
      for (const v of data) {
        v.productCount = await products.countDocuments({ vendorId: v.id });
      }
    }
    return res.status(200).json({
      success: true,
      data,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/admin/users
export const getAllUsers = (req, res) => listUsers(req, res, null);
// GET /api/admin/vendors
export const getAllVendors = (req, res) => listUsers(req, res, "vendor");
// GET /api/admin/customers
export const getAllCustomers = (req, res) => listUsers(req, res, "user");

// GET /api/admin/stats
export const getAdminStats = async (req, res) => {
  try {
    const { authUsers, products, orders, payments } = getCollections();
    const [
      totalUsers,
      totalVendors,
      totalCustomers,
      totalPremiumVendors,
      totalProducts,
      pendingProducts,
      totalOrders,
      pendingOrders,
      completedOrders,
      paidPayments,
    ] = await Promise.all([
      authUsers.countDocuments({}),
      authUsers.countDocuments({ role: "vendor" }),
      authUsers.countDocuments({ role: { $in: ["user", null] } }),
      authUsers.countDocuments({ role: "vendor", premium: true }),
      products.countDocuments({}),
      products.countDocuments({ status: "pending" }),
      orders.countDocuments({}),
      orders.countDocuments({ status: "pending" }),
      orders.countDocuments({ status: "completed" }),
      payments.countDocuments({ status: "paid" }),
    ]);
    return res.status(200).json({
      success: true,
      data: {
        totalUsers,
        totalVendors,
        totalCustomers,
        totalPremiumVendors,
        totalProducts,
        pendingProducts,
        totalOrders,
        pendingOrders,
        completedOrders,
        premiumPayments: paidPayments,
      },
    });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// PATCH /api/admin/users/:id/block — admin only (router is mounted
// behind authenticate + authorizeRoles("admin") in server.js).
// Body: { blocked: boolean }. Blocked users are rejected with 403 by
// the authenticate middleware on every protected API (session and JWT).
export const setUserBlocked = async (req, res) => {
  try {
    const { blocked } = req.body || {};
    if (typeof blocked !== "boolean") {
      return fail(res, 400, "blocked must be a boolean");
    }
    const targetId = req.params.id;
    if (String(targetId) === req.user.id) {
      return fail(res, 400, "You cannot block your own account");
    }
    const target = await findAuthUserById(targetId);
    if (!target) return fail(res, 404, "User not found");

    const { authUsers } = getCollections();
    let matched = 0;
    for (const q of userIdQuery(targetId)) {
      const r = await authUsers.updateOne(q, {
        $set: { blocked, updatedAt: new Date() },
      });
      matched += r.matchedCount;
      if (matched) break;
    }
    if (!matched) return fail(res, 404, "User not found");
    const updated = await findAuthUserById(targetId);
    return res.status(200).json({ success: true, data: toPublicUser(updated) });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// Kept for clarity: ensure every listed user has a sane role value.
export const sanitizeRoleForExport = normalizeRole;
