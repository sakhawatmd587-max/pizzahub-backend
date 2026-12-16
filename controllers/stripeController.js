import { getCollections } from "../utils/collections.js";
import { getStripe, getStripePriceId, getWebhookSecret } from "../utils/stripe.js";
import { findAuthUserById, isPremiumActive, userIdQuery } from "../utils/authUser.js";

const fail = (res, status, message) => res.status(status).json({ success: false, message });
const ok = (res, status, data, extra = {}) =>
  res.status(status).json({ success: true, data, ...extra });

const frontendUrl = () =>
  (process.env.FRONTEND_URL || process.env.CLIENT_URL || "http://localhost:3000").replace(/\/$/, "");

const updateUserFields = async (userId, fields) => {
  const { authUsers } = getCollections();
  for (const q of userIdQuery(userId)) {
    const r = await authUsers.updateOne(q, {
      $set: { ...fields, updatedAt: new Date() },
    });
    if (r.matchedCount) return true;
  }
  return false;
};

/** Stripe period end in seconds → Date (handles newer API shape too). */
const periodEndDate = (sub) => {
  const seconds =
    sub?.current_period_end ?? sub?.items?.data?.[0]?.current_period_end ?? null;
  return seconds ? new Date(seconds * 1000) : null;
};

const subscriptionPriceId = (sub) =>
  sub?.items?.data?.[0]?.price?.id || null;

/**
 * Single place that turns a Stripe subscription object into user
 * Premium state. Premium is active for active/trialing subscriptions,
 * and during the paid-through period-end grace window for past_due
 * (retries pending) — after that, reads compute it as expired anyway.
 */
const syncUserFromSubscription = async (dbUser, sub) => {
  const expiresAt = periodEndDate(sub);
  const status = sub.status || "unknown";
  const now = new Date();
  const premium =
    status === "active" ||
    status === "trialing" ||
    (status === "past_due" && expiresAt !== null && expiresAt > now);
  const fields = {
    premium,
    premiumExpiresAt: expiresAt,
    subscriptionStatus: status,
    stripeSubscriptionId: sub.id,
    stripeCustomerId:
      typeof sub.customer === "string" ? sub.customer : dbUser.stripeCustomerId || null,
    cancelAtPeriodEnd: sub.cancel_at_period_end === true,
  };
  if (premium && !dbUser.premiumActivatedAt) fields.premiumActivatedAt = now;
  await updateUserFields(String(dbUser._id ?? dbUser.id), fields);
  return fields;
};

const findUserForSubscription = async (sub, fallbackUserId) => {
  const byMetadata = sub?.metadata?.userId || fallbackUserId;
  if (byMetadata) {
    const u = await findAuthUserById(byMetadata);
    if (u) return u;
  }
  const { authUsers } = getCollections();
  if (sub?.id) {
    const u = await authUsers.findOne({ stripeSubscriptionId: sub.id });
    if (u) return u;
  }
  const customerId = typeof sub?.customer === "string" ? sub.customer : null;
  if (customerId) {
    const u = await authUsers.findOne({ stripeCustomerId: customerId });
    if (u) return u;
  }
  return null;
};

const retrieveSubscription = async (stripe, id) => {
  if (!id) return null;
  try {
    return await stripe.subscriptions.retrieve(id);
  } catch {
    return null;
  }
};

// POST /api/stripe/create-subscription-checkout (alias: /create-checkout-session)
// Vendor only. Identity/email come from the authenticated server-side
// user — a vendor can never create a session for someone else, because
// no user id/email is accepted from the request body.
export const createSubscriptionCheckout = async (req, res) => {
  try {
    if (req.user.role !== "vendor") {
      return fail(res, 403, "Only vendors can subscribe to Vendor Premium");
    }
    if (req.user.premium === true) {
      return fail(res, 400, "Vendor Premium is already active for this account");
    }
    let priceId;
    try {
      priceId = getStripePriceId();
    } catch (e) {
      return fail(res, 503, e.message);
    }
    const stripe = getStripe();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      ...(req.user.stripeCustomerId
        ? { customer: req.user.stripeCustomerId }
        : { customer_email: req.user.email }),
      client_reference_id: req.user.id,
      line_items: [{ price: priceId, quantity: 1 }],
      metadata: { userId: req.user.id, email: req.user.email, purpose: "vendor_premium_subscription" },
      subscription_data: {
        metadata: { userId: req.user.id, email: req.user.email, purpose: "vendor_premium_subscription" },
      },
      success_url: `${frontendUrl()}/payment-success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${frontendUrl()}/payment-cancel`,
    });
    return ok(res, 200, {
      url: session.url,
      sessionId: session.id,
      subscriptionId: typeof session.subscription === "string" ? session.subscription : session.subscription?.id || null,
    });
  } catch (error) {
    return fail(res, 500, error.message || "Could not create subscription checkout");
  }
};

// Legacy name — the old one-time endpoint now creates a subscription.
export const createCheckoutSession = createSubscriptionCheckout;

// POST /api/stripe/verify-payment — DEPRECATED, activates nothing.
// Premium is activated exclusively by verified webhook events. This
// endpoint only reports what Stripe says about a checkout session so
// the success page can explain the pending state honestly.
export const verifyPayment = async (req, res) => {
  try {
    const sessionId = String(req.body?.sessionId || req.body?.session_id || "").trim();
    if (!sessionId) return fail(res, 400, "sessionId is required");
    const stripe = getStripe();
    let session;
    try {
      session = await stripe.checkout.sessions.retrieve(sessionId, {
        expand: ["line_items"],
      });
    } catch {
      return fail(res, 400, "Stripe checkout session not found");
    }
    const metaUserId = session.metadata?.userId;
    if (!metaUserId || String(metaUserId) !== req.user.id) {
      return fail(res, 403, "Checkout session does not belong to the signed-in vendor");
    }
    return ok(res, 200, {
      premium: req.user.premium === true,
      webhookActivated: req.user.premium === true,
      paymentStatus: session.payment_status,
      mode: session.mode,
      message:
        "Premium is activated by Stripe webhook events, not by this endpoint. If payment completed, the webhook will update your status within a few seconds.",
    });
  } catch (error) {
    return fail(res, 500, error.message || "Could not verify payment");
  }
};

// GET /api/stripe/subscription — current vendor's subscription state + history
export const getMySubscription = async (req, res) => {
  try {
    const dbUser = await findAuthUserById(req.user.id);
    const { transactions } = getCollections();
    const history = await transactions
      .find({ userId: req.user.id })
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();
    return ok(res, 200, {
      premium: dbUser ? isPremiumActive(dbUser) : req.user.premium === true,
      subscriptionStatus: dbUser?.subscriptionStatus || null,
      premiumExpiresAt: dbUser?.premiumExpiresAt || null,
      cancelAtPeriodEnd: dbUser?.cancelAtPeriodEnd === true,
      stripeSubscriptionId: dbUser?.stripeSubscriptionId || null,
      stripeCustomerId: dbUser?.stripeCustomerId || null,
      transactions: history,
    });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// POST /api/stripe/cancel-subscription — vendor cancels own subscription.
// Default: cancel at period end (access continues until the paid period
// ends). { immediate: true } cancels right away. The webhook remains
// the final source of truth; this performs the Stripe API call and
// mirrors the intended state immediately.
export const cancelSubscription = async (req, res) => {
  try {
    const dbUser = await findAuthUserById(req.user.id);
    const subscriptionId = dbUser?.stripeSubscriptionId || req.user.stripeSubscriptionId;
    if (!subscriptionId) {
      return fail(res, 400, "No active subscription found for this account");
    }
    const immediate = req.body?.immediate === true;
    const stripe = getStripe();
    if (immediate) {
      await stripe.subscriptions.cancel(subscriptionId);
      await updateUserFields(req.user.id, {
        premium: false,
        subscriptionStatus: "canceled",
        cancelAtPeriodEnd: false,
      });
    } else {
      const updated = await stripe.subscriptions.update(subscriptionId, {
        cancel_at_period_end: true,
      });
      await updateUserFields(req.user.id, {
        cancelAtPeriodEnd: true,
        subscriptionStatus: updated.status || dbUser?.subscriptionStatus || "active",
        premiumExpiresAt: periodEndDate(updated) || dbUser?.premiumExpiresAt || null,
      });
    }
    const fresh = await findAuthUserById(req.user.id);
    return ok(res, 200, {
      premium: fresh ? isPremiumActive(fresh) : false,
      subscriptionStatus: fresh?.subscriptionStatus || null,
      premiumExpiresAt: fresh?.premiumExpiresAt || null,
      cancelAtPeriodEnd: fresh?.cancelAtPeriodEnd === true,
    });
  } catch (error) {
    return fail(res, 500, error.message || "Could not cancel subscription");
  }
};

// ---------------------------------------------------------------------
// Webhook: the ONLY path that activates Premium.
// Mounted in server.js with express.raw() BEFORE express.json() so the
// signature can be verified over the exact bytes Stripe sent.
// ---------------------------------------------------------------------

const processStripeEvent = async (stripe, event) => {
  const obj = event.data?.object || {};
  switch (event.type) {
    case "checkout.session.completed": {
      if (obj.mode !== "subscription") return { handled: false };
      if (obj.payment_status !== "paid") return { handled: false };
      const userId = obj.metadata?.userId || obj.client_reference_id;
      const subscriptionId =
        typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id || null;
      const sub = await retrieveSubscription(stripe, subscriptionId);
      const dbUser = sub
        ? await findUserForSubscription(sub, userId)
        : userId
          ? await findAuthUserById(userId)
          : null;
      if (!dbUser) return { handled: false };
      if (sub) {
        await syncUserFromSubscription(dbUser, sub);
      } else {
        await updateUserFields(String(dbUser._id ?? dbUser.id), {
          premium: true,
          premiumActivatedAt: dbUser.premiumActivatedAt || new Date(),
          stripeSubscriptionId: subscriptionId,
          stripeCustomerId: typeof obj.customer === "string" ? obj.customer : null,
          subscriptionStatus: "active",
          cancelAtPeriodEnd: false,
        });
      }
      return {
        handled: true,
        userId: String(dbUser._id ?? dbUser.id),
        email: dbUser.email,
        vendorName: dbUser.name,
        stripeSessionId: obj.id,
        stripeSubscriptionId: subscriptionId,
        stripeCustomerId: typeof obj.customer === "string" ? obj.customer : null,
        stripePaymentIntentId:
          typeof obj.payment_intent === "string" ? obj.payment_intent : obj.payment_intent?.id || null,
        priceId: getStripePriceIdSafe(),
        amount: typeof obj.amount_total === "number" ? obj.amount_total / 100 : null,
        amountTotal: obj.amount_total ?? null,
        currency: obj.currency || null,
        status: "paid",
      };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated": {
      const dbUser = await findUserForSubscription(obj);
      if (!dbUser) return { handled: false };
      const fields = await syncUserFromSubscription(dbUser, obj);
      return {
        handled: true,
        userId: String(dbUser._id ?? dbUser.id),
        email: dbUser.email,
        vendorName: dbUser.name,
        stripeSubscriptionId: obj.id,
        stripeCustomerId: typeof obj.customer === "string" ? obj.customer : null,
        priceId: subscriptionPriceId(obj),
        status: fields.subscriptionStatus,
      };
    }
    case "customer.subscription.deleted": {
      const dbUser = await findUserForSubscription(obj);
      if (!dbUser) return { handled: false };
      await updateUserFields(String(dbUser._id ?? dbUser.id), {
        premium: false,
        subscriptionStatus: "canceled",
        cancelAtPeriodEnd: false,
        premiumExpiresAt: periodEndDate(obj) || new Date(),
      });
      return {
        handled: true,
        userId: String(dbUser._id ?? dbUser.id),
        email: dbUser.email,
        vendorName: dbUser.name,
        stripeSubscriptionId: obj.id,
        stripeCustomerId: typeof obj.customer === "string" ? obj.customer : null,
        priceId: subscriptionPriceId(obj),
        status: "canceled",
      };
    }
    case "invoice.paid": {
      const subscriptionId =
        typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id || null;
      const sub = await retrieveSubscription(stripe, subscriptionId);
      const dbUser = sub
        ? await findUserForSubscription(sub)
        : obj.customer
          ? await getCollections().authUsers.findOne({ stripeCustomerId: obj.customer })
          : null;
      if (dbUser && sub) await syncUserFromSubscription(dbUser, sub);
      return {
        handled: !!dbUser,
        userId: dbUser ? String(dbUser._id ?? dbUser.id) : null,
        email: dbUser?.email || null,
        vendorName: dbUser?.name || null,
        stripeSubscriptionId: subscriptionId,
        stripeCustomerId: typeof obj.customer === "string" ? obj.customer : null,
        priceId: subscriptionPriceId(sub || {}),
        amount: typeof obj.amount_paid === "number" ? obj.amount_paid / 100 : null,
        amountTotal: obj.amount_paid ?? null,
        currency: obj.currency || null,
        status: "paid",
      };
    }
    case "invoice.payment_failed": {
      const subscriptionId =
        typeof obj.subscription === "string" ? obj.subscription : obj.subscription?.id || null;
      let dbUser = null;
      if (subscriptionId) {
        dbUser = await getCollections().authUsers.findOne({ stripeSubscriptionId: subscriptionId });
      }
      if (!dbUser && obj.customer) {
        dbUser = await getCollections().authUsers.findOne({ stripeCustomerId: obj.customer });
      }
      if (dbUser) {
        // Keep access until the paid period ends; expiry (computed on
        // read) and a later deleted event revoke Premium.
        await updateUserFields(String(dbUser._id ?? dbUser.id), {
          subscriptionStatus: "past_due",
        });
      }
      return {
        handled: !!dbUser,
        userId: dbUser ? String(dbUser._id ?? dbUser.id) : null,
        email: dbUser?.email || null,
        vendorName: dbUser?.name || null,
        stripeSubscriptionId: subscriptionId,
        stripeCustomerId: typeof obj.customer === "string" ? obj.customer : null,
        amount: typeof obj.amount_due === "number" ? obj.amount_due / 100 : null,
        amountTotal: obj.amount_due ?? null,
        currency: obj.currency || null,
        status: "payment_failed",
      };
    }
    default:
      return { handled: false };
  }
};

const getStripePriceIdSafe = () => {
  try {
    return getStripePriceId();
  } catch {
    return null;
  }
};

export const handleStripeWebhook = async (req, res) => {
  const secret = getWebhookSecret();
  if (!secret) {
    return fail(res, 503, "Stripe webhook is not configured (set STRIPE_WEBHOOK_SECRET)");
  }
  let stripe;
  let event;
  try {
    stripe = getStripe();
    const signature = req.headers["stripe-signature"];
    if (!signature) return fail(res, 400, "Missing stripe-signature header");
    event = stripe.webhooks.constructEvent(req.body, signature, secret);
  } catch {
    return fail(res, 400, "Invalid webhook signature");
  }

  try {
    const { transactions } = getCollections();
    const existing = await transactions.findOne({ stripeEventId: event.id });
    if (existing) {
      return ok(res, 200, { received: true, duplicate: true });
    }

    const result = await processStripeEvent(stripe, event);
    const now = new Date();
    const transaction = {
      type: event.type,
      stripeEventId: event.id,
      userId: result.userId || null,
      email: result.email || null,
      vendorName: result.vendorName || null,
      stripeSessionId: result.stripeSessionId || null,
      stripeSubscriptionId: result.stripeSubscriptionId || null,
      stripeCustomerId: result.stripeCustomerId || null,
      stripePaymentIntentId: result.stripePaymentIntentId || null,
      priceId: result.priceId || null,
      amount: result.amount ?? null,
      amountTotal: result.amountTotal ?? null,
      currency: result.currency || null,
      status: result.status || (result.handled ? "processed" : "ignored"),
      purpose: "vendor_premium_subscription",
      livemode: event.livemode === true,
      createdAt: now,
      processedAt: now,
    };
    try {
      await transactions.insertOne(transaction);
    } catch (error) {
      if (error?.code === 11000) {
        return ok(res, 200, { received: true, duplicate: true });
      }
      throw error;
    }
    return ok(res, 200, { received: true, handled: result.handled === true });
  } catch (error) {
    console.error("Stripe webhook processing failed:", event?.type, error?.message);
    // 500 → Stripe retries delivery; duplicate protection above makes
    // reprocessing safe.
    return fail(res, 500, "Webhook processing failed");
  }
};

// GET /api/stripe/payment-status — legacy shape + subscription state.
export const getMyPaymentStatus = async (req, res) => {
  try {
    const { transactions, payments } = getCollections();
    const [legacyPayments, history] = await Promise.all([
      payments.find({ userId: req.user.id }).sort({ createdAt: -1 }).toArray(),
      transactions.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(100).toArray(),
    ]);
    return ok(res, 200, {
      premium: req.user.premium === true,
      subscriptionStatus: req.user.subscriptionStatus || null,
      premiumExpiresAt: req.user.premiumExpiresAt || null,
      cancelAtPeriodEnd: req.user.cancelAtPeriodEnd === true,
      payments: legacyPayments,
      transactions: history,
    });
  } catch (error) {
    return fail(res, 500, error.message);
  }
};

// GET /api/stripe/payments — admin only.
// Merges the transactions ledger (subscription era) with any legacy
// one-time payment records, mapped into one stable shape.
export const getAllPayments = async (req, res) => {
  try {
    const { transactions, payments } = getCollections();
    const search = req.query.search ? String(req.query.search) : "";
    const query = {};
    if (search) {
      const rx = { $regex: search, $options: "i" };
      query.$or = [
        { email: rx },
        { vendorName: rx },
        { stripeSessionId: rx },
        { stripeSubscriptionId: rx },
        { stripeEventId: rx },
      ];
    }
    const [txDocs, legacyDocs] = await Promise.all([
      transactions.find(query).sort({ createdAt: -1 }).limit(300).toArray(),
      payments.find({
        ...(search
          ? { $or: [{ email: { $regex: search, $options: "i" } }, { vendorName: { $regex: search, $options: "i" } }, { stripeSessionId: { $regex: search, $options: "i" } }] }
          : {}),
      }).sort({ createdAt: -1 }).limit(300).toArray(),
    ]);
    const mapTx = async (t) => {
      const u = t.userId ? await findAuthUserById(t.userId) : null;
      return {
        _id: t._id,
        userId: t.userId,
        email: t.email || u?.email || "",
        vendorName: t.vendorName || u?.name || "",
        stripeSessionId: t.stripeSessionId || "",
        stripeSubscriptionId: t.stripeSubscriptionId || null,
        stripeEventId: t.stripeEventId || null,
        stripePaymentIntentId: t.stripePaymentIntentId || null,
        priceId: t.priceId || null,
        amount: t.amount ?? 0,
        currency: t.currency || "usd",
        status: t.status || t.type,
        type: t.type,
        createdAt: t.createdAt,
        verifiedAt: t.processedAt || t.createdAt,
        premiumActive: u ? isPremiumActive(u) : false,
      };
    };
    const mapped = await Promise.all(txDocs.map(mapTx));
    const legacyMapped = legacyDocs.map((p) => ({
      ...p,
      type: "legacy_one_time_payment",
      stripeSubscriptionId: null,
      stripeEventId: null,
    }));
    const all = [...mapped, ...legacyMapped].sort(
      (a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0)
    );
    return ok(res, 200, all.slice(0, 300));
  } catch (error) {
    return fail(res, 500, error.message);
  }
};
