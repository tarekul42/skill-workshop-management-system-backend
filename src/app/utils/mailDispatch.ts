import logger from "./logger.js";

export interface DirectEmailOptions {
  to: string;
  subject: string;
  templateName: string;
  templateData?: Record<string, unknown>;
  attachments?: {
    filename: string;
    content: Buffer | string;
    contentType: string;
  }[];
}

export interface MailDispatchDeps {
  /** Whether to enqueue via BullMQ instead of sending inline. */
  useQueue: boolean;
  queueAdd: (
    options: DirectEmailOptions,
    priority: number | undefined,
  ) => Promise<unknown>;
  directSend: (options: DirectEmailOptions) => Promise<void>;
  /**
   * Upper bound on enqueue latency. BullMQ's Redis connection retries
   * indefinitely (maxRetriesPerRequest: null), so without a bound a Redis
   * outage would hang the request instead of falling back to direct send.
   */
  queueAddTimeoutMs: number;
}

/**
 * Latency-sensitive templates jump the queue (BullMQ: lower priority
 * number runs first; unset = normal FIFO). OTP and password-reset mail
 * gate a user who is actively waiting, unlike invoices/welcomes.
 */
const URGENT_TEMPLATES = new Set(["otp", "forgetPassword"]);
const URGENT_PRIORITY = 1;

export const mailPriorityForTemplate = (
  templateName: string,
): number | undefined =>
  URGENT_TEMPLATES.has(templateName) ? URGENT_PRIORITY : undefined;

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`Mail queue enqueue timed out after ${timeoutMs}ms`),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * Queue-first email dispatch with direct-send fallback.
 *
 * Semantics preserved from the previous direct-only path: callers still
 * `await` dispatch, and a failure to deliver *at all* still throws (the
 * direct-send error propagates). What changes when queueing is enabled:
 * the await resolves once the job is durably enqueued (BullMQ retries
 * with exponential backoff, 3 attempts — see mail.queue.ts), so SMTP
 * latency/outages no longer block or fail the request.
 *
 * Fallback: if enqueueing fails or exceeds the timeout (Redis down),
 * we send directly — never worse than the old behavior. Residual risk:
 * if an enqueue times out but later lands in Redis, the user could get
 * the email twice (once direct, once from the worker). That window
 * requires Redis to accept the job after >timeout of silence; a
 * duplicate OTP/reset/invoice email is preferable to a lost one, and
 * the late enqueue is logged.
 */
export const createSendEmailDirect =
  (deps: MailDispatchDeps) =>
  async (options: DirectEmailOptions): Promise<void> => {
    if (deps.useQueue) {
      const enqueue = deps.queueAdd(
        options,
        mailPriorityForTemplate(options.templateName),
      );
      // If we fall back after a timeout, a late rejection of the
      // original enqueue must not become an unhandled rejection.
      // (Immediate failures are logged once, in the catch below.)
      let fallbackDecided = false;
      enqueue.catch((err: unknown) => {
        if (!fallbackDecided) return;
        logger.warn({
          msg: "Mail queue enqueue settled after fallback decision",
          templateName: options.templateName,
          err,
        });
      });
      try {
        await withTimeout(enqueue, deps.queueAddTimeoutMs);
        return;
      } catch (err) {
        fallbackDecided = true;
        logger.error({
          msg: "Failed to queue email, falling back to direct send",
          templateName: options.templateName,
          err,
        });
      }
    }
    await deps.directSend(options);
  };
