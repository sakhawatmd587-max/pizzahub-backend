// Public URL + origin helpers shared by Better Auth, CORS, JWT verification
// and Stripe redirect URLs.
//
// Rules:
// - In production on Vercel, the deployment's own HTTPS origin is used even if
//   BETTER_AUTH_URL was accidentally copied from a local .env (localhost).
//   Otherwise Google OAuth would be sent a localhost redirect_uri.
// - Locally, BETTER_AUTH_URL / FRONTEND_URL are honoured (http://localhost).
// - These are all public URLs — never secrets.

export const DEFAULT_PRODUCTION_API_URL = "https://pizzahub-backend-avdk.vercel.app";
export const DEFAULT_PRODUCTION_FRONTEND_URL = "https://pizzahub-frontend-tau.vercel.app";
export const DEFAULT_LOCAL_FRONTEND_URL = "http://localhost:3000";

/** Normalise any URL-ish env value to a scheme + host origin (no trailing slash). */
export const normalizeOrigin = (value) => {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  let candidate = raw.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.origin;
  } catch {
    return "";
  }
};

export const isLocalOrigin = (value) =>
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(String(value ?? ""));

export const isVercelDeployment = () =>
  Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.VERCEL_URL);

/**
 * Public origin where this Express API is reachable. Used as Better Auth's
 * baseURL (and therefore as the Google OAuth redirect URI origin) and as the
 * JWT issuer/audience.
 */
export const getApiBaseUrl = () => {
  const configured = normalizeOrigin(process.env.BETTER_AUTH_URL);
  if (isVercelDeployment()) {
    // Deployment-provided hostnames are always correct for the current deploy.
    const platformHost =
      process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || "";
    const platformOrigin = normalizeOrigin(platformHost) || DEFAULT_PRODUCTION_API_URL;
    // Ignore a localhost value copied from a developer .env in production.
    if (configured && !isLocalOrigin(configured)) return configured;
    return platformOrigin;
  }
  if (configured) return configured;
  return `http://localhost:${process.env.PORT || 5000}`;
};

/** Public origin of the Next.js frontend (used for Stripe return URLs). */
export const getFrontendUrl = () => {
  const configured =
    normalizeOrigin(process.env.FRONTEND_URL) || normalizeOrigin(process.env.CLIENT_URL);
  if (isVercelDeployment()) {
    if (configured && !isLocalOrigin(configured)) return configured;
    return DEFAULT_PRODUCTION_FRONTEND_URL;
  }
  return configured || DEFAULT_LOCAL_FRONTEND_URL;
};

/**
 * Origins allowed to make credentialed auth/API requests (Better Auth
 * trustedOrigins + Express CORS). Includes the production frontend, any
 * configured non-localhost frontend URLs, and this API's own origin.
 */
export const getTrustedOrigins = () => {
  const origins = new Set();
  const add = (value) => {
    const origin = normalizeOrigin(value);
    if (origin) origins.add(origin);
  };

  add(process.env.FRONTEND_URL);
  add(process.env.CLIENT_URL);
  add(DEFAULT_PRODUCTION_FRONTEND_URL);
  add(getApiBaseUrl());

  if (isVercelDeployment()) {
    // Never trust localhost origins in production even if a local .env value
    // (FRONTEND_URL=http://localhost:3000) was copied into the host settings.
    for (const origin of [...origins]) {
      if (isLocalOrigin(origin)) origins.delete(origin);
    }
    add(DEFAULT_PRODUCTION_FRONTEND_URL);
    add(getApiBaseUrl());
  } else {
    add(DEFAULT_LOCAL_FRONTEND_URL);
    add("http://127.0.0.1:3000");
    add(`http://localhost:${process.env.PORT || 5000}`);
  }

  return [...origins];
};
