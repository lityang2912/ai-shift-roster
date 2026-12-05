// Centralised typed API client — the single place the frontend talks to the
// backend. Mirrors docs/API.md. Auth token is held in memory + localStorage;
// 401 responses invalidate the session so protected routes redirect to login.

export const API_BASE = import.meta.env.VITE_API_URL ?? "";

export interface Staff {
  id: string;
  name: string;
  phone: string;
  type: "full_time" | "part_time";
  homeShopId: string;
  allowedShopIds: string[];
  fixedOffDay: number | null;
  availability: { weekday?: number; date?: string; from: number; to: number; validFrom?: string; validTo?: string }[];
  maxHoursPerWeek?: number;
  active: boolean;
  removedAt?: string | null;
}
export interface PortalAccount { username: string; email: string; password?: string }
export interface StaffListResponse { staff: (Staff & { portalAccount?: PortalAccount | null })[]; businessId: string; businessName: string }


export interface Branch {
  id: string;
  name: string;
  colour: string;
  openingHours: Record<number, { open: number; close: number }>;
  minPeopleInShop: number;
}

export interface ShiftTemplate {
  id: string;
  shopId: string;
  name: string;
  start: number;
  end: number;
  breakName: string;
  breakWindowStart: number;
  breakWindowEnd: number;
  staffNeeded: Record<number, number>;
  dateOverrides?: Record<string, number>;
}

export interface RosterEntry {
  id: string;
  staffId: string;
  shopId: string;
  shiftTemplateId: string;
  date: string;
  start: number;
  end: number;
  breakStart?: number;
  breakEnd?: number;
  status: "normal" | "on_leave" | "replacement";
  pinned: boolean;
  ruleWarning: boolean;
  changeNote?: string;
  /** Set when this slot was vacated by approved leave: the staff on leave. */
  leaveByStaffId?: string;
}

export interface Warning {
  code: string;
  message: string;
  staffId?: string;
  shopId?: string;
  date?: string;
  slot?: string;
}

/** F9 leave reason categories (mirrors backend/src/types.ts). */
export const LEAVE_REASONS = ["Sick/MC", "Emergency", "Annual leave", "Family", "Transport", "Other"] as const;
export type LeaveReason = (typeof LEAVE_REASONS)[number];

export interface LeaveAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
  uploadedAt: string;
}

/** "offday" = any date, no shift needed. "leave" = one of my shifts, applied ≥1 day before. */
export type RequestKind = "offday" | "leave";
/** Older records have no kind — they are off days. */
export const requestKind = (r: { kind?: RequestKind }): RequestKind => r.kind ?? "offday";
export const REQUEST_KIND_LABEL: Record<RequestKind, string> = { offday: "Off day", leave: "Leave" };

export interface OffDayRequest {
  id: string;
  kind?: RequestKind;
  staffId: string;
  weekStart: string;
  date: string;
  note?: string;
  reason?: LeaveReason;
  status: "requested" | "given" | "not_given" | "cancelled";
  notGivenReason?: string;
  alternativeDate?: string | null;
  attachments?: LeaveAttachment[];
}

/** Staff shift swap: colleague accepts, then the owner approves. */
export type SwapStatus = "pending_peer" | "pending_owner" | "approved" | "declined" | "rejected" | "cancelled";
export interface SwapShift { date: string; shopId: string; start: number; end: number }
export interface SwapRequest {
  id: string; weekStart: string;
  fromStaffId: string; fromEntryId: string; fromDate: string; fromName: string; fromShift: SwapShift | null;
  toStaffId: string; toEntryId: string; toDate: string; toName: string; toShift: SwapShift | null;
  note?: string; status: SwapStatus; createdAt: string; decisionNote?: string;
}
export interface SwapTarget extends SwapShift { id: string; staffId: string; staffName: string }

export interface CoverOptions {
  requestId: string; date: string;
  /** False = an off day in an unpublished week: the engine re-plans, no cover pick needed. */
  keepsRoster: boolean;
  slots: { entryId: string; date: string; start: number; end: number; shopId: string; shopName: string; templateName: string; candidates: { staffId: string; name: string }[] }[];
}

export interface ReplacementRequest {
  id: string;
  entryId: string;
  staffId: string;
  weekStart: string;
  date: string;
  shopId: string;
  shiftTemplateId: string;
  status: "pending" | "accepted" | "declined" | "cancelled" | "undone";
  source: string;
  createdAt: string;
  respondedAt?: string;
}

export interface UserInfo {
  id: string;
  businessId: string;
  role: "owner" | "staff";
  name: string;
  email: string;
  username?: string;
  staffId?: string;
  mustChangePassword: boolean;
}

export interface AuthResponse {
  token: string;
  user: UserInfo;
  mustChangePassword?: boolean;
  business?: { id: string; name: string; weekStart: string };
}

// ── AI chat structures (mirror backend src/chat/types.ts) ────────────────────
export type ChatAction =
  | { type: "move"; entryId: string; toShopId?: string; toShiftTemplateId?: string; date?: string }
  | { type: "swap"; entryIdA: string; entryIdB: string }
  | { type: "remove"; entryId: string }
  | { type: "add"; shopId: string; shiftTemplateId: string; date: string; staffId?: string }
  | { type: "change_break"; entryId: string; breakStart?: number | null; breakEnd?: number | null }
  | { type: "apply_leave"; staffId: string; date: string; reason?: string }
  | { type: "add_staff"; name: string; shopIds: string[]; maxHoursPerWeek?: number }
  | { type: "generate_roster" }
  | { type: "add_branch"; name: string; address?: string; openTime: string; closeTime: string }
  | { type: "update_branch"; shopId: string; name?: string; address?: string; openTime?: string; closeTime?: string }
  | { type: "delete_branch"; shopId: string }
  | { type: "update_staff"; staffId: string; name?: string; shopIds?: string[]; maxHoursPerWeek?: number }
  | { type: "remove_staff"; staffId: string }
  | { type: "publish_roster" }
  | { type: "reject_leave"; requestId: string }
  | { type: "approve_leave"; requestId: string }
  | { type: "deny_leave"; requestId: string };

export interface ChatProposal {
  id: string;
  createdAt: string;
  summary: string;
  actions: ChatAction[];
  validation: { status: "ok" | "blocked" | "warning"; issues: { actionIndex: number; message: string; violations: string[]; softWarnings: string[] }[] };
  preview?: { entries: RosterEntry[]; warnings: Warning[] };
  status: "pending" | "applied" | "rejected" | "expired";
}

export interface ChatResponse {
  reply: string;
  proposal?: ChatProposal;
  suggestions?: { shopId: string; shiftTemplateId: string; date: string; rankedStaffIds: string[] }[];
  roster?: { weekStart: string; entries: RosterEntry[]; warnings: Warning[] };
  whatsappText?: string;
}

export interface BusinessSettings {
  maxHoursPerDay: number;
  maxHoursPerWeek: number;
  maxSpreadOverHours: number;
  breakRequiredAfterHours: number;
  mealBreakMinutes: number;
  minRestGapHours: number;
  restDaysPerWeek: number;
  offdayRequestsPerWeek: number;
  offdayDeadline: { weekday: number; time: number };
}

export interface DashboardData {
  business: { id: string; name: string; weekStart: string };
  totals: {
    staff: number; branches: number; scheduledToday: number; openSlots: number;
    shortages: number; pendingLeave: number; pendingReplacements: number;
  };
  rosterStatus: "draft" | "published";
  hasDraft: boolean;
  shortages: Warning[];
  pendingLeave: OffDayRequest[];
  upcoming: { entryId: string; date: string; start: number; end: number; staffName: string; branchName: string; templateName: string }[];
  /** Upcoming shifts the owner must work: open slots, or leave the owner chose to cover. */
  ownerCover?: { entryId: string; date: string; start: number; end: number; branchName: string; templateName: string; reason: string; ownerChosen: boolean }[];
}

export interface DraftRoster {
  weekStart: string;
  /** True once this week was published: no Regenerate, only swaps/replacements. */
  published?: boolean;
  entries: RosterEntry[];
  warnings: Warning[];
  staff: Staff[];
  branches: Branch[];
  templates: ShiftTemplate[];
  offDayRequests: OffDayRequest[];
}

export interface Notification {
  id: string;
  type: string;
  message: string;
  at: string;
  read: boolean;
  staffId?: string;
}

export interface AttendanceRecord {
  id: string;
  businessId: string;
  staffId: string;
  date: string;
  checkIn?: string;
  checkOut?: string;
  status: string;
  note?: string;
  assumed: boolean;
  verifiedAt?: string;
  verifiedBy?: string;
}

export class ApiError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Simple session observers so the router can react to expiry.
const sessionListeners = new Set<() => void>();
export function onSessionExpired(fn: () => void): () => void {
  sessionListeners.add(fn);
  return () => sessionListeners.delete(fn);
}

let token: string | null = localStorage.getItem("shiftcover_token");
export function getToken(): string | null { return token; }
export function setToken(t: string | null): void {
  token = t;
  if (t) localStorage.setItem("shiftcover_token", t);
  else localStorage.removeItem("shiftcover_token");
}

// Only the endpoints that CREATE a session skip the token. /api/auth/me and
// /api/auth/change-password need it — stripping it from every /api/auth/ path
// made /me return 401 right after login, which wiped the new session.
const PUBLIC_AUTH_PATHS = ["/api/auth/login", "/api/auth/register"];

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const sendToken = token && !PUBLIC_AUTH_PATHS.includes(path) ? token : null;
  const res = await fetch(API_BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(sendToken ? { Authorization: `Bearer ${sendToken}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = undefined;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  if (!res.ok) {
    // Only expire the session if this request used the CURRENT token. A late
    // 401 from an old token must not log out a session created after it.
    if (res.status === 401 && sendToken && sendToken === token) {
      // Session expired/invalid — notify so the router redirects to login.
      setToken(null);
      sessionListeners.forEach((fn) => fn());
    }
    const err = new ApiError(res.status, parsed?.error ?? `Request failed (${res.status})`, parsed?.details);
    throw err;
  }
  return parsed as T;
}

const GET = <T,>(p: string) => request<T>("GET", p);
const POST = <T,>(p: string, b?: unknown) => request<T>("POST", p, b ?? {});
const PATCH = <T,>(p: string, b?: unknown) => request<T>("PATCH", p, b ?? {});
const PUT = <T,>(p: string, b?: unknown) => request<T>("PUT", p, b ?? {});
const DEL = <T,>(p: string) => request<T>("DELETE", p);

export const api = {
  // auth
  loginOwner: (email: string, password: string) =>
    // "admin" username shorthand: the seeded owner logs in with username admin/admin123.
    email.includes("@")
      ? POST<AuthResponse>("/api/auth/login", { email, password })
      : POST<AuthResponse>("/api/auth/login", { username: email, password }),
  loginStaff: (username: string, password: string, businessId?: string) => POST<AuthResponse>("/api/auth/login", { username, password, ...(businessId ? { businessId } : {}) }),
  me: () => GET<{ user: UserInfo; business: { id: string; name: string; weekStart: string } }>("/api/auth/me"),
  /** Owner: change login username and/or password (signs out other sessions). */
  updateAccount: (b: { currentPassword: string; username?: string; newPassword?: string }) =>
    PATCH<{ user: UserInfo; signedOutSessions: number }>("/api/auth/account", b),
  changePassword: (currentPassword: string, newPassword: string) => POST<{ ok: boolean }>("/api/auth/change-password", { currentPassword, newPassword }),

  // staff
  staff: () => GET<StaffListResponse>("/api/staff"),
  createStaff: (b: Record<string, unknown>) => POST<{ staff: Staff; account?: { username: string; tempPassword: string; email?: string } }>("/api/staff", b),
  updateStaff: (id: string, b: Record<string, unknown>) => PATCH<{ staff: Staff }>(`/api/staff/${id}`, b),
  deleteStaff: (id: string) => DEL<{ removed: string }>(`/api/staff/${id}`),

  // branches & templates
  branches: () => GET<{ branches: Branch[] }>("/api/branches"),
  createBranch: (b: Record<string, unknown>) => POST<{ branch: Branch }>("/api/branches", b),
  updateBranch: (id: string, b: Record<string, unknown>) => PATCH<{ branch: Branch }>(`/api/branches/${id}`, b),
  deleteBranch: (id: string) => DEL<{ removed: string }>(`/api/branches/${id}`),
  templates: () => GET<{ templates: ShiftTemplate[] }>("/api/shift-templates"),
  createTemplate: (b: Record<string, unknown>) => POST<{ template: ShiftTemplate }>("/api/shift-templates", b),
  updateTemplate: (id: string, b: Record<string, unknown>) => PATCH<{ template: ShiftTemplate }>(`/api/shift-templates/${id}`, b),
  deleteTemplate: (id: string) => DEL<{ removed: string }>(`/api/shift-templates/${id}`),

  // settings
  settings: () => GET<{ settings: BusinessSettings; business: { id: string; name: string } }>("/api/settings"),
  updateSettings: (b: Partial<BusinessSettings>) => PUT<{ settings: BusinessSettings }>("/api/settings", b),

  // roster
  draft: () => GET<DraftRoster>("/api/roster/draft"),
  generate: (seed?: number, weekStart?: string) => POST<{ weekStart: string; entries: RosterEntry[]; warnings: Warning[]; pinnedCount: number; restored?: boolean; ungivenOffDays?: { requestId: string; staffId: string; date: string; reason: string }[] }>("/api/roster/generate", { ...(seed !== undefined ? { seed } : {}), ...(weekStart ? { weekStart } : {}) }),
  addEntry: (b: { shiftTemplateId: string; date: string; staffId?: string; force?: boolean }) => POST<{ entry: RosterEntry; warnings: Warning[] }>("/api/roster/draft/entries", b),
  /** Day-swap suggestions for a slot vacated by approved leave. */
  swapOptions: (entryId: string) => GET<{
    entryId: string; leaverId: string; leaverName: string;
    options: { partnerEntryId: string; staffId: string; staffName: string; date: string; shopId: string; start: number; end: number }[];
  }>(`/api/roster/draft/entries/${entryId}/swap-options`),
  applyDaySwap: (entryId: string, partnerEntryId: string) =>
    POST<{ entry: RosterEntry; partnerEntry: RosterEntry; warnings: Warning[] }>(`/api/roster/draft/entries/${entryId}/day-swap`, { partnerEntryId }),
  editEntry: (id: string, b: { staffId?: string; shiftTemplateId?: string; date?: string; pinned?: boolean }) => PATCH<{ entry: RosterEntry; warnings: Warning[] }>(`/api/roster/draft/entries/${id}`, b),
  removeEntry: (id: string) => DEL<{ removed: string; warnings: Warning[] }>(`/api/roster/draft/entries/${id}`),
  publish: () => POST<{ published: { weekStart: string; publishedAt: string; publishedBy: string; entries: RosterEntry[] } }>("/api/roster/publish"),
  published: () => GET<{ published: { weekStart: string; publishedAt: string; publishedBy: string; entryCount: number }[] }>("/api/roster/published"),
  publishedWeek: (weekStart: string) => GET<{ published: { weekStart: string; entries: RosterEntry[]; warnings: Warning[]; publishedAt: string; publishedBy: string } }>(`/api/roster/published/${weekStart}`),

  // off-days
  offdays: () => GET<{ requests: OffDayRequest[] }>("/api/offdays"),
  /** Approve a request. `covers` (entryId → staffId | "owner") assigns cover in the same step. */
  allocateOffday: (id: string, covers?: Record<string, string>) =>
    POST<{ allocated: boolean; request: OffDayRequest; warnings: Warning[] }>(`/api/offdays/${id}/allocate`, covers ? { covers } : undefined),
  /** Before approving: the staff member's shift(s) that day + ranked staff who could cover each. */
  coverOptions: (id: string) => GET<CoverOptions>(`/api/offdays/${id}/cover-options`),
  patchOffday: (id: string, b: { cover?: string; status?: string }) => PATCH<{ request: OffDayRequest }>(`/api/offdays/${id}`, b),
  // Staff: request an off day (F9, optional reason category) then attach proof files.
  requestOffday: (date: string, opts: { kind?: RequestKind; note?: string; reason?: LeaveReason } = {}) =>
    POST<{ request: OffDayRequest }>("/api/offdays", { kind: opts.kind ?? "offday", date, note: opts.note, reason: opts.reason }),
  uploadLeaveProof: (requestId: string, file: File) => {
    // Read the file client-side and send base64 — the backend only accepts JSON.
    return new Promise<{ attachment: LeaveAttachment; request: OffDayRequest }>((resolveApi, rejectApi) => {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const base64 = (String(reader.result).split(",")[1] ?? "");
          resolveApi(await POST<{ attachment: LeaveAttachment; request: OffDayRequest }>(
            `/api/offdays/${requestId}/attachments`,
            { fileName: file.name, mimeType: file.type, base64 },
          ));
        } catch (e) { rejectApi(e); }
      };
      reader.onerror = () => rejectApi(new Error("Failed to read file"));
      reader.readAsDataURL(file);
    });
  },
  attachmentDownloadUrl: (attachmentId: string) => `/api/attachments/${attachmentId}/token`,
  /** Owner-only: exchange the attachment id for a short-lived signed URL. */
  attachmentSignedUrl: async (attachmentId: string) =>
    GET<{ url: string; expiresInSec: number; fileName: string }>(`/api/attachments/${attachmentId}/token`),

  // replacements
  replacements: () => GET<{ requests: ReplacementRequest[] }>("/api/replacements"),
  suggestReplacements: (entryId: string) => GET<{ entryId: string; rankedStaffIds: string[] }>(`/api/replacements/suggest?entryId=${encodeURIComponent(entryId)}`),
  createReplacement: (entryId: string, staffId: string) => POST<{ request: ReplacementRequest }>("/api/replacements", { entryId, staffId }),

  // attendance
  attendance: (params = "") => GET<{ records: AttendanceRecord[] }>(`/api/attendance${params}`),
  addAttendance: (b: { staffId: string; date: string; status: string; checkIn?: string; checkOut?: string; note?: string }) => POST<{ record: unknown }>("/api/attendance", b),

  // notifications & audit & dashboard
  notifications: () => GET<{ notifications: Notification[]; unread: number }>("/api/notifications"),
  markRead: (id: string) => PATCH<{ notification: Notification }>(`/api/notifications/${id}/read`),
  markAllRead: () => POST<{ updated: number }>("/api/notifications/read-all"),
  audit: () => GET<{ audit: { id: string; at: string; proposalId: string; summary: string; afterEntries?: RosterEntry[] }[] }>("/api/audit"),
  dashboard: () => GET<DashboardData>("/api/dashboard"),

  // P3: swap, replacement cancel, attendance confirm, staff offday history
  swap: (entryIdA: string, entryIdB: string, force?: boolean) =>
    POST<{ entryA: RosterEntry; entryB: RosterEntry; warnings: Warning[]; forced: boolean; violations: string[] }>("/api/roster/draft/swap", { entryIdA, entryIdB, force }),
  cancelReplacement: (id: string) => PATCH<{ request: ReplacementRequest }>(`/api/replacements/${id}/cancel`),
  // fd7aba7: retarget a pending replacement to a different staff member.
  retargetReplacement: (id: string, staffId: string, force?: boolean) =>
    PATCH<{ request: ReplacementRequest; entry: RosterEntry; violations: string[] }>(`/api/replacements/${id}`, { staffId, force }),
  // fd7aba7: undo an ACCEPTED replacement — covering staff released, slot re-opens.
  undoReplacement: (id: string) => POST<{ request: ReplacementRequest; entry: RosterEntry }>(`/api/replacements/${id}/undo`),
  confirmAttendance: (id: string, b: { status?: string; checkIn?: string; checkOut?: string; note?: string }) =>
    PATCH<{ record: AttendanceRecord }>(`/api/attendance/${id}`, b),

  // AI chat (owner) — full proposal structure for preview cards
  chat: (message: string, history: { role: "user" | "assistant"; content: string }[] = []) =>
    POST<ChatResponse>("/api/chat", { message, history }),
  applyProposal: (proposalId: string, selectedStaffId?: string) => POST<{ reply: string; openSlots?: { entryId: string; date: string }[]; createdAccounts?: { name: string; username: string; email: string | null; tempPassword: string }[]; roster?: { entries: RosterEntry[]; warnings: Warning[] } }>(`/api/chat/apply`, { proposalId, selectedStaffId }),
  rejectProposal: (proposalId: string) => POST<{ reply: string }>(`/api/chat/reject`, { proposalId }),
  undoLastProposal: () => POST<{ reply: string; roster?: { weekStart: string; entries: RosterEntry[]; warnings: Warning[] } }>(`/api/chat/undo`, {}),
  resetRoster: () => POST<{ reply: string; roster?: { weekStart: string; entries: RosterEntry[]; warnings: Warning[] } }>(`/api/chat/reset`, {}),
  chatHealth: () => GET<{ ok: boolean; ilmu: { configured: boolean; model: string }; pendingProposals: number }>("/api/chat/health"),

  // exports
  whatsappDraft: () => GET<{ text: string }>("/api/export/whatsapp"),
  whatsappPublished: () => GET<{ weekStart: string; text: string }>("/api/staff-portal/export/whatsapp"),

  // staff portal
  portalRoster: () => GET<{
    weekStart: string; publishedAt: string; entries: RosterEntry[];
    /** My shifts given up through approved leave (shown crossed out). */
    leaveDays?: { id: string; date: string; shopId: string; start: number; end: number; reason: string | null; coverName: string | null }[];
  }>("/api/staff-portal/roster"),
  portalReplacements: () => GET<{ requests: ReplacementRequest[] }>("/api/staff-portal/replacements"),
  respondReplacement: (id: string, action: "accept" | "decline") => PATCH<{ request: ReplacementRequest; entry?: RosterEntry }>(`/api/staff-portal/replacements/${id}`, { action }),
  portalAttendance: () => GET<{ records: { id: string; date: string; status: string; checkIn?: string; checkOut?: string }[] }>("/api/staff-portal/attendance"),
  clockIn: () => POST<{ record: { id: string; date: string; status: string; checkIn: string }; shiftStart: string | null }>("/api/staff-portal/attendance/clock-in"),
  clockOut: () => POST<{ record: { id: string; date: string; status: string; checkOut: string } }>("/api/staff-portal/attendance/clock-out"),
  // staff shift swaps
  swapTargets: () => GET<{ weekStart: string | null; targets: SwapTarget[] }>("/api/staff-portal/swap-targets"),
  portalSwaps: () => GET<{ swaps: SwapRequest[] }>("/api/staff-portal/swaps"),
  requestSwap: (myEntryId: string, theirEntryId: string, note?: string) =>
    POST<{ swap: SwapRequest }>("/api/staff-portal/swaps", { myEntryId, theirEntryId, note }),
  respondSwap: (id: string, action: "accept" | "decline" | "cancel") => PATCH<{ swap: SwapRequest }>(`/api/staff-portal/swaps/${id}`, { action }),
  ownerSwaps: () => GET<{ swaps: SwapRequest[] }>("/api/swaps"),
  decideSwap: (id: string, action: "approve" | "reject", force?: boolean) =>
    POST<{ swap: SwapRequest }>(`/api/swaps/${id}/decide`, { action, force }),
  portalOffdays: () => GET<{ requests: OffDayRequest[] }>("/api/staff-portal/offdays"),
};

// ── Friendly error translation ───────────────────────────────────────────────
// Converts technical HTTP errors into user-readable messages while PRESERVING
// the backend's business rules, scheduling conflicts and failure reasons.
// Nothing is hidden: the original message is always included verbatim.
export function friendlyError(err: unknown, context = ""): string {
  const raw = err instanceof Error ? err.message : String(err);
  const status = err instanceof ApiError ? err.status : undefined;

  // Network / server unreachable — the backend message won't exist.
  if (raw.includes("Failed to fetch") || raw.includes("NetworkError") || raw.includes("ENOTFOUND")) {
    return `Cannot reach the server${context ? ` — ${context} failed` : ""}. Check your connection and try again.`;
  }

  let prefix = "";
  switch (status) {
    case 400: prefix = "The request was invalid."; break;
    case 401: prefix = "Your session has expired. Please log in again."; break;
    case 403: prefix = "You don't have permission for this action."; break;
    case 404: prefix = "That item no longer exists."; break;
    case 413: prefix = "The file is too large."; break;
    case 429: prefix = "Too many attempts — please wait a moment and try again."; break;
    case 500: case 502: case 503: prefix = "The server hit an unexpected problem. No data was lost — please try again."; break;
  }

  // Business rules / scheduling conflicts from the backend are kept verbatim
  // (e.g. "New replacement violates hard rules", "Request already accepted").
  const businessDetail = status === 409 || status === 422 || raw.length > 0 && !prefix;
  if (businessDetail && raw && !raw.startsWith("Request failed")) {
    return prefix ? `${prefix} ${raw}` : raw;
  }
  return prefix || raw;
}

