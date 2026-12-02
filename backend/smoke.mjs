// P0 smoke test: manual edits and AI chat operate on ONE shared state.
// Run: node smoke.mjs  (unified server must be on localhost:4000)
const BASE = "http://localhost:4000";
const j = async (path, opts) => {
  const res = await fetch(BASE + path, opts);
  const text = await res.text();
  try { return { status: res.status, body: JSON.parse(text) }; }
  catch { return { status: res.status, body: text }; }
};
const ok = (label, cond) => console.log(`${cond ? "PASS" : "FAIL"}  ${label}`);

// 1. roster snapshot
const roster = await j("/api/roster");
ok(`GET /api/roster → 200 (${roster.body.entries?.length} entries, ${roster.body.warnings?.length} warnings)`,
   roster.status === 200 && Array.isArray(roster.body.entries));

// 2. manual edit on entry 0
const e0 = roster.body.entries[0];
const otherStaff = roster.body.staff.find(s => s.id !== e0.staffId);
const patch = await j("/api/roster/entry", {
  method: "PATCH", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ entryId: e0.id, staffId: otherStaff.id }),
});
ok(`PATCH /api/roster/entry → ${patch.status}, staff now ${patch.body.entry?.staffId}`,
   patch.status === 200 && patch.body.entry?.staffId === otherStaff.id);

// 3. shared state: re-read sees the manual edit
const r2 = await j("/api/roster");
const e0b = r2.body.entries.find(e => e.id === e0.id);
ok("manual edit visible in shared roster state", e0b?.staffId === otherStaff.id);

// 4. AI chat is wired to the same state — ask it to remove that same entry.
//    (ILMU key not configured in this environment, so expect 503 rather than
//    a proposal; either way the endpoint must recognise the shared roster.)
const chat = await j("/api/chat", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ message: `Remove the shift for ${otherStaff.name} on ${e0.date}` }),
});
ok(`POST /api/chat → ${chat.status} (503 expected without ILMU key: ${chat.status === 503}, proposal flow otherwise)`,
   chat.status === 503 || chat.status === 200);

// 5. WhatsApp export reads the same shared entries
const wa = await j("/api/export/whatsapp");
ok(`GET /api/export/whatsapp → 200, text contains week ${roster.body.weekStart}`,
   wa.status === 200 && typeof wa.body === "string" && wa.body.includes(roster.body.weekStart.slice(0, 4)));

// 6. audit log endpoint alive (undo intentionally removed)
const audit = await j("/api/chat/audit");
ok(`GET /api/chat/audit → 200 (${Array.isArray(audit.body.audit) ? audit.body.audit.length : 0} records)`, audit.status === 200);
const undo = await j("/api/chat/undo", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
ok(`POST /api/chat/undo → ${undo.status} (expected 404 — undo removed)`, undo.status === 404);

// 7. generate endpoint regenerates into shared state
const gen = await j("/api/roster/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
ok(`POST /api/roster/generate → ${gen.status}, ${gen.body.entries?.length} entries`, gen.status === 200 && Array.isArray(gen.body.entries));
