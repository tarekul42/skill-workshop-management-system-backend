import type { ConnectOptions } from "mongoose";
import envVariables from "./env.js";

/**
 * Explicit Mongoose connection options (previously driver defaults:
 * maxPoolSize 100, 30s server selection, no socket timeout).
 * Values are env-configurable via DB_* variables; see env.ts for the
 * defaults and sizing rationale. Kept as a builder so tests can assert
 * the exact options handed to mongoose.connect().
 */
export const buildMongooseConnectOptions = (
  db: typeof envVariables.DB = envVariables.DB,
): ConnectOptions => ({
  maxPoolSize: db.DB_MAX_POOL_SIZE,
  minPoolSize: db.DB_MIN_POOL_SIZE,
  serverSelectionTimeoutMS: db.DB_SERVER_SELECTION_TIMEOUT_MS,
  socketTimeoutMS: db.DB_SOCKET_TIMEOUT_MS,
  ...(db.DB_IP_FAMILY !== undefined && { family: db.DB_IP_FAMILY }),
});
