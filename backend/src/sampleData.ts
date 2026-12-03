// Sample data: week Mon 7 – Sun 13 Dec 2026, 3 shops, 10 full-time staff
// (some only at their home shop; 2 with fixed off days; 1 unavailable before 12:00 on weekdays).

import type { BusinessRules, OffDayRequest, Shop, ShiftTemplate, Staff } from "./types";

export const SAMPLE_WEEK_START = "2026-12-07"; // Monday

export const sampleBusinessRules: BusinessRules = {
  maxHoursPerDay: 9, // 10am–7pm shift is 9 h (exceeds the Act's 8 h default — owner accepted)
  maxHoursPerWeek: 45,
  maxSpreadOverHours: 10,
  breakRequiredAfterHours: 5,
  mealBreakMinutes: 60, // 1-hour meal break, staggered by the planner
  minRestGapHours: 10,
  restDaysPerWeek: 1,
  offdayRequestsPerWeek: 1,
  offdayDeadline: { weekday: 4, time: 23 * 60 + 59 }, // Thu 23:59
};

const openingAB = { open: 600, close: 1140 }; // 10:00–19:00
const openingC = { open: 1140, close: 1380 }; // 19:00–23:00

export const sampleShops: Shop[] = [
  {
    id: "shop-a",
    name: "Shop A",
    colour: "#2563eb",
    openingHours: {
      0: { ...openingAB }, 1: { ...openingAB }, 2: { ...openingAB }, 3: { ...openingAB },
      4: { ...openingAB }, 5: { ...openingAB }, 6: { ...openingAB },
    },
    minPeopleInShop: 3,
  },
  {
    id: "shop-b",
    name: "Shop B",
    colour: "#16a34a",
    openingHours: {
      0: { ...openingAB }, 1: { ...openingAB }, 2: { ...openingAB }, 3: { ...openingAB },
      4: { ...openingAB }, 5: { ...openingAB }, 6: { ...openingAB },
    },
    minPeopleInShop: 2,
  },
  {
    id: "shop-c",
    name: "Shop C",
    colour: "#d97706",
    ot: true, // evening shop 19:00-23:00 — hours don't count toward day/week caps
    openingHours: {
      0: { ...openingAB }, 1: { ...openingAB }, 2: { ...openingAB }, 3: { ...openingAB },
      4: { ...openingAB }, 5: { ...openingAB }, 6: { ...openingAB },
    },
    minPeopleInShop: 1,
  },
];

// One shift per shop per day:
//   Shop A: 10:00–19:00, 3 people · Shop B: 10:00–19:00, 2 people
//   Shop C: 19:00–23:00, 1 person (OT — hours excluded from caps)
const makeTemplate = (shopId: string, prefix: string): ShiftTemplate => ({
  id: `${prefix}-full`,
  shopId,
  name: "Full day",
  start: shopId === "shop-c" ? 1140 : 600,
  end: shopId === "shop-c" ? 1380 : 1140,
  breakName: "Meal",
  breakWindowStart: shopId === "shop-c" ? 1140 : 780, // A/B: 13:00–16:00 window; C needs no break
  breakWindowEnd: shopId === "shop-c" ? 1200 : 960,
  // Staffing: Shop A = 3, Shop B = 2, Shop C = 1 (OT evening)
  staffNeeded: { 0: shopId === "shop-a" ? 3 : shopId === "shop-b" ? 2 : 1,
                 1: shopId === "shop-a" ? 3 : shopId === "shop-b" ? 2 : 1,
                 2: shopId === "shop-a" ? 3 : shopId === "shop-b" ? 2 : 1,
                 3: shopId === "shop-a" ? 3 : shopId === "shop-b" ? 2 : 1,
                 4: shopId === "shop-a" ? 3 : shopId === "shop-b" ? 2 : 1,
                 5: shopId === "shop-a" ? 3 : shopId === "shop-b" ? 2 : 1,
                 6: shopId === "shop-a" ? 3 : shopId === "shop-b" ? 2 : 1 },
});

export const sampleShiftTemplates: ShiftTemplate[] = [
  makeTemplate("shop-a", "a"),
  makeTemplate("shop-b", "b"),
  makeTemplate("shop-c", "c"),
];

interface StaffSeed {
  id: string;
  name: string;
  type: Staff["type"];
  homeShopId: string;
  bothShops?: string[];
  fixedOffDay?: number;
  unavailableWeekdaysBefore?: { weekday: number; to: number }[];
}

const seeds: StaffSeed[] = [
  // 7 staff rotating across shops A (10-19) and B (10-19); shop C (19-23) is OT
  // covered by whoever is willing — its hours don't count toward caps.
  { id: "ali", name: "Ali", type: "full_time", homeShopId: "shop-a", bothShops: ["shop-a", "shop-b", "shop-c"] },
  { id: "siti", name: "Siti", type: "full_time", homeShopId: "shop-a", bothShops: ["shop-a", "shop-b", "shop-c"] },
  { id: "mei", name: "Mei Ling", type: "full_time", homeShopId: "shop-a", bothShops: ["shop-a", "shop-b", "shop-c"] },
  { id: "kumar", name: "Kumar", type: "full_time", homeShopId: "shop-b", bothShops: ["shop-a", "shop-b", "shop-c"] },
  { id: "tom", name: "Tom", type: "full_time", homeShopId: "shop-b", bothShops: ["shop-a", "shop-b", "shop-c"], fixedOffDay: 0 }, // Sunday off
  { id: "nurul", name: "Nurul", type: "full_time", homeShopId: "shop-b", bothShops: ["shop-a", "shop-b", "shop-c"], fixedOffDay: 6 }, // Saturday off
  { id: "farah", name: "Farah", type: "full_time", homeShopId: "shop-b", bothShops: ["shop-a", "shop-b", "shop-c"] },
];

export const sampleStaff: Staff[] = seeds.map((s) => ({
  id: s.id,
  name: s.name,
  phone: "01x-0000000",
  type: s.type,
  homeShopId: s.homeShopId,
  allowedShopIds: (s.bothShops ?? [s.homeShopId]) as Staff["allowedShopIds"],
  fixedOffDay: (s.fixedOffDay ?? null) as Staff["fixedOffDay"],
  availability: (s.unavailableWeekdaysBefore ?? []).map((u) => ({
    weekday: u.weekday as 0,
    from: 0,
    to: u.to,
  })),
  active: true,
}));

export const sampleOffDayRequests: OffDayRequest[] = [
  { id: "od-1", staffId: "siti", weekStart: SAMPLE_WEEK_START, date: "2026-12-12", status: "requested" },
  { id: "od-2", staffId: "kumar", weekStart: SAMPLE_WEEK_START, date: "2026-12-12", status: "requested" },
  { id: "od-3", staffId: "mei", weekStart: SAMPLE_WEEK_START, date: "2026-12-13", status: "requested" },
];
