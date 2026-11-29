import { describe, expect, it } from "vitest";
import {
  deriveSessionCookieValue,
  SESSION_COOKIE_NAME,
  timingSafeStringEqual,
  verifyBearerToken,
} from "../src/worker/auth.js";
import { app } from "../src/worker/index.js";

function createTestEnv(overrides: Record<string, unknown> = {}) {
  return {
    API_TOKEN: "super-secret-test-token",
    ...overrides,
  } as unknown as Parameters<typeof app.fetch>[1];
}

describe("auth helpers", () => {
  it("performs constant-time comparison across equal and unequal lengths", async () => {
    expect(await timingSafeStringEqual("alpha-123", "alpha-123")).toBe(true);
    expect(await timingSafeStringEqual("alpha-123", "alpha-124")).toBe(false);
    expect(await timingSafeStringEqual("short", "much-longer-secret")).toBe(false);
    expect(await timingSafeStringEqual("", "")).toBe(true);
  });

  it("derives deterministic HMAC session cookies without exposing the raw token", async () => {
    const token = "my-secret-token-xyz";
    const cookieA = await deriveSessionCookieValue(token);
    const cookieB = await deriveSessionCookieValue(token);
    const cookieOther = await deriveSessionCookieValue("different-token");

    expect(cookieA).toMatch(/^v1\.[0-9a-f]{64}$/);
    expect(cookieA).toBe(cookieB);
    expect(cookieA).not.toContain(token);
    expect(cookieA).not.toBe(cookieOther);
  });

  it("verifies bearer tokens safely", async () => {
    expect(await verifyBearerToken("abc", "abc")).toBe(true);
    expect(await verifyBearerToken("wrong", "abc")).toBe(false);
    expect(await verifyBearerToken(null, "abc")).toBe(false);
    expect(await verifyBearerToken(undefined, "abc")).toBe(false);
  });
});

describe("auth HTTP endpoints", () => {
  it("rejects unauthenticated requests to protected endpoints", async () => {
    const env = createTestEnv();

    const statusRes = await app.fetch(new Request("http://localhost/api/auth/status"), env);
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({ authRequired: true, authenticated: false });

    const streamRes = await app.fetch(
      new Request("http://localhost/api/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "workers-ai", model: "@cf/zai-org/glm-5.3", prompt: "hi" }),
      }),
      env,
    );
    expect(streamRes.status).toBe(401);

    const probeRes = await app.fetch(new Request("http://localhost/api/models?probe=1"), env);
    expect(probeRes.status).toBe(401);
  });

  it("issues an HttpOnly HMAC session cookie on login and authenticates subsequent requests", async () => {
    const env = createTestEnv();

    const badLogin = await app.fetch(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "nope" }),
      }),
      env,
    );
    expect(badLogin.status).toBe(401);

    const loginRes = await app.fetch(
      new Request("https://llmdeck.example/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: "super-secret-test-token" }),
      }),
      env,
    );
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=v1.`);
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).not.toContain("super-secret-test-token");

    const cookiePair = setCookie.split(";")[0];
    const authedStatus = await app.fetch(
      new Request("https://llmdeck.example/api/auth/status", {
        headers: { Cookie: cookiePair },
      }),
      env,
    );
    expect(authedStatus.status).toBe(200);
    expect(await authedStatus.json()).toEqual({ authRequired: true, authenticated: true });

    const logoutRes = await app.fetch(
      new Request("https://llmdeck.example/api/auth/logout", { method: "POST" }),
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie") ?? "").toContain("Max-Age=0");
  });
});
