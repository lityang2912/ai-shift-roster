# ShiftCover

**Shift roster and leave cover for small multi-branch shops**: generate a fair weekly roster, handle staff leave and off days, and pick who covers a shift, with an AI chat assistant for the admin.

> Built with **ILMUcode** for the ILMUcode: Jom Bina hackathon (Build Week, 1–8 Dec 2026).
> Real user: a sports shop owner with 2 branches who planned the weekly roster by hand and covered last-minute gaps himself.

**Live app:** https://shiftcover-ysyh.onrender.com
(Free hosting: if the app has been idle, the first visit can take up to a minute to wake up.)

## The problem

When staff can't come in at the last minute, the owner has to cover the shift personally, and planning a fair weekly roster across shops by hand is slow. ShiftCover automates that.

## What it does

1. **Fair weekly roster generation**: assigns staff to shifts across all branches with breaks, rest days and rest gaps built in, following Malaysian Employment Act 1955 defaults (8 h/day, 45 h/week, 30-min break after 5 h, 10 h spread-over, 1 rest day/week).
2. **Publish and lock**: once a week is published, staff see it in their portal and it is never regenerated. Only swaps and replacements change it.
3. **Leave and off days**: staff apply for leave on one of their shifts (with optional proof file) or request an off day. The admin approves or rejects.
4. **Approve and pick a cover in one step**: approving leave shows the staff who can legally take the shift, fairest first, or "I'll cover it myself". The roster updates straight away and the dashboard lists every shift the admin must cover.
5. **Shift swaps**: staff request a swap with a colleague; the colleague accepts, then the admin approves.
6. **AI chat for the admin**: ask questions or make changes in English, Bahasa Melayu or Chinese. The AI never changes data directly: it proposes actions, the app validates them and shows a preview, and the admin taps **Apply** (with Undo).
7. **Export**: roster as a PNG per shop or as WhatsApp-ready text.

## Key features

- **Rule engine**: hard rules (one shift per day, allowed branches only, no shifts on off days / leave / unavailable times, daily and weekly hour caps, rest gaps across branches, breaks inside their windows) plus coverage checks with exact-time warnings.
- **Fair rotation**: open shifts go to candidates by a fairness score (hours used, weekend load, shift variety, home-branch bonus), with seeded tie-breaking so "Generate again" gives a different valid roster.
- **Manual edits with safety**: move, swap, add or remove shifts; rule-breaking edits are flagged and pinned so regeneration keeps them.
- **Roles and security**: admin and staff roles are checked on every API call; passwords are hashed (scrypt); leave proof files are only viewable by the admin through short-lived links and are never sent to the AI; the AI key stays on the server.
- **Saved data**: everything is stored in PostgreSQL, so it survives restarts and redeploys.

## How to try it

1. Open the live app and log in as the **admin** (login details are given in our hackathon submission).
2. **Roster** → choose a week → **Generate** → **Publish**.
3. Log in as a **staff** member in another browser (use "I'm a staff member" on the login page). Apply for leave on one of your shifts.
4. Back as admin: **Dashboard** → **Pending leave** → **Approve**, pick who covers, and confirm. The roster and the staff portal show the replacement.

## Tech stack

- **Frontend:** React 19 + TypeScript, Vite, Tailwind CSS, React Router, lucide icons
- **Backend:** Node.js + TypeScript (plain `node:http` server run with tsx), custom scheduling and rule engine
- **Database:** PostgreSQL on Neon (local development uses a JSON file)
- **AI:** ILMU API (`ilmu-glm-5.3-flash`), called only from the server
- **Hosting:** Render (one web service serves the API and the built frontend)
- **Tests:** Vitest (unit and API tests; PostgreSQL tests use PGlite)

## Run it locally

Needs Node.js 22 or newer.

```bash
# backend (API on http://localhost:4000)
cd backend
npm install
cp .env.example .env      # optional: add ILMU_API_KEY for the AI chat
SEED_DEMO_BUSINESS=1 npx tsx server.ts

# frontend (in a second terminal, http://localhost:5173)
cd frontend
npm install
npm run dev
```

Run the tests with `cd backend && npm test`.

## Credits

Third-party software and services used (all under their own licences):

- [React](https://react.dev), [React Router](https://reactrouter.com), [Vite](https://vite.dev), [Tailwind CSS](https://tailwindcss.com), [TypeScript](https://www.typescriptlang.org)
- [Lucide](https://lucide.dev) icons (the app logo and tab icon use Lucide's calendar icon)
- html2canvas-pro for roster picture export
- [node-postgres (`pg`)](https://node-postgres.com), [tsx](https://tsx.is), [Vitest](https://vitest.dev), [PGlite](https://pglite.dev)
- [Neon](https://neon.tech) (PostgreSQL hosting), [Render](https://render.com) (app hosting)
- [ILMU](https://ilmu.ai) API and **ILMUcode**, used to build this project

## License

MIT
