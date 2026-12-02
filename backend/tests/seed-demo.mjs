// Seed demo data via API for live P3 verification.
const BASE = "http://localhost:4000";
const post = async (p, body, tok) => {
  const r = await fetch(BASE + p, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const get = async (p, tok) => { const r = await fetch(BASE + p, { headers: { Authorization: `Bearer ${tok}` } }); return r.json(); };

const login = await (await fetch(BASE + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "demo.owner@shiftcover.test", password: "demopass123" }) })).json();
const tok = login.token;
console.log("login ok");

const branches = (await get("/api/branches", tok)).branches;
let shopA = branches[0];
if (!shopA) shopA = (await post("/api/branches", { name: "Shop A" }, tok)).body.branch;
console.log("branch:", shopA.id);

const templates = (await get("/api/shift-templates", tok)).templates;
if (templates.length === 0) {
  const staffNeeded = { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 };
  await post("/api/shift-templates", { shopId: shopA.id, name: "Morning", start: 540, end: 930, breakWindowStart: 720, breakWindowEnd: 840, staffNeeded }, tok);
  await post("/api/shift-templates", { shopId: shopA.id, name: "Evening", start: 930, end: 1320, breakWindowStart: 960, breakWindowEnd: 1080, staffNeeded }, tok);
  console.log("templates created");
}

const staffList = (await get("/api/staff", tok)).staff;
if (staffList.length === 0) {
  for (const [name, username] of [["Ali", "ali"], ["Siti", "siti"], ["Mei Ling", "mei"], ["Kumar", "kumar"]]) {
    const r = await post("/api/staff", { name, homeShopId: shopA.id, allowedShopIds: [shopA.id], account: { username } }, tok);
    console.log("staff:", r.status, name);
  }
}

const gen = await post("/api/roster/generate", {}, tok);
console.log("generate:", gen.status, "entries:", gen.body?.entries?.length, "warnings:", gen.body?.warnings?.length);
