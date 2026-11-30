/**
 * Dependency-free JSON Web Token (HS256) issue/verify.
 *
 * Tokens carry `sub` (user id), `role`, `iat`, `exp` and an optional `jti`.
 * The signature is HMAC-SHA256 over `header.payload` with base64url encoding,
 * exactly as RFC 7519 requires, so any standard JWT client can read them.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

function b64url(input) {
  return Buffer.from(input).toString("base64url");
}

function sign(data, secret) {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

/**
 * @param {object} claims
 * @param {{secret: string, ttlSeconds?: number, issuer?: string}} opts
 */
export function issueToken(claims, { secret, ttlSeconds = 3600, issuer = "kestrel-gcs" }) {
  if (!secret || secret.length < 16) {
    throw new Error("JWT secret must be at least 16 characters.");
  }
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      ...claims,
      iss: issuer,
      iat: now,
      exp: now + ttlSeconds,
    }),
  );
  const signature = sign(`${header}.${payload}`, secret);
  return `${header}.${payload}.${signature}`;
}

/**
 * Verify a token and return its claims, or null.
 * @param {string} token
 * @param {{secret: string, issuer?: string, clock?: number}} opts
 */
export function verifyToken(token, { secret, issuer = "kestrel-gcs", clock = Date.now() } = {}) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  const expected = sign(`${header}.${payload}`, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (issuer && claims.iss !== issuer) return null;
    if (typeof claims.exp === "number" && clock / 1000 >= claims.exp) return null;
    return claims;
  } catch {
    return null;
  }
}

export function decodeToken(token) {
  try {
    const [, payload] = String(token).split(".");
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}