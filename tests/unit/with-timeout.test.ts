import { describe, expect, it } from "bun:test";
import { withTimeout } from "../../src/app/utils/withTimeout";

describe("withTimeout", () => {
  it("resolves when the promise settles before the timeout", async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42);
  });

  it("rejects when the promise hangs past the timeout", async () => {
    const hanging = new Promise<number>(() => undefined);
    await expect(withTimeout(hanging, 20)).rejects.toThrow("Operation timed out");
  });

  it("propagates the original rejection", async () => {
    await expect(withTimeout(Promise.reject(new Error("boom")), 1000)).rejects.toThrow(
      "boom",
    );
  });
});
