import Stripe from "stripe";

let stripeClient = null;

export const getStripe = () => {
  if (!stripeClient) {
    if (!process.env.STRIPE_SECRET_KEY) {
      throw new Error("STRIPE_SECRET_KEY is not configured on the server");
    }
    stripeClient = new Stripe(process.env.STRIPE_SECRET_KEY);
  }
  return stripeClient;
};

// Vendor Premium is a recurring subscription sold through YOUR OWN
// Stripe product. Create a product with a recurring (monthly/yearly)
// price in the Stripe Dashboard, then set its price id:
//
//   STRIPE_PREMIUM_PRICE_ID=price_xxxxxxxxxxxx
//
// in the server .env (STRIPE_PRICE_ID is accepted as a legacy alias).
// There is deliberately no hard-coded fallback: a price id from
// another Stripe account always fails with "No such price".
export const getStripePriceId = () => {
  const priceId = process.env.STRIPE_PREMIUM_PRICE_ID || process.env.STRIPE_PRICE_ID;
  if (!priceId) {
    throw new Error(
      "STRIPE_PREMIUM_PRICE_ID is not configured on the server. Create a recurring-price product in your Stripe Dashboard and set STRIPE_PREMIUM_PRICE_ID=price_… in the server .env"
    );
  }
  return priceId;
};

export const getWebhookSecret = () => process.env.STRIPE_WEBHOOK_SECRET || null;
