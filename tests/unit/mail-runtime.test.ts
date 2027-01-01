import { describe, expect, it } from "bun:test";
import {
  parseBooleanEnv,
  resolveMailConfig,
} from "../../src/app/config/env";
import {
  createSendEmailDirect,
  mailPriorityForTemplate,
  type DirectEmailOptions,
} from "../../src/app/utils/mailDispatch";

const options: DirectEmailOptions = {
  to: "user@example.com",
  subject: "OTP Verification",
  templateName: "otp",
  templateData: { name: "User", otp: "123456" },
};

describe("resolveMailConfig", () => {
  it("defaults to direct sends with concurrency 5 when nothing is set", () => {
    const config = resolveMailConfig({});
    expect(config.USE_BULLMQ).toBe(false);
    expect(config.RUN_WORKER).toBe(false);
    expect(config.MAIL_WORKER_CONCURRENCY).toBe(5);
    expect(config.MAIL_QUEUE_ADD_TIMEOUT_MS).toBe(2_000);
  });

  it("defaults queueing ON when this process runs the worker", () => {
    const config = resolveMailConfig({ RUN_WORKER: "true" });
    expect(config.RUN_WORKER).toBe(true);
    expect(config.USE_BULLMQ).toBe(true);
  });

  it("explicit USE_BULLMQ=false opts out even with a worker", () => {
    const config = resolveMailConfig({
      RUN_WORKER: "true",
      USE_BULLMQ: "false",
    });
    expect(config.USE_BULLMQ).toBe(false);
  });

  it("USE_BULLMQ=true without RUN_WORKER queues for an external worker", () => {
    const config = resolveMailConfig({ USE_BULLMQ: "1" });
    expect(config.USE_BULLMQ).toBe(true);
    expect(config.RUN_WORKER).toBe(false);
  });

  it("parses concurrency and rejects out-of-range values", () => {
    expect(
      resolveMailConfig({ MAIL_WORKER_CONCURRENCY: "10" })
        .MAIL_WORKER_CONCURRENCY,
    ).toBe(10);
    expect(() =>
      resolveMailConfig({ MAIL_WORKER_CONCURRENCY: "0" }),
    ).toThrow();
    expect(() =>
      resolveMailConfig({ MAIL_WORKER_CONCURRENCY: "51" }),
    ).toThrow();
    expect(() =>
      resolveMailConfig({ MAIL_WORKER_CONCURRENCY: "abc" }),
    ).toThrow();
  });

  it("rejects invalid booleans and oversized enqueue timeouts", () => {
    expect(() => resolveMailConfig({ USE_BULLMQ: "yes" })).toThrow();
    expect(() =>
      resolveMailConfig({ MAIL_QUEUE_ADD_TIMEOUT_MS: "60000" }),
    ).toThrow();
    expect(parseBooleanEnv("X", " TRUE ", false)).toBe(true);
    expect(parseBooleanEnv("X", undefined, true)).toBe(true);
  });
});

describe("mailPriorityForTemplate", () => {
  it("prioritizes OTP and password-reset mail only", () => {
    expect(mailPriorityForTemplate("otp")).toBe(1);
    expect(mailPriorityForTemplate("forgetPassword")).toBe(1);
    expect(mailPriorityForTemplate("invoice")).toBeUndefined();
    expect(mailPriorityForTemplate("welcome")).toBeUndefined();
  });
});

describe("createSendEmailDirect", () => {
  it("enqueues and does not send directly when queueing succeeds", async () => {
    const queued: unknown[] = [];
    let directCalls = 0;
    const send = createSendEmailDirect({
      useQueue: true,
      queueAdd: async (opts, priority) => {
        queued.push([opts, priority]);
      },
      directSend: async () => {
        directCalls++;
      },
      queueAddTimeoutMs: 1_000,
    });
    await send(options);
    expect(queued).toEqual([[options, 1]]);
    expect(directCalls).toBe(0);
  });

  it("sends directly when queueing is disabled", async () => {
    let queueCalls = 0;
    const sent: DirectEmailOptions[] = [];
    const send = createSendEmailDirect({
      useQueue: false,
      queueAdd: async () => {
        queueCalls++;
      },
      directSend: async (opts) => {
        sent.push(opts);
      },
      queueAddTimeoutMs: 1_000,
    });
    await send(options);
    expect(queueCalls).toBe(0);
    expect(sent).toEqual([options]);
  });

  it("falls back to direct send when enqueueing fails", async () => {
    const sent: DirectEmailOptions[] = [];
    const send = createSendEmailDirect({
      useQueue: true,
      queueAdd: async () => {
        throw new Error("redis down");
      },
      directSend: async (opts) => {
        sent.push(opts);
      },
      queueAddTimeoutMs: 1_000,
    });
    await send(options);
    expect(sent).toEqual([options]);
  });

  it("falls back to direct send when enqueueing hangs past the timeout", async () => {
    const sent: DirectEmailOptions[] = [];
    const send = createSendEmailDirect({
      useQueue: true,
      queueAdd: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      },
      directSend: async (opts) => {
        sent.push(opts);
      },
      queueAddTimeoutMs: 10,
    });
    await send(options);
    expect(sent).toEqual([options]);
  });

  it("propagates direct-send failure after queue fallback", async () => {
    const send = createSendEmailDirect({
      useQueue: true,
      queueAdd: async () => {
        throw new Error("redis down");
      },
      directSend: async () => {
        throw new Error("smtp down");
      },
      queueAddTimeoutMs: 1_000,
    });
    await expect(send(options)).rejects.toThrow("smtp down");
  });
});
