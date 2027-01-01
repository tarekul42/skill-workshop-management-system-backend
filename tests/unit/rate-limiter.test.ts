import { describe, expect, it } from "bun:test";
import express from "express";
import request from "supertest";
import { resolveRateLimitConfig } from "../../src/app/config/env";
import {
  createRateLimiter,
  RATE_LIMITS,
} from "../../src/app/utils/rateLimiter";

describe("resolveRateLimitConfig", () => {
  it("defaults public catalog to 300/min, writes strict at 10, general 600", () => {
    expect(resolveRateLimitConfig({})).toEqual({
      RATE_LIMIT_PUBLIC_PER_MIN: 300,
      RATE_LIMIT_PUBLIC_WRITE_PER_MIN: 10,
      RATE_LIMIT_GENERAL_PER_MIN: 600,
    });
  });

  it("parses operator overrides", () => {
    expect(
      resolveRateLimitConfig({
        RATE_LIMIT_PUBLIC_PER_MIN: "600",
        RATE_LIMIT_PUBLIC_WRITE_PER_MIN: "5",
        RATE_LIMIT_GENERAL_PER_MIN: "1200",
      }),
    ).toEqual({
      RATE_LIMIT_PUBLIC_PER_MIN: 600,
      RATE_LIMIT_PUBLIC_WRITE_PER_MIN: 5,
      RATE_LIMIT_GENERAL_PER_MIN: 1200,
    });
  });

  it("rejects invalid and out-of-range values at boot", () => {
    expect(() =>
      resolveRateLimitConfig({ RATE_LIMIT_PUBLIC_PER_MIN: "0" }),
    ).toThrow();
    expect(() =>
      resolveRateLimitConfig({ RATE_LIMIT_PUBLIC_PER_MIN: "abc" }),
    ).toThrow();
    expect(() =>
      resolveRateLimitConfig({ RATE_LIMIT_PUBLIC_PER_MIN: "10001" }),
    ).toThrow();
    expect(() =>
      resolveRateLimitConfig({ RATE_LIMIT_PUBLIC_WRITE_PER_MIN: "1001" }),
    ).toThrow();
    expect(() =>
      resolveRateLimitConfig({ RATE_LIMIT_GENERAL_PER_MIN: "20001" }),
    ).toThrow();
  });

  it("rejects a general limit below the public limit (silent re-cap)", () => {
    expect(() =>
      resolveRateLimitConfig({
        RATE_LIMIT_PUBLIC_PER_MIN: "600",
        RATE_LIMIT_GENERAL_PER_MIN: "100",
      }),
    ).toThrow(/silently re-cap/);
  });
});

describe("RATE_LIMITS table", () => {
  it("keeps sensitive-operation limits strict and unchanged", () => {
    // Pinned: loosening auth/OTP/strict/IPN/metrics must be a
    // deliberate change to this test, not a drive-by.
    expect(RATE_LIMITS.auth).toMatchObject({
      windowMs: 15 * 60 * 1000,
      max: 15,
    });
    expect(RATE_LIMITS.strict).toMatchObject({
      windowMs: 15 * 60 * 1000,
      max: 10,
    });
    expect(RATE_LIMITS.ipn).toMatchObject({
      windowMs: 15 * 60 * 1000,
      max: 60,
    });
    expect(RATE_LIMITS.adminCrud.max).toBe(100);
    expect(RATE_LIMITS.stats.max).toBe(100);
    expect(RATE_LIMITS.metrics.max).toBe(10);
    expect(RATE_LIMITS.health.max).toBe(20);
  });

  it("gives cached catalog GETs headroom and keeps writes strict", () => {
    expect(RATE_LIMITS.public.windowMs).toBe(60 * 1000);
    expect(RATE_LIMITS.public.max).toBeGreaterThanOrEqual(300);
    expect(RATE_LIMITS.publicWrite.max).toBeLessThanOrEqual(10);
    // generalLimiter stacks in front of every /api route.
    expect(RATE_LIMITS.general.max).toBeGreaterThanOrEqual(
      RATE_LIMITS.public.max,
    );
  });
});

const appWithLimiter = (max: number, enabled = true) => {
  const app = express();
  app.set("trust proxy", 1);
  app.get(
    "/catalog",
    createRateLimiter({
      prefix: "rl:test:",
      windowMs: 60 * 1000,
      max,
      message: { status: 429, message: "Too many requests, please try again later." },
      store: null, // in-memory; no Redis in unit tests
      enabled,
    }),
    (_req, res) => res.status(200).json({ ok: true }),
  );
  return app;
};

describe("createRateLimiter behavior", () => {
  it("allows up to the limit, then 429s with the existing shape + headers", async () => {
    const app = appWithLimiter(3);
    for (let i = 0; i < 3; i++) {
      const res = await request(app).get("/catalog");
      expect(res.status).toBe(200);
    }
    const blocked = await request(app).get("/catalog");
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({
      status: 429,
      message: "Too many requests, please try again later.",
    });
    // standardHeaders: true, legacyHeaders: false
    expect(
      Object.keys(blocked.headers).some((h) => h.startsWith("ratelimit")),
    ).toBe(true);
    expect(blocked.headers["x-ratelimit-limit"]).toBeUndefined();
  });

  it("keys buckets per IP+path (a different path is unaffected)", async () => {
    const app = express();
    const limiter = createRateLimiter({
      prefix: "rl:test:",
      windowMs: 60 * 1000,
      max: 1,
      message: { status: 429, message: "Too many requests, please try again later." },
      store: null,
      enabled: true,
    });
    app.get("/a", limiter, (_req, res) => res.json({ ok: true }));
    app.get("/b", limiter, (_req, res) => res.json({ ok: true }));
    expect((await request(app).get("/a")).status).toBe(200);
    expect((await request(app).get("/a")).status).toBe(429);
    expect((await request(app).get("/b")).status).toBe(200);
  });

  it("bypasses entirely when disabled (NODE_ENV=test behavior)", async () => {
    const app = appWithLimiter(1, false);
    for (let i = 0; i < 5; i++) {
      expect((await request(app).get("/catalog")).status).toBe(200);
    }
  });
});
