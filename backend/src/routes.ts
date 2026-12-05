// Unified API routes (P1). Handlers receive the verified ApiContext and the
// parsed body; they throw ApiError on failure. All roster operations read and
// write ctx.business.roster — the SAME shared state the AI chat uses.
//
// Teammates' modules are reused, not reimplemented:
//   - generateRoster (Lityang) does all scheduling, with pinnedEntries passed
//     through so pinned shifts survive regeneration (V11).
//   - rankReplacements (Yicheng) ranks replacement candidates by fairness.
//   - The AI chat routes call Yicheng's chatService/proposals unchanged.

import { createRosterState, rescanWarnings, findEntry, type RosterState } from "./chat/rosterStore";
import { generateRoster } from "./index";
import { rankReplacements } from "./chat/proposals";
import { buildContext, checkAssignment } from "./rules";
import { scoreCandidate } from "./fairness";
import { publishedMessage } from "./messages";
import { whatsappRoster } from "./chat/whatsapp";
import { addDays, datesOfWeek, isoDate, minutesToHHMM, mondayOf, weekdayOf } from "./time";
import type { OffDayRequest, OffDayRequestKind, Shop, ShiftTemplate, Staff } from "./types";
import { LEAVE_REASONS, type LeaveReason } from "./types";
import fs from "node:fs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import {
  cloneRosterState,
  hashPassword,
  isWeekPublished,
  verifyPassword,
  type AttendanceStatus,
  type BusinessData,
  type ReplacementRequest,
  type SwapRequest,
  type User,
} from "./store";
import {
  ApiError,
  requireAuth,
  requireEmail,
  requireIsoDate,
  requireMonday,
  requirePassword,
  requireString,
  optionalIsoDate,
  optionalString,
  type ApiContext,
} from "./api";

type Json = unknown;
type Handler = (ctx: ApiContext, body: any, params: URLSearchParams, pathIds: string[]) => Promise<Json> | Json;

// F9 attachments: private on-disk store (gitignored data/). Supabase Storage's
// private bucket replaces this at deploy time; the API shape stays identical.
const ATTACHMENT_DIR = path.resolve(import.meta.dirname ?? ".", "data", "attachments");
function extFor(mimeType: string): string {
  return mimeType === "application/pdf" ? ".pdf" : mimeType === "image/png" ? ".png" : ".jpg";
}
function requireReason(v: unknown): LeaveReason {
  if (typeof v !== "string" || !LEAVE_REASONS.includes(v as LeaveReason)) {
    throw new ApiError(422, `reason must be one of: ${LEAVE_REASONS.join(", ")}`);
  }
  return v as LeaveReason;
}
function requireKind(v: unknown): OffDayRequestKind {
  if (v !== "offday" && v !== "leave") throw new ApiError(422, "kind must be offday | leave");
  return v;
}
/**
 * Only OWNER-APPROVED requests ("given") reach the roster generator. A pending
 * request must not quietly become a day off when the roster is regenerated —
 * both off days and leave need the owner's approval first.
 */
function approvedOnly(reqs: OffDayRequest[], alsoId?: string): OffDayRequest[] {
  return reqs.filter((r) => r.status === "given" || r.id === alsoId);
}
/** One-time download tokens (short-lived, owner-requested) — stands in for signed URLs. */
const attachmentTokens = new Map<string, { businessId: string; storagePath: string; fileName: string; expiresAt: number }>();

export interface RouteDef {
  method: string;
  pattern: RegExp;
  /** undefined = public (register/login/health); otherwise the allowed roles. */
  roles?: "owner" | "staff" | ["owner"] | ["staff"] | ["owner", "staff"];
  handler: Handler;
}

// ── helpers ──────────────────────────────────────────────────────────────────

function publicUser(u: User) {
  return { id: u.id, businessId: u.businessId, role: u.role, name: u.name, email: u.email, username: u.username, staffId: u.staffId, mustChangePassword: Boolean(u.mustChangePassword) };
}

/** Business rules used for a fresh (non-demo) business, matching V11 defaults. */
function defaultBusinessRules(): import("./types").BusinessRules {
  return {
    maxHoursPerDay: 8,
    maxHoursPerWeek: 45,
    maxSpreadOverHours: 10,
    breakRequiredAfterHours: 5,
    mealBreakMinutes: 30,
    minRestGapHours: 10,
    restDaysPerWeek: 1,
    offdayRequestsPerWeek: 1,
    offdayDeadline: { weekday: 4, time: 23 * 60 + 59 }, // Thu 23:59
  };
}

/** ISO Monday of next week — a fresh business starts with an empty next-week draft. */
function nextMonday(): string {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  return d.toISOString().slice(0, 10);
}

function publicStaff(s: Staff) {
  return { ...s };
}

function findBusiness(store: ApiContext["store"], businessId: string): BusinessData {
  const b = store.business(businessId);
  if (!b) throw new ApiError(404, "Business not found");
  return b;
}

function notify(ctx: ApiContext, n: { userId: string | null; staffId?: string; type: any; message: string }) {
  const b = findBusiness(ctx.store, ctx.businessId);
  ctx.store.notify(b, n);
}

function requireStaffUser(ctx: ApiContext): { user: User; staffId: string } {
  if (!ctx.user.staffId) throw new ApiError(403, "Account is not linked to a staff record");
  return { user: ctx.user, staffId: ctx.user.staffId };
}

function requireStaffRecord(b: BusinessData, staffId: string): Staff {
  const s = b.roster.staff.find((x) => x.id === staffId && !x.removedAt);
  if (!s) throw new ApiError(404, `Staff "${staffId}" not found`);
  return s;
}

function weekState(b: BusinessData, weekStart?: string | undefined): RosterState {
  if (!weekStart || weekStart === b.roster.weekStart) return b.roster;
  throw new ApiError(409, `No draft roster exists for week ${weekStart}. Generate it first.`);
}
void weekState;

function pushAudit(b: BusinessData, summary: string, ctx: ApiContext, detail: Record<string, unknown>) {
  b.audit.push({
    id: `audit-manual-${Date.now().toString(36)}-${b.audit.length + 1}`,
    at: new Date().toISOString(),
    proposalId: "",
    summary,
    beforeEntries: [],
    beforeRequests: [],
    afterEntries: detail.entries ? [] : [],
    ...(detail as any),
  } as any);
}

// ── route table ──────────────────────────────────────────────────────────────

export const routes: RouteDef[] = [
  // ══ health (public) ═══════════════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/health$/, handler: (_ctx, _body, _p, _ids) => ({ ok: true }),
  },

  // ══ auth ══════════════════════════════════════════════════════════════════
  {
    // Registration is disabled: the system has only owner and staff roles.
    // Owner accounts are provisioned by the administrator; staff accounts are
    // created by owners via POST /api/staff (account.username). This endpoint
    // rejects all self-service account creation.
    method: "POST", pattern: /^\/api\/auth\/register$/, handler: () => {
      throw new ApiError(403, "Registration is disabled. Admin accounts are provisioned by the system administrator; staff accounts are created by admins in Staff Management.");
    },
  },
  {
    method: "POST", pattern: /^\/api\/auth\/login$/, handler: (ctx, body) => {
      const password = requireString(body, "password");
      // Staff accounts log in with a business-scoped username (V11). When no
      // businessId is supplied, resolve the username across ALL businesses —
      // a unique match logs in directly; ambiguity asks for the businessId.
      if (typeof body.username === "string" && body.username.trim() !== "") {
        const username = body.username.trim();
        if (typeof body.businessId === "string" && body.businessId) {
          const user = ctx.store.findUserByUsername(body.businessId, username);
          if (!user || !verifyPassword(password, user.passwordHash)) {
            // Stale businessId cache (e.g. dev store reset): if the credentials
            // uniquely identify a user in exactly one business, log them in
            // there instead of failing. Real ambiguity still requires the ID.
            const matches = ctx.store.findByUsernameAcrossBusinesses(username);
            const valid = matches.filter((m) => verifyPassword(password, m.passwordHash));
            if (valid.length === 1) {
              const resolved = valid[0]!;
              const session = ctx.store.createSession(resolved);
              return {
                token: session.token, user: publicUser(resolved), mustChangePassword: Boolean(resolved.mustChangePassword),
                business: (() => { const b = ctx.store.business(resolved.businessId); return b ? { id: b.id, name: b.name, weekStart: b.roster.weekStart } : undefined; })(),
              };
            }
            throw new ApiError(401, "Invalid username or password");
          }
          const session = ctx.store.createSession(user);
          return { token: session.token, user: publicUser(user), mustChangePassword: Boolean(user.mustChangePassword) };
        }
        const matches = ctx.store.findByUsernameAcrossBusinesses(username);
        if (matches.length === 0) throw new ApiError(401, "Invalid username or password");
        if (matches.length > 1) {
          throw new ApiError(422, `Username "${username}" exists in multiple businesses — please enter your Business ID`, {
            businessIds: matches.map((u) => ({ businessId: u.businessId, businessName: ctx.store.business(u.businessId)?.name ?? "" })),
          });
        }
        const user = matches[0]!;
        if (!verifyPassword(password, user.passwordHash)) {
          throw new ApiError(401, "Invalid username or password");
        }
        const session = ctx.store.createSession(user);
        return { token: session.token, user: publicUser(user), mustChangePassword: Boolean(user.mustChangePassword), business: (() => { const b = ctx.store.business(user.businessId); return b ? { id: b.id, name: b.name, weekStart: b.roster.weekStart } : undefined; })() };
      }
      const email = requireEmail(body);
      const user = ctx.store.findUserByEmail(email);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        throw new ApiError(401, "Invalid email or password");
      }
      const session = ctx.store.createSession(user);
      return { token: session.token, user: publicUser(user), mustChangePassword: Boolean(user.mustChangePassword) };
    },
  },
  {
    // Temp-password change flow (V11). Requires the current (temporary) password.
    method: "POST", pattern: /^\/api\/auth\/change-password$/, roles: ["owner", "staff"], handler: (ctx, body) => {
      const current = requireString(body, "currentPassword");
      const next = requirePassword(body, "newPassword");
      if (!verifyPassword(current, ctx.user.passwordHash)) throw new ApiError(401, "Current password is incorrect");
      if (next === current) throw new ApiError(422, "New password must differ from the current password");
      ctx.store.updateUserPassword(ctx.user, next);
      return { ok: true };
    },
  },
  {
    // Owner account settings: change login username and/or password. Always
    // re-checks the current password, and signs out every OTHER session of this
    // account (e.g. anyone who logged in with the old demo password).
    method: "PATCH", pattern: /^\/api\/auth\/account$/, roles: "owner", handler: (ctx, body) => {
      const current = requireString(body, "currentPassword");
      if (!verifyPassword(current, ctx.user.passwordHash)) throw new ApiError(401, "Current password is incorrect");
      const wantsName = typeof body.username === "string" && body.username.trim() !== "" && body.username.trim() !== (ctx.user.username ?? "");
      const wantsPassword = typeof body.newPassword === "string" && body.newPassword !== "";
      if (!wantsName && !wantsPassword) throw new ApiError(422, "Nothing to change — enter a new username or a new password");

      if (wantsName) {
        const username = body.username.trim();
        if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw new ApiError(422, "Username must be 3-40 characters: letters, digits, dot, dash, underscore");
        // Owners log in by username across all businesses, so keep it globally unique.
        if (ctx.store.findByUsernameAcrossBusinesses(username).some((u) => u.id !== ctx.user.id)) {
          throw new ApiError(409, "That username is already taken — choose another");
        }
      }
      if (wantsPassword) {
        const next = requirePassword(body, "newPassword");
        if (next === current) throw new ApiError(422, "New password must differ from the current password");
      }

      if (wantsName) ctx.store.renameUsername(ctx.user, body.username.trim());
      if (wantsPassword) {
        ctx.store.updateUserPassword(ctx.user, body.newPassword);
        delete ctx.user.passwordPlain; // never keep the owner's password in readable form
      }
      let signedOut = 0;
      for (const [tok, s] of ctx.store.sessions) {
        if (s.userId === ctx.user.id && tok !== ctx.session.token) { ctx.store.sessions.delete(tok); signedOut++; }
      }
      ctx.store.save();
      const b = findBusiness(ctx.store, ctx.businessId);
      pushAudit(b, `Admin account updated (${[wantsName && "username", wantsPassword && "password"].filter(Boolean).join(" + ")})`, ctx, { signedOutSessions: signedOut });
      return { user: publicUser(ctx.user), signedOutSessions: signedOut };
    },
  },
  {
    method: "GET", pattern: /^\/api\/auth\/me$/, roles: ["owner", "staff"], handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { user: publicUser(ctx.user), business: { id: b.id, name: b.name, weekStart: b.roster.weekStart } };
    },
  },

  // ══ staff management (owner) ══════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/staff$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const accounts = new Map([...ctx.store.users.values()]
        .filter((u) => u.businessId === b.id && u.role === "staff" && u.staffId)
        .map((u) => [u.staffId!, { username: u.username ?? "", email: u.email || "", password: u.passwordPlain ?? "" }]));
      return {
        staff: b.roster.staff.filter((s) => !s.removedAt).map((s) => ({ ...publicStaff(s), portalAccount: accounts.get(s.id) ?? null })),
        businessId: b.id,
        businessName: b.name,
      };
    },
  },
  {
    method: "POST", pattern: /^\/api\/staff$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const name = requireString(body, "name", { max: 80 });
      const type = body.type === "part_time" ? "part_time" : "full_time";
      const homeShopId = requireString(body, "homeShopId");
      if (!b.roster.shops.some((s) => s.id === homeShopId)) throw new ApiError(422, "homeShopId must be an existing branch");
      const allowed = Array.isArray(body.allowedShopIds) && body.allowedShopIds.length > 0
        ? body.allowedShopIds.map(String)
        : [homeShopId];
      for (const id of allowed) {
        if (!b.roster.shops.some((s) => s.id === id)) throw new ApiError(422, `allowedShopIds contains unknown branch "${id}"`);
      }
      const staff: Staff = {
        id: ctx.store.newId("st"),
        name,
        phone: optionalString(body, "phone") ?? "",
        type,
        homeShopId,
        allowedShopIds: allowed,
        fixedOffDay: (body.fixedOffDay === null || body.fixedOffDay === undefined ? null : Number(body.fixedOffDay)) as Staff["fixedOffDay"],
        availability: Array.isArray(body.availability) ? body.availability : [],
        active: body.active !== false,
      };
      b.roster.staff.push(staff);
      // Optional: create a login account for this staff member in the same call.
      // V11: staff log in with a username; a temp password forces a change on
      // first login. Email is optional metadata.
      let account: { username: string; tempPassword: string; email?: string } | undefined;
      if (body.account) {
        const username = requireString(body.account, "username", { max: 40 });
        if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw new ApiError(422, "account.username must be 3-40 chars: letters, digits, dot, dash, underscore");
        if (ctx.store.findUserByUsername(b.id, username)) throw new ApiError(409, "account.username already taken in this business");
        const email = body.account?.email ? requireEmail(body.account, "email") : undefined;
        if (email && ctx.store.findUserByEmail(email)) throw new ApiError(409, "account.email already registered");
        const tempPassword = body.account?.password ? requirePassword(body.account, "password") : `sc-${ctx.store.newId("tmp").slice(-10)}`;
        const user = ctx.store.createUser({
          businessId: b.id, role: "staff", name, email: email ?? "", username,
          mustChangePassword: body.account?.password ? false : true,
          password: tempPassword, staffId: staff.id,
        });
        account = { username, tempPassword, email };
      }
      return { staff, account };
    },
  },
  {
    method: "PATCH", pattern: /^\/api\/staff\/([^/]+)$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const staff = requireStaffRecord(b, ids[0]!);
      if (body.name !== undefined) staff.name = requireString(body, "name", { max: 80 });
      if (body.phone !== undefined) staff.phone = String(body.phone);
      if (body.type !== undefined) staff.type = body.type === "part_time" ? "part_time" : "full_time";
      if (body.homeShopId !== undefined) {
        const home = String(body.homeShopId);
        if (!b.roster.shops.some((s) => s.id === home)) throw new ApiError(422, "homeShopId must be an existing branch");
        staff.homeShopId = home;
      }
      if (body.allowedShopIds !== undefined) {
        const allowed = body.allowedShopIds.map(String);
        for (const id of allowed) {
          if (!b.roster.shops.some((s) => s.id === id)) throw new ApiError(422, `allowedShopIds contains unknown branch "${id}"`);
        }
        staff.allowedShopIds = allowed;
      }
      if (body.fixedOffDay !== undefined) staff.fixedOffDay = (body.fixedOffDay === null ? null : Number(body.fixedOffDay)) as Staff["fixedOffDay"];
      if (body.maxHoursPerWeek !== undefined) {
        staff.maxHoursPerWeek = body.maxHoursPerWeek === null ? undefined : Number(body.maxHoursPerWeek);
      }
      if (body.availability !== undefined) {
        // Unavailable windows: [{ weekday: 0-6, from, to }] (recurring weekly).
        // Replaces the whole list — the UI edits rows then saves once.
        if (!Array.isArray(body.availability)) throw new ApiError(422, "availability must be an array");
        const windows: Staff["availability"] = [];
        for (const w of body.availability) {
          const weekday = Number(w.weekday);
          const from = Number(w.from);
          const to = Number(w.to);
          if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new ApiError(422, "availability weekday must be 0-6");
          if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 1440 || from >= to) {
            throw new ApiError(422, "availability from/to must be minutes 0-1440 with from < to");
          }
          windows.push({ weekday: weekday as 0, from, to });
        }
        staff.availability = windows;
      }
      if (body.active !== undefined) staff.active = Boolean(body.active);
      // Account management: owner can set/change username, password, email, or
      // create the login for staff who don't have one yet.
      if (body.account !== undefined) {
        const acc = body.account as { username?: string; password?: string; email?: string };
        let user: import("./store").User | undefined;
        for (const u of ctx.store.users.values()) {
          if (u.businessId === b.id && u.staffId === staff.id) { user = u; break; }
        }
        if (!user) {
          // Create the account now (staff had none).
          if (!acc.username) throw new ApiError(422, "account.username is required to create a login");
          if (!/^[a-zA-Z0-9._-]{3,40}$/.test(acc.username)) throw new ApiError(422, "account.username must be 3-40 chars: letters, digits, dot, dash, underscore");
          if (ctx.store.findUserByUsername(b.id, acc.username)) throw new ApiError(409, "account.username already taken in this business");
          user = ctx.store.createUser({
            businessId: b.id, role: "staff", name: staff.name,
            email: acc.email ?? "", username: acc.username,
            mustChangePassword: acc.password ? false : true,
            password: acc.password ?? `sc-${ctx.store.newId("tmp").slice(-10)}`,
            staffId: staff.id,
          });
        } else {
          if (acc.username !== undefined && acc.username !== user.username) {
            if (!/^[a-zA-Z0-9._-]{3,40}$/.test(acc.username)) throw new ApiError(422, "account.username must be 3-40 chars");
            if (ctx.store.findUserByUsername(b.id, acc.username)) throw new ApiError(409, "account.username already taken in this business");
            ctx.store.renameUsername(user, acc.username);
          }
          if (acc.password !== undefined) {
            user.passwordHash = hashPassword(acc.password);
            user.passwordPlain = acc.password;
            user.mustChangePassword = false;
          }
          if (acc.email !== undefined) user.email = acc.email;
        }
      }
      return { staff };
    },
  },
  {
    method: "DELETE", pattern: /^\/api\/staff\/([^/]+)$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const staff = requireStaffRecord(b, ids[0]!);
      staff.removedAt = new Date().toISOString();
      staff.active = false;
      // Deactivate any login account linked to this staff record.
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.staffId === staff.id) {
          // Soft-disable by invalidating sessions only (record kept for audit).
          for (const [tok, s] of ctx.store.sessions) if (s.userId === u.id) ctx.store.sessions.delete(tok);
        }
      }
      return { removed: staff.id };
    },
  },

  // ══ branches (owner) ══════════════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/branches$/, roles: ["owner", "staff"], handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { branches: b.roster.shops.filter((s) => !s.removedAt) };
    },
  },
  {
    method: "POST", pattern: /^\/api\/branches$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const name = requireString(body, "name", { max: 80 });
      const openingHours = {} as Shop["openingHours"];
      const oh = body.openingHours;
      for (let wd = 0; wd < 7; wd++) {
        const day = oh?.[wd] ?? oh?.[String(wd)];
        openingHours[wd as 0] = {
          open: day ? Number(day.open) : 540,
          close: day ? Number(day.close) : 1320,
        };
      }
      const shop: Shop = {
        id: ctx.store.newId("shop"),
        name,
        colour: optionalString(body, "colour") ?? "#2563eb",
        openingHours,
        minPeopleInShop: Number.isInteger(body.minPeopleInShop) ? body.minPeopleInShop : 1,
      };
      b.roster.shops.push(shop);
      return { branch: shop };
    },
  },
  {
    method: "PATCH", pattern: /^\/api\/branches\/([^/]+)$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const shop = b.roster.shops.find((s) => s.id === ids[0] && !s.removedAt);
      if (!shop) throw new ApiError(404, "Branch not found");
      if (body.name !== undefined) shop.name = requireString(body, "name", { max: 80 });
      if (body.colour !== undefined) shop.colour = String(body.colour);
      if (body.minPeopleInShop !== undefined) shop.minPeopleInShop = Math.max(0, Number(body.minPeopleInShop));
      if (body.openingHours !== undefined) {
        for (let wd = 0; wd < 7; wd++) {
          const day = body.openingHours[wd] ?? body.openingHours[String(wd)];
          if (day) shop.openingHours[wd as 0] = { open: Number(day.open), close: Number(day.close) };
        }
        // Shift templates belong to the shop's hours: when hours change, ALL
        // templates of this shop re-anchor to the new window opening (slides
        // earlier/later as needed), shortening if the window shrank below the
        // shift duration. This makes "change hours → Regenerate" always move
        // the shifts to the new hours — even when the old shift already fit.
        for (const t of b.roster.shiftTemplates.filter((x) => x.shopId === shop.id)) {
          const weekday = 1; // default window = Monday hours
          const win = shop.openingHours[weekday as 0] ?? shop.openingHours[1 as 0]!;
          const duration = Math.min(t.end - t.start, win.close - win.open);
          t.start = win.open;
          t.end = win.open + duration;
          t.breakWindowStart = Math.max(win.open, Math.min(t.breakWindowStart, t.end));
          t.breakWindowEnd = Math.max(t.breakWindowStart, Math.min(t.breakWindowEnd, t.end));
        }
      }
      return { branch: shop };
    },
  },
  {
    method: "DELETE", pattern: /^\/api\/branches\/([^/]+)$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const shop = b.roster.shops.find((s) => s.id === ids[0] && !s.removedAt);
      if (!shop) throw new ApiError(404, "Branch not found");
      shop.removedAt = new Date().toISOString();
      return { removed: shop.id };
    },
  },

  // ══ shift templates (owner) ═══════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/shift-templates$/, roles: ["owner", "staff"], handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { templates: b.roster.shiftTemplates };
    },
  },
  {
    method: "POST", pattern: /^\/api\/shift-templates$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const shopId = requireString(body, "shopId");
      if (!b.roster.shops.some((s) => s.id === shopId && !s.removedAt)) throw new ApiError(422, "shopId must be an existing branch");
      const staffNeeded = {} as ShiftTemplate["staffNeeded"];
      const sn = body.staffNeeded ?? { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 };
      for (let wd = 0; wd < 7; wd++) staffNeeded[wd as 0] = Math.max(0, Number(sn[wd] ?? sn[String(wd)] ?? 1));
      const template: ShiftTemplate = {
        id: ctx.store.newId("tpl"),
        shopId,
        name: requireString(body, "name", { max: 40 }),
        start: requireMinuteSafe(body, "start"),
        end: requireMinuteSafe(body, "end"),
        breakName: optionalString(body, "breakName") ?? "Break",
        breakWindowStart: requireMinuteSafe(body, "breakWindowStart"),
        breakWindowEnd: requireMinuteSafe(body, "breakWindowEnd"),
        staffNeeded,
      };
      if (template.end <= template.start) throw new ApiError(422, "end must be after start");
      b.roster.shiftTemplates.push(template);
      return { template };
    },
  },
  {
    method: "PATCH", pattern: /^\/api\/shift-templates\/([^/]+)$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const t = b.roster.shiftTemplates.find((x) => x.id === ids[0]);
      if (!t) throw new ApiError(404, "Shift template not found");
      if (body.name !== undefined) t.name = requireString(body, "name", { max: 40 });
      if (body.start !== undefined) t.start = requireMinuteSafe(body, "start");
      if (body.end !== undefined) t.end = requireMinuteSafe(body, "end");
      if (t.end <= t.start) throw new ApiError(422, "end must be after start");
      if (body.breakWindowStart !== undefined) t.breakWindowStart = requireMinuteSafe(body, "breakWindowStart");
      if (body.breakWindowEnd !== undefined) t.breakWindowEnd = requireMinuteSafe(body, "breakWindowEnd");
      if (body.staffNeeded !== undefined) {
        for (let wd = 0; wd < 7; wd++) {
          const v = body.staffNeeded[wd] ?? body.staffNeeded[String(wd)];
          if (v !== undefined) t.staffNeeded[wd as 0] = Math.max(0, Number(v));
        }
        // Keep the shop's coverage floor in sync with staffing: the floor is the
        // max staff needed across the shop's templates, so coverage warnings fire
        // only on REAL gaps (unfilled slots), never on scheduled breaks. The
        // owner can still raise it afterwards for a stricter floor.
        const maxNeeded = Math.max(
          0,
          ...b.roster.shiftTemplates.filter((x) => x.shopId === t.shopId).map((x) => Math.max(...Object.values(x.staffNeeded))),
        );
        const shop = b.roster.shops.find((x) => x.id === t.shopId);
        if (shop) shop.minPeopleInShop = Math.max(shop.minPeopleInShop, maxNeeded);
      }
      return { template: t };
    },
  },
  {
    method: "DELETE", pattern: /^\/api\/shift-templates\/([^/]+)$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const idx = b.roster.shiftTemplates.findIndex((x) => x.id === ids[0]);
      if (idx < 0) throw new ApiError(404, "Shift template not found");
      b.roster.shiftTemplates.splice(idx, 1);
      return { removed: ids[0] };
    },
  },

  // ══ business settings (owner) ═════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/settings$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { settings: b.settings, business: { id: b.id, name: b.name } };
    },
  },
  {
    method: "PUT", pattern: /^\/api\/settings$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const s = b.settings;
      // Per-field bounds: 0 or absurd values would silently break the engine
      // (e.g. maxHoursPerDay=0 makes every assignment illegal; 25h/day is
      // impossible). Limits mirror the frontend input constraints.
      const BOUNDS: Record<string, { min: number; max: number }> = {
        maxHoursPerDay: { min: 1, max: 24 },
        maxHoursPerWeek: { min: 1, max: 80 },
        maxSpreadOverHours: { min: 1, max: 24 },
        breakRequiredAfterHours: { min: 1, max: 12 },
        mealBreakMinutes: { min: 0, max: 120 },
        minRestGapHours: { min: 0, max: 24 },
        restDaysPerWeek: { min: 0, max: 7 },
        offdayRequestsPerWeek: { min: 0, max: 7 },
      };
      const errors: string[] = [];
      for (const key of ["maxHoursPerDay", "maxHoursPerWeek", "maxSpreadOverHours", "breakRequiredAfterHours", "mealBreakMinutes", "minRestGapHours", "restDaysPerWeek", "offdayRequestsPerWeek"] as const) {
        if (body[key] !== undefined) {
          const n = Number(body[key]);
          if (!Number.isFinite(n) || n < 0) { errors.push(`${key} must be a non-negative number`); continue; }
          const bnd = BOUNDS[key]!;
          if (n < bnd.min || n > bnd.max) {
            errors.push(`${key} must be between ${bnd.min} and ${bnd.max}`);
            continue;
          }
          (s as any)[key] = n;
        }
      }
      if (errors.length > 0) throw new ApiError(422, errors.join("; "));
      if (body.offdayDeadline !== undefined) {
        const wd = Number(body.offdayDeadline.weekday);
        const time = Number(body.offdayDeadline.time);
        if (!Number.isInteger(wd) || wd < 0 || wd > 6 || !Number.isInteger(time) || time < 0 || time > 1440) {
          throw new ApiError(422, "offdayDeadline must be { weekday: 0-6, time: minutes 0-1440 }");
        }
        s.offdayDeadline = { weekday: wd as 0, time };
      }
      // Settings live in the shared roster state too, so the engine and AI see them.
      b.roster.business = structuredClone(s);
      return { settings: s };
    },
  },

  // ══ roster: draft (owner) ═════════════════════════════════════════════════
  {
    // Generate the draft for the current week. Pinned entries are preserved by
    // passing them as pinnedEntries into Lityang's generateRoster (V11).
    method: "POST", pattern: /^\/api\/roster\/generate$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const weekStart = body?.weekStart ? requireMonday(body, "weekStart") : b.roster.weekStart;
      // A published week is never re-planned: only swaps and replacements.
      if (weekStart === b.roster.weekStart && isWeekPublished(b, weekStart)) {
        throw new ApiError(409, "This week is already published, so it can't be regenerated. Swap staff or assign a replacement instead.");
      }
      // Every Regenerate rearranges the schedule: without an explicit seed, bump
      // the stored seed by 1 — same rules, fresh arrangement each press.
      const seed = body?.seed !== undefined
        ? Number(body.seed) || b.roster.seed
        : b.roster.seed + 1;
      // Coverage floor follows staffing (owner decision): floor = max staffNeeded
      // across the shop's templates. Warnings then fire only on unfilled slots.
      for (const shop of b.roster.shops) {
        const maxNeeded = Math.max(
          0,
          ...b.roster.shiftTemplates.filter((t) => t.shopId === shop.id).map((t) => Math.max(...Object.values(t.staffNeeded))),
        );
        shop.minPeopleInShop = maxNeeded;
      }
      const pinned = b.roster.entries.filter((e) => e.pinned && e.date >= weekStart && e.date < addDays(weekStart, 7));
      const result = generateRoster({
        weekStart,
        business: b.roster.business,
        shops: b.roster.shops,
        shiftTemplates: b.roster.shiftTemplates,
        staff: b.roster.staff,
        offDayRequests: approvedOnly(b.roster.offDayRequests),
        pinnedEntries: pinned,
        seed,
      });
      // Per-week drafts: stash the CURRENT week's draft before switching, and
      // restore the target week's saved draft if one exists (owner can flip
      // between weeks without regenerating each time).
      if (weekStart !== b.roster.weekStart) {
        if (!b.weekDrafts) b.weekDrafts = {};
        // Deep-copy on stash AND restore: the live roster is mutated in place
        // by edits/swaps, so sharing array/object references between the live
        // week and a stashed week lets one week's changes leak into the other.
        b.weekDrafts[b.roster.weekStart] = {
          entries: structuredClone(b.roster.entries),
          warnings: structuredClone(b.roster.warnings),
          seed: b.roster.seed,
        };
        const saved = b.weekDrafts[weekStart];
        if (saved) {
          b.roster.entries = structuredClone(saved.entries);
          b.roster.warnings = structuredClone(saved.warnings) as typeof b.roster.warnings;
          b.roster.seed = saved.seed;
          b.roster.weekStart = weekStart;
          return {
            weekStart: b.roster.weekStart,
            entries: b.roster.entries,
            warnings: b.roster.warnings,
            ungivenOffDays: result.ungivenOffDays,
            pinnedCount: 0,
            restored: true,
          };
        }
        // No saved draft but the week is published: open the published roster
        // as the draft (never re-plan a published week).
        const published = [...b.published].reverse().find((p) => p.weekStart === weekStart);
        if (published) {
          b.roster.entries = structuredClone(published.entries);
          b.roster.weekStart = weekStart;
          b.roster.warnings = rescanWarnings(b.roster);
          return {
            weekStart: b.roster.weekStart,
            entries: b.roster.entries,
            warnings: b.roster.warnings,
            ungivenOffDays: [],
            pinnedCount: 0,
            restored: true,
          };
        }
      }
      b.roster.entries = result.entries;
      b.roster.warnings = result.warnings;
      b.roster.seed = seed;
      b.roster.weekStart = weekStart; // active draft week follows the generate
      return {
        weekStart: b.roster.weekStart,
        entries: b.roster.entries,
        warnings: b.roster.warnings,
        ungivenOffDays: result.ungivenOffDays,
        pinnedCount: pinned.length,
      };
    },
  },
  {
    method: "GET", pattern: /^\/api\/roster\/draft$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return {
        weekStart: b.roster.weekStart,
        /** Published weeks can't be regenerated — only swaps/replacements. */
        published: isWeekPublished(b, b.roster.weekStart),
        entries: b.roster.entries,
        warnings: b.roster.warnings,
        staff: b.roster.staff.filter((s) => !s.removedAt).map(publicStaff),
        branches: b.roster.shops.filter((s) => !s.removedAt),
        templates: b.roster.shiftTemplates,
        offDayRequests: b.roster.offDayRequests,
      };
    },
  },
  {
    // Manual edit of one draft entry (assign/unassign, move to template, pin).
    method: "PATCH", pattern: /^\/api\/roster\/draft\/entries\/([^/]+)$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const entry = findEntry(b.roster, ids[0]!);
      if (!entry) throw new ApiError(404, "Roster entry not found");
      if (body.staffId !== undefined) {
        if (body.staffId !== "unassigned" && !b.roster.staff.some((s) => s.id === body.staffId && s.active && !s.removedAt)) {
          throw new ApiError(422, "staffId must be an active staff or \"unassigned\"");
        }
        entry.staffId = body.staffId;
      }
      if (body.shiftTemplateId !== undefined) {
        const t = b.roster.shiftTemplates.find((x) => x.id === body.shiftTemplateId);
        if (!t) throw new ApiError(422, "Unknown shiftTemplateId");
        entry.shiftTemplateId = t.id;
        entry.shopId = t.shopId;
        entry.start = t.start;
        entry.end = t.end;
        entry.breakStart = undefined;
        entry.end = t.end;
      }
      if (body.date !== undefined) {
        const date = requireIsoDate(body, "date");
        if (!datesOfWeek(b.roster.weekStart).includes(date)) {
          throw new ApiError(422, `date must be within the draft week ${b.roster.weekStart}`);
        }
        entry.date = date;
      }
      if (body.pinned !== undefined) entry.pinned = Boolean(body.pinned);
      entry.changeNote = `Manual edit (${ctx.user.name})`;
      b.roster.warnings = rescanWarnings(b.roster);
      return { entry, warnings: b.roster.warnings };
    },
  },
  {
    method: "DELETE", pattern: /^\/api\/roster\/draft\/entries\/([^/]+)$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const idx = b.roster.entries.findIndex((e) => e.id === ids[0]);
      if (idx < 0) throw new ApiError(404, "Roster entry not found");
      b.roster.entries.splice(idx, 1);
      b.roster.warnings = rescanWarnings(b.roster);
      return { removed: ids[0], warnings: b.roster.warnings };
    },
  },
  {
    // Add an extra shift to the draft (manual "add" path, hard-rule checked).
    method: "POST", pattern: /^\/api\/roster\/draft\/entries$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const template = b.roster.shiftTemplates.find((t) => t.id === requireString(body, "shiftTemplateId"));
      if (!template) throw new ApiError(422, "Unknown shiftTemplateId");
      const date = requireIsoDate(body, "date");
      if (!datesOfWeek(b.roster.weekStart).includes(date)) throw new ApiError(422, `date must be within the draft week`);
      const staffId = body.staffId && body.staffId !== "unassigned" ? requireString(body, "staffId") : "unassigned";
      let hasViolations = false;
      if (staffId !== "unassigned") {
        const staff = b.roster.staff.find((s) => s.id === staffId && s.active && !s.removedAt);
        if (!staff) throw new ApiError(422, "Unknown or inactive staffId");
        const ruleCtx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
        const violations = checkAssignment(ruleCtx, b.roster.entries, staffId, date, template.shopId, { start: template.start, end: template.end });
        hasViolations = violations.length > 0;
        if (hasViolations && body.force !== true) {
          throw new ApiError(409, "Hard-rule violations", { violations, hint: "Send force:true to save anyway (entry will be pinned and flagged)." });
        }
      }
      const entry = {
        id: ctx.store.newId("ent"),
        staffId,
        shopId: template.shopId,
        shiftTemplateId: template.id,
        date,
        start: template.start,
        end: template.end,
        status: "normal" as const,
        pinned: hasViolations, // rule-breaking-but-accepted edits survive regeneration
        ruleWarning: hasViolations,
        changeNote: `Manual add (${ctx.user.name})`,
      };
      b.roster.entries.push(entry);
      b.roster.warnings = rescanWarnings(b.roster);
      return { entry, warnings: b.roster.warnings };
    },
  },

  // ══ publish / history ═════════════════════════════════════════════════════
  {
    method: "POST", pattern: /^\/api\/roster\/publish$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const weekStart = body?.weekStart ? requireMonday(body, "weekStart") : b.roster.weekStart;
      weekState(b, weekStart);
      if (b.roster.entries.length === 0) throw new ApiError(409, "Draft roster is empty — generate or add shifts first");
      const record = {
        weekStart: b.roster.weekStart,
        entries: structuredClone(b.roster.entries),
        warnings: structuredClone(b.roster.warnings),
        publishedAt: new Date().toISOString(),
        publishedBy: ctx.user.name,
      };
      const republished = b.published.some((p) => p.weekStart === record.weekStart);
      b.published.push(record);
      ctx.store.notify(b, {
        userId: null, // staff-targeted notifications are fanned out below
        type: "roster_published",
        message: `Roster for week ${b.roster.weekStart} ${republished ? "republished" : "published"}.`,
      });
      // One notification per staff user so the portal can list them.
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "staff") {
          ctx.store.notify(b, { userId: u.id, type: "roster_published", message: publishedMessage(b.roster.weekStart, republished) });
        }
      }
      return { published: record };
    },
  },
  {
    method: "GET", pattern: /^\/api\/roster\/published$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { published: b.published.map((p) => ({ weekStart: p.weekStart, publishedAt: p.publishedAt, publishedBy: p.publishedBy, entryCount: p.entries.length })) };
    },
  },
  {
    method: "GET", pattern: /^\/api\/roster\/published\/([^/]+)$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const record = [...b.published].reverse().find((p) => p.weekStart === ids[0]);
      if (!record) throw new ApiError(404, "No published roster for that week");
      return { published: record };
    },
  },
  {
    // STAFF view: only published rosters are readable. Drafts are 403/404.
    method: "GET", pattern: /^\/api\/staff-portal\/roster$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const latest = b.published[b.published.length - 1];
      if (!latest) throw new ApiError(404, "No published roster yet");
      const mine = latest.entries.filter((e) => e.staffId === staffId);
      // Shifts this staff gave up through approved leave: still shown to them
      // (crossed out) with who covers. Kept apart from `entries`, which stays
      // "shifts I work".
      const leaveDays = latest.entries
        .filter((e) => e.leaveByStaffId === staffId && e.staffId !== staffId)
        .map((e) => {
          const req = b.roster.offDayRequests.find((r) => r.staffId === staffId && r.date === e.date && r.status === "given");
          const cover = e.staffId === "unassigned" ? null : b.roster.staff.find((s) => s.id === e.staffId)?.name ?? null;
          return { id: e.id, date: e.date, shopId: e.shopId, start: e.start, end: e.end, reason: req?.reason ?? null, coverName: cover };
        });
      return { weekStart: latest.weekStart, publishedAt: latest.publishedAt, entries: mine, leaveDays };
    },
  },

  // ══ off-day requests ══════════════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/offdays$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { requests: b.roster.offDayRequests };
    },
  },
  {
    method: "POST", pattern: /^\/api\/offdays$/, roles: "staff", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const date = requireIsoDate(body, "date");
      const kind: OffDayRequestKind = body.kind === undefined ? "offday" : requireKind(body.kind);
      const weekStart = mondayOf(date);
      const dates = datesOfWeek(weekStart);
      const isLive = (r: OffDayRequest) => r.status === "requested" || r.status === "given";

      // One live request per staff per date, whatever the kind.
      if (b.roster.offDayRequests.some((r) => r.staffId === staffId && r.date === date && isLive(r))) {
        throw new ApiError(409, `You already have a request for ${date}`);
      }

      if (kind === "leave") {
        // Leave = skip one of MY shifts. Must be applied at least one day
        // before the shift (server local date, so MYT on the shop's PC).
        const tomorrow = addDays(isoDate(new Date()), 1);
        if (date < tomorrow) {
          throw new ApiError(422, `Leave must be applied at least one day before the shift (earliest: ${tomorrow})`);
        }
        const latest = b.published[b.published.length - 1];
        const hasShift = b.roster.entries.some((e) => e.staffId === staffId && e.date === date) ||
          (latest?.entries ?? []).some((e) => e.staffId === staffId && e.date === date);
        if (!hasShift) {
          throw new ApiError(422, `You have no shift on ${date} — use "Request off day" instead`);
        }
      } else {
        // Off day = any date (no shift needed). The weekly allowance still
        // applies; only live OFF-DAY requests count (leave does not).
        const mineThisWeek = b.roster.offDayRequests.filter(
          (r) => r.staffId === staffId && (r.kind ?? "offday") === "offday" && dates.includes(r.date) && isLive(r),
        );
        if (mineThisWeek.length >= b.settings.offdayRequestsPerWeek) {
          throw new ApiError(409, `Off-day request limit reached (${b.settings.offdayRequestsPerWeek} per week)`);
        }
      }
      const request: OffDayRequest = {
        id: ctx.store.newId("od"),
        kind,
        staffId,
        weekStart,
        date,
        note: optionalString(body, "note"),
        reason: body.reason !== undefined ? requireReason(body.reason) : undefined,
        status: "requested",
        attachments: [],
      };
      b.roster.offDayRequests.push(request);
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "owner") {
          ctx.store.notify(b, { userId: u.id, type: "leave_requested", message: `${ctx.user.name} ${kind === "leave" ? "applied for leave on" : "requested an off day on"} ${date} — waiting for your approval.` });
        }
      }
      return { request };
    },
  },
  {
    // F9: staff uploads proof (MC/letter) to their own pending request.
    // Body: { fileName, mimeType, base64 }. Max 3 files × 5 MB, jpg/png/pdf only.
    // Stored on disk under data/attachments (never in git); Supabase Storage's
    // private bucket replaces this path at deploy time without API changes.
    method: "POST", pattern: /^\/api\/offdays\/([^/]+)\/attachments$/, roles: "staff", handler: async (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const req = b.roster.offDayRequests.find((r) => r.id === ids[0]);
      if (!req) throw new ApiError(404, "Off-day request not found");
      if (req.staffId !== ctx.user.staffId) throw new ApiError(403, "Not your request");
      if (req.status !== "requested") throw new ApiError(409, "Can only attach files while pending");

      const fileName = requireString(body, "fileName", { max: 120 });
      const mimeType = requireString(body, "mimeType", { max: 60 });
      const base64 = requireString(body, "base64", { max: 7_000_000 });
      if (!["image/jpeg", "image/jpg", "image/png", "application/pdf"].includes(mimeType)) {
        throw new ApiError(422, "mimeType must be image/jpeg, image/png, or application/pdf");
      }
      const size = Math.floor(base64.length * 3 / 4);
      if (size > 5 * 1024 * 1024) throw new ApiError(413, "File too large (max 5 MB)");
      if ((req.attachments?.length ?? 0) >= 3) throw new ApiError(409, "Max 3 files per request");

      const storagePath = path.join(b.id, `${req.id}-${ctx.store.newId("att")}${extFor(mimeType)}`);
      const abs = path.join(ATTACHMENT_DIR, storagePath);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const bytes = Buffer.from(base64, "base64");
      fs.writeFileSync(abs, bytes);
      // Live deploy: the host disk is wiped on redeploy, so keep the bytes in Postgres too.
      if (ctx.store.remote) await ctx.store.remote.putFile(storagePath, bytes);

      const att = { id: ctx.store.newId("f"), fileName, mimeType, size, storagePath, uploadedAt: new Date().toISOString() };
      (req.attachments ??= []).push(att);
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "owner") {
          ctx.store.notify(b, { userId: u.id, type: "proof_added", message: `${ctx.user.name} added proof "${fileName}" to ${req.date} request.` });
        }
      }
      return { attachment: att, request: req };
    },
  },
  {
    // F9: ONLY the owner downloads attachments (spec: never shown to other
    // staff, never in pictures, never sent to the AI). The short-lived token
    // mirrors a signed URL; at deploy time this becomes Supabase Storage's
    // createSignedUrl without frontend changes.
    method: "GET", pattern: /^\/api\/attachments\/([^/]+)\/token$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const found = b.roster.offDayRequests.flatMap((r) => r.attachments ?? []).find((a) => a.id === ids[0]);
      if (!found) throw new ApiError(404, "Attachment not found");
      const token = ctx.store.newId("sig");
      attachmentTokens.set(token, { businessId: b.id, storagePath: found.storagePath, fileName: found.fileName, expiresAt: Date.now() + 60_000 });
      return { url: `/api/attachments/${token}`, expiresInSec: 60, fileName: found.fileName };
    },
  },
  {
    method: "GET", pattern: /^\/api\/attachments\/([a-zA-Z0-9-]+)$/, handler: async (ctx, _body, _p, ids) => {
      const entry = attachmentTokens.get(ids[0]!);
      if (!entry || entry.expiresAt < Date.now()) {
        attachmentTokens.delete(ids[0]!);
        throw new ApiError(403, "Link expired — ask the admin to reopen the file");
      }
      const abs = path.join(ATTACHMENT_DIR, entry.storagePath);
      if (!abs.startsWith(ATTACHMENT_DIR)) throw new ApiError(404, "File missing");
      const data = fs.existsSync(abs) ? fs.readFileSync(abs) : (await ctx.store.remote?.getFile(entry.storagePath)) ?? null;
      if (!data) throw new ApiError(404, "File missing");
      return { __raw: data, __headers: { "Content-Type": entry.fileName.endsWith(".pdf") ? "application/pdf" : "image/png", "Content-Disposition": `inline; filename="${entry.fileName}"` } };
    },
  },
  {
    // OWNER APPROVAL of an off-day or leave request. Nothing is given until
    // the owner calls this. It re-runs the generator with the request treated as a hard rule;
    // if staffing permits, the request is honoured ("given"). If it cannot be
    // honoured, the engine's un-give logic records a reason and this endpoint
    // proposes the next-best alternative date (a day the staff has no shift).
    method: "POST", pattern: /^\/api\/offdays\/([^/]+)\/allocate$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const req = b.roster.offDayRequests.find((r) => r.id === ids[0]);
      if (!req) throw new ApiError(404, "Off-day request not found");
      if (req.status !== "requested") throw new ApiError(409, `Request already ${req.status}`);

      // The leave may fall in a week other than the one loaded on the owner
      // screen: do all the work on THAT week (its saved draft, else its
      // published copy) and put the loaded week back afterwards.
      return withRosterWeek(b, mondayOf(req.date), () => {
        const keepRosterEarly = req.kind === "leave" || isWeekPublished(b, b.roster.weekStart);
        // Owner chose the cover while approving (Leave page: approve + pick in
        // one step). Validate everything BEFORE changing anything.
        const chosenCovers = keepRosterEarly ? parseChosenCovers(b, req, body) : null;

        // LEAVE (staff applied on a specific shift): approval never reshuffles the
        // week. Only the leaver's own shifts on that date open up, then cover is
        // arranged for exactly those slots (day swap / auto-assign / owner pick),
        // so the roster shows "X on leave → Y covers".
        // OFF-DAY requests still go through the engine, which re-plans the
        // unpinned week around them and may refuse with an alternative date —
        // but only while the week is unpublished. Once published, an off day
        // is handled like leave: open that staff's shift and arrange cover.
        const keepRoster = req.kind === "leave" || isWeekPublished(b, b.roster.weekStart);
        if (!keepRoster) {
          const result = generateRoster({
            weekStart: b.roster.weekStart,
            business: b.roster.business,
            shops: b.roster.shops,
            shiftTemplates: b.roster.shiftTemplates,
            staff: b.roster.staff,
            // Approving = test THIS request + already-approved ones. Other pending
            // requests stay pending and don't block or shape the result.
            offDayRequests: approvedOnly(b.roster.offDayRequests, req.id),
            pinnedEntries: b.roster.entries.filter((e) => e.pinned),
            seed: b.roster.seed + 1,
          });
          const ungiven = result.ungivenOffDays.find((u) => u.requestId === req.id);
    
          b.roster.entries = result.entries;
          b.roster.warnings = result.warnings;
          b.roster.seed += 1;
    
          // Approved leave is hard rule 3 — it wins even over PINNED shifts. Any
          // entry of this staff on the requested date (pinned or not) is opened by
          // applyGivenOffDay below, so being "still scheduled" is not a failure.
          const ungivenOnly = ungiven !== undefined;
          if (ungivenOnly) {
            // Engine could not honour it: record reason + pick an alternative day.
            req.status = "not_given";
            req.notGivenReason = ungiven?.reason ?? "Engine could not honour the request without leaving a shift short";
            const dates = datesOfWeek(b.roster.weekStart);
            const busy = new Set(result.entries.filter((e) => e.staffId === req.staffId).map((e) => e.date));
            const fixedOff = requireStaffRecord(b, req.staffId).fixedOffDay;
            req.alternativeDate = dates.find(
              (d) => d !== req.date && !busy.has(d) && d !== req.date && weekdayOf(d) !== fixedOff,
            ) ?? null;
            ctx.store.notify(b, { userId: staffUserId(ctx, b, req.staffId), staffId: req.staffId, type: "leave_denied", message: `Your request for ${req.date} could not be approved. Alternative: ${req.alternativeDate ?? "none"}.` });
            return { allocated: false, request: req, warnings: b.roster.warnings };
          }
        }

        // Honoured. Open the staff's shifts on that date (for leave: their own
        // shift; for an off day: any pinned shift the engine had to keep).
        req.status = "given";
        applyGivenOffDay(b, req);
        const request_auto_logs: { date: string; pick: string }[] = [];

        // Advance-notice cover (owner workflow decision):
        //   ≥3 days ahead → the system arranges cover itself: first a rule-checked
        //   DAY SWAP, else AUTO-ASSIGN the best-ranked available staff.
        //   ≤2 days ahead → the slot stays open and the OWNER picks the cover.
        const todayIso = new Date().toISOString().slice(0, 10);
        const daysFromToday = Math.round(
          (new Date(req.date + "T12:00:00").getTime() - new Date(todayIso + "T12:00:00").getTime()) / 86400000,
        );
        let autoAssigned: { staffId: string; staffName: string } | null = null;
        const leaverName = requireStaffRecord(b, req.staffId).name;
        const leaveLabel = `🔄 ${leaverName} on leave (${req.reason ?? "unspecified"})`;
        const isOtShop = (shopId: string) => b.roster.shops.find((s) => s.id === shopId)?.ot === true;

        const openSlots = b.roster.entries.filter(
          (e) => e.staffId === "unassigned" && e.date === req.date && e.leaveByStaffId === req.staffId,
        );

        if (chosenCovers) {
          const result = applyChosenCovers(b, ctx, req, openSlots, chosenCovers);
          return { allocated: true, request: req, warnings: b.roster.warnings, autoAssigned: null, swappedWith: null, covers: result };
        }

        // ── Advance-leave DAY SWAP (≥3 days ahead) ──
        // The leaver swaps work days with a colleague: the colleague works the
        // leave date, the leaver works the colleague's other day. Days per staff
        // stay the same. Both moves are checked against the hard rules.
        let swappedWith: { name: string; theirDate: string } | null = null;
        if (daysFromToday >= 3) {
          const slot = openSlots.find((s) => !s.pinned && !isOtShop(s.shopId));
          const cand = slot ? findDaySwapOptions(b, req.staffId, req.date, slot, todayIso)[0] ?? null : null;
          if (slot && cand) {
            const partner = applyDaySwap(b, ctx, req, slot, cand, "auto");
            swappedWith = { name: partner.name, theirDate: cand.date };
          }
        }

        // ── Auto-assign any slot still open (≥3 days ahead) ──
        // Covers the no-legal-swap case and a leaver's OT evening on that date.
        const stillOpen = openSlots.filter((s) => s.staffId === "unassigned");
        if (daysFromToday >= 3 && stillOpen.length > 0) {
          const actions = stillOpen.map(() => ({ type: "apply_leave" as const, staffId: req.staffId, date: req.date }));
          const ranked = rankReplacements(b.roster, actions);
          const used = new Set<string>();
          for (const slot of stillOpen) {
            const ranking = ranked.find((r) => r.shopId === slot.shopId && r.date === slot.date && r.rankedStaffIds.length > 0);
            const pickId = ranking?.rankedStaffIds.find((id) => !used.has(id));
            if (!pickId) continue;
            used.add(pickId);
            const cover = requireStaffRecord(b, pickId);
            slot.staffId = pickId;
            slot.status = "replacement";
            slot.changeNote = `${leaveLabel} → ${cover.name} covers (auto-assigned)`;
            request_auto_logs.push({ date: slot.date, pick: cover.name });
            ctx.store.notify(b, {
              userId: staffUserId(ctx, b, pickId), staffId: pickId, type: "replacement_requested",
              message: `Auto-assigned: you cover ${req.date} (${slot.shopId}) because ${leaverName} is on leave. Reply to the admin if you cannot make it.`,
            });
          }
          if (request_auto_logs.length > 0) {
            const coverName = request_auto_logs.map((l) => l.pick).join(", ");
            ctx.store.notify(b, {
              userId: staffUserId(ctx, b, req.staffId), staffId: req.staffId, type: "leave_approved",
              message: `Your leave on ${req.date} is approved — ${coverName} will cover your shift automatically.`,
            });
            for (const u of ctx.store.users.values()) {
              if (u.businessId === b.id && u.role === "owner") {
                ctx.store.notify(b, { userId: u.id, type: "info", message: `Advance leave ${req.date}: auto-assigned ${coverName} as replacement (≥3 days ahead).` });
              }
            }
            const first = stillOpen.find((s) => s.staffId !== "unassigned")!;
            autoAssigned = { staffId: first.staffId, staffName: request_auto_logs[0]!.pick };
            pushAudit(b, `Advance-leave auto-replacement for ${req.date}: ${coverName}`, ctx, { entries: b.roster.entries });
          }
        }

        b.roster.warnings = rescanWarnings(b.roster);

        // Tell the leaver who covers (only the slots this request vacated).
        const coverNames = [...new Set(openSlots.filter((s) => s.staffId !== "unassigned").map((s) => requireStaffRecord(b, s.staffId).name))];
        const stillOpenCount = openSlots.filter((s) => s.staffId === "unassigned").length;
        const what = (req.kind ?? "offday") === "leave" ? "Leave" : "Off-day";
        const coverNote = coverNames.length > 0
          ? `${what} ${req.date} approved — ${coverNames.join(", ")} covers your shift that day.`
          : stillOpenCount > 0
            ? `${what} ${req.date} approved — your manager is arranging cover.`
            : `${what} ${req.date} approved.`;
        if (!swappedWith && autoAssigned === null) ctx.store.notify(b, { userId: staffUserId(ctx, b, req.staffId), staffId: req.staffId, type: "leave_approved", message: coverNote });
        return { allocated: true, request: req, warnings: b.roster.warnings, autoAssigned, swappedWith };
      });
    },
  },
  {
    method: "PATCH", pattern: /^\/api\/offdays\/([^/]+)$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const req = b.roster.offDayRequests.find((r) => r.id === ids[0]);
      if (!req) throw new ApiError(404, "Off-day request not found");
      const status = body.status;
      const hasStatus = status !== undefined;
      if (hasStatus && !["requested", "given", "not_given", "cancelled"].includes(status)) {
        throw new ApiError(422, "status must be requested | given | not_given | cancelled");
      }
      if (hasStatus) req.status = status;
      if (hasStatus && status === "given") applyGivenOffDay(b, req);
      if (hasStatus && status === "not_given" && body.notGivenReason) req.notGivenReason = String(body.notGivenReason);
      if (body.cover !== undefined) {
        req.cover = String(body.cover);
        // Stamp the cover on any OPEN slot left by this leave (the roster shows it).
        for (const e of b.roster.entries) {
          if (e.leaveByStaffId === req.staffId && e.date === req.date) {
            e.changeNote = `🔄 ${requireStaffRecord(b, req.staffId).name} on leave (${req.reason ?? "unspecified"}) → ${req.cover} covers`;
          }
        }
      }
      b.roster.warnings = rescanWarnings(b.roster);
      const staffName = requireStaffRecord(b, req.staffId).name;
      const type = status === "given" ? "leave_approved" : status === "not_given" ? "leave_denied" : "info";
      const what = (req.kind ?? "offday") === "leave" ? "leave" : "off-day request";
      const outcome = status === "given" ? "approved" : status === "not_given" ? "rejected" : status;
      ctx.store.notify(b, { userId: null, staffId: req.staffId, type, message: `${staffName}'s ${what} for ${req.date} ${outcome}.` });
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "staff" && u.staffId === req.staffId) {
          ctx.store.notify(b, { userId: u.id, type, message: `Your ${what} for ${req.date} was ${outcome}.` });
        }
      }
      return { request: req, warnings: b.roster.warnings };
    },
  },
];

// ── helpers defined after the table (hoisted) ────────────────────────────────

function requireMinuteSafe(body: any, field: string): number {
  const n = Number(body?.[field]);
  if (!Number.isInteger(n) || n < 0 || n > 1440) throw new ApiError(422, `${field} must be minutes 0–1440`);
  return n;
}

/** Audit entry for manual (non-AI) owner operations (P3 swap etc.). */
function recordManualAudit(b: BusinessData, ctx: ApiContext, summary: string, afterEntries: RosterEntryLike[]): void {
  b.audit.push({
    id: `audit-manual-${Date.now().toString(36)}-${b.audit.length + 1}`,
    at: new Date().toISOString(),
    proposalId: "",
    summary,
    beforeEntries: [],
    beforeRequests: [],
    afterEntries: afterEntries.map((e) => ({ ...e })),
  });
}
type RosterEntryLike = import("./types").RosterEntry;

/**
 * V11: approved leave applies IMMEDIATELY — the staff's shifts on that date
 * become open (unassigned) slots so replacements can be arranged. It also
 * affects the latest PUBLISHED roster: the published copy is re-derived with
 * the leave applied so staff-facing availability and manpower coverage reflect
 * it without republishing (the published record is replaced in place).
 */
function applyGivenOffDay(b: BusinessData, req: OffDayRequest): void {
  const staffName = requireStaffRecord(b, req.staffId).name;
  // Owner's approved cover choice (staff name or "Owner") appears on the roster.
  const coverNote = req.cover ? ` → ${req.cover} covers` : "";
  for (const e of b.roster.entries) {
    if (e.staffId === req.staffId && e.date === req.date) {
      e.staffId = "unassigned";
      // Owner-facing: WHO took leave, WHY, and WHO covers.
      e.changeNote = `🔄 ${staffName} on leave (${req.reason ?? "unspecified"})${coverNote}`;
      e.leaveByStaffId = req.staffId;
    }
  }
  // Latest published copy OF THE LEAVE'S WEEK (not just the newest publish,
  // which may be a different week).
  const leaveWeek = mondayOf(req.date);
  const latest = [...b.published].reverse().find((p) => p.weekStart === leaveWeek);
  if (latest) {
    latest.entries = latest.entries.map((e) =>
      e.staffId === req.staffId && e.date === req.date
        ? { ...e, staffId: "unassigned", changeNote: `🔄 ${staffName} on leave (${req.reason ?? "unspecified"})${coverNote}`, leaveByStaffId: req.staffId }
        : e,
    );
  }
}

/**
 * Repair drafts for leave approved before leave markers were kept per week:
 * the old approval re-planned the week from scratch, so the PUBLISHED copy
 * shows "X on leave" but the owner's draft does not. For every approved
 * request, copy the marker from the latest published copy of its week into
 * that week's draft (live roster or saved week draft):
 *   - the leaver still holds the shift in the draft → open it (unassigned);
 *   - someone else now works that slot → they are shown as the cover;
 *   - the slot is gone from the draft → re-add it as an open slot.
 * Idempotent. Returns how many draft entries changed.
 */
export function reconcileLeaveMarkers(b: BusinessData): number {
  let changed = 0;
  const staffName = (id: string) => b.roster.staff.find((s) => s.id === id)?.name ?? id;
  for (const req of b.roster.offDayRequests) {
    if (req.status !== "given") continue;
    const week = mondayOf(req.date);
    const published = [...b.published].reverse().find((p) => p.weekStart === week);
    const marked = (published?.entries ?? []).filter((e) => e.leaveByStaffId === req.staffId && e.date === req.date);
    if (marked.length === 0) continue;
    const draft = week === b.roster.weekStart ? b.roster.entries : b.weekDrafts?.[week]?.entries;
    if (!draft) continue;
    const label = `🔄 ${staffName(req.staffId)} on leave (${req.reason ?? "unspecified"})`;
    for (const p of marked) {
      const sameSlot = (e: RosterEntryLike) => e.date === p.date && e.shopId === p.shopId && e.start === p.start && e.end === p.end;
      if (draft.some((e) => sameSlot(e) && e.leaveByStaffId === req.staffId)) continue; // already marked
      const target = draft.find((e) => sameSlot(e) && e.staffId === req.staffId)
        ?? draft.find((e) => sameSlot(e) && !e.leaveByStaffId);
      if (!target) {
        draft.push({ ...structuredClone(p), staffId: "unassigned", status: "normal", changeNote: label, leaveByStaffId: req.staffId });
      } else if (target.staffId === req.staffId || target.staffId === "unassigned") {
        target.staffId = "unassigned";
        target.changeNote = label;
        target.leaveByStaffId = req.staffId;
      } else {
        target.status = "replacement";
        target.changeNote = `${label} → ${staffName(target.staffId)} covers`;
        target.leaveByStaffId = req.staffId;
      }
      changed++;
    }
  }
  return changed;
}

/**
 * Run `fn` with the live roster switched to `weekStart`. When that is not the
 * week loaded on the owner screen, the target week's saved draft is loaded
 * (or, if none, a copy of its latest published roster), `fn` works on it, the
 * result is saved back as that week's draft, and the loaded week is restored.
 * Lets approvals for any week mark and cover the right shifts.
 */
function withRosterWeek<T>(b: BusinessData, weekStart: string, fn: () => T): T {
  if (weekStart === b.roster.weekStart) return fn();
  if (!b.weekDrafts) b.weekDrafts = {};
  const home = { weekStart: b.roster.weekStart, entries: b.roster.entries, warnings: b.roster.warnings, seed: b.roster.seed };
  const saved = b.weekDrafts[weekStart];
  const published = [...b.published].reverse().find((p) => p.weekStart === weekStart);
  b.roster.weekStart = weekStart;
  b.roster.entries = saved ? structuredClone(saved.entries) : published ? structuredClone(published.entries) : [];
  b.roster.warnings = saved ? (structuredClone(saved.warnings) as typeof b.roster.warnings) : [];
  b.roster.seed = saved?.seed ?? home.seed;
  try {
    const result = fn();
    b.weekDrafts[weekStart] = {
      entries: structuredClone(b.roster.entries),
      warnings: structuredClone(b.roster.warnings),
      seed: b.roster.seed,
    };
    // The response's warnings belong to the target week; the owner screen
    // reloads its own (loaded) week afterwards.
    return result;
  } finally {
    b.roster.weekStart = home.weekStart;
    b.roster.entries = home.entries;
    b.roster.warnings = home.warnings;
    b.roster.seed = home.seed;
  }
}

/** The leaver's own shifts on the request date (before approval opens them). */
function leaverSlots(b: BusinessData, req: OffDayRequest): RosterEntryLike[] {
  return b.roster.entries.filter((e) => e.staffId === req.staffId && e.date === req.date);
}

/**
 * Body `covers: { [entryId]: staffId | "owner" }` sent with an approval. Every
 * shift the leaver has that day must get a choice; each staff pick must pass
 * the hard rules with the leaver taken off those shifts. Throws (nothing
 * changed yet) when invalid; null when the body has no covers.
 */
function parseChosenCovers(b: BusinessData, req: OffDayRequest, body: any): Map<string, string> | null {
  const raw = body?.covers;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ApiError(422, "covers must be an object { entryId: staffId | \"owner\" }");
  const slots = leaverSlots(b, req);
  const picks = new Map<string, string>();
  for (const slot of slots) {
    const v = raw[slot.id];
    if (typeof v !== "string" || v.trim() === "") throw new ApiError(422, `Choose who covers the ${minutesToHHMM(slot.start)}–${minutesToHHMM(slot.end)} shift on ${slot.date}`);
    picks.set(slot.id, v.trim());
  }
  // Rule-check staff picks against the roster with the leaver off these shifts.
  const ruleCtx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
  const working = b.roster.entries.map((e) => slots.some((s) => s.id === e.id) ? { ...e, staffId: "unassigned" } : e);
  for (const slot of slots) {
    const pick = picks.get(slot.id)!;
    if (pick.toLowerCase() === "owner") { picks.set(slot.id, "owner"); continue; }
    const staff = b.roster.staff.find((s) => s.id === pick && s.active && !s.removedAt);
    if (!staff || pick === req.staffId) throw new ApiError(422, "Pick an active staff member other than the one on leave, or \"owner\"");
    const rest = working.filter((e) => e.id !== slot.id);
    const codes = checkAssignment(ruleCtx, rest, pick, slot.date, slot.shopId, { start: slot.start, end: slot.end, breakStart: slot.breakStart, breakEnd: slot.breakEnd });
    if (codes.length > 0) throw new ApiError(409, `${staff.name} can't cover this shift (${codes.join(", ")}) — pick someone else`, { violations: codes });
    const w = working.find((e) => e.id === slot.id)!;
    w.staffId = pick; // later slots on the same day see this pick
  }
  return picks;
}

/** Apply the owner's chosen covers to the just-opened slots (draft + published copy). */
function applyChosenCovers(b: BusinessData, ctx: ApiContext, req: OffDayRequest, openSlots: RosterEntryLike[], picks: Map<string, string>) {
  const leaverName = requireStaffRecord(b, req.staffId).name;
  const leaveLabel = `🔄 ${leaverName} on leave (${req.reason ?? "unspecified"})`;
  const out: { entryId: string; cover: string }[] = [];
  for (const slot of openSlots) {
    const pick = picks.get(slot.id);
    if (!pick) continue;
    if (pick === "owner") {
      req.cover = "Owner";
      slot.changeNote = `${leaveLabel} → Admin covers`;
      out.push({ entryId: slot.id, cover: "Owner" });
      continue;
    }
    const cover = requireStaffRecord(b, pick);
    slot.staffId = pick;
    slot.status = "replacement";
    slot.changeNote = `${leaveLabel} → ${cover.name} covers`;
    out.push({ entryId: slot.id, cover: cover.name });
    const uid = [...ctx.store.users.values()].find((u) => u.businessId === b.id && u.staffId === pick)?.id ?? null;
    ctx.store.notify(b, {
      userId: uid, staffId: pick, type: "replacement_requested",
      message: `You cover ${slot.date} ${minutesToHHMM(slot.start)}–${minutesToHHMM(slot.end)} (${slot.shopId}) because ${leaverName} is on leave.`,
    });
  }
  // Staff see it without a re-publish: patch the week's published copy too.
  const pub = [...b.published].reverse().find((p) => p.weekStart === mondayOf(req.date));
  if (pub) {
    const byId = new Map(openSlots.map((s) => [s.id, s]));
    pub.entries = pub.entries.map((e) => byId.has(e.id) ? { ...byId.get(e.id)! } : e);
  }
  b.roster.warnings = rescanWarnings(b.roster);
  const names = [...new Set(out.map((o) => o.cover))];
  const leaverUid = [...ctx.store.users.values()].find((u) => u.businessId === b.id && u.staffId === req.staffId)?.id ?? null;
  ctx.store.notify(b, {
    userId: leaverUid, staffId: req.staffId, type: "leave_approved",
    message: `Your leave on ${req.date} is approved${names.length ? ` — ${names.join(", ")} covers your shift` : ""}.`,
  });
  pushAudit(b, `Leave ${req.date} approved: ${leaverName} → ${names.join(", ") || "no shift"}`, ctx, { entries: b.roster.entries });
  return out;
}

/**
 * Advance-leave day swap: find a colleague's regular shift (on a later day
 * than today, not pinned) to trade with the leaver's vacated `slot`. The
 * colleague moves to the leave date and the leaver takes the colleague's day.
 * Both moves must pass every hard rule (allowed shops, off days/leave,
 * unavailability, hour caps, rest gaps). Same-shop partners are preferred.
 * Returns every legal option (the colleague's entry to trade), best first:
 * same shop, then the day closest to the leave date. Empty = no legal swap.
 */
function findDaySwapOptions(b: BusinessData, leaverId: string, leaveDate: string, slot: RosterEntryLike, todayIso: string): RosterEntryLike[] {
  const ctx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
  const isOt = (e: { shopId: string }) => ctx.shopById.get(e.shopId)?.ot === true;
  const entries = b.roster.entries;
  const dayGap = (d: string) => Math.abs(new Date(d + "T12:00:00").getTime() - new Date(leaveDate + "T12:00:00").getTime());
  const candidates = entries
    .filter((e) => e.staffId !== "unassigned" && e.staffId !== leaverId && e.staffId !== slot.staffId &&
      !e.pinned && !isOt(e) && !e.leaveByStaffId && e.date !== leaveDate && e.date > todayIso)
    .sort((x, y) => Number(y.shopId === slot.shopId) - Number(x.shopId === slot.shopId) || dayGap(x.date) - dayGap(y.date));
  const options: RosterEntryLike[] = [];
  for (const cand of candidates) {
    const partnerId = cand.staffId;
    // An OT evening needs a same-day day shift — moving the partner's day shift
    // away would strand their OT, so skip those days.
    if (entries.some((e) => e.staffId === partnerId && e.date === cand.date && isOt(e))) continue;
    const without = entries.filter((e) => e !== cand && e !== slot);
    if (checkAssignment(ctx, without, partnerId, slot.date, slot.shopId, slot).length > 0) continue;
    const withPartner = [...without, { ...slot, staffId: partnerId }];
    if (checkAssignment(ctx, withPartner, leaverId, cand.date, cand.shopId, cand).length > 0) continue;
    options.push(cand);
  }
  return options;
}

/**
 * Perform a day swap for a leave slot: the partner (owner of `cand`) works the
 * leave date, the leaver works the partner's day instead. Notifies both staff
 * and the owner, logs an audit entry, rescans warnings. Returns the partner.
 */
function applyDaySwap(
  b: BusinessData, ctx: ApiContext, req: OffDayRequest, slot: RosterEntryLike, cand: RosterEntryLike, how: "auto" | "owner",
): Staff {
  const partner = requireStaffRecord(b, cand.staffId);
  const leaverName = requireStaffRecord(b, req.staffId).name;
  const theirDate = cand.date;
  slot.staffId = partner.id;
  slot.status = "replacement";
  slot.leaveByStaffId = req.staffId;
  slot.changeNote = `🔄 ${leaverName} on leave (${req.reason ?? "unspecified"}) → ${partner.name} covers (day swap)`;
  cand.staffId = req.staffId;
  cand.status = "normal";
  cand.changeNote = `🔄 Day swap: ${leaverName} works ${theirDate} instead of ${req.date}`;
  ctx.store.notify(b, {
    userId: staffUserId(ctx, b, partner.id), staffId: partner.id, type: "info",
    message: `Day swap: you now work ${req.date} (shop ${slot.shopId}) instead of ${theirDate} — ${leaverName} is on leave that day and swapped with you.`,
  });
  ctx.store.notify(b, {
    userId: staffUserId(ctx, b, req.staffId), staffId: req.staffId, type: "leave_approved",
    message: `Your leave on ${req.date} is approved — you now work ${theirDate} instead, and ${partner.name} covers your leave day.`,
  });
  for (const u of ctx.store.users.values()) {
    if (u.businessId === b.id && u.role === "owner") {
      ctx.store.notify(b, { userId: u.id, type: "info", message: `Leave ${req.date}: day swap ${how === "auto" ? "arranged" : "applied"} — ${leaverName} ↔ ${partner.name}. No replacement needed.` });
    }
  }
  pushAudit(b, `${how === "auto" ? "Advance-leave" : "Admin-chosen"} day swap on ${req.date}: ${leaverName} ↔ ${partner.name}`, ctx, { entries: b.roster.entries });
  b.roster.warnings = rescanWarnings(b.roster);
  return partner;
}

/** The approved leave request behind a leave slot, or a 422. */
function leaveRequestForSlot(b: BusinessData, slot: RosterEntryLike): OffDayRequest {
  if (!slot.leaveByStaffId) throw new ApiError(422, "This shift is not a leave slot");
  const req = b.roster.offDayRequests.find((r) => r.staffId === slot.leaveByStaffId && r.date === slot.date && r.status === "given");
  if (!req) throw new ApiError(422, "No approved leave found for this shift");
  return req;
}

/** Replacement request routes (staff accept/decline) — appended below. */
export const replacementRoutes: RouteDef[] = [
  {
    // Before approving: the leaver's shift(s) that day with fairness-ranked,
    // rule-checked staff who could cover each one (owner picks, or covers himself).
    method: "GET", pattern: /^\/api\/offdays\/([^/]+)\/cover-options$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const req = b.roster.offDayRequests.find((r) => r.id === ids[0]);
      if (!req) throw new ApiError(404, "Off-day request not found");
      return withRosterWeek(b, mondayOf(req.date), () => {
        const slots = leaverSlots(b, req);
        const ruleCtx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
        const working = b.roster.entries.map((e) => slots.some((s) => s.id === e.id) ? { ...e, staffId: "unassigned" } : e);
        const out = slots.map((slot) => {
          const template = b.roster.shiftTemplates.find((t) => t.id === slot.shiftTemplateId);
          const rest = working.filter((e) => e.id !== slot.id);
          // Only staff who pass every hard rule, fairest (lowest score) first.
          const ranked = b.roster.staff
            .filter((s) => s.active && !s.removedAt && s.id !== "unassigned" && s.id !== req.staffId && s.allowedShopIds.includes(slot.shopId))
            .filter((s) => checkAssignment(ruleCtx, rest, s.id, slot.date, slot.shopId, { start: slot.start, end: slot.end, breakStart: slot.breakStart, breakEnd: slot.breakEnd }).length === 0)
            .map((s) => ({
              s,
              score: template
                ? scoreCandidate(s, slot.shopId, template, slot.date, { currentWeek: rest, previousWeek: [], staffById: ruleCtx.staffById }, s.maxHoursPerWeek ?? b.roster.business.maxHoursPerWeek)
                : 0,
            }))
            .sort((x, y) => x.score - y.score);
          return {
            entryId: slot.id, date: slot.date, start: slot.start, end: slot.end,
            shopId: slot.shopId, shopName: b.roster.shops.find((s) => s.id === slot.shopId)?.name ?? slot.shopId,
            templateName: template?.name ?? "",
            candidates: ranked.slice(0, 8).map(({ s }) => ({ staffId: s.id, name: s.name })),
          };
        });
        return { requestId: req.id, date: req.date, keepsRoster: req.kind === "leave" || isWeekPublished(b, b.roster.weekStart), slots: out };
      });
    },
  },
  // ── Day-swap suggestions for a leave slot (owner picks one) ──
  {
    method: "GET", pattern: /^\/api\/roster\/draft\/entries\/([^/]+)\/swap-options$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const slot = b.roster.entries.find((e) => e.id === ids[0]);
      if (!slot) throw new ApiError(404, "Shift not found in the current draft");
      const req = leaveRequestForSlot(b, slot);
      const todayIso = new Date().toISOString().slice(0, 10);
      const options = findDaySwapOptions(b, req.staffId, req.date, slot, todayIso).slice(0, 8).map((o) => ({
        partnerEntryId: o.id,
        staffId: o.staffId,
        staffName: requireStaffRecord(b, o.staffId).name,
        date: o.date, shopId: o.shopId, start: o.start, end: o.end,
      }));
      return { entryId: slot.id, leaverId: req.staffId, leaverName: requireStaffRecord(b, req.staffId).name, options };
    },
  },
  {
    method: "POST", pattern: /^\/api\/roster\/draft\/entries\/([^/]+)\/day-swap$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const slot = b.roster.entries.find((e) => e.id === ids[0]);
      if (!slot) throw new ApiError(404, "Shift not found in the current draft");
      const req = leaveRequestForSlot(b, slot);
      const partnerEntryId = requireString(body, "partnerEntryId", { max: 120 });
      const todayIso = new Date().toISOString().slice(0, 10);
      // Re-check now: the roster may have changed since the options were listed.
      const cand = findDaySwapOptions(b, req.staffId, req.date, slot, todayIso).find((o) => o.id === partnerEntryId);
      if (!cand) throw new ApiError(409, "That swap is no longer allowed by the rules — refresh the suggestions");
      applyDaySwap(b, ctx, req, slot, cand, "owner");
      return { entry: slot, partnerEntry: cand, warnings: b.roster.warnings };
    },
  },
  {
    method: "GET", pattern: /^\/api\/replacements$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { requests: b.replacements };
    },
  },
  {
    // Owner creates a replacement request for an open slot → target staff must accept.
    method: "POST", pattern: /^\/api\/replacements$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const entry = findEntry(b.roster, requireString(body, "entryId"));
      if (!entry) throw new ApiError(404, "Roster entry not found");
      if (entry.staffId !== "unassigned") throw new ApiError(409, "Entry already has an assigned staff");
      const staff = requireStaffRecord(b, requireString(body, "staffId"));
      if (!staff.active || staff.removedAt) throw new ApiError(422, "Staff is inactive");
      const request: ReplacementRequest = {
        id: ctx.store.newId("rep"),
        businessId: b.id,
        entryId: entry.id,
        staffId: staff.id,
        weekStart: b.roster.weekStart,
        date: entry.date,
        shopId: entry.shopId,
        shiftTemplateId: entry.shiftTemplateId,
        status: "pending",
        source: "owner",
        createdAt: new Date().toISOString(),
      };
      b.replacements.push(request);
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "staff" && u.staffId === staff.id) {
          ctx.store.notify(b, {
            userId: u.id, staffId: staff.id, type: "replacement_requested",
            message: `Replacement requested: ${entry.date} ${minutesToHHMM(entry.start)}–${minutesToHHMM(entry.end)}. Please accept or decline.`,
          });
        }
      }
      return { request };
    },
  },
  {
    // Fairness-ranked candidates for an open slot (reuses Yicheng's ranking).
    method: "GET", pattern: /^\/api\/replacements\/suggest$/, roles: "owner", handler: (ctx, _body, params) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const entryId = requireString({ entryId: params.get("entryId") }, "entryId");
      const entry = findEntry(b.roster, entryId);
      if (!entry) throw new ApiError(404, "Roster entry not found");
      const ranked = rankReplacements(b.roster, [
        { type: "add", shopId: entry.shopId, shiftTemplateId: entry.shiftTemplateId, date: entry.date },
      ]);
      const slot = ranked.find((r) => r.shopId === entry.shopId && r.date === entry.date);
      return { entryId, rankedStaffIds: slot?.rankedStaffIds ?? [] };
    },
  },
  {
    // P3: owner cancels an unanswered replacement request.
    method: "PATCH", pattern: /^\/api\/replacements\/([^/]+)\/cancel$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const request = b.replacements.find((r) => r.id === ids[0]);
      if (!request) throw new ApiError(404, "Replacement request not found");
      if (request.status !== "pending") throw new ApiError(409, `Request already ${request.status}`);
      request.status = "cancelled";
      request.respondedAt = new Date().toISOString();
      ctx.store.notify(b, { userId: null, staffId: request.staffId, type: "info", message: `Replacement request for ${request.date} was cancelled by the admin.` });
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "staff" && u.staffId === request.staffId) {
          ctx.store.notify(b, { userId: u.id, type: "info", message: `The replacement request for ${request.date} was cancelled.` });
        }
      }
      return { request };
    },
  },
  {
    // Owner EDITS a pending replacement: retarget it to a different staff.
    // Re-checks the target against hard rules for that slot (same validation
    // as creating a replacement), notifies the new staff, and releases the old.
    method: "PATCH", pattern: /^\/api\/replacements\/([^/]+)$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const request = b.replacements.find((r) => r.id === ids[0]);
      if (!request) throw new ApiError(404, "Replacement request not found");
      if (request.status !== "pending") throw new ApiError(409, `Request already ${request.status}`);
      const newStaffId = requireString(body, "staffId");
      if (newStaffId === request.staffId) return { request };
      const staff = requireStaffRecord(b, newStaffId);
      if (!staff.active || staff.removedAt) throw new ApiError(422, "Staff is inactive");
      // The open entry must still exist and still be open.
      const entry = findEntry(b.roster, request.entryId);
      if (!entry || entry.staffId !== "unassigned") throw new ApiError(409, "The roster entry is no longer open");
      // Hard-rule check for the new candidate on that slot.
      const ruleCtx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
      const violations = checkAssignment(ruleCtx, b.roster.entries.filter((e) => e.id !== entry.id), newStaffId, entry.date, entry.shopId, { start: entry.start, end: entry.end });
      if (violations.length > 0 && body.force !== true) {
        throw new ApiError(409, "New replacement violates hard rules", { violations, hint: "Send force:true to assign anyway (entry pinned + flagged)." });
      }
      const previousStaffId = request.staffId;
      request.staffId = newStaffId;
      request.status = "pending";
      delete request.respondedAt;
      if (violations.length > 0) {
        entry.pinned = true;
        entry.ruleWarning = true;
      }
      // Notify: new staff gets the ask, old staff is released.
      for (const u of ctx.store.users.values()) {
        if (u.businessId !== b.id || u.role !== "staff") continue;
        if (u.staffId === newStaffId) {
          ctx.store.notify(b, { userId: u.id, staffId: newStaffId, type: "replacement_requested", message: `Replacement requested: ${entry.date} ${minutesToHHMM(entry.start)}–${minutesToHHMM(entry.end)}. Please accept or decline.` });
        } else if (u.staffId === previousStaffId) {
          ctx.store.notify(b, { userId: u.id, type: "info", message: `The replacement request for ${request.date} was reassigned to someone else.` });
        }
      }
      pushAudit(b, `Replacement retargeted to ${staff.name} for ${entry.date}`, ctx, { entries: b.roster.entries });
      return { request, entry, violations };
    },
  },
  {
    // Owner UNDOES an accepted replacement: the covering staff is released,
    // the slot re-opens (still marked with the original leave holder), and any
    // shifted-out entries are restored. Only the latest accepted replacement
    // per entry can be undone while the slot has not been republished since.
    method: "POST", pattern: /^\/api\/replacements\/([^/]+)\/undo$/, roles: "owner", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const request = b.replacements.find((r) => r.id === ids[0]);
      if (!request) throw new ApiError(404, "Replacement request not found");
      if (request.status !== "accepted") throw new ApiError(409, `Only accepted replacements can be undone (status: ${request.status})`);
      const entry = findEntry(b.roster, request.entryId);
      if (!entry) throw new ApiError(404, "Roster entry no longer exists");
      if (entry.staffId !== request.staffId) {
        throw new ApiError(409, "Slot was already changed after the replacement — undo not possible");
      }
      // Release the cover and re-open the slot, preserving leave traceability.
      entry.staffId = "unassigned";
      entry.status = "normal";
      entry.changeNote = `🔄 Open — ${requireStaffRecord(b, entry.leaveByStaffId ?? request.entryId).name} on leave (replacement undone)`;
      entry.ruleWarning = rescanWarnings(b.roster).some((w) => w.date === entry.date && w.shopId === entry.shopId);
      request.status = "undone";
      request.respondedAt = new Date().toISOString();
      // Notify the covering staff they are released.
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "staff" && u.staffId === request.staffId) {
          ctx.store.notify(b, { userId: u.id, type: "info", message: `Your accepted replacement for ${request.date} was undone by the admin — you are no longer covering.` });
        }
      }
      // Mirror into the latest published roster for the same week so staff view stays in sync.
      const latest = b.published[b.published.length - 1];
      if (latest && latest.weekStart === b.roster.weekStart) {
        latest.entries = latest.entries.map((e) => e.id === entry.id ? { ...entry } : e);
      }
      pushAudit(b, `Replacement undone: ${request.date} re-opened`, ctx, { entries: b.roster.entries });
      return { request, entry };
    },
  },
  {
    // P3: manual shift swap — atomic, hard-rule validated, pinned-aware.
    method: "POST", pattern: /^\/api\/roster\/draft\/swap$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const entryA = findEntry(b.roster, requireString(body, "entryIdA"));
      const entryB = findEntry(b.roster, requireString(body, "entryIdB"));
      if (!entryA || !entryB) throw new ApiError(404, "Roster entry not found");
      if (entryA.id === entryB.id) throw new ApiError(422, "Cannot swap an entry with itself");
      if (entryA.pinned || entryB.pinned) {
        throw new ApiError(409, "Pinned entries cannot be swapped (unpin first — pinning protects shifts from regeneration and swaps)");
      }
      if (entryA.staffId === "unassigned" && entryB.staffId === "unassigned") {
        throw new ApiError(422, "Nothing to swap — both entries are open");
      }
      // Validate the swapped pair TOGETHER against the rest of the roster.
      const rest = b.roster.entries.filter((e) => e.id !== entryA.id && e.id !== entryB.id);
      const ruleCtx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
      const codesA = entryB.staffId === "unassigned" ? [] : checkAssignment(ruleCtx, rest, entryB.staffId, entryA.date, entryA.shopId, { start: entryA.start, end: entryA.end, breakStart: entryA.breakStart, breakEnd: entryA.breakEnd });
      const codesB = entryA.staffId === "unassigned" ? [] : checkAssignment(ruleCtx, rest, entryA.staffId, entryB.date, entryB.shopId, { start: entryB.start, end: entryB.end, breakStart: entryB.breakStart, breakEnd: entryB.breakEnd });
      const violations = [...new Set([...codesA, ...codesB])];
      if (violations.length > 0 && body.force !== true) {
        throw new ApiError(409, "Swap violates hard rules", { violations, hint: "Send force:true to swap anyway (entries will be pinned + flagged)." });
      }
      const force = body.force === true;
      // Atomic apply: exchange staffIds.
      const tmp = entryA.staffId;
      entryA.staffId = entryB.staffId;
      entryB.staffId = tmp;
      entryA.changeNote = `⇄ Swapped (manual, ${ctx.user.name})`;
      entryB.changeNote = `⇄ Swapped (manual, ${ctx.user.name})`;
      if (force) {
        entryA.pinned = true; entryA.ruleWarning = true;
        entryB.pinned = true; entryB.ruleWarning = true;
      }
      b.roster.warnings = rescanWarnings(b.roster);
      recordManualAudit(b, ctx, `Manual swap: ${entryA.id} ⇄ ${entryB.id}`, b.roster.entries);
      return {
        entryA, entryB, warnings: b.roster.warnings,
        forced: force, violations: force ? violations : [],
      };
    },
  },
  {
    // P3: owner confirms/corrects an attendance record (verified vs assumed).
    method: "PATCH", pattern: /^\/api\/attendance\/([^/]+)$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const record = b.attendance.find((r) => r.id === ids[0]);
      if (!record) throw new ApiError(404, "Attendance record not found");
      if (body.status !== undefined) {
        if (!["present", "late", "absent", "on_leave"].includes(body.status)) {
          throw new ApiError(422, "status must be present | late | absent | on_leave");
        }
        record.status = body.status;
      }
      if (body.checkIn !== undefined) record.checkIn = optionalString(body, "checkIn");
      if (body.checkOut !== undefined) record.checkOut = optionalString(body, "checkOut");
      if (body.note !== undefined) record.note = optionalString(body, "note");
      // Owner touch = verified. Auto/assumed records carry assumed:true (below).
      record.assumed = false;
      record.verifiedAt = new Date().toISOString();
      record.verifiedBy = ctx.user.name;
      return { record };
    },
  },
  {
    // P3: staff off-day request history for the portal (own records only).
    method: "GET", pattern: /^\/api\/staff-portal\/offdays$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      return { requests: b.roster.offDayRequests.filter((r) => r.staffId === staffId) };
    },
  },
  {
    // Staff cancels their OWN pending off-day request (before allocation).
    method: "PATCH", pattern: /^\/api\/staff-portal\/offdays\/([^/]+)\/cancel$/, roles: "staff", handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const req = b.roster.offDayRequests.find((r) => r.id === ids[0]);
      if (!req || req.staffId !== staffId) throw new ApiError(404, "Off-day request not found");
      if (req.status !== "requested") throw new ApiError(409, `Request already ${req.status}`);
      req.status = "cancelled";
      ctx.store.notify(b, { userId: null, staffId, type: "info", message: `${ctx.user.name} cancelled their off-day request for ${req.date}.` });
      for (const u of ctx.store.users.values()) {
        if (u.businessId === b.id && u.role === "owner") {
          ctx.store.notify(b, { userId: u.id, type: "info", message: `${ctx.user.name} cancelled their off-day request for ${req.date}.` });
        }
      }
      return { request: req };
    },
  },
  {
    method: "GET", pattern: /^\/api\/staff-portal\/replacements$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const mine = b.replacements.filter((r) => r.staffId === staffId);
      return { requests: mine };
    },
  },
  {
    // Staff accept/decline. Acceptance assigns the shift; declining just records it.
    method: "PATCH", pattern: /^\/api\/staff-portal\/replacements\/([^/]+)$/, roles: "staff", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const request = b.replacements.find((r) => r.id === ids[0] && r.staffId === staffId);
      if (!request) throw new ApiError(404, "Replacement request not found");
      if (request.status !== "pending") throw new ApiError(409, `Request already ${request.status}`);
      const action = requireString(body, "action");
      if (action === "accept") {
        const entry = findEntry(b.roster, request.entryId);
        if (!entry) throw new ApiError(409, "The roster entry no longer exists");
        if (entry.staffId !== "unassigned") throw new ApiError(409, "This shift was already filled by another replacement");
        request.status = "accepted";
        request.respondedAt = new Date().toISOString();
        // V11: confirmed only AFTER staff acceptance.
        entry.staffId = staffId;
        entry.status = "replacement";
        entry.changeNote = `🔄 Cover accepted by ${ctx.user.name}`;
        b.roster.warnings = rescanWarnings(b.roster);
        for (const u of ctx.store.users.values()) {
          if (u.businessId === b.id && u.role === "owner") {
            ctx.store.notify(b, { userId: null, type: "replacement_accepted", message: `${ctx.user.name} accepted the ${request.date} replacement.` });
          }
        }
        return { request, entry };
      }
      if (action === "decline") {
        request.status = "declined";
        request.respondedAt = new Date().toISOString();
        for (const u of ctx.store.users.values()) {
          if (u.businessId === b.id && u.role === "owner") {
            ctx.store.notify(b, { userId: null, type: "replacement_declined", message: `${ctx.user.name} declined the ${request.date} replacement.` });
          }
        }
        return { request };
      }
      throw new ApiError(422, "action must be accept or decline");
    },
  },

  {
    // V11: staff-facing exports render the PUBLISHED roster, never the draft.
    method: "GET", pattern: /^\/api\/staff-portal\/export\/whatsapp$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const latest = b.published[b.published.length - 1];
      if (!latest) throw new ApiError(404, "No published roster yet");
      const fake: RosterState = {
        ...b.roster,
        weekStart: latest.weekStart,
        entries: latest.entries,
        warnings: latest.warnings,
      };
      return { weekStart: latest.weekStart, text: whatsappRoster(fake) };
    },
  },

  // ══ attendance (owner manages, staff read own) ═══════════════════════════
  {
    method: "GET", pattern: /^\/api\/attendance$/, roles: "owner", handler: (ctx, _body, params) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      let records = b.attendance;
      const staffId = params.get("staffId");
      const date = params.get("date");
      if (staffId) records = records.filter((r) => r.staffId === staffId);
      if (date) records = records.filter((r) => r.date === date);
      return { records };
    },
  },
  {
    method: "POST", pattern: /^\/api\/attendance$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const staffId = requireString(body, "staffId");
      requireStaffRecord(b, staffId);
      const date = requireIsoDate(body, "date");
      const status = body.status;
      if (!["present", "late", "absent", "on_leave"].includes(status)) {
        throw new ApiError(422, "status must be present | late | absent | on_leave");
      }
      const record = {
        id: ctx.store.newId("att"),
        businessId: b.id,
        staffId,
        date,
        checkIn: optionalString(body, "checkIn"),
        checkOut: optionalString(body, "checkOut"),
        status,
        note: optionalString(body, "note"),
        // Records created via API default to "assumed" until the owner confirms them.
        assumed: body.assumed !== false,
      };
      b.attendance.push(record);
      return { record };
    },
  },
  {
    method: "GET", pattern: /^\/api\/staff-portal\/attendance$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      return { records: b.attendance.filter((r) => r.staffId === staffId) };
    },
  },
  {
    // V13 staff self clock-in/out. Matches today's PUBLISHED shift to decide
    // present vs late (late = clock-in after shift start + 15 min grace). If no
    // published shift exists for today the punch is still recorded (unscheduled)
    // so the owner sees it — never blocks the demo.
    method: "POST", pattern: /^\/api\/staff-portal\/attendance\/clock-in$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const now = new Date();
      const date = now.toISOString().slice(0, 10);
      const mins = now.getHours() * 60 + now.getMinutes();
      if (b.attendance.some((r) => r.staffId === staffId && r.date === date && r.checkIn)) {
        throw new ApiError(409, "Already clocked in today");
      }
      // find today's shift from the LATEST published roster (fallback: draft)
      const published = [...b.published].reverse().find((p) => p.weekStart === mondayOf(date));
      const shift = (published ?? b.roster).entries.find(
        (e) => e.staffId === staffId && e.date === date,
      );
      const graceMin = 15;
      const status: AttendanceStatus = shift && mins > shift.start + graceMin ? "late" : "present";
      const note = shift
        ? (status === "late"
            ? `Clock-in ${minutesToHHMM(mins)} (shift starts ${minutesToHHMM(shift.start)})`
            : `Clocked in on time (shift starts ${minutesToHHMM(shift.start)})`)
        : "Unscheduled clock-in (no published shift for today)";
      const record = {
        id: ctx.store.newId("att"),
        businessId: b.id,
        staffId,
        date,
        checkIn: now.toISOString(),
        status,
        note,
        assumed: true,
      };
      b.attendance.push(record);
      ctx.store.notify(b, { userId: null, staffId, type: "info", message: `${ctx.user.name} clocked in ${status === "late" ? "LATE" : ""} at ${minutesToHHMM(mins)}.` });
      return { record, shiftStart: shift ? minutesToHHMM(shift.start) : null };
    },
  },
  {
    method: "POST", pattern: /^\/api\/staff-portal\/attendance\/clock-out$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const now = new Date();
      const date = now.toISOString().slice(0, 10);
      const record = b.attendance.find((r) => r.staffId === staffId && r.date === date && r.checkIn && !r.checkOut);
      if (!record) throw new ApiError(409, "No clock-in found for today — clock in first");
      record.checkOut = now.toISOString();
      ctx.store.notify(b, { userId: null, staffId, type: "info", message: `${ctx.user.name} clocked out at ${minutesToHHMM(now.getHours() * 60 + now.getMinutes())}.` });
      return { record };
    },
  },

  // ══ developer tool: reset data for testing ═════════════════════════
  {
    // For the dev team only, not the app UI. Off unless the server has a
    // DEV_RESET_KEY env var (16+ chars); the caller must send that key.
    // Clears schedule data for EVERY business: rosters (drafts + published),
    // leave/off-day requests, replacements, swaps, attendance, notifications
    // and the activity log. Keeps business settings, branches, shift
    // templates, staff and logins.
    method: "POST", pattern: /^\/api\/dev\/reset$/, handler: (ctx, body) => {
      const expected = process.env.DEV_RESET_KEY ?? "";
      if (expected.length < 16) throw new ApiError(404, "Not found");
      const given = typeof body?.key === "string" ? body.key : "";
      const a = Buffer.from(given), e = Buffer.from(expected);
      if (a.length !== e.length || !timingSafeEqual(a, e)) throw new ApiError(403, "Wrong developer key");
      const cleared: { business: string; shifts: number; publishedWeeks: number; requests: number }[] = [];
      for (const b of ctx.store.businesses.values()) {
        cleared.push({
          business: b.name,
          shifts: b.roster.entries.length + Object.values(b.weekDrafts).reduce((n, w) => n + w.entries.length, 0),
          publishedWeeks: b.published.length,
          requests: b.roster.offDayRequests.length,
        });
        b.roster.entries = [];
        b.roster.warnings = [];
        b.roster.offDayRequests = [];
        b.weekDrafts = {};
        b.published = [];
        b.replacements = [];
        b.swapRequests = [];
        b.attendance = [];
        b.notifications = [];
        b.audit = [];
      }
      ctx.store.save();
      console.log(`[dev] schedule data reset for ${cleared.length} business(es)`);
      return { reset: true, cleared };
    },
  },

  // ══ notifications ═════════════════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/notifications$/, roles: ["owner", "staff"], handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const mine = b.notifications.filter(
        (n) => n.userId === ctx.user.id || (ctx.role === "owner" && n.userId === null),
      );
      return { notifications: mine, unread: mine.filter((n) => !n.read).length };
    },
  },
  {
    method: "POST", pattern: /^\/api\/notifications\/read-all$/, roles: ["owner", "staff"], handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      let updated = 0;
      for (const n of b.notifications) {
        if (!n.read && (n.userId === ctx.user.id || (ctx.role === "owner" && n.userId === null))) { n.read = true; updated++; }
      }
      return { updated };
    },
  },
  {
    method: "PATCH", pattern: /^\/api\/notifications\/([^/]+)\/read$/, roles: ["owner", "staff"], handler: (ctx, _body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const n = b.notifications.find((x) => x.id === ids[0] && (x.userId === ctx.user.id || (ctx.role === "owner" && x.userId === null)));
      if (!n) throw new ApiError(404, "Notification not found");
      n.read = true;
      return { notification: n };
    },
  },

  // ══ per-staff eligibility check (ported from Lityang's /api/candidates) ═══
  {
    // For a proposed slot (date + shop + times), return every active staff
    // member with their hard-rule violations — so the roster UI can show
    // WHO can legally take a shift before assigning. Same engine, same rules.
    method: "POST", pattern: /^\/api\/roster\/candidates$/, roles: "owner", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const date = requireIsoDate(body, "date");
      if (!datesOfWeek(b.roster.weekStart).includes(date)) {
        throw new ApiError(422, `date must be within the draft week ${b.roster.weekStart}`);
      }
      const shopId = requireString(body, "shopId");
      const start = requireMinuteSafe(body, "start");
      const end = requireMinuteSafe(body, "end");
      if (end <= start) throw new ApiError(422, "end must be after start");
      const ruleCtx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
      return {
        weekStart: b.roster.weekStart,
        candidates: b.roster.staff
          .filter((s) => s.active && !s.removedAt)
          .map((s) => ({
            staffId: s.id,
            name: s.name,
            violations: checkAssignment(ruleCtx, b.roster.entries, s.id, date, shopId, { start, end }),
          })),
      };
    },
  },

  // ══ dashboard aggregation (owner) ═════════════════════════════════════════
  {
    // Live numbers for the owner dashboard — computed from real state, never fabricated.
    method: "GET", pattern: /^\/api\/dashboard$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const today = new Date().toISOString().slice(0, 10);
      const activeStaff = b.roster.staff.filter((s) => s.active && !s.removedAt);
      const activeBranches = b.roster.shops.filter((s) => !s.removedAt);
      const todayEntries = b.roster.entries.filter((e) => e.date === today);
      const scheduledToday = todayEntries.filter((e) => e.staffId !== "unassigned").length;
      const openSlots = b.roster.entries.filter((e) => e.staffId === "unassigned").length;
      const shortages = b.roster.warnings.filter(
        (w) => w.code === "SHORT_STAFFED" || w.code === "COVERAGE_BELOW_MIN",
      );
      const pendingLeave = b.roster.offDayRequests.filter((r) => r.status === "requested");
      const pendingReplacements = b.replacements.filter((r) => r.status === "pending");
      const upcoming = b.roster.entries
        .filter((e) => e.date >= today && e.staffId !== "unassigned")
        .sort((a, x) => a.date.localeCompare(x.date) || a.start - x.start)
        .slice(0, 8);
      // Shifts the OWNER has to work: upcoming slots nobody covers (e.g. leave
      // with no replacement found) or where the owner chose "Owner" as cover.
      // Looks across every saved week, not just the one loaded on screen.
      const weeks = new Map<string, RosterEntryLike[]>();
      for (const [ws, d] of Object.entries(b.weekDrafts ?? {})) weeks.set(ws, d.entries);
      for (const p of b.published) if (!weeks.has(p.weekStart)) weeks.set(p.weekStart, p.entries);
      weeks.set(b.roster.weekStart, b.roster.entries); // the live draft wins for its week
      const ownerCoverDates = new Set(
        b.roster.offDayRequests.filter((r) => r.status === "given" && /^owner$/i.test(r.cover ?? "")).map((r) => `${r.staffId}|${r.date}`),
      );
      const ownerCover = [...weeks.values()].flat()
        .filter((e) => e.date >= today && (e.staffId === "unassigned"
          || (e.leaveByStaffId !== undefined && ownerCoverDates.has(`${e.leaveByStaffId}|${e.date}`))))
        .sort((a, x) => a.date.localeCompare(x.date) || a.start - x.start)
        .map((e) => ({
          entryId: e.id, date: e.date, start: e.start, end: e.end,
          branchName: b.roster.shops.find((s) => s.id === e.shopId)?.name ?? e.shopId,
          templateName: b.roster.shiftTemplates.find((t) => t.id === e.shiftTemplateId)?.name ?? e.shiftTemplateId,
          reason: e.leaveByStaffId
            ? `${b.roster.staff.find((s) => s.id === e.leaveByStaffId)?.name ?? e.leaveByStaffId} on leave`
            : "No staff assigned",
          ownerChosen: e.leaveByStaffId !== undefined && ownerCoverDates.has(`${e.leaveByStaffId}|${e.date}`),
        }));
      return {
        business: { id: b.id, name: b.name, weekStart: b.roster.weekStart },
        totals: {
          staff: activeStaff.length,
          branches: activeBranches.length,
          scheduledToday,
          openSlots,
          shortages: shortages.length,
          pendingLeave: pendingLeave.length,
          pendingReplacements: pendingReplacements.length,
        },
        rosterStatus: b.published.some((p) => p.weekStart === b.roster.weekStart) ? "published" : "draft",
        hasDraft: b.roster.entries.length > 0,
        shortages: shortages.slice(0, 6),
        pendingLeave: pendingLeave.slice(0, 6),
        upcoming: upcoming.map((e) => ({
          entryId: e.id, date: e.date, start: e.start, end: e.end,
          staffName: b.roster.staff.find((s) => s.id === e.staffId)?.name ?? e.staffId,
          branchName: b.roster.shops.find((s) => s.id === e.shopId)?.name ?? e.shopId,
          templateName: b.roster.shiftTemplates.find((t) => t.id === e.shiftTemplateId)?.name ?? e.shiftTemplateId,
        })),
        ownerCover,
      };
    },
  },

  // ══ audit log ═════════════════════════════════════════════════════════════
  {
    method: "GET", pattern: /^\/api\/audit$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { audit: b.audit };
    },
  },
];

// ══ staff shift swaps ═══════════════════════════════════════════════════════
// A staff member asks a colleague to trade shifts (from the latest published
// week). The colleague accepts or declines; the owner then approves (the two
// shifts trade people, hard-rule checked) or rejects. Approval patches the
// week's draft AND its published copy, so both sides see it without a
// re-publish — and never re-runs the engine.

function swapList(b: BusinessData): SwapRequest[] {
  if (!b.swapRequests) b.swapRequests = [];
  return b.swapRequests;
}

/** Hard-rule codes broken if entryA and entryB trade people (against the rest of `entries`). */
function swapViolations(b: BusinessData, entries: RosterEntryLike[], entryA: RosterEntryLike, entryB: RosterEntryLike): string[] {
  const rest = entries.filter((e) => e.id !== entryA.id && e.id !== entryB.id);
  const ruleCtx = buildContext(b.roster.business, b.roster.shops, b.roster.staff, b.roster.offDayRequests);
  const fit = (staffId: string, e: RosterEntryLike) => staffId === "unassigned" ? [] :
    checkAssignment(ruleCtx, rest, staffId, e.date, e.shopId, { start: e.start, end: e.end, breakStart: e.breakStart, breakEnd: e.breakEnd });
  return [...new Set([...fit(entryB.staffId, entryA), ...fit(entryA.staffId, entryB)])];
}

function staffUserId(ctx: ApiContext, b: BusinessData, staffId: string): string | null {
  for (const u of ctx.store.users.values()) if (u.businessId === b.id && u.staffId === staffId) return u.id;
  return null;
}

function notifyStaff(ctx: ApiContext, b: BusinessData, staffId: string, type: "swap_requested" | "swap_update", message: string): void {
  ctx.store.notify(b, { userId: staffUserId(ctx, b, staffId), staffId, type, message });
}

function notifyOwners(ctx: ApiContext, b: BusinessData, message: string): void {
  for (const u of ctx.store.users.values()) {
    if (u.businessId === b.id && u.role === "owner") ctx.store.notify(b, { userId: u.id, type: "swap_update", message });
  }
}

const swapStaffName = (b: BusinessData, id: string) => b.roster.staff.find((s) => s.id === id)?.name ?? id;

/** A swap request with names + both shifts (from the published copy) for display. */
function describeSwap(b: BusinessData, r: SwapRequest) {
  const pub = [...b.published].reverse().find((p) => p.weekStart === r.weekStart);
  const shift = (id: string) => {
    const e = pub?.entries.find((x) => x.id === id);
    return e ? { date: e.date, shopId: e.shopId, start: e.start, end: e.end } : null;
  };
  return {
    ...r,
    fromName: swapStaffName(b, r.fromStaffId), toName: swapStaffName(b, r.toStaffId),
    fromShift: shift(r.fromEntryId), toShift: shift(r.toEntryId),
  };
}

const isPendingSwap = (r: SwapRequest) => r.status === "pending_peer" || r.status === "pending_owner";

export const swapRoutes: RouteDef[] = [
  {
    // Colleagues' upcoming shifts in the latest published week that I could trade for.
    method: "GET", pattern: /^\/api\/staff-portal\/swap-targets$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const latest = b.published[b.published.length - 1];
      if (!latest) return { weekStart: null, targets: [] };
      const today = isoDate(new Date());
      const targets = latest.entries
        .filter((e) => e.date > today && e.staffId !== staffId && e.staffId !== "unassigned" && !e.pinned)
        .sort((a, c) => a.date.localeCompare(c.date) || a.start - c.start)
        .map((e) => ({ id: e.id, date: e.date, shopId: e.shopId, start: e.start, end: e.end, staffId: e.staffId, staffName: swapStaffName(b, e.staffId) }));
      return { weekStart: latest.weekStart, targets };
    },
  },
  {
    method: "GET", pattern: /^\/api\/staff-portal\/swaps$/, roles: "staff", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const mine = swapList(b).filter((r) => r.fromStaffId === staffId || r.toStaffId === staffId);
      return { swaps: mine.map((r) => describeSwap(b, r)).reverse() };
    },
  },
  {
    method: "POST", pattern: /^\/api\/staff-portal\/swaps$/, roles: "staff", handler: (ctx, body) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const latest = b.published[b.published.length - 1];
      if (!latest) throw new ApiError(409, "No published roster yet — nothing to swap");
      const mine = latest.entries.find((e) => e.id === requireString(body, "myEntryId"));
      const theirs = latest.entries.find((e) => e.id === requireString(body, "theirEntryId"));
      if (!mine || !theirs) throw new ApiError(404, "Shift not found in the published roster");
      if (mine.staffId !== staffId) throw new ApiError(403, "You can only offer your own shift");
      if (theirs.staffId === staffId || theirs.staffId === "unassigned") throw new ApiError(422, "Pick a colleague's shift to swap with");
      const today = isoDate(new Date());
      if (mine.date <= today || theirs.date <= today) throw new ApiError(422, "Only upcoming shifts (from tomorrow) can be swapped");
      if (mine.pinned || theirs.pinned) throw new ApiError(409, "That shift is locked by the admin and can't be swapped");
      if (swapList(b).some((r) => isPendingSwap(r) && [r.fromEntryId, r.toEntryId].some((id) => id === mine.id || id === theirs.id))) {
        throw new ApiError(409, "One of these shifts already has a pending swap request");
      }
      const violations = swapViolations(b, latest.entries, mine, theirs);
      if (violations.length > 0) {
        throw new ApiError(409, `This swap breaks the roster rules (${violations.join(", ")}) — pick another shift`, { violations });
      }
      const note = optionalString(body, "note");
      const request: SwapRequest = {
        id: ctx.store.newId("swap"), weekStart: latest.weekStart,
        fromStaffId: staffId, fromEntryId: mine.id, fromDate: mine.date,
        toStaffId: theirs.staffId, toEntryId: theirs.id, toDate: theirs.date,
        ...(note ? { note } : {}),
        status: "pending_peer", createdAt: new Date().toISOString(),
      };
      swapList(b).push(request);
      const me = swapStaffName(b, staffId);
      notifyStaff(ctx, b, theirs.staffId, "swap_requested",
        `${me} asks to swap shifts: you work ${mine.date} ${minutesToHHMM(mine.start)}–${minutesToHHMM(mine.end)}, ${me} works your ${theirs.date}. Accept or decline in your portal.`);
      pushAudit(b, `Swap requested: ${me} (${mine.date}) ⇄ ${swapStaffName(b, theirs.staffId)} (${theirs.date})`, ctx, { swap: request });
      return { swap: describeSwap(b, request) };
    },
  },
  {
    // Colleague accepts/declines; requester cancels.
    method: "PATCH", pattern: /^\/api\/staff-portal\/swaps\/([^/]+)$/, roles: "staff", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const { staffId } = requireStaffUser(ctx);
      const r = swapList(b).find((x) => x.id === ids[0]);
      if (!r || (r.fromStaffId !== staffId && r.toStaffId !== staffId)) throw new ApiError(404, "Swap request not found");
      const action = requireString(body, "action");
      const from = swapStaffName(b, r.fromStaffId), to = swapStaffName(b, r.toStaffId);
      if (action === "cancel") {
        if (r.fromStaffId !== staffId) throw new ApiError(403, "Only the person who asked can cancel");
        if (!isPendingSwap(r)) throw new ApiError(409, `Swap is already ${r.status}`);
        r.status = "cancelled";
        notifyStaff(ctx, b, r.toStaffId, "swap_update", `${from} cancelled the swap request (${r.fromDate} ⇄ ${r.toDate}).`);
      } else if (action === "accept" || action === "decline") {
        if (r.toStaffId !== staffId) throw new ApiError(403, "Only the colleague asked can answer");
        if (r.status !== "pending_peer") throw new ApiError(409, `Swap is already ${r.status}`);
        r.peerRespondedAt = new Date().toISOString();
        if (action === "decline") {
          r.status = "declined";
          notifyStaff(ctx, b, r.fromStaffId, "swap_update", `${to} declined your swap request (${r.fromDate} ⇄ ${r.toDate}).`);
        } else {
          r.status = "pending_owner";
          notifyStaff(ctx, b, r.fromStaffId, "swap_update", `${to} accepted your swap (${r.fromDate} ⇄ ${r.toDate}) — waiting for the admin's approval.`);
          notifyOwners(ctx, b, `Shift swap to approve: ${from} (${r.fromDate}) ⇄ ${to} (${r.toDate}) — both agreed.`);
        }
      } else {
        throw new ApiError(422, "action must be accept | decline | cancel");
      }
      ctx.store.save();
      return { swap: describeSwap(b, r) };
    },
  },
  {
    method: "GET", pattern: /^\/api\/swaps$/, roles: "owner", handler: (ctx) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      return { swaps: swapList(b).map((r) => describeSwap(b, r)).reverse() };
    },
  },
  {
    // Owner approves (applies the trade) or rejects a swap both staff agreed to.
    method: "POST", pattern: /^\/api\/swaps\/([^/]+)\/decide$/, roles: "owner", handler: (ctx, body, _p, ids) => {
      const b = findBusiness(ctx.store, ctx.businessId);
      const r = swapList(b).find((x) => x.id === ids[0]);
      if (!r) throw new ApiError(404, "Swap request not found");
      if (r.status !== "pending_owner") throw new ApiError(409, r.status === "pending_peer" ? "The colleague hasn't accepted yet" : `Swap is already ${r.status}`);
      const action = requireString(body, "action");
      const from = swapStaffName(b, r.fromStaffId), to = swapStaffName(b, r.toStaffId);
      const decisionNote = optionalString(body, "note");
      if (action === "reject") {
        r.status = "rejected"; r.decidedAt = new Date().toISOString();
        if (decisionNote) r.decisionNote = decisionNote;
        const msg = `The admin rejected the swap ${r.fromDate} ⇄ ${r.toDate}${decisionNote ? `: ${decisionNote}` : ""}.`;
        notifyStaff(ctx, b, r.fromStaffId, "swap_update", msg);
        notifyStaff(ctx, b, r.toStaffId, "swap_update", msg);
        pushAudit(b, `Swap rejected: ${from} ⇄ ${to}`, ctx, { swap: r });
        return { swap: describeSwap(b, r) };
      }
      if (action !== "approve") throw new ApiError(422, "action must be approve | reject");
      const force = body.force === true;

      const applied = withRosterWeek(b, r.weekStart, () => {
        const a = b.roster.entries.find((e) => e.id === r.fromEntryId);
        const c = b.roster.entries.find((e) => e.id === r.toEntryId);
        if (!a || !c || a.staffId !== r.fromStaffId || c.staffId !== r.toStaffId) {
          throw new ApiError(409, "These shifts have changed since the request — reject it and ask the staff to request again");
        }
        const violations = swapViolations(b, b.roster.entries, a, c);
        if (violations.length > 0 && !force) {
          throw new ApiError(409, "Swap violates hard rules", { violations, hint: "Send force:true to approve anyway (shifts will be pinned + flagged)." });
        }
        a.staffId = r.toStaffId; c.staffId = r.fromStaffId;
        a.changeNote = `⇄ Swapped: ${to} works this (was ${from})`;
        c.changeNote = `⇄ Swapped: ${from} works this (was ${to})`;
        if (force && violations.length > 0) { a.pinned = c.pinned = true; a.ruleWarning = c.ruleWarning = true; }
        b.roster.warnings = rescanWarnings(b.roster);
        return { a: { ...a }, c: { ...c } };
      });
      // Mirror into the latest published copy of that week: staff see it now.
      const pub = [...b.published].reverse().find((p) => p.weekStart === r.weekStart);
      if (pub) pub.entries = pub.entries.map((e) => e.id === applied.a.id ? { ...applied.a } : e.id === applied.c.id ? { ...applied.c } : e);

      r.status = "approved"; r.decidedAt = new Date().toISOString();
      if (decisionNote) r.decisionNote = decisionNote;
      notifyStaff(ctx, b, r.fromStaffId, "swap_update", `Swap approved: you now work ${r.toDate} instead of ${r.fromDate}.`);
      notifyStaff(ctx, b, r.toStaffId, "swap_update", `Swap approved: you now work ${r.fromDate} instead of ${r.toDate}.`);
      pushAudit(b, `Swap approved: ${from} (${r.fromDate}) ⇄ ${to} (${r.toDate})`, ctx, { swap: r });
      return { swap: describeSwap(b, r), warnings: b.roster.warnings };
    },
  },
];

export const allRoutes: RouteDef[] = [...routes, ...replacementRoutes, ...swapRoutes];
