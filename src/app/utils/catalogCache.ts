import { redisClient } from "../config/redis.config.js";
import logger from "./logger.js";

/**
 * Fail-open Redis cache for public, unauthenticated catalog reads
 * (workshops, categories, levels).
 *
 * Rules:
 * - Only cache responses that are identical for every visitor. Never use
 *   this for authenticated or user-specific data.
 * - Redis being down, disconnected, or returning garbage must never break
 *   a request: reads fall through to MongoDB and writes are best-effort.
 *   When the client is not connected we skip Redis entirely instead of
 *   letting node-redis queue commands until it reconnects.
 * - Invalidation uses SCAN (never KEYS) and is also best-effort; the short
 *   TTL is the backstop if an invalidation is missed.
 */

export interface CatalogCacheClient {
  isOpen: boolean;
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
  if (!client.isOpen) return null;
  try {
    const cached = await client.get(key);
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
  if (!client.isOpen) return;
  try {
    await client.set(key, JSON.stringify(value), { EX: ttlSeconds });
  } catch (err) {
    logger.warn({ msg: "Catalog cache write failed", err });
  }
};

/**
 * Deletes every key matching a pattern (e.g. "workshops:*") via SCAN.
 * Best-effort: failures are logged, and the entry TTL bounds staleness.
 */
export const invalidateCatalogCache = async (
  pattern: string,
  client: CatalogCacheClient = defaultClient,
): Promise<number> => {
  if (!client.isOpen) return 0;
  try {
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
  } catch (err) {
    logger.warn({ msg: "Catalog cache invalidation failed", err });
    return 0;
  }
};
