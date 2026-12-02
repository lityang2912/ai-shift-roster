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
}

export interface Warning {
  code: string;
  message: string;
  staffId?: string;
  shopId?: string;
  date?: string;
  slot?: string;
}

export interface OffDayRequest {
  id: string;
  staffId: string;
  weekStart: string;
  date: string;
  note?: string;
  status: "requested" | "given" | "not_given" | "cancelled";
  notGivenReason?: string;
  alternativeDate?: string | null;
}

export interface ReplacementRequest {
  id: string;
  entryId: string;
  staffId: string;
  weekStart: string;
  date: string;
  shopId: string;
  shiftTemplateId: string;
  status: "pending" | "accepted" | "declined" | "cancelled";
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
}

export interface DraftRoster {
  weekStart: string;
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

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(API_BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: any = undefined;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  if (!res.ok) {
    if (res.status === 401 && token) {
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
  register: (b: { name: string; email: string; password: string; businessName: string; demo?: boolean }) => POST<AuthResponse>("/api/auth/register", b),
  loginOwner: (email: string, password: string) => POST<AuthResponse>("/api/auth/login", { email, password }),
  loginStaff: (businessId: string, username: string, password: string) => POST<AuthResponse>("/api/auth/login", { businessId, username, password }),
  me: () => GET<{ user: UserInfo; business: { id: string; name: string; weekStart: string } }>("/api/auth/me"),
  changePassword: (currentPassword: string, newPassword: string) => POST<{ ok: boolean }>("/api/auth/change-password", { currentPassword, newPassword }),

  // staff
  staff: () => GET<{ staff: Staff[] }>("/api/staff"),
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
  generate: (seed?: number) => POST<{ weekStart: string; entries: RosterEntry[]; warnings: Warning[]; pinnedCount: number }>("/api/roster/generate", seed !== undefined ? { seed } : {}),
  addEntry: (b: { shiftTemplateId: string; date: string; staffId?: string; force?: boolean }) => POST<{ entry: RosterEntry; warnings: Warning[] }>("/api/roster/draft/entries", b),
  editEntry: (id: string, b: { staffId?: string; shiftTemplateId?: string; date?: string; pinned?: boolean }) => PATCH<{ entry: RosterEntry; warnings: Warning[] }>(`/api/roster/draft/entries/${id}`, b),
  removeEntry: (id: string) => DEL<{ removed: string; warnings: Warning[] }>(`/api/roster/draft/entries/${id}`),
  publish: () => POST<{ published: { weekStart: string; publishedAt: string; publishedBy: string; entries: RosterEntry[] } }>("/api/roster/publish"),
  published: () => GET<{ published: { weekStart: string; publishedAt: string; publishedBy: string; entryCount: number }[] }>("/api/roster/published"),
  publishedWeek: (weekStart: string) => GET<{ published: { weekStart: string; entries: RosterEntry[]; warnings: Warning[]; publishedAt: string; publishedBy: string } }>(`/api/roster/published/${weekStart}`),

  // off-days
  offdays: () => GET<{ requests: OffDayRequest[] }>("/api/offdays"),
  allocateOffday: (id: string) => POST<{ allocated: boolean; request: OffDayRequest; warnings: Warning[] }>(`/api/offdays/${id}/allocate`),

  // replacements
  replacements: () => GET<{ requests: ReplacementRequest[] }>("/api/replacements"),
  suggestReplacements: (entryId: string) => GET<{ entryId: string; rankedStaffIds: string[] }>(`/api/replacements/suggest?entryId=${encodeURIComponent(entryId)}`),
  createReplacement: (entryId: string, staffId: string) => POST<{ request: ReplacementRequest }>("/api/replacements", { entryId, staffId }),

  // attendance
  attendance: (params = "") => GET<{ records: { id: string; staffId: string; date: string; status: string; checkIn?: string; checkOut?: string; note?: string }[] }>(`/api/attendance${params}`),
  addAttendance: (b: { staffId: string; date: string; status: string; checkIn?: string; checkOut?: string; note?: string }) => POST<{ record: unknown }>("/api/attendance", b),

  // notifications & audit & dashboard
  notifications: () => GET<{ notifications: Notification[]; unread: number }>("/api/notifications"),
  markRead: (id: string) => PATCH<{ notification: Notification }>(`/api/notifications/${id}/read`),
  audit: () => GET<{ audit: { id: string; at: string; proposalId: string; summary: string }[] }>("/api/audit"),
  dashboard: () => GET<DashboardData>("/api/dashboard"),

  // AI chat (owner)
  chat: (message: string, history: { role: "user" | "assistant"; content: string }[] = []) =>
    POST<{ reply: string; proposal?: { id: string; summary: string; status: string; validation: { status: string; issues: { message: string }[] } }; suggestions?: { date: string; rankedStaffIds: string[] }[] }>("/api/chat", { message, history }),
  applyProposal: (proposalId: string, selectedStaffId?: string) => POST<{ reply: string }>(`/api/chat/apply`, { proposalId, selectedStaffId }),
  rejectProposal: (proposalId: string) => POST<{ reply: string }>(`/api/chat/reject`, { proposalId }),

  // exports
  whatsappDraft: () => GET<{ text: string }>("/api/export/whatsapp"),
  whatsappPublished: () => GET<{ weekStart: string; text: string }>("/api/staff-portal/export/whatsapp"),

  // staff portal
  portalRoster: () => GET<{ weekStart: string; publishedAt: string; entries: RosterEntry[] }>("/api/staff-portal/roster"),
  portalReplacements: () => GET<{ requests: ReplacementRequest[] }>("/api/staff-portal/replacements"),
  respondReplacement: (id: string, action: "accept" | "decline") => PATCH<{ request: ReplacementRequest; entry?: RosterEntry }>(`/api/staff-portal/replacements/${id}`, { action }),
  portalAttendance: () => GET<{ records: { id: string; date: string; status: string; checkIn?: string; checkOut?: string }[] }>("/api/staff-portal/attendance"),
};
