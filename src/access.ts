import { createRemoteJWKSet, jwtVerify } from "jose";

export type AccessUser = {
  email: string;
  userKey: string; // hashed
};

function sha256Hex(input: string): Promise<string> {
  const enc = new TextEncoder().encode(input);
  return crypto.subtle.digest("SHA-256", enc).then((buf) => {
    const bytes = new Uint8Array(buf);
    return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  });
}

function getJwtFromRequest(req: Request): string | null {
  const headerJwt = req.headers.get("Cf-Access-Jwt-Assertion")?.trim();
  if (headerJwt) return headerJwt;

  const cookie = req.headers.get("Cookie") || "";
  const match = cookie.match(/(?:^|;\s*)CF_Authorization=([^\s;]+)/);
  return match ? match[1] : null;
}

export async function requireAccessUser(req: Request, env: Env): Promise<AccessUser> {
  const jwt = getJwtFromRequest(req);

  if (!jwt) {
    throw new Response("Unauthorized", { status: 401 });
  }

  const { payload } = await jwtVerify(
    jwt,
    createRemoteJWKSet(new URL(`${env.CF_ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`)),
    {
      audience: env.CF_ACCESS_AUD,
      issuer: env.CF_ACCESS_TEAM_DOMAIN
    }
  );

  if (!payload || typeof payload !== "object") {
    throw new Response("Unauthorized", { status: 401 });
  }

  const isServiceToken = !!(payload as any).common_name && !(payload as any).email;

  let email: string;
  if (isServiceToken) {
    const forwardedEmail = req.headers.get("Cf-Access-Authenticated-User-Email")?.trim();
    email = forwardedEmail || `service:${(payload as any).common_name || "unknown"}`;
  } else {
    email = (payload as any).email
      || req.headers.get("Cf-Access-Authenticated-User-Email")?.trim()
      || "";
  }

  if (!email) {
    throw new Response("Unauthorized", { status: 401 });
  }

  const userKey = (await sha256Hex(email.toLowerCase())).slice(0, 16);
  return { email, userKey };
}

export type Env = {
  CF_ACCESS_TEAM_DOMAIN: string;
  CF_ACCESS_AUD: string;
};
