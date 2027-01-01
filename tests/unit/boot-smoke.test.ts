import { afterAll, describe, expect, it } from "bun:test";

/**
 * Boot smoke test: import the real app and BullMQ queue/worker modules
 * with NO mocks.
 *
 * Regression guard for the BullMQ 6 boot crash (2027-01-02 load test):
 * bullmq made `ioredis` an optional peer, it was missing from
 * package.json, and `new Queue()` at import time threw — the server
 * could not start from a clean install while the mocked test suite
 * stayed green. If a future dependency upgrade drops a runtime peer
 * again, this import fails here instead of on deploy.
 *
 * No Redis/Mongo connection is required: constructing Queue/Worker and
 * the Express app must not throw. Connections are closed afterwards so
 * the test process can exit.
 */
describe("boot smoke (unmocked imports)", () => {
  let closeQueue: (() => Promise<void>) | undefined;
  let closeWorker: (() => Promise<void>) | undefined;

  afterAll(async () => {
    // Close can hang when Redis is unreachable (dummy test env), so
    // bound it: this test proves imports, not graceful shutdown.
    const bounded = async (close?: () => Promise<void>) => {
      if (!close) return;
      await Promise.race([
        close().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 5_000)),
      ]);
    };
    await bounded(closeWorker);
    await bounded(closeQueue);
  });

  it("imports app, mail queue and mail worker without throwing", async () => {
    // BullMQ loads ioredis lazily and its failure surfaces as an
    // unhandled rejection that hangs the process; assert resolution
    // directly so a missing peer fails fast with a clear error.
    const ioredis = await import("ioredis");
    expect(typeof ioredis.default).toBe("function");

    const { mailQueue, MAIL_QUEUE } = await import(
      "../../src/app/jobs/mail.queue"
    );
    closeQueue = () => mailQueue.close();
    expect(MAIL_QUEUE).toBe("mailQueue");
    expect(mailQueue.name).toBe("mailQueue");

    const { mailWorker } = await import("../../src/app/jobs/mail.worker");
    closeWorker = () => mailWorker.close();
    expect(mailWorker.name).toBe("mailQueue");

    const { default: app } = await import("../../src/app");
    expect(typeof app).toBe("function");
  });
});
