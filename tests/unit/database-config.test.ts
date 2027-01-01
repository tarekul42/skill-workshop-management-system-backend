import { describe, expect, it } from "bun:test";
import { buildMongooseConnectOptions } from "../../src/app/config/database.config";
import {
  parseIpFamilyEnv,
  parsePositiveIntEnv,
} from "../../src/app/config/env";

describe("database pool config", () => {
  it("parsePositiveIntEnv returns the default when unset or empty", () => {
    expect(parsePositiveIntEnv("DB_MAX_POOL_SIZE", undefined, 20)).toBe(20);
    expect(parsePositiveIntEnv("DB_MAX_POOL_SIZE", "", 20)).toBe(20);
    expect(parsePositiveIntEnv("DB_MAX_POOL_SIZE", "  ", 20)).toBe(20);
  });

  it("parsePositiveIntEnv parses a valid value", () => {
    expect(parsePositiveIntEnv("DB_MAX_POOL_SIZE", "50", 20)).toBe(50);
  });

  it("parsePositiveIntEnv throws on invalid values instead of guessing", () => {
    expect(() => parsePositiveIntEnv("DB_MAX_POOL_SIZE", "abc", 20)).toThrow(
      "DB_MAX_POOL_SIZE must be a positive integer",
    );
    expect(() => parsePositiveIntEnv("DB_MAX_POOL_SIZE", "0", 20)).toThrow();
    expect(() => parsePositiveIntEnv("DB_MAX_POOL_SIZE", "-5", 20)).toThrow();
    expect(() => parsePositiveIntEnv("DB_MAX_POOL_SIZE", "2.5", 20)).toThrow();
  });

  it("parseIpFamilyEnv accepts only 4 or 6", () => {
    expect(parseIpFamilyEnv(undefined)).toBeUndefined();
    expect(parseIpFamilyEnv("4")).toBe(4);
    expect(parseIpFamilyEnv("6")).toBe(6);
    expect(() => parseIpFamilyEnv("5")).toThrow(
      "DB_IP_FAMILY must be 4 or 6",
    );
  });

  it("buildMongooseConnectOptions maps env config to driver options", () => {
    expect(
      buildMongooseConnectOptions({
        DB_MAX_POOL_SIZE: 20,
        DB_MIN_POOL_SIZE: 2,
        DB_SERVER_SELECTION_TIMEOUT_MS: 5_000,
        DB_SOCKET_TIMEOUT_MS: 45_000,
        DB_IP_FAMILY: undefined,
      }),
    ).toEqual({
      maxPoolSize: 20,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 5_000,
      socketTimeoutMS: 45_000,
    });

    expect(
      buildMongooseConnectOptions({
        DB_MAX_POOL_SIZE: 50,
        DB_MIN_POOL_SIZE: 5,
        DB_SERVER_SELECTION_TIMEOUT_MS: 10_000,
        DB_SOCKET_TIMEOUT_MS: 60_000,
        DB_IP_FAMILY: 4,
      }).family,
    ).toBe(4);
  });
});
