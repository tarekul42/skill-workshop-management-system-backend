import envVariables from "../config/env.js";
import { mailQueue } from "../jobs/mail.queue.js";
import { createSendEmailDirect } from "./mailDispatch.js";
import sendEmail from "./sendEmail.js";

export type { DirectEmailOptions } from "./mailDispatch.js";

/**
 * Email dispatch entry point for all request-path callers.
 *
 * Queueing is on when USE_BULLMQ=true, or by default when RUN_WORKER=true
 * (this process runs the worker, so queued mail is guaranteed a consumer).
 * With neither set — e.g. Vercel serverless, where no worker can run —
 * mail sends directly inline, as before. See mailDispatch.ts for the
 * fallback semantics when Redis is unavailable.
 */
export const sendEmailDirect = createSendEmailDirect({
  useQueue: envVariables.MAIL.USE_BULLMQ,
  queueAdd: (options, priority) =>
    mailQueue.add(
      "email",
      options,
      priority === undefined ? undefined : { priority },
    ),
  directSend: sendEmail,
  queueAddTimeoutMs: envVariables.MAIL.MAIL_QUEUE_ADD_TIMEOUT_MS,
});
