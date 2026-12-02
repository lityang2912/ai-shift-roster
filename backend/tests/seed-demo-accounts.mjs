// Print the preview test owner's exact email by listing registered users via
// a fresh registration probe is not possible — instead re-run a login attempt
// with each plausible email is wrong. Simplest: the seed script wrote the email
// with Date.now(); read it from the persisted DB via the store (no API for
// listing users). Just create a SECOND deterministic test owner for the team.
const BASE = "https://antivirus-criticism-whale-parents.trycloudflare.com";
const j = async (m, p, b, tok) => {
  const r = await fetch(BASE + p, { method: m, headers: { ...(b ? { "Content-Type": "application/json" } : {}), ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: b ? JSON.stringify(b) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
// deterministic demo credentials for teammates
const reg = await j("POST", "/api/auth/register", {
  name: "Demo Owner", email: "demo@shiftcover-test.local", password: "DemoOwner123", businessName: "ShiftCover Demo", demo: true,
});
console.log("register:", reg.status, reg.body.user ? "ok" : JSON.stringify(reg.body));
console.log("BIZID:", reg.body.business?.id);
const tok = reg.body.token;
// promote-friendly staff account with explicit (non-temp) password
const branches = (await j("GET", "/api/branches", null, tok)).body.branches;
const shopId = branches[0]?.id;
if (shopId) {
  const st = await j("POST", "/api/staff", { name: "Demo Staff", homeShopId: shopId, allowedShopIds: [shopId], account: { username: "demostaff", password: "DemoStaff123" } }, tok);
  console.log("staff:", st.status, JSON.stringify(st.body.account));
  const gen = await j("POST", "/api/roster/generate", {}, tok);
  console.log("generate:", gen.status, "entries:", gen.body.entries?.length);
  const pub = await j("POST", "/api/roster/publish", {}, tok);
  console.log("publish:", pub.status, pub.body.published?.weekStart);
} else {
  console.log("no branches (fresh business) — demo owner can set up via UI");
}
