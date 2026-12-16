import { getCollections } from "../utils/collections.js";
import { findAuthUserById, toPublicUser, userIdQuery } from "../utils/authUser.js";

const fail = (res, status, message) => res.status(status).json({ success: false, message });

// GET /api/users/me — trusted profile (role/premium read from MongoDB)
export const getMe = async (req, res) => {
  try {
    const user = await findAuthUserById(req.user.id);
    if (!user) return fail(res, 404, "User not found");
    return res.status(200).json({ success: true, data: toPublicUser(user) });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// PATCH /api/users/me/profile — name/image only. Role & premium are
// deliberately not updatable here.
export const updateMyProfile = async (req, res) => {
  try {
    const updates = {};
    if (req.body?.name !== undefined) {
      const name = String(req.body.name).trim().slice(0, 80);
      if (!name) return fail(res, 400, "Name cannot be empty");
      updates.name = name;
    }
    if (req.body?.image !== undefined) {
      updates.image = req.body.image ? String(req.body.image).slice(0, 2000) : null;
    }
    if (!Object.keys(updates).length) return fail(res, 400, "Nothing to update");
    updates.updatedAt = new Date();

    const { authUsers } = getCollections();
    let matched = 0;
    for (const q of userIdQuery(req.user.id)) {
      const r = await authUsers.updateOne(q, { $set: updates });
      matched += r.matchedCount;
      if (matched) break;
    }
    if (!matched) return fail(res, 404, "User not found");
    const user = await findAuthUserById(req.user.id);
    return res.status(200).json({ success: true, data: toPublicUser(user) });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};
