import { createRemoteJWKSet, jwtVerify } from "jose";

let certs;
let team;

// Only the canonical site may serve the inbox. Never trust an email request header.
export async function ownerAllowed(request, env) {
  const url = new URL(request.url);
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return env.LOCAL_DEV === "1";
  if (url.origin !== "https://maplelounge.app") return false;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  const issuer = env.ACCESS_ISSUER;
  if (!token || !env.ACCESS_AUD || !env.OWNER_EMAIL ||
      !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)) return false;
  if (team !== issuer) {
    certs = createRemoteJWKSet(new URL("/cdn-cgi/access/certs", issuer), { timeoutDuration: 5000 });
    team = issuer;
  }
  return verifyOwner(token, env, certs);
}

export async function verifyOwner(token, env, keys) {
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: env.ACCESS_ISSUER, audience: env.ACCESS_AUD, algorithms: ["RS256"],
      requiredClaims: ["exp", "iat", "email", "sub"],
    });
    return typeof payload.email === "string" && payload.email.toLowerCase() === env.OWNER_EMAIL.toLowerCase();
  } catch {
    return false;
  }
}
