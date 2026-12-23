import { ObjectId } from "mongodb";
import { getCollections } from "./collections.js";

export const ALLOWED_SIGNUP_ROLES = ["user", "vendor"];
export const ROLES = ["user", "vendor", "admin"];

/** Better Auth Mongo ids are ObjectId strings; be tolerant of both forms. */
export const userIdQuery = (id) => {
  if (id && ObjectId.isValid(String(id))) {
    return [{ _id: new ObjectId(String(id)) }, { _id: String(id) }, { id: String(id) }];
  }
  return [{ _id: String(id) }, { id: String(id) }];
};

export const findAuthUserById = async (id) => {
  const { authUsers } = getCollections();
  for (const q of userIdQuery(id)) {
    const doc = await authUsers.findOne(q);
    if (doc) return doc;
  }
  return null;
};

export const normalizeRole = (role) => (ROLES.includes(role) ? role : "user");

const escapeRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Case-insensitive lookup by email (Better Auth stores emails lower-cased). */
export const findAuthUserByEmail = async (email) => {
  const normalized = String(email || "").trim().toLowerCase();
  if (!normalized) return null;
  const { authUsers } = getCollections();
  const exact = await authUsers.findOne({ email: normalized });
  if (exact) return exact;
  return authUsers.findOne({
    email: { $regex: `^${escapeRegExp(normalized)}$`, $options: "i" },
  });
};

/**
 * Effective Premium status: the stored flag AND not expired.
 * Subscription webhooks maintain `premiumExpiresAt` (Stripe
 * current_period_end); legacy one-time activations have no expiry
 * and therefore stay active. Computed on read so an expired
 * subscription stops working even before a webhook lands.
 */
export const isPremiumActive = (doc) => {
  if (!doc || doc.premium !== true) return false;
  if (!doc.premiumExpiresAt) return true;
  return new Date(doc.premiumExpiresAt).getTime() > Date.now();
};

/** Public profile shape — never includes tokens/passwords/hashes. */
export const toPublicUser = (doc) => {
  if (!doc) return null;
  return {
    id: String(doc._id ?? doc.id),
    name: doc.name || "",
    email: doc.email || "",
    image: doc.image || null,
    emailVerified: Boolean(doc.emailVerified),
    role: normalizeRole(doc.role),
    premium: isPremiumActive(doc),
    blocked: doc.blocked === true,
    premiumActivatedAt: doc.premiumActivatedAt || null,
    premiumExpiresAt: doc.premiumExpiresAt || null,
    subscriptionStatus: doc.subscriptionStatus || null,
    stripeSubscriptionId: doc.stripeSubscriptionId || null,
    stripeCustomerId: doc.stripeCustomerId || null,
    cancelAtPeriodEnd: doc.cancelAtPeriodEnd === true,
    createdAt: doc.createdAt || null,
    updatedAt: doc.updatedAt || null,
  };
};
