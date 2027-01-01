import { describe, expect, it } from "bun:test";
import { normalizePagination } from "../../src/app/utils/pagination";

describe("normalizePagination", () => {
  it("caps limit at 100 like QueryBuilder.paginate()", () => {
    expect(normalizePagination(1, 100_000)).toEqual({
      page: 1,
      limit: 100,
      skip: 0,
    });
    expect(normalizePagination("2", "500")).toEqual({
      page: 2,
      limit: 100,
      skip: 100,
    });
  });

  it("falls back to page 1 and the default limit for invalid input", () => {
    expect(normalizePagination(undefined, undefined)).toEqual({
      page: 1,
      limit: 10,
      skip: 0,
    });
    expect(normalizePagination(-3, 0)).toEqual({
      page: 1,
      limit: 10,
      skip: 0,
    });
    expect(normalizePagination("abc", "xyz", 20)).toEqual({
      page: 1,
      limit: 20,
      skip: 0,
    });
    expect(normalizePagination(Number.NaN, Number.NaN)).toEqual({
      page: 1,
      limit: 10,
      skip: 0,
    });
  });

  it("never produces a negative skip", () => {
    expect(normalizePagination(-5, -5).skip).toBe(0);
  });

  it("passes through valid values and floors fractions", () => {
    expect(normalizePagination(3, 25)).toEqual({
      page: 3,
      limit: 25,
      skip: 50,
    });
    expect(normalizePagination(1.9, 10.9)).toEqual({
      page: 1,
      limit: 10,
      skip: 0,
    });
  });
});
