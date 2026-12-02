// Seed test data through the PUBLIC tunnel URL and verify the full stack.
const BASE = "https://antivirus-criticism-whale-parents.trycloudflare.com";
const j = async (method, p, body, tok) => {
  const res = await fetch(BASE + p, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => res.text()) };
};

// 1. health via tunnel
const health = await j("GET", "/api/health");
console.log("health:", health.status, JSON.stringify(health.body));

// 2. register a TEST-ONLY business (demo seeded)
const reg = await j("POST", "/api/auth/register", {
  name: "Test Owner", email: `preview-${Date.now()}@test.local`,
  password: "PreviewTest123", businessName: "Preview Test Retail", demo: true,
});
console.log("register:", reg.status, reg.body.business?.name, "bizId:", reg.body.business?.id);
const tok = reg.body.token;
const bizId = reg.body.business.id;

// 3. add a branch + templates + staff with a login
const branch = await j("POST", "/api/branches", { name: "Test Shop A" }, tok);
console.log("branch:", branch.status);
const shopId = branch.body.branch.id;
const sn = { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 };
await j("POST", "/api/shift-templates", { shopId, name: "Morning", start: 540, end: 930, breakWindowStart: 720, breakWindowEnd: 840, staffNeeded: sn }, tok);
await j("POST", "/api/shift-templates", { shopId, name: "Evening", start: 930, end: 1320, breakWindowStart: 960, breakWindowEnd: 1080, staffNeeded: sn }, tok);
const staff = await j("POST", "/api/staff", { name: "Test Staff One", homeShopId: shopId, allowedShopIds: [shopId], account: { username: "teststaff", password: "StaffTest123" } }, tok);
console.log("staff:", staff.status, "account:", JSON.stringify(staff.body.account));

// 4. generate + publish
const gen = await j("POST", "/api/roster/generate", {}, tok);
console.log("generate:", gen.status, "entries:", gen.body.entries?.length, "warnings:", gen.body.warnings?.length);
const pub = await j("POST", "/api/roster/publish", {}, tok);
console.log("publish:", pub.status, pub.body.published?.weekStart);

// 5. staff login through the tunnel
const slogin = await j("POST", "/api/auth/login", { businessId: bizId, username: "teststaff", password: "StaffTest123" });
console.log("staff login:", slogin.status, slogin.body.user?.role);

// 6. portal data through tunnel
const portal = await j("GET", "/api/staff-portal/roster", undefined, slogin.body.token);
console.log("portal roster:", portal.status, "entries:", portal.body.entries?.length);

console.log("BIZID=" + bizId);
console.log("OWNER=preview test credentials are printed above");
