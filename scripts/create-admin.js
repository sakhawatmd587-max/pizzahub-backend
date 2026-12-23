// Standalone admin bootstrap:  npm run create-admin
// Reads ADMIN_EMAIL / ADMIN_PASSWORD (and optional ADMIN_NAME) from the
// server environment / .env, connects to MongoDB and runs the same
// ensureAdmin() logic the server executes on startup.
import "dotenv/config";
import { connectDB } from "../config/db.js";
import createAuth from "../config/auth.js";
import { ensureAdmin } from "../utils/adminBootstrap.js";

try {
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
    console.error(
      "ADMIN_EMAIL=nababm422@gmail.com ADMIN_PASSWORD=12194547 npm run create-admin"
    );
    process.exit(1);
  }
  const db = await connectDB();
  const auth = createAuth(db);
  const result = await ensureAdmin(auth);
  process.exit(result.status === "ok" ? 0 : 1);
} catch (error) {
  console.error("Admin creation failed:", error?.message || error);
  process.exit(1);
}
