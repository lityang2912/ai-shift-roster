// Data-access layer (P1). ONE place holds all application state so a real
// database can replace this class later without touching the API router or
// the frontend. Per-business isolation: every lookup is scoped by businessId.
//
// The draft roster per business is still Yicheng's RosterState (which wraps
// Lityang's engine), so the scheduling engine and AI chat keep operating on
// the same shared object.
//
// Persistence: the whole store is mirrored to data/store.json (atomic
// tmp-file + rename) after every mutating call, and reloaded on startup, so a
// server restart keeps accounts, rosters, leave requests (incl. attachments),
// audit trails and notifications. Swapping this file for Supabase later
// replaces saveSnapshot/loadSnapshot without touching routes or the frontend.

import { randomUUID, scryptSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { RemotePersistence } from "./pgPersist";
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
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
  /** Owner-visible plaintext copy (business decision: owner must be able to view
   *  staff passwords on their card; the hash remains the auth source of truth). */
  passwordPlain?: string;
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

export type ReplacementStatus = "pending" | "accepted" | "declined" | "cancelled" | "undone";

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

/**
 * Staff-to-staff shift swap request. Flow: requester asks a colleague
 * (pending_peer) -> colleague accepts (pending_owner) or declines -> owner
 * approves (approved: the two shifts trade people, rule-checked) or rejects.
 * The requester can cancel while it is still pending.
 */
export type SwapStatus = "pending_peer" | "pending_owner" | "approved" | "declined" | "rejected" | "cancelled";
export interface SwapRequest {
  id: string;
  weekStart: string;
  fromStaffId: string;
  fromEntryId: string;
  fromDate: string;
  toStaffId: string;
  toEntryId: string;
  toDate: string;
  note?: string;
  status: SwapStatus;
  createdAt: string;
  peerRespondedAt?: string;
  decidedAt?: string;
  decisionNote?: string;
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
    | "roster_published" | "swap_requested" | "swap_update" | "info";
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
  /** Draft snapshots for OTHER weeks (weekStart → entries/warnings), so the
   * owner can switch weeks without losing each week's plan. */
  weekDrafts: Record<string, { entries: RosterEntry[]; warnings: unknown[]; seed: number }>;
  published: PublishedRoster[]; // newest last
  replacements: ReplacementRequest[];
  /** Staff shift-swap requests (optional: older store.json files lack it). */
  swapRequests?: SwapRequest[];
  attendance: AttendanceRecord[];
  notifications: Notification[];
  /** Per-business audit trail (spliced out of the chat module's global log on apply). */
  audit: AuditEntry[];
}

// ── Password helpers (scrypt; never store plaintext) ─────────────────────────

/**
 * True once a week has been published. A published week is never re-planned
 * by the engine again (no Regenerate, no engine re-run on approvals, no AI
 * "generate roster"): from then on only swaps and replacements change it.
 */
export function isWeekPublished(b: BusinessData, weekStart: string): boolean {
  return b.published.some((p) => p.weekStart === weekStart);
}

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

  // ── JSON persistence (data/store.json, atomic write) ──
  private persistenceFile: string | null = null;
  private saving = false;
  private dirty = false;

  /** Enable mirroring to <dataDir>/store.json and load any previous state. */
  enablePersistence(dataDir: string): void {
    // Accept either a directory or a full file path ending in .json (DB_PATH).
    const target = dataDir.endsWith(".json") ? resolve(dataDir) : resolve(dataDir, "store.json");
    this.persistenceFile = target;
    mkdirSync(dirname(target), { recursive: true });
    this.loadSnapshot();
  }

  // ── Postgres persistence (DATABASE_URL, e.g. Neon) — replaces the JSON file ──
  /** Set when the store lives in Postgres; routes also keep uploaded files there. */
  remote: RemotePersistence | null = null;
  private remoteSaving: Promise<void> | null = null;
  private remoteDirty = false;

  /** Use Postgres instead of data/store.json and load the saved state from it. */
  async enableRemotePersistence(remote: RemotePersistence): Promise<void> {
    this.remote = remote;
    const json = await remote.loadSnapshot();
    if (json) this.applySnapshot(json, "database");
    else console.log("[store] database is empty — starting fresh");
  }

  /** Coalesced background upsert of the whole snapshot; retries while the DB is unreachable. */
  private saveRemote(): void {
    this.remoteDirty = true;
    if (this.remoteSaving) return;
    this.remoteSaving = (async () => {
      while (this.remoteDirty) {
        this.remoteDirty = false;
        await Promise.resolve(); // let same-tick mutations land first
        try {
          await this.remote!.saveSnapshot(this.snapshot());
        } catch (err) {
          console.error("[store] failed to save to database (retrying):", err instanceof Error ? err.message : err);
          this.remoteDirty = true;
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    })().finally(() => { this.remoteSaving = null; });
  }

  /** Wait until every pending database save has finished (shutdown, tests). */
  async flushRemote(): Promise<void> {
    while (this.remoteSaving) await this.remoteSaving;
  }

  private loadSnapshot(): void {
    if (!this.persistenceFile || !existsSync(this.persistenceFile)) return;
    this.applySnapshot(readFileSync(this.persistenceFile, "utf8"), "store.json");
  }

  private applySnapshot(json: string, source: string): void {
    try {
      const snap = JSON.parse(json) as {
        businesses: BusinessData[]; users: User[]; sessions: Session[]; seq: number;
      };
      for (const u of snap.users ?? []) {
        this.users.set(u.id, u);
        this.usersByEmail.set(u.email.toLowerCase(), u);
        if (u.username) this.usersByUsername.set(`${u.businessId}:${u.username.toLowerCase()}`, u);
      }
      for (const b of snap.businesses ?? []) this.businesses.set(b.id, b);
      for (const s of snap.sessions ?? []) this.sessions.set(s.token, s);
      this.seq = snap.seq ?? 0;
      console.log(`[store] restored ${snap.businesses?.length ?? 0} business(es), ${snap.users?.length ?? 0} user(s) from ${source}`);
    } catch (err) {
      console.error(`[store] failed to load ${source} — starting fresh:`, err instanceof Error ? err.message : err);
    }
  }

  /** Serialize the whole store (skip password hashes is NOT possible — login needs them). */
  private snapshot(): string {
    return JSON.stringify({
      savedAt: new Date().toISOString(),
      seq: this.seq,
      businesses: [...this.businesses.values()],
      users: [...this.users.values()],
      // Sessions persist too so a backend restart does not log everyone out.
      sessions: [...this.sessions.values()].filter((s) => s.expiresAt > new Date().toISOString()),
    });
  }

  /**
   * Atomic write: serialize → tmp file → rename. Serialized via a microtask
   * flag so bursty mutations in one tick produce a single flush.
   */
  save(): void {
    if (this.remote) { this.saveRemote(); return; }
    if (!this.persistenceFile || this.saving) {
      this.dirty = true;
      return;
    }
    this.saving = true;
    queueMicrotask(() => {
      const file = this.persistenceFile!;
      try {
        const tmp = `${file}.tmp`;
        writeFileSync(tmp, this.snapshot());
        renameSync(tmp, file); // atomic on same filesystem
        this.dirty = false;
      } catch (err) {
        console.error("[store] failed to save store.json:", err instanceof Error ? err.message : err);
      } finally {
        this.saving = false;
        if (this.dirty) this.save(); // mutations during the write → flush again
      }
    });
  }

  /** Used by tests: synchronous flush of the current state. */
  flushSync(): void {
    if (!this.persistenceFile) return;
    const tmp = `${this.persistenceFile}.tmp`;
    writeFileSync(tmp, this.snapshot());
    renameSync(tmp, this.persistenceFile);
    this.dirty = false;
  }

  /** Drop the on-disk state (used by tests). */
  clearPersistence(): void {
    if (this.persistenceFile && existsSync(this.persistenceFile)) rmSync(this.persistenceFile);
  }

  newId(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${++this.seq}${randomUUID().slice(0, 8)}`;
  }

  // ── users / auth ──
  findUserByEmail(email: string): User | undefined {
    return this.usersByEmail.get(email.toLowerCase());
  }

  /** Usernames are unique per business (staff login, V11). */
  /** Rename a user's login username, keeping the lookup index in sync. */
  renameUsername(user: User, newUsername: string): void {
    if (user.username) this.usersByUsername.delete(`${user.businessId}:${user.username.toLowerCase()}`);
    user.username = newUsername;
    this.usersByUsername.set(`${user.businessId}:${newUsername.toLowerCase()}`, user);
    this.save();
  }

  findUserByUsername(businessId: string, username: string): User | undefined {
    const u = this.usersByUsername.get(`${businessId}:${username.toLowerCase()}`);
    return u && u.role === "staff" ? u : undefined;
  }

  /** All staff accounts with this username across every business (V13 login). */
  findByUsernameAcrossBusinesses(username: string): User[] {
    const key = username.toLowerCase();
    // Owners may log in by username too (e.g. seeded "admin"); a username that
    // exists as both an owner and staff is resolved as two matches → the login
    // flow asks for the businessId, which is safe disambiguation.
    return [...this.users.values()].filter((u) => u.username?.toLowerCase() === key);
  }

  createUser(input: Omit<User, "id" | "createdAt" | "passwordHash"> & { password: string }): User {
    const user: User = {
      ...input,
      id: this.newId("user"),
      passwordHash: hashPassword(input.password),
      passwordPlain: input.password,
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    this.usersByEmail.set(user.email.toLowerCase(), user);
    if (user.username) this.usersByUsername.set(`${user.businessId}:${user.username.toLowerCase()}`, user);
    this.save();
    return user;
  }

  /** Temp-password change flow (V11): rotate the password hash, drop the flag. */
  updateUserPassword(user: User, newPassword: string, opts: { keepMustChange?: boolean } = {}): void {
    user.passwordHash = hashPassword(newPassword);
    if (!opts.keepMustChange) user.mustChangePassword = false;
    this.save();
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
    this.save();
    return session;
  }

  sessionByToken(token: string): Session | undefined {
    const s = this.sessions.get(token);
    if (!s) return undefined;
    if (s.expiresAt < new Date().toISOString()) {
      this.sessions.delete(token);
      this.save();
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
      weekDrafts: {},
    };
    this.businesses.set(business.id, business);
    this.save();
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
      this.save();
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
