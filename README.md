# ShiftCover

**AI-powered Sports Shop Assistant** — a weekly shift roster generator for small multi-branch retail shops, with an AI chat assistant for the owner, staff off-day/leave handling, and WhatsApp-friendly roster exports.

> Built for a 1-week hackathon by a 3-person team.
> Real user: a sports shop owner with 2 branches who plans the weekly roster by hand and covers last-minute gaps himself.

## The problem

When staff can't come in at the last minute, the owner has to cover the shift personally, and planning a fair weekly roster across shops by hand is slow. ShiftCover automates that.

## What it does

1. **Fair weekly roster generation** — assigns staff to shifts across all shops with breaks, rest days and rest gaps built in, following Malaysian Employment Act 1955 defaults (8 h/day, 45 h/week, 30-min break after 5 h, 10 h spread-over, 1 rest day/week).
2. **AI chat for the owner** — change settings, record attendance, mark leave, and ask questions ("How many MC did Ali take this month?") by chatting in English, Malay or Chinese. The AI never changes data directly: it proposes actions, the app validates them and shows a preview card, and the owner taps **Apply**.
3. **Off-day requests & leave** — staff request off days before a weekly deadline and apply for leave with optional proof files (private storage). When leave is approved, the app suggests suitable replacements ranked by fairness and coverage rules.
4. **Export as picture** — one readable PNG per shop for the week, plus a text version, ready for the WhatsApp group.

Settings are fully editable at three levels (business → shop → staff), so any shop — not just sports shops — with 1 or more branches can use it.

## Key features

- **Rule engine** — hard rules (one shop/shift per day, allowed shops only, no scheduling on off days/leave/unavailable times, daily/weekly hour caps, rest gaps checked across shops, break placement inside windows) plus shop coverage checks every 30 minutes with exact-time warnings.
- **Fair rotation** — open shifts go to candidates by a fairness score (hours used, weekend load, shift-type variety, home-shop bonus), with seeded random tie-breaking so "Generate again" gives a different but valid roster.
- **Manual edit with safety** — move, swap, add, remove, change break times; rule-breaking edits save with a warning and get pinned so regeneration keeps them. Undo supported.
- **Roles & security** — owner and staff roles enforced server-side on every API; leave files live in a private bucket with short-lived signed URLs and are never shown to other staff or sent to the AI.
- **Attendance records** — worked / late / absent / on leave / covered, with a monthly summary per staff member.
- **Notifications** — pending-request badge and list for the owner; "Tell boss on WhatsApp" button for staff.

## Tech stack

Next.js + Supabase (database, auth with roles, private file storage) + an LLM API for chat, hosted at a live URL.

## Roadmap / build phases

| Phase | Scope |
|---|---|
| 1 | Setup, database, owner sign-up/login, deploy live |
| 2 | Staff accounts: register, temp password, first-login change, reset, role checks |
| 3 | Settings pages + sample data seed |
| 4 | Rule engine, generate, fair rotation, break planning |
| 5 | Week view, half-hour day view, warnings, hours table |
| 6 | Manual edit, pin, undo + picture export |
| 7 | Staff pages, off-day requests |
| 8 | Leave + files, notifications, approve/deny → replacement |
| 9 | Attendance records |
| 10 | AI chat (last on purpose — the core app works without it) |
| 11 | Real-world testing, demo video, polish |

## Getting started

```bash
npm install
npm run dev
```

## License

MIT
