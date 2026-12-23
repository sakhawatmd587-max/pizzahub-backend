import { getCollections } from "./collections.js";
import { findAuthUserByEmail } from "./authUser.js";

// Secure admin initialisation driven ONLY by server-side environment
// variables. Admins can never be created from public signup or any API:
//
//   ADMIN_EMAIL=admin@example.com
//   ADMIN_PASSWORD=<at least 8 characters>
//   ADMIN_NAME=Administrator        (optional)
//
// On startup, when BOTH ADMIN_EMAIL and ADMIN_PASSWORD are set:
//   1. The account is created through Better Auth (emailVerified, no
//      self-service role escalation) if it does not exist yet.
//   2. Its `user.role` is set to "admin" (and `blocked` cleared).
//   3. Its `credential` account password is stored as a Better Auth
//      password hash of ADMIN_PASSWORD (never plaintext). The hash is only
//      rewritten when the current hash is missing or does not verify, so
//      normal restarts do not churn the database.
//
// If the env vars are absent/invalid, the server still starts and nothing
// is promoted or created (the existing users are left untouched).

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const clean = (value) => String(value ?? "").trim();

export async function ensureAdmin(auth, { logger = console } = {}) {
  const emailRaw = clean(process.env.ADMIN_EMAIL).toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD ?? "");
  const name = clean(process.env.ADMIN_NAME) || "Administrator";

  if (!emailRaw && !password) return { status: "skipped", reason: "ADMIN_EMAIL/ADMIN_PASSWORD not set" };
  if (!emailRaw || !password) {
    logger.warn("Admin bootstrap skipped: set BOTH ADMIN_EMAIL and ADMIN_PASSWORD.");
    return { status: "skipped", reason: "incomplete env" };
  }
  if (!EMAIL_RE.test(emailRaw)) {
    logger.error("Admin bootstrap skipped: ADMIN_EMAIL is not a valid email address.");
    return { status: "skipped", reason: "invalid email" };
  }
  if (password.length < 8 || password.length > 128) {
    logger.error("Admin bootstrap skipped: ADMIN_PASSWORD must be 8-128 characters.");
    return { status: "skipped", reason: "invalid password length" };
  }

  const { authUsers, authAccounts } = getCollections();
  let user = await findAuthUserByEmail(emailRaw);

  if (!user) {
    try {
      // Uses Better Auth's own sign-up flow so password hashing, field
      // defaults and database hooks are applied consistently.
      await auth.api.signUpEmail({
        body: { email: emailRaw, password, name },
      });
    } catch (error) {
      // A concurrent cold start may have created it; re-check below.
      logger.warn?.("Admin bootstrap sign-up note:", error?.message || error);
    }
    user = await findAuthUserByEmail(emailRaw);
  }

  if (!user) {
    logger.error("Admin bootstrap failed: admin account could not be created.");
    return { status: "error", reason: "create failed" };
  }

  const userId = String(user._id ?? user.id);
  const now = new Date();
  const wasAdmin = user.role === "admin";

  await authUsers.updateOne(
    { _id: user._id },
    {
      $set: {
        role: "admin",
        emailVerified: true,
        blocked: false,
        updatedAt: now,
      },
    }
  );

  // Store ADMIN_PASSWORD as a Better Auth password hash on the credential
  // account. Keep the existing hash when it already matches the env value.
  const ctx = await auth.$context;
  const credential = await authAccounts.findOne({
    providerId: "credential",
    userId,
  });
  let passwordUpdated = false;
  let existingMatches = false;
  if (credential?.password) {
    try {
      existingMatches = await ctx.password.verify({
        hash: credential.password,
        password,
      });
    } catch {
      existingMatches = false;
    }
  }
  if (!existingMatches) {
    const hash = await ctx.password.hash(password);
    await authAccounts.updateOne(
      { providerId: "credential", userId },
      {
        $set: { password: hash, updatedAt: now },
        $setOnInsert: { accountId: userId, createdAt: now },
      },
      { upsert: true }
    );
    passwordUpdated = true;
  }

  logger.log(
    `Admin account ready: ${emailRaw} (${wasAdmin ? "role already admin" : "promoted to admin"}, password ${passwordUpdated ? "set from ADMIN_PASSWORD" : "unchanged"}).`
  );
  return { status: "ok", email: emailRaw, promoted: !wasAdmin, passwordUpdated };
}

export default ensureAdmin;
