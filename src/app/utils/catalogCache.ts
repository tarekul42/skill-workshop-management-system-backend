import { redisClient } from "../config/redis.config.js";
import logger from "./logger.js";

/**
 * Fail-open, fail-fast Redis cache for public, unauthenticated catalog
 * reads (workshops, categories, levels) and admin stats.
 *
 * Rules:
 * - Only cache responses that are identical for every visitor. Never use
 *   this for authenticated or user-specific data.
 * - Redis being down, disconnected, or returning garbage must never break
 *   or stall a request: reads fall through to MongoDB and writes are
 *   best-effort.
 * - Fail FAST, not just open: node-redis queues commands while it
 *   reconnects and only rejects them after its ~10s command deadline, so
 *   a Redis outage used to add ~10s to every catalog request (measured in
 *   the 2027-01-02 load test). Two guards prevent that:
 *   1. Skip Redis entirely unless the client isReady (connected AND
 *      able to accept commands). isOpen alone stays true while
 *      reconnecting, which is exactly the stall case.
 *   2. Race every command against a short timeout, covering a client
 *      that is ready but slow/hung. A timed-out command may still land
 *      later; for reads that is harmless, for writes/invalidation the
 *      short TTL is the backstop.
 * - Invalidation uses SCAN (never KEYS) and is also best-effort; the short
 *   TTL bounds staleness if an invalidation is missed.
 */

/**
 * Cache commands normally complete in well under 5ms on a healthy Redis.
 * 150ms is generous headroom for a loaded instance while keeping a Redis
 * outage from adding more than ~150ms to a request.
 */
export const CACHE_COMMAND_TIMEOUT_MS = 150;

export interface CatalogCacheClient {
  isOpen: boolean;
  isReady: boolean;
  get: (key: string) => Promise<string | null>;
  set: (
    key: string,
    value: string,
    options: { EX: number },
  ) => Promise<unknown>;
  del: (keys: string[]) => Promise<unknown>;
  scanIterator: (options: {
    MATCH: string;
    COUNT: number;
  }) => AsyncIterable<string | string[]>;
}

const defaultClient = redisClient as unknown as CatalogCacheClient;

const isUsable = (client: CatalogCacheClient): boolean =>
  client.isOpen && client.isReady;

const withTimeout = async <T>(
  operation: Promise<T>,
  timeoutMs: number = CACHE_COMMAND_TIMEOUT_MS,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`cache command timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Builds a stable cache key from query params: keys are sorted so
 * ?page=1&limit=10 and ?limit=10&page=1 share one entry instead of two.
 */
export const buildCatalogCacheKey = (
  prefix: string,
  query: Record<string, string>,
): string => {
  const sorted = Object.keys(query)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(query[key])}`)
    .join("&");
  return sorted ? `${prefix}:${sorted}` : prefix;
};

export const getCachedCatalog = async <T>(
  key: string,
  client: CatalogCacheClient = defaultClient,
): Promise<T | null> => {
  if (!isUsable(client)) return null;
  try {
    const cached = await withTimeout(client.get(key));
    if (!cached) return null;
    return JSON.parse(cached) as T;
  } catch (err) {
    logger.warn({ msg: "Catalog cache read failed, falling through to DB", err });
    return null;
  }
};

export const setCachedCatalog = async (
  key: string,
  value: unknown,
  ttlSeconds: number,
  client: CatalogCacheClient = defaultClient,
): Promise<void> => {
  if (!isUsable(client)) return;
  try {
    await withTimeout(client.set(key, JSON.stringify(value), { EX: ttlSeconds }));
  } catch (err) {
    logger.warn({ msg: "Catalog cache write failed", err });
  }
};

/**
 * Deletes every key matching a pattern (e.g. "workshops:*") via SCAN.
 * Best-effort and time-bounded: a mutation must never hang on a sick
 * Redis; failures are logged and the entry TTL bounds staleness.
 */
export const invalidateCatalogCache = async (
  pattern: string,
  client: CatalogCacheClient = defaultClient,
): Promise<number> => {
  if (!isUsable(client)) return 0;
  const invalidate = async (): Promise<number> => {
    const keys: string[] = [];
    for await (const key of client.scanIterator({
      MATCH: pattern,
      COUNT: 100,
    })) {
      if (Array.isArray(key)) {
        keys.push(...key);
      } else {
        keys.push(key);
      }
    }
    if (keys.length > 0) {
      await client.del(keys);
      logger.info({
        msg: `Invalidated ${keys.length} catalog cache keys (${pattern})`,
      });
    }
    return keys.length;
  };
  try {
    // Invalidation scans many keys, so allow more than a single command.
    return await withTimeout(invalidate(), CACHE_COMMAND_TIMEOUT_MS * 4);
  } catch (err) {
    logger.warn({ msg: "Catalog cache invalidation failed", err });
    return 0;
  }
};
