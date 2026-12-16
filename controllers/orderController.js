import { ObjectId } from "mongodb";
import { getCollections } from "../utils/collections.js";

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const ok = (res, status, data, extra = {}) =>
  res.status(status).json({ success: true, data, ...extra });

const loadOrder = async (id) => {
  if (!ObjectId.isValid(id)) return null;
  const { orders } = getCollections();
  return orders.findOne({ _id: new ObjectId(id) });
};

// POST /api/orders — price/total always computed from the DB product.
export const createOrder = async (req, res) => {
  try {
    const { productId, quantity } = req.body || {};
    const qty = parseInt(quantity ?? "1", 10);
    if (!productId || !ObjectId.isValid(productId)) return fail(res, 400, "Invalid product");
    if (!Number.isInteger(qty) || qty < 1 || qty > 100) return fail(res, 400, "Quantity must be between 1 and 100");

    const { products, orders } = getCollections();
    const product = await products.findOne({ _id: new ObjectId(productId) });
    if (!product) return fail(res, 404, "Product not found");
    if (product.status !== "approved") return fail(res, 400, "This product is not available to order");

    const price = Number(product.price);
    const order = {
      customerId: req.user.id,
      customerName: req.user.name,
      customerEmail: req.user.email,
      productId: String(product._id),
      vendorId: product.vendorId,
      vendorName: product.vendorName || "",
      productName: product.name,
      productImage: product.image || "",
      price,
      quantity: qty,
      totalAmount: Math.round(price * qty * 100) / 100,
      status: "pending",
      // Demo checkout: no real payment is taken for food orders.
      paymentMethod: "demo",
      paymentStatus: "not_charged",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const result = await orders.insertOne(order);
    return ok(res, 201, { ...order, _id: result.insertedId });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/orders/my — customer's own orders
export const getMyOrders = async (req, res) => {
  try {
    const { orders } = getCollections();
    const data = await orders
      .find({ customerId: req.user.id })
      .sort({ createdAt: -1 })
      .toArray();
    return ok(res, 200, data);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/orders/vendor/incoming — orders for the vendor's products
export const getVendorOrders = async (req, res) => {
  try {
    const { orders } = getCollections();
    const query = { vendorId: req.user.id };
    if (["pending", "accepted", "cancelled", "completed"].includes(req.query.status)) {
      query.status = req.query.status;
    }
    const data = await orders.find(query).sort({ createdAt: -1 }).toArray();
    return ok(res, 200, data);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

const transition = async (req, res, { from, to, authorize, message }) => {
  const order = await loadOrder(req.params.id);
  if (!order) return fail(res, 404, "Order not found");
  if (!authorize(order)) return fail(res, 403, "You are not allowed to manage this order");
  if (!from.includes(order.status)) {
    return fail(res, 400, `Order cannot move from "${order.status}" to "${to}"`);
  }
  const { orders } = getCollections();
  const updated = await orders.findOneAndUpdate(
    { _id: order._id, status: order.status },
    { $set: { status: to, updatedAt: new Date() } },
    { returnDocument: "after" }
  );
  if (!updated) return fail(res, 409, "Order changed concurrently, please refresh");
  return ok(res, 200, updated, { message });
};

// PATCH /api/orders/:id/cancel — customer (own, while pending) or vendor
export const cancelOrder = async (req, res) => {
  try {
    const order = await loadOrder(req.params.id);
    if (!order) return fail(res, 404, "Order not found");
    if (order.vendorId === req.user.id) {
      return transition(req, res, {
        from: ["pending", "accepted"],
        to: "cancelled",
        authorize: () => true,
        message: "Order cancelled",
      });
    }
    if (order.customerId === req.user.id) {
      return transition(req, res, {
        from: ["pending"],
        to: "cancelled",
        authorize: () => true,
        message: "Order cancelled",
      });
    }
    return fail(res, 403, "You are not allowed to cancel this order");
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// PATCH /api/orders/:id/accept — vendor only
export const acceptOrder = async (req, res) => {
  try {
    return await transition(req, res, {
      from: ["pending"],
      to: "accepted",
      authorize: (order) => order.vendorId === req.user.id,
      message: "Order accepted",
    });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// PATCH /api/orders/:id/complete — vendor only, accepted -> completed
export const completeOrder = async (req, res) => {
  try {
    return await transition(req, res, {
      from: ["accepted"],
      to: "completed",
      authorize: (order) => order.vendorId === req.user.id,
      message: "Order completed",
    });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/orders/admin/all — admin only
export const getAdminOrders = async (req, res) => {
  try {
    const { orders } = getCollections();
    const query = {};
    if (["pending", "accepted", "cancelled", "completed"].includes(req.query.status)) {
      query.status = req.query.status;
    }
    if (req.query.search) {
      const rx = { $regex: String(req.query.search), $options: "i" };
      query.$or = [{ productName: rx }, { customerName: rx }, { customerEmail: rx }, { vendorName: rx }];
    }
    const data = await orders.find(query).sort({ createdAt: -1 }).limit(300).toArray();
    return ok(res, 200, data);
  } catch (error) {
    return fail(res, 500, error.message);
  }
};
