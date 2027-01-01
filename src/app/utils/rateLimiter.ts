import type { NextFunction, Request, Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { redisClient } from "../config/redis.config.js";

import envVariables from "../config/env.js";

export interface RateLimiterOptions {
  prefix: string;
  windowMs: number;
  max: number;
  message: object;
  skipHealth?: boolean;
  /**
   * Defaults to the shared Redis store. Pass `null` for the in-memory
   * store (tests), or a store instance to override.
   */
  store?: InstanceType<typeof RedisStore> | null;
  /** Defaults to bypassing in NODE_ENV=test, as before. */
  enabled?: boolean;
}

const redisStore = (prefix: string) =>
  new RedisStore({
    sendCommand: async (...args: string[]) => {
      if (redisClient.isOpen) {
        return await redisClient.sendCommand(args);
      }

      // Return neutral values for library initialization/execution if closed
      if (args[0] === "SCRIPT" && args[1] === "LOAD") {
        return "0000000000000000000000000000000000000000";
      }

      throw new Error("Redis client is not connected");
    },
    prefix,
  });

/**
 * Builds one limiter. Keying is IP + path for every limiter: buckets
 * are per endpoint (route limiters see the in-router path, so e.g.
 * each workshop slug gets its own bucket), and `trust proxy: 1` in
 * app.ts makes req.ip the client IP behind a single proxy hop
 * (Railway). If another proxy layer is added in front (e.g.
 * Cloudflare -> Railway), trust proxy must be raised to match or all
 * clients collapse into the nearest proxy's bucket.
 *
 * `passOnStoreError` keeps the API up when Redis is down: requests
 * pass unlimited rather than 500ing (the catalog cache fails open the
 * same way), at the cost of no limiting during a Redis outage.
 */
export const createRateLimiter = ({
  prefix,
  windowMs,
  max,
  message,
  skipHealth = true,
  store,
  enabled,
}: RateLimiterOptions) => {
  const isEnabled = enabled ?? envVariables.NODE_ENV !== "test";
  if (!isEnabled) {
    return (req: Request, res: Response, next: NextFunction) => next();
  }

  return rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) =>
      `${ipKeyGenerator(req.ip || "")}:${req.path}`,
    ...(store === null ? {} : { store: store ?? redisStore(prefix) }),
    windowMs,
    max,
    message,
    skip: (req) => skipHealth && req.originalUrl.includes("/health"),
    passOnStoreError: true,
  });
};

const tooMany = (message: string) => ({ status: 429, message });

/**
 * Limiter table (window / max per IP+path). Exported so tests can pin
 * the strict limits (auth/OTP/…) against accidental loosening.
 *
 * Only general/public/publicWrite are env-configurable (see
 * resolveRateLimitConfig in config/env.ts for the reasoning); the
 * sensitive-operation limits stay hardcoded and strict.
 */
export const RATE_LIMITS = {
  // Stacks in front of every /api route; must stay >= public or it
  // silently re-caps the catalog (enforced at boot in env config).
  general: {
    prefix: "rl:general:",
    windowMs: 1 * 60 * 1000,
    max: envVariables.RATE_LIMIT.RATE_LIMIT_GENERAL_PER_MIN,
    message: tooMany("Too many requests, please try again later."),
  },
  health: {
    prefix: "rl:health:",
    windowMs: 1 * 60 * 1000,
    max: 20,
    message: tooMany(
      "Too many health check requests, please try again later.",
    ),
    skipHealth: false,
  },
  auth: {
    prefix: "rl:auth:",
    windowMs: 15 * 60 * 1000,
    max: 15,
    message: tooMany("Too many attempts, please try again later."),
  },
  strict: {
    prefix: "rl:strict:",
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: tooMany(
      "Too many attempts on this sensitive operation, please try again later.",
    ),
  },
  adminCrud: {
    prefix: "rl:admin:",
    windowMs: 15 * 60 * 1000,
    max: 100,
    message: tooMany("Too many requests, please try again later."),
  },
  ipn: {
    prefix: "rl:ipn:",
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: tooMany("Too many IPN requests, please try again later."),
  },
  stats: {
    prefix: "rl:stats:",
    windowMs: 15 * 60 * 1000,
    max: 100,
    message: tooMany("Too many requests, please try again later."),
  },
  // Cached public catalog GETs (workshops/categories/levels/reviews).
  // Was 10/min, which 429'd NAT-shared and frontend-prefetch traffic.
  public: {
    prefix: "rl:public:",
    windowMs: 1 * 60 * 1000,
    max: envVariables.RATE_LIMIT.RATE_LIMIT_PUBLIC_PER_MIN,
    message: tooMany("Too many requests, please try again later."),
  },
  // Public writes (contact form, payment gateway callbacks): spam /
  // abuse surface, kept at the previous strict 10/min by default.
  publicWrite: {
    prefix: "rl:public-write:",
    windowMs: 1 * 60 * 1000,
    max: envVariables.RATE_LIMIT.RATE_LIMIT_PUBLIC_WRITE_PER_MIN,
    message: tooMany("Too many requests, please try again later."),
  },
  metrics: {
    prefix: "rl:metrics:",
    windowMs: 1 * 60 * 1000,
    max: 10,
    message: tooMany("Too many metrics requests, please try again later."),
  },
} as const;

const generalLimiter = createRateLimiter(RATE_LIMITS.general);
const healthLimiter = createRateLimiter(RATE_LIMITS.health);
const authLimiter = createRateLimiter(RATE_LIMITS.auth);
const strictLimiter = createRateLimiter(RATE_LIMITS.strict);
const adminCrudLimiter = createRateLimiter(RATE_LIMITS.adminCrud);
const ipnLimiter = createRateLimiter(RATE_LIMITS.ipn);
const statsLimiter = createRateLimiter(RATE_LIMITS.stats);
const publicLimiter = createRateLimiter(RATE_LIMITS.public);
const publicWriteLimiter = createRateLimiter(RATE_LIMITS.publicWrite);
const metricsLimiter = createRateLimiter(RATE_LIMITS.metrics);

export {
  adminCrudLimiter,
  authLimiter,
  generalLimiter,
  healthLimiter,
  ipnLimiter,
  metricsLimiter,
  publicLimiter,
  publicWriteLimiter,
  statsLimiter,
  strictLimiter,
};
