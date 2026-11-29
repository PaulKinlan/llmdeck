import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";

export const SESSION_COOKIE_NAME = "llmdeck_session";
const SESSION_DERIVATION_CONTEXT = "llmdeck-session-v1";

/**
 * Constant-time string comparison via SHA-256 digest + crypto.subtle.timingSafeEqual.
 * Hashing both values to 32 bytes prevents length-leak timing attacks.
 */
export async function timingSafeStringEqual(provided: string, expected: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [providedHash, expectedHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(providedHash, expectedHash);
  }
  // Standard Node / fallback constant-time XOR loop over equal-length 32-byte digests
  const a = new Uint8Array(providedHash);
  const b = new Uint8Array(expectedHash);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Derives a stateless, opaque session cookie value from API_TOKEN using HMAC-SHA256.
 * Never places the raw API_TOKEN inside the browser cookie.
 */
export async function deriveSessionCookieValue(apiToken: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(apiToken),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(SESSION_DERIVATION_CONTEXT));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `v1.${hex}`;
}

export async function verifyBearerToken(
  providedToken: string | null | undefined,
  expectedToken: string,
): Promise<boolean> {
  if (!providedToken) return false;
  return timingSafeStringEqual(providedToken, expectedToken);
}

export async function isRequestAuthenticated(
  c: Context,
  expectedToken: string | undefined,
): Promise<boolean> {
  if (!expectedToken) {
    // Development mode with no API_TOKEN configured
    return true;
  }

  const authHeader = c.req.header("Authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const provided = authHeader.slice(7).trim();
    if (await timingSafeStringEqual(provided, expectedToken)) {
      return true;
    }
  }

  const sessionCookie = getCookie(c, SESSION_COOKIE_NAME);
  if (sessionCookie) {
    const expectedCookie = await deriveSessionCookieValue(expectedToken);
    if (await timingSafeStringEqual(sessionCookie, expectedCookie)) {
      return true;
    }
  }

  return false;
}

export async function setSessionCookie(c: Context, apiToken: string): Promise<void> {
  const value = await deriveSessionCookieValue(apiToken);
  const isHttps = new URL(c.req.url).protocol === "https:";
  setCookie(c, SESSION_COOKIE_NAME, value, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
}

export function clearSessionCookie(c: Context): void {
  const isHttps = new URL(c.req.url).protocol === "https:";
  deleteCookie(c, SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isHttps,
    sameSite: "Lax",
    path: "/",
  });
}

export function requireAuth<E extends { Bindings: { API_TOKEN?: string } }>(): MiddlewareHandler<E> {
  return async (c, next) => {
    const ok = await isRequestAuthenticated(c, c.env.API_TOKEN);
    if (!ok) {
      return c.json({ error: "Authentication required" }, 401);
    }
    return next();
  };
}
