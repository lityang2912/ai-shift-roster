// HTTP plumbing shared by the unified server: JSON responses, body parsing,
// session auth, and server-side role permission checks (owner vs staff).

import type { IncomingMessage, ServerResponse } from "node:http";
import { InMemoryStore, type Role, type Session, type User } from "./store";

export interface ApiContext {
  store: InMemoryStore;
  user: User;
  session: Session;
  role: Role;
  /** businessId from the verified session — never from the request body. */
  businessId: string;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string, readonly details?: unknown) {
    super(message);
  }
}

export function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
  res.statusCode = status;
  res.end(JSON.stringify(body));
}

export async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, "Invalid JSON body");
  }
}

export function bearerToken(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  return undefined;
}

/**
 * Resolve the authenticated user from the Authorization header. When `roles`
 * is given, the user's role must be one of them — this is the server-side
 * permission gate (not frontend-only).
 */
export function requireAuth(store: InMemoryStore, req: IncomingMessage, roles?: Role[]): ApiContext {
  const token = bearerToken(req);
  if (!token) throw new ApiError(401, "Missing Authorization: Bearer token");
  const session = store.sessionByToken(token);
  if (!session) throw new ApiError(401, "Invalid or expired session token");
  const user = store.users.get(session.userId);
  if (!user) throw new ApiError(401, "Unknown user");
  if (roles && !roles.includes(user.role)) {
    throw new ApiError(403, `Requires ${roles.join(" or ")} role`);
  }
  return { store, user, session, role: user.role, businessId: session.businessId };
}

// ── Field validation helpers ─────────────────────────────────────────────────

export function requireString(body: any, field: string, opts: { max?: number } = {}): string {
  const v = body?.[field];
  if (typeof v !== "string" || v.trim() === "") throw new ApiError(422, `${field} is required`);
  const trimmed = v.trim();
  if (opts.max && trimmed.length > opts.max) throw new ApiError(422, `${field} too long (max ${opts.max})`);
  return trimmed;
}

export function optionalString(body: any, field: string): string | undefined {
  const v = body?.[field];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new ApiError(422, `${field} must be a string`);
  return v.trim();
}

export function requireEmail(body: any, field = "email"): string {
  const v = requireString(body, field);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new ApiError(422, `${field} must be a valid email`);
  return v.toLowerCase();
}

export function requirePassword(body: any, field = "password"): string {
  const v = requireString(body, field);
  if (v.length < 8) throw new ApiError(422, "password must be at least 8 characters");
  return v;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function requireIsoDate(body: any, field: string): string {
  const v = requireString(body, field);
  if (!ISO_DATE.test(v) || Number.isNaN(new Date(`${v}T12:00:00`).getTime())) {
    throw new ApiError(422, `${field} must be an ISO date (yyyy-mm-dd)`);
  }
  return v;
}

export function optionalIsoDate(body: any, field: string): string | undefined {
  const v = body?.[field];
  if (v === undefined || v === null || v === "") return undefined;
  const s = String(v);
  if (!ISO_DATE.test(s)) throw new ApiError(422, `${field} must be an ISO date (yyyy-mm-dd)`);
  return s;
}

export function requireMinute(body: any, field: string): number {
  const n = Number(body?.[field]);
  if (!Number.isInteger(n) || n < 0 || n > 1440) {
    throw new ApiError(422, `${field} must be minutes from midnight (0–1440)`);
  }
  return n;
}

export function requireMonday(body: any, field: string): string {
  const v = requireIsoDate(body, field);
  if (new Date(`${v}T12:00:00`).getDay() !== 1) throw new ApiError(422, `${field} must be a Monday (week start)`);
  return v;
}
