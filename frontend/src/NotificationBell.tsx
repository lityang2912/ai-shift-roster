// Notification bell for admin and staff: unread count, newest-first list,
// click to mark read. Polls every 30s and whenever the tab regains focus.

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { api, type Notification } from "./api";

const POLL_MS = 30_000;

function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function NotificationBell({ dark = false }: { dark?: boolean }) {
  const [items, setItems] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api.notifications();
      setItems([...r.notifications].reverse().slice(0, 50));
      setUnread(r.unread);
    } catch { /* signed out or offline: keep the last list */ }
  }, []);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => { void load(); }, POLL_MS);
    const onFocus = () => { void load(); };
    window.addEventListener("focus", onFocus);
    return () => { window.clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  const markOne = async (n: Notification) => {
    if (n.read) return;
    setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
    setUnread((u) => Math.max(0, u - 1));
    await api.markRead(n.id).catch(() => undefined);
  };
  const markAll = async () => {
    setItems((xs) => xs.map((x) => ({ ...x, read: true })));
    setUnread(0);
    await api.markAllRead().catch(() => undefined);
  };

  return (
    <div ref={box} className="relative">
      <button
        onClick={() => { setOpen((o) => !o); if (!open) void load(); }}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        title="Notifications"
        className={`relative rounded-lg p-1.5 transition-colors ${dark ? "text-navy-100 hover:bg-navy-700 hover:text-white" : "text-slate-600 hover:bg-slate-100"}`}>
        <Bell size={18} />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && (
        <div role="dialog" aria-label="Notifications"
          className="absolute right-0 z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-slate-200 bg-white text-left shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-3 py-2">
            <span className="text-sm font-semibold text-navy-800">Notifications</span>
            {unread > 0 && (
              <button onClick={() => void markAll()} className="text-xs font-medium text-navy-600 hover:underline">Mark all read</button>
            )}
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {items.length === 0 && <li className="px-3 py-6 text-center text-xs text-slate-400">No notifications yet</li>}
            {items.map((n) => (
              <li key={n.id}>
                <button onClick={() => void markOne(n)}
                  className={`flex w-full items-start gap-2 border-b border-slate-50 px-3 py-2 text-left text-xs hover:bg-slate-50 ${n.read ? "text-slate-500" : "bg-sky-50/60 text-navy-800"}`}>
                  <span className={`mt-1 h-2 w-2 shrink-0 rounded-full ${n.read ? "bg-transparent" : "bg-sky-500"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block">{n.message}</span>
                    <span className="mt-0.5 block text-[10px] text-slate-400">{timeAgo(n.at)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
