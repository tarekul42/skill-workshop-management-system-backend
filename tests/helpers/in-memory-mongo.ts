/**
 * Shared helpers for suites that run against an in-memory MongoDB.
 *
 * Availability is probed once in tests/setup.ts (bunfig preload). When the
 * in-memory mongod binary cannot start on this machine, suites use
 * `describe.skipIf(!inMemoryMongoAvailable)` to skip cleanly instead of
 * timing out in beforeAll. When Mongo is available (including CI) nothing
 * is skipped.
 */
export const inMemoryMongoAvailable =
  process.env.TEST_IN_MEMORY_MONGO !== "unavailable";

/**
 * Stop an in-memory Mongo server without letting teardown crash when setup
 * failed before the server was created (or the server already died).
 */
export const stopInMemoryMongo = async (
  server: { stop: () => Promise<boolean> } | null | undefined,
): Promise<void> => {
  if (!server) return;
  try {
    await server.stop();
  } catch (error) {
    // eslint-disable-next-line no-console -- test harness diagnostics, before app logger exists
    console.warn(
      `[test teardown] in-memory Mongo stop failed (ignored): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
};
