import { fromNodeHeaders } from "better-auth/node";
import { getAuthInstance, setAuthInstance } from "./authInstance.js";
import { extractBearerToken, loadUserFromJwtPayload, verifyBearerJwt } from "./verifyToken.js";
import { findAuthUserById, isPremiumActive, normalizeRole } from "../utils/authUser.js";

export { getAuthInstance, setAuthInstance };

const toRequestUser = (dbUser, fallback = {}) => ({
  id: String(dbUser._id ?? dbUser.id),
  name: dbUser.name || fallback.name || "",
  email: dbUser.email || fallback.email || "",
  image: dbUser.image || fallback.image || null,
  role: normalizeRole(dbUser.role),
  premium: isPremiumActive(dbUser),
  blocked: dbUser.blocked === true,
  premiumExpiresAt: dbUser.premiumExpiresAt || null,
  subscriptionStatus: dbUser.subscriptionStatus || null,
  stripeSubscriptionId: dbUser.stripeSubscriptionId || null,
  stripeCustomerId: dbUser.stripeCustomerId || null,
  cancelAtPeriodEnd: dbUser.cancelAtPeriodEnd === true,
});

// Primary: Better Auth session cookie. Fallback: Better Auth JWT
// (Bearer) minted via GET /api/auth/token and verified against the
// plugin JWKS in verifyToken.js. Role/premium/blocked always come
// from the MongoDB user document, never from client/token claims.
const attachUser = async (req) => {
  const auth = getAuthInstance();
  if (!auth) return null;

  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });

  if (session?.user?.id) {
    const dbUser = await findAuthUserById(session.user.id);
    if (!dbUser) return null;
    if (dbUser.blocked === true) {
      const err = new Error("Account is blocked");
      err.status = 403;
      throw err;
    }
    req.user = toRequestUser(dbUser, session.user);
    req.authMethod = "session";
    return req.user;
  }

  const token = extractBearerToken(req);
  if (token) {
    const payload = await verifyBearerJwt(token);
    req.user = await loadUserFromJwtPayload(payload);
    req.authMethod = "jwt";
    return req.user;
  }

  return null;
};

/**
 * Hard authentication: valid Better Auth session OR valid Bearer JWT.
 * 401 when unauthenticated/invalid/expired, 403 when blocked.
 */
export const authenticate = async (req, res, next) => {
  try {
    if (!getAuthInstance()) {
      return res.status(503).json({ success: false, message: "Auth is not ready" });
    }
    const user = await attachUser(req);
    if (!user) {
      return res.status(401).json({ success: false, message: "Authentication required" });
    }
    next();
  } catch (error) {
    const status = error?.status || 401;
    return res.status(status).json({
      success: false,
      message: error?.message || "Invalid or expired credentials",
    });
  }
};

/**
 * Soft version for public reads: attaches the user when a valid
 * session/JWT is present (so owners/admins can preview pending
 * products) but never blocks the request.
 */
export const optionalAuthenticate = async (req, res, next) => {
  try {
    await attachUser(req);
  } catch {
    // Public route — ignore invalid/absent/blocked credentials.
    req.user = undefined;
  }
  next();
};

export default authenticate;
