// Data-access layer (P1). ONE place holds all application state so a real
// database can replace this class later without touching the API router or
// the frontend. Per-business isolation: every lookup is scoped by businessId.
//
// The draft roster per business is still Yicheng's RosterState (which wraps
// Lityang's engine), so the scheduling engine and AI chat keep operating on
// the same shared object.

import { randomUUID, scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { BusinessRules, OffDayRequest, RosterEntry, Warning } from "./types";
import type { RosterState } from "./chat/rosterStore";
import type { AuditEntry } from "./chat/proposals";

// ── Domain records (new, P1) ─────────────────────────────────────────────────

export type Role = "owner" | "staff";

export interface User {
  id: string;
  businessId: string;
  role: Role;
  name: string;
  email: string;
  /** Staff accounts log in with a username instead of email (V11). */
  username?: string;
  /** True when the account still uses an owner-issued temporary password. */
  mustChangePassword?: boolean;
  passwordHash: string;
  /** For staff users: link to the Staff record in the scheduling engine. */
  staffId?: string;
  createdAt: string;
}

export interface Session {
  token: string;
  userId: string;
  businessId: string;
  createdAt: string;
  expiresAt: string;
}

export interface PublishedRoster {
  weekStart: string;
  entries: RosterEntry[];
  warnings: Warning[];
  publishedAt: string;
  publishedBy: string;
}

export type ReplacementStatus = "pending" | "accepted" | "declined" | "cancelled";

export interface ReplacementRequest {
  id: string;
  businessId: string;
  entryId: string;
  staffId: string;
  weekStart: string;
  date: string;
  shopId: string;
  shiftTemplateId: string;
  status: ReplacementStatus;
  source: "owner" | "ai" | "manual";
  createdAt: string;
  respondedAt?: string;
}

export type AttendanceStatus = "present" | "late" | "absent" | "on_leave";

export interface AttendanceRecord {
  id: string;
  businessId: string;
  staffId: string;
  date: string;
  checkIn?: string; // ISO datetime
  checkOut?: string;
  status: AttendanceStatus;
  note?: string;
  /** P3: true until the owner confirms/corrects the record. */
  assumed: boolean;
  verifiedAt?: string;
  verifiedBy?: string;
}

export interface Notification {
  id: string;
  businessId: string;
  /** Target user id, or null for a business-wide owner notice. */
  userId: string | null;
  /** For staff-targeted notifications: the staff the event is about. */
  staffId?: string;
  type:
    | "leave_requested" | "leave_approved" | "leave_denied" | "proof_added"
    | "replacement_requested" | "replacement_accepted" | "replacement_declined"
    | "roster_published" | "info";
  message: string;
  at: string;
  read: boolean;
}

export interface BusinessData {
  id: string;
  name: string;
  createdAt: string;
  settings: BusinessRules;
  /** Shared draft roster state: Lityang's engine data + Yicheng's chat operate here. */
  roster: RosterState;
  published: PublishedRoster[]; // newest last
  replacements: ReplacementRequest[];
  attendance: AttendanceRecord[];
  notifications: Notification[];
  /** Per-business audit trail (spliced out of the chat module's global log on apply). */
  audit: AuditEntry[];
}

// ── Password helpers (scrypt; never store plaintext) ─────────────────────────

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const candidate = scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

// ── The store ────────────────────────────────────────────────────────────────

export class InMemoryStore {
  readonly businesses = new Map<string, BusinessData>();
  readonly users = new Map<string, User>();
  readonly sessions = new Map<string, Session>();
  private usersByEmail = new Map<string, User>();
  private usersByUsername = new Map<string, User>();
  private seq = 0;

  newId(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${++this.seq}${randomUUID().slice(0, 8)}`;
  }

  // ── users / auth ──
  findUserByEmail(email: string): User | undefined {
    return this.usersByEmail.get(email.toLowerCase());
  }

  /** Usernames are unique per business (staff login, V11). */
  findUserByUsername(businessId: string, username: string): User | undefined {
    const u = this.usersByUsername.get(`${businessId}:${username.toLowerCase()}`);
    return u && u.role === "staff" ? u : undefined;
  }

  createUser(input: Omit<User, "id" | "createdAt" | "passwordHash"> & { password: string }): User {
    const user: User = {
      ...input,
      id: this.newId("user"),
      passwordHash: hashPassword(input.password),
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    this.usersByEmail.set(user.email.toLowerCase(), user);
    if (user.username) this.usersByUsername.set(`${user.businessId}:${user.username.toLowerCase()}`, user);
    return user;
  }

  /** Temp-password change flow (V11): rotate the password hash, drop the flag. */
  updateUserPassword(user: User, newPassword: string, opts: { keepMustChange?: boolean } = {}): void {
    user.passwordHash = hashPassword(newPassword);
    if (!opts.keepMustChange) user.mustChangePassword = false;
  }

  createSession(user: User): Session {
    const session: Session = {
      token: randomUUID() + randomUUID().replace(/-/g, ""),
      userId: user.id,
      businessId: user.businessId,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
    };
    this.sessions.set(session.token, session);
    return session;
  }

  sessionByToken(token: string): Session | undefined {
    const s = this.sessions.get(token);
    if (!s) return undefined;
    if (s.expiresAt < new Date().toISOString()) {
      this.sessions.delete(token);
      return undefined;
    }
    return s;
  }

  // ── business ──
  createBusiness(name: string, roster: RosterState, settings: BusinessRules): BusinessData {
    const business: BusinessData = {
      id: this.newId("biz"),
      name,
      createdAt: new Date().toISOString(),
      settings: structuredClone(settings),
      roster,
      published: [],
      replacements: [],
      attendance: [],
      notifications: [],
      audit: [],
    };
    this.businesses.set(business.id, business);
    return business;
  }

  business(id: string): BusinessData | undefined {
    return this.businesses.get(id);
  }

  // ── notifications ──
  notify(b: BusinessData, n: Omit<Notification, "id" | "businessId" | "at" | "read">): Notification {
    const notification: Notification = {
      ...n,
      id: this.newId("ntf"),
      businessId: b.id,
      at: new Date().toISOString(),
      read: false,
    };
    b.notifications.push(notification);
    return notification;
  }
}

/** Deep-copy a RosterState (sample-data seed) so businesses never share objects. */
export function cloneRosterState(state: RosterState): RosterState {
  return {
    weekStart: state.weekStart,
    business: structuredClone(state.business),
    shops: structuredClone(state.shops),
    shiftTemplates: structuredClone(state.shiftTemplates),
    staff: structuredClone(state.staff),
    offDayRequests: structuredClone(state.offDayRequests),
    entries: structuredClone(state.entries),
    warnings: structuredClone(state.warnings),
    seed: state.seed,
  };
}

export type { OffDayRequest, RosterEntry, RosterState, Warning, AuditEntry };
