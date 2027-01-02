import { describe, expect, it } from "bun:test";
import { parseCookieSameSite } from "../../src/app/config/env";

describe("parseCookieSameSite", () => {
  it("defaults to none in production (cross-site frontend/API)", () => {
    expect(parseCookieSameSite(undefined, "production")).toBe("none");
    expect(parseCookieSameSite("", "production")).toBe("none");
  });

  it("defaults to lax outside production", () => {
    expect(parseCookieSameSite(undefined, "development")).toBe("lax");
    expect(parseCookieSameSite(undefined, "test")).toBe("lax");
    expect(parseCookieSameSite(undefined, undefined)).toBe("lax");
  });

  it("explicit env value always wins", () => {
    expect(parseCookieSameSite("lax", "production")).toBe("lax");
    expect(parseCookieSameSite("strict", "production")).toBe("strict");
    expect(parseCookieSameSite("NONE", "development")).toBe("none");
  });

  it("invalid value falls back to the environment default", () => {
    expect(parseCookieSameSite("bogus", "production")).toBe("none");
    expect(parseCookieSameSite("bogus", "development")).toBe("lax");
  });
});
