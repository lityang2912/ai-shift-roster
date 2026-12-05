// Business settings — configurable scheduling rules. Distinguishes
// owner-configurable business policy from engine-enforced hard constraints.

import { useCallback, useState } from "react";
import { KeyRound, Save } from "lucide-react";
import { useAuth } from "../auth";
import { api, type BusinessSettings } from "../api";
import { Copy } from "lucide-react";
import { Badge, Button, Card, ErrorState, Field, Input, Loading, Select, useAction, useEffectOnce, useToast } from "../ui";

const DEADLINE_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function SettingsPage() {
  const [s, setS] = useState<BusinessSettings | null>(null);
  const [biz, setBiz] = useState<{ id: string; name: string } | null>(null);
  const [bizCopied, setBizCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [numDrafts, setNumDrafts] = useState<Record<string, string>>({});
  const run = useAction();

  const load = useCallback(async () => {
    setError("");
    try {
      const r = await api.settings();
      setS(r.settings);
      setBiz(r.business);
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to load settings"); }
  }, []);
  useEffectOnce(() => { void load(); });

  const submit = async () => {
    if (!s) return;
    const collected = collectSettings();
    if ("error" in collected) {
      setError(collected.error);
      return;
    }
    setError("");
    setBusy(true);
    await run(async () => {
      const saved = await api.updateSettings(collected);
      setS(saved.settings);
      setNumDrafts({});
    }, "Settings saved — the scheduling engine applies them immediately");
    setBusy(false);
  };

  if (error && !s) return <ErrorState message={error} onRetry={load} />;
  if (!s) return <Loading />;

  // Number inputs keep the raw string in numDrafts so the field can be empty
  // while typing (clearing no longer snaps to 0). On save, drafts are parsed
  // and validated; invalid/empty values block the save with a message.
  const num = (key: keyof BusinessSettings) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setNumDrafts((d) => ({ ...d, [key]: raw }));
    if (raw.trim() !== "" && !isNaN(Number(raw))) {
      setS({ ...s, [key]: Number(raw) } as BusinessSettings);
    }
  };

  const numValue = (key: keyof BusinessSettings) =>
    numDrafts[key] ?? String(s[key] ?? "");

  const collectSettings = (): BusinessSettings | { error: string } => {
    const out = { ...s } as Record<string, unknown>;
    for (const key of Object.keys(numDrafts)) {
      const raw = numDrafts[key]!.trim();
      if (raw === "") return { error: `Some number fields are empty — fill them in before saving.` };
      const n = Number(raw);
      if (isNaN(n)) return { error: `"${raw}" is not a valid number.` };
      out[key] = n;
    }
    return out as unknown as BusinessSettings;
  };

  const deadlineHM = `${String(Math.floor(s.offdayDeadline.time / 60)).padStart(2, "0")}:${String(s.offdayDeadline.time % 60).padStart(2, "0")}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-navy-800">Business Settings</h1>
          <p className="text-xs text-slate-500">Scheduling rules used by the roster generator and warning checks.</p>
        </div>
        <Button onClick={submit} loading={busy}><Save size={14} /> Save settings</Button>
      </div>

      {biz && (
        <Card title="Business information">
          <button
            className="flex items-center gap-2 text-sm text-navy-700 hover:text-navy-900"
            onClick={async () => {
              await navigator.clipboard.writeText(biz.id).catch(() => {});
              setBizCopied(true);
              setTimeout(() => setBizCopied(false), 1500);
            }}
            title="Click to copy — staff only need this if their username exists in multiple businesses">
            <span className="font-medium">{biz.name}</span>
            <span className="text-xs text-slate-500">Business ID: <code className="rounded bg-slate-100 px-1.5 py-0.5">{biz.id}</code></span>
            {bizCopied ? <span className="text-xs text-emerald-600">copied ✓</span> : <Copy size={13} />}
          </button>
          <p className="mt-1.5 text-[11px] text-slate-400">Staff log in at /staff-login with just their username and password — this ID is only required in the rare case a username exists in more than one business.</p>
        </Card>
      )}

      <AccountCard />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Working-hour limits">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Max hours per day" hint="Hard rule 4"><Input type="number" min={1} max={24} value={numValue("maxHoursPerDay")} onChange={num("maxHoursPerDay")} /></Field>
            <Field label="Max hours per week" hint="Hard rule 5 (personal overrides win)"><Input type="number" min={1} max={80} value={numValue("maxHoursPerWeek")} onChange={num("maxHoursPerWeek")} /></Field>
            <Field label="Max spread-over hours" hint="Start-to-end incl. breaks (hard rule 4)"><Input type="number" min={1} max={24} value={numValue("maxSpreadOverHours")} onChange={num("maxSpreadOverHours")} /></Field>
            <Field label="Min rest gap between shifts (h)" hint="Across shops (hard rule 6)"><Input type="number" min={0} max={24} value={numValue("minRestGapHours")} onChange={num("minRestGapHours")} /></Field>
            <Field label="Required rest days per week" hint="Hard rule 7"><Input type="number" min={0} max={7} value={numValue("restDaysPerWeek")} onChange={num("restDaysPerWeek")} /></Field>
          </div>
        </Card>

        <Card title="Breaks">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Break required after (h) continuous work" hint="Hard rule 8"><Input type="number" min={1} max={12} value={numValue("breakRequiredAfterHours")} onChange={num("breakRequiredAfterHours")} /></Field>
            <Field label="Meal-break duration (minutes)" hint="Planned by the break scheduler"><Input type="number" min={0} max={120} value={numValue("mealBreakMinutes")} onChange={num("mealBreakMinutes")} /></Field>
          </div>
          <p className="mt-3 rounded-lg bg-navy-50 px-3 py-2 text-xs text-navy-700">
            <strong>Note:</strong> break legality (inside the template's break window, no stretch beyond the limit above) is enforced by the engine — these values configure it, they are not admin-optional.
          </p>
        </Card>

        <Card title="Off-day requests">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Max off-day requests per staff per week"><Input type="number" min={0} max={7} value={numValue("offdayRequestsPerWeek")} onChange={num("offdayRequestsPerWeek")} /></Field>
            <Field label="Submission deadline — day of week"
              hint="Requests for next week must be submitted by this day">
              <Select value={s.offdayDeadline.weekday} onChange={(e) => setS({ ...s, offdayDeadline: { ...s.offdayDeadline, weekday: Number(e.target.value) } })}>
                {DEADLINE_DAYS.map((d, i) => <option key={i} value={i}>{d}</option>)}
              </Select>
            </Field>
            <Field label="Submission deadline — time">
              <Input type="time" value={deadlineHM} onChange={(e) => {
                const [h, m] = e.target.value.split(":").map(Number);
                setS({ ...s, offdayDeadline: { ...s.offdayDeadline, time: (h ?? 0) * 60 + (m ?? 0) } });
              }} />
            </Field>
          </div>
        </Card>

        <Card title="What is configurable vs. engine-enforced">
          <div className="space-y-2 text-xs text-slate-600">
            <p><Badge tone="green">Configurable</Badge> The numbers above are your business policy — the generator optimises within them.</p>
            <p><Badge tone="amber">Engine-enforced</Badge> One shop+shift per staff per day, branch permissions, fixed off days, unavailable windows, break-window legality and coverage minimums are hard rules the generator never breaks.</p>
            <p><Badge tone="navy">Per-person overrides</Badge> Individual weekly-hour limits and fixed off days are set on each staff member (Staff Management).</p>
          </div>
        </Card>
      </div>
    </div>
  );
}

// Owner login: change username and/or password (current password required).
function AccountCard() {
  const { user, refresh } = useAuth();
  const toast = useToast();
  const [username, setUsername] = useState(user?.username ?? "");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");

  const nameChanged = username.trim() !== "" && username.trim() !== (user?.username ?? "");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError("");
    if (!nameChanged && !next) { setFormError("Enter a new username or a new password."); return; }
    if (next && next.length < 8) { setFormError("New password must be at least 8 characters."); return; }
    if (next !== confirm) { setFormError("The two new passwords don't match."); return; }
    if (!current) { setFormError("Enter your current password to confirm."); return; }
    setSaving(true);
    try {
      const r = await api.updateAccount({ currentPassword: current, username: nameChanged ? username.trim() : undefined, newPassword: next || undefined });
      await refresh();
      setUsername(r.user.username ?? username.trim());
      setCurrent(""); setNext(""); setConfirm("");
      toast("success", `Login updated${r.signedOutSessions > 0 ? ` — signed out ${r.signedOutSessions} other session${r.signedOutSessions > 1 ? "s" : ""}` : ""}`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Update failed");
    } finally { setSaving(false); }
  };

  return (
    <Card title={<span className="flex items-center gap-2"><KeyRound size={14} /> Admin login</span>}>
      <form onSubmit={submit} className="space-y-3">
        <p className="text-xs text-slate-500">
          You can log in with your username{user?.email ? <> or <strong>{user.email}</strong></> : null}. Changing the password signs out every other device using this account.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Username" hint="3-40 letters, digits, . _ -">
            <Input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" maxLength={40} />
          </Field>
          <Field label="Current password" hint="Required to save any change">
            <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="New password" hint="Leave blank to keep it · min 8 characters">
            <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="Confirm new password">
            <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          </Field>
        </div>
        {formError && <p className="rounded bg-red-50 px-2 py-1 text-xs text-red-700">{formError}</p>}
        <Button type="submit" loading={saving} disabled={saving}><Save size={14} /> Update login</Button>
      </form>
    </Card>
  );
}
