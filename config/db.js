import { MongoClient, ServerApiVersion } from "mongodb";
import dns from "node:dns";

// Optional: some local ISP DNS resolvers fail Node's SRV lookups for
// mongodb+srv:// URIs. Set DNS_SERVERS=8.8.8.8,1.1.1.1 locally if needed.
// Leave unset in production.
if (process.env.DNS_SERVERS) {
  dns.promises.setServers(process.env.DNS_SERVERS.split(",").map((s) => s.trim()));
}

// One reusable MongoClient for the whole process.
// The connection promise is cached so concurrent callers share a single
// connection attempt, and the client is never closed per-request
// (closing it caused MongoTopologyClosedError after deploys).
let client = null;
let connectPromise = null;
let db = null;

const getClient = () => {
  if (!client) {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error("MONGODB_URI is not set");
    client = new MongoClient(uri, {
      serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
      },
      maxPoolSize: 10,
      minPoolSize: 0,
      serverSelectionTimeoutMS: 10000,
    });
  }
  return client;
};

const connectDB = async () => {
  if (db) return db;
  if (!connectPromise) {
    connectPromise = (async () => {
      const c = getClient();
      await c.connect();
      const connectedDb = c.db(process.env.DB_NAME || "pizzahub");
      await connectedDb.command({ ping: 1 });
      console.log("MongoDB Connected Successfully!");
      return connectedDb;
    })();
  }
  try {
    db = await connectPromise;
    return db;
  } catch (error) {
    // Allow a later retry instead of caching a rejected promise forever.
    connectPromise = null;
    console.error("MongoDB Connection Failed:", error);
    throw error;
  }
};

const getDB = () => {
  if (!db) {
    throw new Error("Database is not connected");
  }
  return db;
};

const getClientInstance = () => getClient();

export { connectDB, getDB, getClientInstance };
