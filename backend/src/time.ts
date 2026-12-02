// Date/time helpers. All dates are ISO "yyyy-mm-dd" strings;
// minutes-of-day are used for clock times to avoid timezone drift.

export function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseIsoDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  // Local noon avoids DST edges.
  return new Date(y!, (m ?? 1) - 1, d!, 12, 0, 0);
}

export function addDays(s: string, n: number): string {
  const d = parseIsoDate(s);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

/** JS weekday (0=Sun..6=Sat) of an ISO date. */
export function weekdayOf(s: string): number {
  return parseIsoDate(s).getDay();
}

/** ISO Monday of the week containing the given ISO date. */
export function mondayOf(s: string): string {
  const wd = weekdayOf(s); // 0=Sun..6=Sat
  const offset = wd === 0 ? -6 : 1 - wd;
  return addDays(s, offset);
}

export function datesOfWeek(weekStart: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
}

export function minutesToHHMM(m: number): string {
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

/** Inclusive overlap of [aStart, aEnd) and [bStart, bEnd) in minutes. */
export function overlap(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

export function hoursBetween(start: number, end: number): number {
  return (end - start) / 60;
}

/**
 * Seeded PRNG (mulberry32). Same seed → same roster; new seed → different
 * but equally valid roster, per the fair-rotation spec.
 */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates shuffle using the provided rng. */
export function shuffle<T>(arr: T[], rng: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
