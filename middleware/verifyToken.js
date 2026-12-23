import { createLocalJWKSet, jwtVerify } from "jose";
import { getAuthInstance } from "./authInstance.js";
import { findAuthUserById, isPremiumActive, normalizeRole } from "../utils/authUser.js";
import { getApiBaseUrl } from "../config/urls.js";

// Secure JWT verification compatible with this project's Better Auth
// configuration: tokens are minted by the Better Auth JWT plugin
// (GET /api/auth/token, session-required), signed with the plugin's
// DB-managed EdDSA keys, and verified here against the JWKS exposed by
// that same plugin instance (auth.api.getJwks()). No shared-secret
// JWT_SECRET and no second auth system are involved.
//
// Only the `sub` claim is trusted: the user's role/premium/blocked
// flags are always re-read from MongoDB, never taken from token claims
// (claims are a snapshot from issuance time and can go stale).

const authError = (status, message) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

// Must match config/auth.js jwt({ issuer, audience }) exactly — both use
// the same deployment-aware helper so production/localhost URLs cannot drift.
const expectedIssuerAudience = () => {
  const value = getApiBaseUrl();
  return { issuer: value, audience: value };
};

let cachedJwks = null;

const loadJwks = async (forceRefresh = false) => {
  const auth = getAuthInstance();
  if (!auth) throw authError(503, "Auth is not ready");
  if (!cachedJwks || forceRefresh) {
    const result = await auth.api.getJwks({});
    const keys = result?.keys;
    if (!Array.isArray(keys) || keys.length === 0) {
      throw authError(503, "Signing keys are not available");
    }
    cachedJwks = createLocalJWKSet({ keys });
  }
  return cachedJwks;
};

/**
 * Verify a Better Auth JWT `token` string.
 * Returns the decoded payload on success.
 * Throws an Error with `.status` 401 on expired/invalid tokens.
 */
export const verifyBearerJwt = async (token) => {
  if (!token || typeof token !== "string") {
    throw authError(401, "Authorization token is required");
  }
  const { issuer, audience } = expectedIssuerAudience();
  const options = { issuer, audience, algorithms: ["EdDSA"] };
  try {
    const jwks = await loadJwks();
    const { payload } = await jwtVerify(token, jwks, options);
    return payload;
  } catch (error) {
    if (error?.code === "ERR_JWT_EXPIRED") {
      throw authError(401, "Token expired");
    }
    if (error?.code === "ERR_JWKS_NO_MATCHING_KEY") {
      // Key may have rotated since cache fill — refresh once and retry.
      try {
        const jwks = await loadJwks(true);
        const { payload } = await jwtVerify(token, jwks, options);
        return payload;
      } catch (retryError) {
        if (retryError?.code === "ERR_JWT_EXPIRED") {
          throw authError(401, "Token expired");
        }
        throw authError(401, "Invalid token");
      }
    }
    if (error?.status) throw error;
    throw authError(401, "Invalid token");
  }
};

const extractBearerToken = (req) => {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length).trim() || null;
};

/** Load the trusted DB user for a verified JWT subject claim. */
export const loadUserFromJwtPayload = async (payload) => {
  const userId = payload?.sub;
  if (!userId) throw authError(401, "Invalid token");
  const dbUser = await findAuthUserById(userId);
  if (!dbUser) throw authError(401, "Invalid token");
  if (dbUser.blocked === true) {
    throw authError(403, "Account is blocked");
  }
  return {
    id: String(dbUser._id ?? dbUser.id),
    name: dbUser.name || "",
    email: dbUser.email || "",
    image: dbUser.image || null,
    role: normalizeRole(dbUser.role),
    premium: isPremiumActive(dbUser),
    blocked: dbUser.blocked === true,
    premiumExpiresAt: dbUser.premiumExpiresAt || null,
    subscriptionStatus: dbUser.subscriptionStatus || null,
    stripeSubscriptionId: dbUser.stripeSubscriptionId || null,
    stripeCustomerId: dbUser.stripeCustomerId || null,
    cancelAtPeriodEnd: dbUser.cancelAtPeriodEnd === true,
  };
};

/**
 * Bearer-JWT-only Express middleware (rejects with 401/403 as needed).
 * The main `authenticate` middleware additionally accepts Better Auth
 * session cookies; this one is for clients that send only a JWT.
 */
const verifyToken = async (req, res, next) => {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({ success: false, message: "Authorization token is required" });
    }
    const payload = await verifyBearerJwt(token);
    req.user = await loadUserFromJwtPayload(payload);
    req.authMethod = "jwt";
    next();
  } catch (error) {
    const status = error?.status || 401;
    return res.status(status).json({
      success: false,
      message: error?.message || "Invalid token",
    });
  }
};

export { extractBearerToken };
export default verifyToken;
