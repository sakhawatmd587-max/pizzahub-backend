import { getDB } from "../config/db.js";

const getCollections = () => {
  const db = getDB();

  return {
    // Legacy PizzaHub menu collection (existing CRUD preserved at /api/menu)
    menuItems: db.collection("menuItems"),
    // Marketplace collections
    products: db.collection("products"),
    orders: db.collection("orders"),
    payments: db.collection("payments"),
    transactions: db.collection("transactions"),
    // Better Auth's Mongo adapter stores users in the `user` collection and
    // credential/OAuth logins in `account`.
    // `users` is kept as an alias pointing at the same collection so app
    // code never creates a second, divergent user collection.
    authUsers: db.collection("user"),
    users: db.collection("user"),
    authAccounts: db.collection("account"),
  };
};

export { getCollections };
