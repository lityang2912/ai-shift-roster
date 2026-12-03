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
    minPeopleInShop: 1,
  },
  {
    id: "shop-b",
    name: "Shop B",
    colour: "#16a34a",
    openingHours: {
      0: { ...openingAB }, 1: { ...openingAB }, 2: { ...openingAB }, 3: { ...openingAB },
      4: { ...openingAB }, 5: { ...openingAB }, 6: { ...openingAB },
    },
    minPeopleInShop: 1,
  },
  {
    id: "shop-c",
    name: "Shop C",
    colour: "#d97706",
    openingHours: {
      0: { ...openingAB }, 1: { ...openingAB }, 2: { ...openingAB }, 3: { ...openingAB },
      4: { ...openingAB }, 5: { ...openingAB }, 6: { ...openingAB },
    },
    minPeopleInShop: 1,
  },
];

// One shift per shop per day, one person only:
//   Shop A & B: 10:00–19:00 (9 h shift, meal break window 13:00–15:00)
//   Shop C:     19:00–23:00 (4 h, no break needed — under the 5 h break threshold)
const makeTemplate = (shopId: string, prefix: string): ShiftTemplate => ({
  id: `${prefix}-full`,
  shopId,
  name: "Full day",
  start: shopId === "shop-c" ? 1140 : 600,
  end: shopId === "shop-c" ? 1380 : 1140,
  breakName: "Meal",
  breakWindowStart: shopId === "shop-c" ? 1140 : 780, // A/B: 13:00–16:00 window; C needs no break
  breakWindowEnd: shopId === "shop-c" ? 1200 : 960,
  staffNeeded: { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1 },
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
  { id: "ali", name: "Ali", type: "full_time", homeShopId: "shop-a", bothShops: ["shop-a", "shop-b"] },
  { id: "siti", name: "Siti", type: "full_time", homeShopId: "shop-a" },
  { id: "mei", name: "Mei Ling", type: "full_time", homeShopId: "shop-a", bothShops: ["shop-a", "shop-b"] },
  { id: "kumar", name: "Kumar", type: "full_time", homeShopId: "shop-a" },
  { id: "tom", name: "Tom", type: "full_time", homeShopId: "shop-a", fixedOffDay: 0 }, // Sunday off
  { id: "nurul", name: "Nurul", type: "full_time", homeShopId: "shop-a", fixedOffDay: 6 }, // Saturday off
  { id: "hock", name: "Hock Chuan", type: "full_time", homeShopId: "shop-b", bothShops: ["shop-b", "shop-c"] },
  { id: "priya", name: "Priya", type: "full_time", homeShopId: "shop-b" },
  { id: "aminah", name: "Aminah", type: "full_time", homeShopId: "shop-b" },
  { id: "farah", name: "Farah", type: "full_time", homeShopId: "shop-b" },
  { id: "devi", name: "Devi", type: "full_time", homeShopId: "shop-c" },
  { id: "weisong", name: "Wei Song", type: "full_time", homeShopId: "shop-c" },
  { id: "daniel", name: "Daniel", type: "full_time", homeShopId: "shop-c" },
  { id: "lin", name: "Lin Dan", type: "full_time", homeShopId: "shop-c", bothShops: ["shop-c", "shop-a"] },
  {
    id: "jian",
    name: "Jian Hao",
    type: "full_time",
    homeShopId: "shop-c",
    // Student: unavailable before 12:00 on weekdays.
    unavailableWeekdaysBefore: [{ weekday: 1, to: 720 }, { weekday: 2, to: 720 }, { weekday: 3, to: 720 }, { weekday: 4, to: 720 }, { weekday: 5, to: 720 }],
  },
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
