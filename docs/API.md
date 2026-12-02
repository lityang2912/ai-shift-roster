# ShiftCover API Reference (P1)

Base URL (development): `http://localhost:4000` — start with `npx tsx server.ts`.

All request and response bodies are JSON unless noted. Dates are ISO `yyyy-mm-dd`; times are **minutes from midnight** (e.g. 9:00 = 540), matching the scheduling engine.

## Authentication

- `POST /api/auth/register` and `POST /api/auth/login` return `{ token, user, business? }`.
- Every protected endpoint requires `Authorization: Bearer <token>`.
- Sessions expire after 7 days. Expired/invalid tokens → `401 { "error": "..." }`.
- Roles are enforced **server-side**: `owner` or `staff`. A role mismatch → `403 { "error": "Requires owner role" }`.

## Error format

| Status | Meaning |
|---|---|
| 400 | Malformed request (missing message, bad JSON) |
| 401 | Missing/invalid/expired token, or wrong credentials |
| 403 | Role not permitted for this endpoint, or account not linked to staff record |
| 404 | Resource not found in **your** business (ids are business-scoped) |
| 409 | State conflict (already published, already accepted, limit reached, hard-rule violations on add) |
| 422 | Validation failure (bad field, unknown id reference, out-of-week date) |
| 500 | Unexpected server error |
| 503 | ILMU API key not configured (chat endpoints only) |

Validation errors return `{ "error": "<message>" }`; the manual add endpoint with hard-rule violations returns 409 with `{ "error", "details": { "violations": [...codes], "hint": "Send force:true ..." } }`.

---

## Auth

### POST /api/auth/register — public
Creates an owner account **and** a new business seeded with a demo week.

| Field | Type | Rules |
|---|---|---|
| name | string | required, ≤80 chars |
| email | string | required, valid email, unique |
| password | string | required, ≥8 chars |
| businessName | string | required, ≤120 chars |

Request:
```json
{ "name": "Alice", "email": "alice@x.com", "password": "password123", "businessName": "Alice Cafe" }
```
Response:
```json
{ "token": "…", "user": { "id": "user-…", "businessId": "biz-…", "role": "owner", "name": "Alice", "email": "alice@x.com" },
  "business": { "id": "biz-…", "name": "Alice Cafe", "weekStart": "2026-12-07" } }
```

### POST /api/auth/login — public
`{ "email", "password" }` → `{ "token", "user" }`. Wrong credentials → 401.

### GET /api/auth/me — owner, staff
→ `{ "user": {…, "staffId"?}, "business": { "id", "name", "weekStart" } }`. `staffId` is present only for staff accounts.

---

## Staff management (owner)

### GET /api/staff — owner
→ `{ "staff": [Staff] }` (excludes removed). Staff fields: `id, name, phone, type ("full_time"|"part_time"), homeShopId, allowedShopIds, fixedOffDay (0–6|null), availability[], maxHoursPerWeek?, active`.

### POST /api/staff — owner
| Field | Type | Rules |
|---|---|---|
| name | string | required |
| homeShopId | string | required, must be an existing branch |
| type | string | optional, `"full_time"` (default) or `"part_time"` |
| allowedShopIds | string[] | optional, defaults `[homeShopId]`; each must exist |
| phone, fixedOffDay, maxHoursPerWeek, availability, active | any | optional |
| account | `{ email, password? }` | optional — also creates a staff login. `password` ≥8 chars or an auto temp password is returned |

Response: `{ "staff": Staff, "account": { "email", "tempPassword" } | undefined }`.

### PATCH /api/staff/:id — owner
Partial update of any staff field above. Unknown id or removed staff → 404.

### DELETE /api/staff/:id — owner
Soft delete (`removedAt` set, deactivated, sessions revoked). → `{ "removed": id }`.

---

## Branches (shops)

### GET /api/branches — owner, staff
→ `{ "branches": [Shop] }` — `id, name, colour, openingHours {0..6: {open, close}}, minPeopleInShop`.

### POST /api/branches — owner
`{ "name" (required), "colour"?, "minPeopleInShop"?, "openingHours"?: { "1": { "open": 540, "close": 1320 }, … } }` — unspecified weekdays default to 09:00–22:00.

### PATCH /api/branches/:id — owner · ### DELETE /api/branches/:id — owner
Partial update; delete is soft (`removedAt`).

---

## Shift templates

### GET /api/shift-templates — owner, staff
→ `{ "templates": [ShiftTemplate] }` — `id, shopId, name, start, end, breakName, breakWindowStart, breakWindowEnd, staffNeeded {0..6}, dateOverrides?`.

### POST /api/shift-templates — owner
`{ "shopId" (required, existing), "name" (required), "start" (minutes 0–1440), "end" (must be > start), "breakWindowStart", "breakWindowEnd", "staffNeeded"?: { "1": 2, … } (defaults 1) }`.

### PATCH /api/shift-templates/:id — owner · ### DELETE /api/shift-templates/:id — owner
Partial update; delete is a hard remove.

---

## Business settings

### GET /api/settings — owner · ### PUT /api/settings — owner
PUT accepts any subset of: `maxHoursPerDay, maxHoursPerWeek, maxSpreadOverHours, breakRequiredAfterHours, mealBreakMinutes, minRestGapHours, restDaysPerWeek, offdayRequestsPerWeek` (non-negative numbers) and `offdayDeadline { weekday: 0–6, time: minutes }`. Settings are mirrored into the shared roster state so the engine and AI see them immediately.

---

## Roster (draft) — owner only

### POST /api/roster/generate
Optional `{ "seed"?, "weekStart"? (Monday) }`. Regenerates the draft week. **Pinned entries are preserved** (passed to the engine as `pinnedEntries`) and reported as `pinnedCount`.

Response: `{ "weekStart", "entries": [RosterEntry], "warnings": [Warning], "ungivenOffDays": [], "pinnedCount" }`.

RosterEntry: `{ id, staffId ("unassigned" = open slot), shopId, shiftTemplateId, date, start, end, breakStart?, breakEnd?, status ("normal"|"on_leave"|"replacement"), pinned, ruleWarning, changeNote? }`.

### GET /api/roster/draft
Full draft context in one call: `{ weekStart, entries, warnings, staff, branches, templates, offDayRequests }`.

### POST /api/roster/draft/entries — manual add
`{ "shiftTemplateId" (required), "date" (required, inside draft week), "staffId"? ("unassigned" default) }`.
If the assignment violates a hard rule → **409** with `details.violations`; resend with `"force": true` to save anyway (entry is pinned + `ruleWarning` flagged, so regeneration keeps it).

### PATCH /api/roster/draft/entries/:id — manual edit
Partial: `staffId` (staff id or `"unassigned"`), `shiftTemplateId` (moves shop+times), `date` (must be inside draft week), `pinned` (bool). Warnings are re-scanned after every edit.

### DELETE /api/roster/draft/entries/:id
Removes a draft entry (even pinned ones — pinning protects against *regeneration*, not explicit deletion).

---

## Draft → Publish → Export (separated per V11)

### POST /api/roster/publish — owner
Snapshots the current draft into published history. Empty draft → 409. Response: `{ "published": { weekStart, entries, warnings, publishedAt, publishedBy } }`.

### GET /api/roster/published — owner
History list: `{ "published": [{ weekStart, publishedAt, publishedBy, entryCount }] }` (oldest first).

### GET /api/roster/published/:weekStart — owner
Full snapshot of one published week; 404 if never published.

### GET /api/export/whatsapp — owner
`{ "text": "…" }` — WhatsApp-formatted roster of the **current draft**. Export is a separate operation from publish; it exports whatever is in the draft at call time.

---

## Staff portal (staff role; published data only)

### GET /api/staff-portal/roster — staff
Own shifts from the **latest published** week: `{ "weekStart", "publishedAt", "entries": [my entries] }`. 404 until the first publish. Drafts are never reachable by staff (403).

### GET /api/staff-portal/replacements — staff
Replacement requests addressed to me: `[ReplacementRequest]` — `{ id, entryId, date, shopId, shiftTemplateId, status ("pending"|"accepted"|"declined"|"cancelled"), createdAt }`.

### PATCH /api/staff-portal/replacements/:id — staff
`{ "action": "accept" | "decline" }`. **Accept assigns the shift** (`status = "replacement"`, `staffId = me`); the shift is NOT assigned before acceptance (V11). Conflicts: already responded → 409; slot filled by someone else → 409; entry deleted → 409.

### GET /api/staff-portal/attendance — staff
Own attendance records only.

---

## Off-day requests (leave)

### POST /api/offdays — staff
`{ "date" (required), "note"? }`. Week is derived from the date (Monday). Limit: `offdayRequestsPerWeek` per staff per week → 409 when exceeded.

### GET /api/offdays — owner
All requests: `[OffDayRequest]` — `{ id, staffId, weekStart, date, note?, status ("requested"|"given"|"not_given"|"cancelled"), notGivenReason? }`.

### PATCH /api/offdays/:id — owner
`{ "status": "given" | "not_given" | "cancelled", "notGivenReason"? }`.
**`"given"` applies leave immediately** (V11): the staff's draft shifts on that date become open (`staffId: "unassigned"`, changeNote marks the removal). Notifications are emitted to both sides.

---

## Replacements (owner side)

### GET /api/replacements — owner · ### POST /api/replacements — owner
POST: `{ "entryId" (an open/unassigned entry), "staffId" }` → creates a pending request; the target staff is notified. Entry already assigned → 409.

### GET /api/replacements/suggest?entryId=… — owner
Fairness-ranked candidate staff for an open slot (reuses Yicheng's `rankReplacements`): `{ "rankedStaffIds": [...] }` — best first.

---

## Attendance (owner)

### GET /api/attendance?staffId=&date= — owner · ### POST /api/attendance — owner
POST: `{ "staffId", "date", "status": "present"|"late"|"absent"|"on_leave", "checkIn"?, "checkOut"?, "note"? }`.

---

## Notifications (owner + staff)

### GET /api/notifications
Owner sees business-wide + own; staff see only their own. → `{ "notifications": [{ id, type, message, at, read, staffId? }], "unread" }`.

Types: `leave_requested, leave_approved, leave_denied, replacement_requested, replacement_accepted, replacement_declined, roster_published, info`.

### PATCH /api/notifications/:id/read → marks one read.

---

## Audit log

### GET /api/audit — owner
Every applied AI proposal and manual workflow event: `{ "audit": [{ id, at, proposalId, summary, afterEntries }] }`. **There is no undo endpoint** (removed per V11).

---

## AI chat (owner only — Yicheng's module, unchanged)

The chat operates on the SAME shared roster state as manual edits; proposals never edit the roster directly.

| Endpoint | Method | Body | Returns |
|---|---|---|---|
| `/api/chat` | POST | `{ message, history? }` | `{ reply, proposal?, suggestions?, whatsappText? }` |
| `/api/chat/apply` | POST | `{ proposalId, selectedStaffId? }` | applies the proposal (owner confirmation is this explicit call) |
| `/api/chat/reject` | POST | `{ proposalId }` | marks rejected |
| `/api/chat/proposals` | GET | — | pending proposals |
| `/api/chat/audit` | GET | — | proposal audit trail |
| `/api/chat/health` | GET | — | `{ ok, ilmu: { configured, model }, pendingProposals }` — **never contains the API key** |

Without `ILMU_API_KEY` in `backend/.env`, `POST /api/chat` → **503**. Validation-only flows still work server-side.

---

## Shared-state guarantees

- `business.roster` is one object; generate, manual edit, leave approval, replacement acceptance, and AI apply all mutate it, then re-run `rescanWarnings`.
- Every id lookup is scoped by `businessId` from the session token (never from the request), giving business-level isolation (tested).
- The frontend can treat the API as its only source of truth; swapping the in-memory store for a database requires no frontend changes (same route contracts).

## Not yet implemented (known gaps, P1)

- Persistent storage (in-memory only — restarts reset everything).
- Multi-week drafts: one draft week per business (`weekStart` of other weeks → 409 until generated).
- Export formats beyond WhatsApp text; PNG export is a frontend concern (P2/P3).
- Staff-side shift-swap initiation (staff can only respond to owner/AI replacement requests).
- Email delivery of notifications (in-app only).
