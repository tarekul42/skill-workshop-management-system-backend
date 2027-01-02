import crypto from "crypto";
import cookieParser from "cookie-parser";
import express, { Request, Response } from "express";
import request from "supertest";
import { describe, expect, it } from "bun:test";
import {
  ensureCsrfSession,
  generateCsrfToken,
  validateCsrfRequest,
} from "../../src/app/config/csrf.config";

const buildApp = () => {
  const app = express();
  app.use(cookieParser());

  // Mimic express-session with saveUninitialized: false — req.sessionID is
  // regenerated on every request and never sent back to the client.
  app.use((req, _res, next) => {
    (req as Request & { sessionID?: string }).sessionID = crypto.randomUUID();
    next();
  });

  app.use(ensureCsrfSession);

  app.get("/token", (req: Request, res: Response) => {
    res.status(200).json({ csrfToken: generateCsrfToken(req, res) });
  });

  app.post("/protected", (req: Request, res: Response) => {
    if (!validateCsrfRequest(req)) {
      res.status(403).json({ code: "CSRF_TOKEN_INVALID" });
      return;
    }
    res.status(200).json({ ok: true });
  });

  return app;
};

describe("CSRF session binding", () => {
  it("keeps tokens valid across requests with transient req.sessionID values", async () => {
    const agent = request.agent(buildApp());

    const first = await agent.get("/token");
    expect(first.status).toBe(200);
    const token = first.body.csrfToken as string;
    expect(token.length).toBeGreaterThan(0);

    const protectedRes = await agent
      .post("/protected")
      .set("x-csrf-token", token)
      .send({});
    expect(protectedRes.status).toBe(200);
    expect(protectedRes.body).toEqual({ ok: true });

    const second = await agent.get("/token");
    expect(second.status).toBe(200);
    expect(second.body.csrfToken).toBe(token);
  });

  it("rejects a request without the csrf header", async () => {
    const agent = request.agent(buildApp());
    await agent.get("/token");

    const res = await agent.post("/protected").send({});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("CSRF_TOKEN_INVALID");
  });

  it("rejects a token when the session-binding cookie is swapped", async () => {
    const agent = request.agent(buildApp());
    const tokenRes = await agent.get("/token");
    const token = tokenRes.body.csrfToken as string;

    const cookies = tokenRes.headers["set-cookie"] as unknown as string[];
    const csrfCookie = cookies
      .find((cookie) => cookie.startsWith("__csrf="))
      ?.split(";")[0];
    expect(csrfCookie).toBeDefined();

    const res = await request(buildApp())
      .post("/protected")
      .set("Cookie", [`__csrf-session=${"a".repeat(64)}`, csrfCookie!])
      .set("x-csrf-token", token)
      .send({});
    expect(res.status).toBe(403);
  });
});
