import express from "express";
import {
  createSubscriptionCheckout,
  createCheckoutSession,
  verifyPayment,
  getMyPaymentStatus,
  getMySubscription,
  cancelSubscription,
  getAllPayments,
} from "../controllers/stripeController.js";
import authorizeRoles from "../middleware/authorizeRoles.js";

const router = express.Router();

// Router is mounted behind `authenticate` in server.js.
// The webhook lives in server.js (raw body, no auth) — see handleStripeWebhook.

router.post("/create-subscription-checkout", authorizeRoles("vendor"), createSubscriptionCheckout);
router.post("/create-checkout-session", authorizeRoles("vendor"), createCheckoutSession);
router.post("/verify-payment", authorizeRoles("vendor"), verifyPayment);
router.post("/cancel-subscription", authorizeRoles("vendor"), cancelSubscription);
router.get("/subscription", authorizeRoles("vendor"), getMySubscription);
router.get("/payment-status", authorizeRoles("vendor"), getMyPaymentStatus);
router.get("/my-payments", authorizeRoles("vendor"), getMyPaymentStatus);
router.get("/payments", authorizeRoles("admin"), getAllPayments);

export default router;
