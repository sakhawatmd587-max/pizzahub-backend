import { getCollections } from "../utils/collections.js";

// GET /api/dashboard/stats — role-aware stats for the shared dashboard shell.
// All numbers come from MongoDB; the role is the server-trusted DB role.
export const getDashboardStats = async (req, res) => {
  try {
    const { products, orders, authUsers } = getCollections();
    const role = req.user.role;

    if (role === "vendor") {
      const [totalProducts, approved, pending, incoming] = await Promise.all([
        products.countDocuments({ vendorId: req.user.id }),
        products.countDocuments({ vendorId: req.user.id, status: "approved" }),
        products.countDocuments({ vendorId: req.user.id, status: "pending" }),
        orders.find({ vendorId: req.user.id }).sort({ createdAt: -1 }).limit(8).toArray(),
      ]);
      const data = await Promise.all(
        incoming.map(async (o) => o)
      );
      return res.status(200).json({
        success: true,
        data: {
          role,
          premium: req.user.premium === true,
          totalProducts,
          approvedProducts: approved,
          pendingProducts: pending,
          rejectedProducts: await products.countDocuments({ vendorId: req.user.id, status: "rejected" }),
          totalIncomingOrders: await orders.countDocuments({ vendorId: req.user.id }),
          pendingOrders: await orders.countDocuments({ vendorId: req.user.id, status: "pending" }),
          acceptedOrders: await orders.countDocuments({ vendorId: req.user.id, status: "accepted" }),
          cancelledOrders: await orders.countDocuments({ vendorId: req.user.id, status: "cancelled" }),
          recentOrders: data,
        },
      });
    }

    if (role === "admin") {
      const [totalUsers, totalVendors, totalCustomers, totalPremiumVendors, totalProducts, pendingProducts, totalOrders, pendingOrders, completedOrders] =
        await Promise.all([
          authUsers.countDocuments({}),
          authUsers.countDocuments({ role: "vendor" }),
          authUsers.countDocuments({ role: { $in: ["user", null] } }),
          authUsers.countDocuments({ role: "vendor", premium: true }),
          products.countDocuments({}),
          products.countDocuments({ status: "pending" }),
          orders.countDocuments({}),
          orders.countDocuments({ status: "pending" }),
          orders.countDocuments({ status: "completed" }),
        ]);
      return res.status(200).json({
        success: true,
        data: {
          role,
          totalUsers,
          totalVendors,
          totalCustomers,
          totalPremiumVendors,
          totalProducts,
          pendingProducts,
          totalOrders,
          pendingOrders,
          completedOrders,
          recentOrders: await orders.find({}).sort({ createdAt: -1 }).limit(8).toArray(),
          recentUsers: await authUsers
            .find({})
            .sort({ createdAt: -1 })
            .limit(8)
            .toArray()
            .then((docs) =>
              docs.map((d) => ({
                id: String(d._id ?? d.id),
                name: d.name,
                email: d.email,
                image: d.image || null,
                role: d.role || "user",
                premium: d.premium === true,
                createdAt: d.createdAt,
              }))
            ),
        },
      });
    }

    // customer
    const recentOrders = await orders
      .find({ customerId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(8)
      .toArray();
    return res.status(200).json({
      success: true,
      data: {
        role,
        totalOrders: await orders.countDocuments({ customerId: req.user.id }),
        pendingOrders: await orders.countDocuments({ customerId: req.user.id, status: "pending" }),
        acceptedOrders: await orders.countDocuments({ customerId: req.user.id, status: "accepted" }),
        cancelledOrders: await orders.countDocuments({ customerId: req.user.id, status: "cancelled" }),
        completedOrders: await orders.countDocuments({ customerId: req.user.id, status: "completed" }),
        recentOrders,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};
