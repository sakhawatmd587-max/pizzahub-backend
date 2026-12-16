import { ObjectId } from "mongodb";
import { getCollections } from "../utils/collections.js";

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Get all menu items — supports the same public query params as
// /api/products: ?search= ?category= ?location= ?sort=price-asc|price-desc|newest
export const getMenuItems = async (req, res) => {
  try {
    const { menuItems } = getCollections();
    const query = {};

    if (req.query.search) {
      const pattern = escapeRegExp(String(req.query.search).trim().slice(0, 100));
      query.$or = [
        { name: { $regex: pattern, $options: "i" } },
        { description: { $regex: pattern, $options: "i" } },
      ];
    }
    if (req.query.category) query.category = String(req.query.category);
    if (req.query.location) {
      query.location = {
        $regex: `^${escapeRegExp(String(req.query.location).trim().slice(0, 100))}$`,
        $options: "i",
      };
    }

    const sort =
      req.query.sort === "price-asc"
        ? { price: 1 }
        : req.query.sort === "price-desc"
          ? { price: -1 }
          : { createdAt: -1 };

    const result = await menuItems.find(query).sort(sort).toArray();

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// Get single menu item
export const getSingleMenuItem = async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid menu item ID",
      });
    }

    const { menuItems } = getCollections();

    const result = await menuItems.findOne({
      _id: new ObjectId(id),
    });

    if (!result) {
      return res.status(404).json({
        success: false,
        message: "Menu item not found",
      });
    }

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// Add new menu item
export const createMenuItem = async (req, res) => {
  try {
    const { name, description, price, category, image, location } = req.body;

    if (
      !name ||
      !description ||
      !category ||
      typeof price !== "number" ||
      price <= 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Please provide valid menu item details",
      });
    }

    const { menuItems } = getCollections();

    // Free vendors: max 3 active (available) menu items. Premium: unlimited.
    if (req.user.premium !== true) {
      const activeCount = await menuItems.countDocuments({
        vendorId: req.user.id,
        available: { $ne: false },
      });
      if (activeCount >= 3) {
        return res.status(403).json({
          success: false,
          message:
            "Free vendors can have at most 3 active menu items. Upgrade to Premium for unlimited items.",
        });
      }
    }

    const newItem = {
      name,
      description,
      price,
      category,
      image: image || "",
      location: location ? String(location).trim().slice(0, 80) : "",
      available: true,
      // Ownership always comes from the authenticated session, never
      // from the request body.
      vendorId: req.user.id,
      vendorName: req.user.name,
      vendorEmail: req.user.email,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await menuItems.insertOne(newItem);

    res.status(201).json({
      success: true,
      message: "Menu item created successfully",
      data: {
        ...newItem,
        _id: result.insertedId,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// Update menu item
export const updateMenuItem = async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid menu item ID",
      });
    }

    const { name, description, price, category, image, available, location } =
      req.body;

    const updates = {};

    if (name !== undefined) updates.name = name;
    if (description !== undefined) updates.description = description;
    if (category !== undefined) updates.category = category;
    if (image !== undefined) updates.image = image;
    if (available !== undefined) updates.available = available;
    if (location !== undefined) updates.location = String(location).trim().slice(0, 80);

    if (price !== undefined) {
      if (typeof price !== "number" || price <= 0) {
        return res.status(400).json({
          success: false,
          message: "Invalid price",
        });
      }

      updates.price = price;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({
        success: false,
        message: "No valid fields to update",
      });
    }

    updates.updatedAt = new Date();

    const { menuItems } = getCollections();

    // Ownership: only the owning vendor or an admin may modify an item.
    // (Legacy items without a vendorId are admin-only.)
    const existing = await menuItems.findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Menu item not found",
      });
    }
    if (existing.vendorId !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "You can only update your own menu items",
      });
    }

    const result = await menuItems.updateOne(
      { _id: new ObjectId(id) },
      { $set: updates }
    );

    if (!result.matchedCount) {
      return res.status(404).json({
        success: false,
        message: "Menu item not found",
      });
    }

    res.status(200).json({
      success: true,
      message: "Menu item updated successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

// Delete menu item
export const deleteMenuItem = async (req, res) => {
  try {
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid menu item ID",
      });
    }

    const { menuItems } = getCollections();

    // Ownership: only the owning vendor or an admin may delete an item.
    const existing = await menuItems.findOne({ _id: new ObjectId(id) });
    if (!existing) {
      return res.status(404).json({
        success: false,
        message: "Menu item not found",
      });
    }
    if (existing.vendorId !== req.user.id && req.user.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "You can only delete your own menu items",
      });
    }

    const result = await menuItems.deleteOne({
      _id: new ObjectId(id),
    });

    if (!result.deletedCount) {
      return res.status(404).json({
        success: false,
        message: "Menu item not found",
      });
    }

    res.status(200).json({
      success: true,
      message: "Menu item deleted successfully",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};
