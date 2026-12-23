import { betterAuth } from "better-auth";
import { mongodbAdapter } from "better-auth/adapters/mongodb";
import { jwt } from "better-auth/plugins/jwt";
import { getClientInstance } from "./db.js";
import { ALLOWED_SIGNUP_ROLES } from "../utils/authUser.js";
import { getApiBaseUrl, getTrustedOrigins } from "./urls.js";

const sanitizeRole = (value) =>
  ALLOWED_SIGNUP_ROLES.includes(value) ? value : "user";

// Better Auth runs on this Express server (not Next.js). The same MongoDB
// database/connection is shared with the rest of the API.
const createAuth = (db) => {
  // JWT issuer/audience: the public base URL of this API. The Better Auth
  // JWT plugin signs with these values; middleware/verifyToken.js checks
  // them via the same getApiBaseUrl() helper, so both sides always agree.
  // baseURL also determines the Google OAuth redirect URI
  // (<baseURL>/api/auth/callback/google).
  const baseURL = getApiBaseUrl();
  const isHttps = baseURL.startsWith("https://");
  return betterAuth({
    appName: "Chotpoti & Fuska Marketplace",
    baseURL,
    secret: process.env.BETTER_AUTH_SECRET,
    // The Next.js frontend and Express API are deployed on different
    // origins (separate *.vercel.app hostnames). Session cookies are sent
    // cross-site with fetch(credentials: "include"), so in production they
    // must be SameSite=None; Secure. Locally (http://localhost:3000 ->
    // http://localhost:5000) the sites are same-site and Lax is used.
    advanced: {
      useSecureCookies: isHttps,
      defaultCookieAttributes: {
        httpOnly: true,
        secure: isHttps,
        sameSite: isHttps ? "none" : "lax",
        path: "/",
      },
    },
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: ["google"],
      },
    },
    // JWT generation for authenticated users: signed-in users can fetch a
    // short-lived (15m) EdDSA JWT from GET /api/auth/token and call the
    // APIs with `Authorization: Bearer <token>` (verified in
    // middleware/verifyToken.js against this plugin's JWKS). Sessions
    // remain the primary mechanism — this adds no second auth system.
    plugins: [
      jwt({
        jwt: {
          issuer: baseURL,
          audience: baseURL,
          expirationTime: "15m",
        },
      }),
    ],
    database: mongodbAdapter(db, {
      client: getClientInstance(),
      transaction: false,
    }),
    // Frontend origin(s) allowed to start/complete auth requests. Derived
    // from FRONTEND_URL / CLIENT_URL plus the production frontend origin
    // (and localhost only outside Vercel) — see config/urls.js.
    trustedOrigins: getTrustedOrigins(),
    emailAndPassword: {
      enabled: true,
    },
    socialProviders: {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID || "",
        clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
      },
    },
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: false,
          defaultValue: "user",
          // Accepted at signup (user | vendor) but sanitised + forced
          // server-side in databaseHooks below. "admin" can never be
          // self-registered.
          input: true,
        },
        premium: {
          type: "boolean",
          required: false,
          defaultValue: false,
          // Never accepted from any client request.
          input: false,
        },
        blocked: {
          type: "boolean",
          required: false,
          defaultValue: false,
          // Only an admin can toggle this (PATCH /api/admin/users/:id/block).
          input: false,
        },
        // Stripe subscription state — written only by the webhook
        // handler (controllers/stripeController.js), never from clients.
        stripeCustomerId: {
          type: "string",
          required: false,
          input: false,
        },
        stripeSubscriptionId: {
          type: "string",
          required: false,
          input: false,
        },
        subscriptionStatus: {
          type: "string",
          required: false,
          input: false,
        },
        premiumExpiresAt: {
          type: "date",
          required: false,
          input: false,
        },
        cancelAtPeriodEnd: {
          type: "boolean",
          required: false,
          defaultValue: false,
          input: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => ({
            data: {
              ...user,
              role: sanitizeRole(user.role),
              premium: false,
              blocked: false,
            },
          }),
        },
        update: {
          before: async (user) => {
            // Clients must never change role/premium/blocked or any
            // subscription field through Better Auth profile/update
            // endpoints. Premium is flipped only by verified Stripe
            // webhook events; blocked only by an admin API call.
            const {
              role,
              premium,
              blocked,
              stripeCustomerId,
              stripeSubscriptionId,
              subscriptionStatus,
              premiumExpiresAt,
              cancelAtPeriodEnd,
              ...rest
            } = user;
            return { data: rest };
          },
        },
      },
    },
  });
};

export default createAuth;
