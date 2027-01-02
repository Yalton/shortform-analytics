import { createHash, timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import {
  AuthError,
  AuthService,
  type AuthIdentity,
} from "../services/auth.js";
import type { SetupContext } from "../services/setup.js";

export const SESSION_COOKIE_NAME = "analytics_session";

export type AuthRouteDependencies = {
  service: AuthService;
  cookieSecure: boolean;
  /**
   * Bearer token for machine clients (READ_API_TOKEN). It opens the read-only
   * analytics routes and nothing else; empty or unset turns it off.
   */
  readApiToken?: string;
  /**
   * Second token with the same scope, accepted while clients move to a new one
   * (READ_API_TOKEN_NEXT); empty or unset turns it off.
   */
  readApiTokenNext?: string;
  /** Told which token slot admitted a request; never receives a token. */
  onReadTokenAuth?: (event: ReadTokenAuthEvent) => void;
  /** Optional setup context provider returned on authenticated /api/setup/status calls. */
  getSetupContext?: () => Promise<SetupContext>;
};

export type ReadTokenSlot = "primary" | "next";

export type ReadTokenAuthEvent = {
  slot: ReadTokenSlot;
  requestId: string;
  method: string;
  route: string | undefined;
};

/** The accepted machine tokens and where to report which one was used. */
export type ReadTokenAccess = {
  readApiToken?: string | undefined;
  readApiTokenNext?: string | undefined;
  onReadTokenAuth?: ((event: ReadTokenAuthEvent) => void) | undefined;
};

/** Who may call a read-only analytics route: a signed-in operator or an API token. */
export type ReadAccess = ReadTokenAccess & { auth: AuthService };

export function registerAuthRoutes(
  app: FastifyInstance,
  dependencies: AuthRouteDependencies,
): void {
  app.get("/api/setup/status", async (request) => {
    const configured = await dependencies.service.isSetupComplete();
    if (!dependencies.getSetupContext) return { configured };
    const identity = await dependencies.service.authenticate(
      request.cookies[SESSION_COOKIE_NAME],
    );
    if (!identity) return { configured };
    const context = await dependencies.getSetupContext();
    return { configured, ...context };
  });

  app.post("/api/setup", async (request, reply) => {
    const body = request.body as Partial<{ username: string; password: string; bootstrapSecret: string }>;
    try {
      await dependencies.service.setup({
        username: body.username ?? "",
        password: body.password ?? "",
        bootstrapSecret: body.bootstrapSecret ?? "",
      });
      return reply.code(201).send({ configured: true });
    } catch (error) {
      if (error instanceof AuthError && error.code === "setup_complete") {
        return reply.code(409).send({ error: "setup_complete" });
      }
      if (error instanceof AuthError && error.code === "invalid_bootstrap_secret") {
        return reply.code(403).send({ error: "invalid_bootstrap_secret" });
      }
      if (error instanceof AuthError && error.code === "invalid_input") {
        return reply.code(400).send({ error: "invalid_input" });
      }
      throw error;
    }
  });

  app.post("/api/auth/login", async (request, reply) => {
    const body = request.body as Partial<{ username: string; password: string }>;
    try {
      const result = await dependencies.service.login({
        username: body.username ?? "",
        password: body.password ?? "",
      });
      reply.setCookie(SESSION_COOKIE_NAME, result.sessionToken, {
        httpOnly: true,
        sameSite: "lax",
        secure: dependencies.cookieSecure,
        path: "/",
        maxAge: 8 * 60 * 60,
      });
      return { authenticated: true };
    } catch (error) {
      if (error instanceof AuthError) {
        return reply.code(401).send({ error: "invalid_credentials" });
      }
      throw error;
    }
  });

  app.post("/api/auth/logout", async (request, reply) => {
    await dependencies.service.logout(request.cookies[SESSION_COOKIE_NAME]);
    reply.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/api/auth/session", async (request) => {
    const identity = await dependencies.service.authenticate(
      request.cookies[SESSION_COOKIE_NAME],
    );
    return identity ? { authenticated: true } : { authenticated: false };
  });
}

export async function requireAuthenticated(
  request: FastifyRequest,
  reply: FastifyReply,
  service: AuthService,
): Promise<AuthIdentity | null> {
  const identity = await service.authenticate(request.cookies[SESSION_COOKIE_NAME]);
  if (!identity) {
    reply.code(401).send({ error: "authentication_required" });
    return null;
  }
  return identity;
}

function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer (.+)$/.exec(header);
  return match?.[1] ?? null;
}

function sameToken(given: string, expected: string): boolean {
  // Compare digests so the comparison takes the same time whatever the length.
  const a = createHash("sha256").update(given, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

/**
 * Checks a bearer value against every configured token slot, without stopping at
 * the first match, and reports the slot that matched.
 */
function admitToken(request: FastifyRequest, given: string, tokens: ReadTokenAccess): boolean {
  const primary = Boolean(tokens.readApiToken) && sameToken(given, tokens.readApiToken!);
  const next = Boolean(tokens.readApiTokenNext) && sameToken(given, tokens.readApiTokenNext!);
  if (!primary && !next) return false;
  tokens.onReadTokenAuth?.({
    slot: primary ? "primary" : "next",
    requestId: request.id,
    method: request.method,
    // The route pattern, so that query strings never reach the log.
    route: request.routeOptions.url,
  });
  return true;
}

/** Guard for machine-only endpoints that must not accept browser sessions. */
export function requireReadApiToken(
  request: FastifyRequest,
  reply: FastifyReply,
  tokens: ReadTokenAccess,
): boolean {
  const given = bearerToken(request);
  if (given !== null && admitToken(request, given, tokens)) return true;
  reply.code(401).send({ error: "authentication_required" });
  return false;
}

/**
 * Guard for the read-only analytics routes (overview, accounts, account
 * analytics, content). It admits a read API token as well as a session.
 * Routes that change anything (sync, setup, provider connect) must keep using
 * requireAuthenticated, which the token never satisfies.
 */
export async function requireReader(
  request: FastifyRequest,
  reply: FastifyReply,
  access: ReadAccess,
): Promise<AuthIdentity | { reader: "api-token" } | null> {
  const given = bearerToken(request);
  if (given !== null) {
    if (admitToken(request, given, access)) {
      return { reader: "api-token" };
    }
    reply.code(401).send({ error: "authentication_required" });
    return null;
  }
  return requireAuthenticated(request, reply, access.auth);
}
