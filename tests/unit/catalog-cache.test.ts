import { describe, expect, it } from "bun:test";
import {
  buildCatalogCacheKey,
  getCachedCatalog,
  invalidateCatalogCache,
  setCachedCatalog,
  type CatalogCacheClient,
} from "../../src/app/utils/catalogCache";

const makeFakeClient = (
  overrides: Partial<CatalogCacheClient> = {},
): CatalogCacheClient & { store: Map<string, string> } => {
  const store = new Map<string, string>();
  return {
    store,
    isOpen: true,
    isReady: true,
    get: async (key) => store.get(key) ?? null,
    set: async (key, value) => {
      store.set(key, value);
      return "OK";
    },
    del: async (keys) => {
      keys.forEach((key) => store.delete(key));
      return keys.length;
    },
    scanIterator: async function* ({ MATCH }) {
      const prefix = MATCH.replace(/\*$/, "");
      for (const key of [...store.keys()]) {
        if (key.startsWith(prefix)) yield key;
      }
    },
    ...overrides,
  };
};

describe("catalogCache", () => {
  it("builds stable keys regardless of query param order", () => {
    expect(
      buildCatalogCacheKey("workshops:list", { page: "1", limit: "10" }),
    ).toBe(
      buildCatalogCacheKey("workshops:list", { limit: "10", page: "1" }),
    );
    expect(buildCatalogCacheKey("categories:list", {})).toBe(
      "categories:list",
    );
    expect(
      buildCatalogCacheKey("workshops:list", { searchTerm: "a b&c" }),
    ).toContain("searchTerm=a%20b%26c");
  });

  it("round-trips a cached value (hit) and returns null on miss", async () => {
    const client = makeFakeClient();
    expect(await getCachedCatalog("workshops:list", client)).toBeNull();

    await setCachedCatalog("workshops:list", { data: [1, 2] }, 60, client);
    expect(await getCachedCatalog("workshops:list", client)).toEqual({
      data: [1, 2],
    });
  });

  it("fails open when Redis errors on read or write", async () => {
    const client = makeFakeClient({
      get: async () => {
        throw new Error("redis down");
      },
      set: async () => {
        throw new Error("redis down");
      },
    });
    expect(await getCachedCatalog("k", client)).toBeNull();
    // Must not throw.
    await setCachedCatalog("k", { data: [] }, 60, client);
  });

  it("fails open on corrupt cached JSON", async () => {
    const client = makeFakeClient();
    client.store.set("k", "not-json{");
    expect(await getCachedCatalog("k", client)).toBeNull();
  });

  it("skips Redis entirely when the client is not connected", async () => {
    let touched = false;
    const client = makeFakeClient({
      isOpen: false,
      get: async () => {
        touched = true;
        return null;
      },
    });
    expect(await getCachedCatalog("k", client)).toBeNull();
    await setCachedCatalog("k", {}, 60, client);
    expect(await invalidateCatalogCache("workshops:*", client)).toBe(0);
    expect(touched).toBe(false);
  });

  it("invalidates only keys matching the pattern", async () => {
    const client = makeFakeClient();
    await setCachedCatalog("workshops:list:page=1", {}, 60, client);
    await setCachedCatalog("workshops:detail:abc", {}, 60, client);
    await setCachedCatalog("categories:list", {}, 60, client);

    const deleted = await invalidateCatalogCache("workshops:*", client);

    expect(deleted).toBe(2);
    expect(await getCachedCatalog("workshops:list:page=1", client)).toBeNull();
    expect(await getCachedCatalog("categories:list", client)).toEqual({});
  });

  it("skips Redis when open but not ready (reconnecting stall case)", async () => {
    let touched = false;
    const client = makeFakeClient({
      isOpen: true,
      isReady: false,
      get: async () => {
        touched = true;
        return null;
      },
      set: async () => {
        touched = true;
        return "OK";
      },
    });
    expect(await getCachedCatalog("k", client)).toBeNull();
    await setCachedCatalog("k", {}, 60, client);
    expect(await invalidateCatalogCache("workshops:*", client)).toBe(0);
    expect(touched).toBe(false);
  });

  it("fails fast when Redis is ready but hangs (timeout race)", async () => {
    const hang = () =>
      new Promise<never>((resolve) => {
        const timer = setTimeout(() => resolve(undefined as never), 60_000) as
          ReturnType<typeof setTimeout> & { unref?: () => void };
        timer.unref?.();
      });
    const client = makeFakeClient({
      get: hang,
      set: hang,
      scanIterator: async function* () {
        await hang();
        yield "workshops:list";
      },
    });
    const start = Date.now();
    expect(await getCachedCatalog("k", client)).toBeNull();
    await setCachedCatalog("k", {}, 60, client);
    expect(await invalidateCatalogCache("workshops:*", client)).toBe(0);
    // 150ms read + 150ms write + 600ms invalidation budget, with slack.
    // The bug this guards against waited ~10s per command.
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it("invalidation failure is best-effort, never throws", async () => {
    const client = makeFakeClient({
      scanIterator: () => {
        throw new Error("redis down");
      },
    });
    expect(await invalidateCatalogCache("workshops:*", client)).toBe(0);
  });
});
