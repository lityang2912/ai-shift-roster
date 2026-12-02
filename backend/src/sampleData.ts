// Sample data per §7: week Mon 7 – Sun 13 Dec 2026, 2 shops, 14 staff
// (8 home A, 6 home B; 3 part-timers max 20 h; some only at their home shop;
// 2 with fixed off days; 1 student unavailable before 12:00 on weekdays).

import type { BusinessRules, OffDayRequest, Shop, ShiftTemplate, Staff } from "./types";

export const SAMPLE_WEEK_START = "2026-12-07"; // Monday

export const sampleBusinessRules: BusinessRules = {
  maxHoursPerDay: 8,
  maxHoursPerWeek: 45,
  maxSpreadOverHours: 10,
  breakRequiredAfterHours: 5,
  mealBreakMinutes: 30,
  minRestGapHours: 10,
  restDaysPerWeek: 1,
  offdayRequestsPerWeek: 1,
  offdayDeadline: { weekday: 4, time: 23 * 60 + 59 }, // Thu 23:59
};

const opening = (open = 540, close = 1320) => ({ open, close });

export const sampleShops: Shop[] = [
  {
    id: "shop-a",
    name: "Shop A",
    colour: "#2563eb",
    openingHours: {
      0: opening(), 1: opening(), 2: opening(), 3: opening(),
      4: opening(), 5: opening(), 6: opening(),
    },
    minPeopleInShop: 1,
  },
  {
    id: "shop-b",
    name: "Shop B",
    colour: "#16a34a",
    openingHours: {
      0: opening(), 1: opening(), 2: opening(), 3: opening(),
      4: opening(), 5: opening(), 6: opening(),
    },
    minPeopleInShop: 1,
  },
];

export const sampleShiftTemplates: ShiftTemplate[] = [
  {
    id: "a-morning",
    shopId: "shop-a",
    name: "Morning",
    start: 540, // 9:00
    end: 930, // 15:30
    breakName: "Lunch",
    breakWindowStart: 720, // 12:00
    breakWindowEnd: 840, // 14:00
    staffNeeded: { 0: 3, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 3 },
  },
  {
    id: "a-evening",
    shopId: "shop-a",
    name: "Evening",
    start: 930, // 15:30
    end: 1320, // 22:00
    breakName: "Dinner",
    breakWindowStart: 960, // 16:00
    breakWindowEnd: 1080, // 18:00
    staffNeeded: { 0: 3, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 3 },
  },
  {
    id: "b-morning",
    shopId: "shop-b",
    name: "Morning",
    start: 540,
    end: 930,
    breakName: "Lunch",
    breakWindowStart: 720,
    breakWindowEnd: 840,
    staffNeeded: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
  },
  {
    id: "b-evening",
    shopId: "shop-b",
    name: "Evening",
    start: 930,
    end: 1320,
    breakName: "Dinner",
    breakWindowStart: 960,
    breakWindowEnd: 1080,
    staffNeeded: { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2, 5: 2, 6: 2 },
  },
];

interface StaffSeed {
  id: string;
  name: string;
  type: Staff["type"];
  homeShopId: string;
  bothShops?: boolean;
  fixedOffDay?: number;
  maxHoursPerWeek?: number;
  unavailableWeekdaysBefore?: { weekday: number; to: number }[];
}

const seeds: StaffSeed[] = [
  { id: "ali", name: "Ali", type: "full_time", homeShopId: "shop-a", bothShops: true },
  { id: "siti", name: "Siti", type: "full_time", homeShopId: "shop-a" },
  { id: "mei", name: "Mei Ling", type: "full_time", homeShopId: "shop-a", bothShops: true },
  { id: "kumar", name: "Kumar", type: "full_time", homeShopId: "shop-a" },
  { id: "ravi", name: "Ravi", type: "part_time", homeShopId: "shop-a", maxHoursPerWeek: 20 },
  { id: "jenny", name: "Jenny", type: "part_time", homeShopId: "shop-a", maxHoursPerWeek: 20 },
  { id: "tom", name: "Tom", type: "full_time", homeShopId: "shop-a", fixedOffDay: 0 }, // Sunday off
  { id: "nurul", name: "Nurul", type: "full_time", homeShopId: "shop-a", fixedOffDay: 6 }, // Saturday off
  { id: "hock", name: "Hock Chuan", type: "full_time", homeShopId: "shop-b", bothShops: true },
  { id: "priya", name: "Priya", type: "full_time", homeShopId: "shop-b" },
  { id: "aminah", name: "Aminah", type: "full_time", homeShopId: "shop-b" },
  { id: "wei", name: "Wei Jian", type: "part_time", homeShopId: "shop-b", maxHoursPerWeek: 20 },
  { id: "devi", name: "Devi", type: "full_time", homeShopId: "shop-b" },
  {
    id: "jian",
    name: "Jian Hao",
    type: "part_time",
    homeShopId: "shop-b",
    maxHoursPerWeek: 20,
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
  allowedShopIds: (s.bothShops ? ["shop-a", "shop-b"] : [s.homeShopId]) as Staff["allowedShopIds"],
  fixedOffDay: (s.fixedOffDay ?? null) as Staff["fixedOffDay"],
  maxHoursPerWeek: s.maxHoursPerWeek,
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
