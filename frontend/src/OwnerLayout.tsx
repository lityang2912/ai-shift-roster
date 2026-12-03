// Owner shell: collapsible sidebar, business name, user profile, logout.
// Only functional P2 items are enabled; P3 pages are marked "upcoming".

import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useState } from "react";
import {
  Building2, CalendarDays, ClipboardList, LayoutDashboard, LogOut,
  Menu, PanelLeftClose, PanelLeftOpen, Settings, Sparkles, Users, X,
} from "lucide-react";
import { useAuth } from "./auth";

const NAV: { to: string; label: string; icon: typeof LayoutDashboard; ready: boolean; note?: string }[] = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard, ready: true },
  { to: "/roster", label: "Shift Roster", icon: CalendarDays, ready: true },
  { to: "/staff", label: "Staff Management", icon: Users, ready: true },
  { to: "/branches", label: "Branch Management", icon: Building2, ready: true },
  { to: "/leave", label: "Leave & Replacement", icon: ClipboardList, ready: true },
  { to: "/history", label: "Schedule History", icon: ClipboardList, ready: true },
  { to: "/settings", label: "Settings", icon: Settings, ready: true },
];

export default function OwnerLayout() {
  const { user, business, logout } = useAuth();
  const location = useLocation();
  const aiMode = location.pathname === "/ai";
  const onAiPage = aiMode;
  const navigate = useNavigate();
  const [open, setOpen] = useState(true); // desktop collapse
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    const onResize = () => { if (window.innerWidth >= 1024) setMobileOpen(false); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const doLogout = () => { logout(); navigate("/login"); };

  const sidebar = (
    <nav className={`flex h-full flex-col bg-navy-800 text-white transition-all duration-300 ease-out
      ${open ? "lg:w-60" : "lg:w-16"}
      max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-60
      ${mobileOpen ? "max-lg:block" : "max-lg:hidden"}`}>
      <div className="flex items-center gap-2 px-3 py-4">
        <CalendarDays size={22} className="shrink-0 text-sky-300" />
        {open || mobileOpen ? (
          <div className="min-w-0">
            <div className="truncate text-sm font-bold">ShiftCover</div>
            <div className="truncate text-[11px] text-navy-200">{business?.name ?? "—"}</div>
          </div>
        ) : null}
        <button aria-label="Close navigation menu" className="ml-auto rounded p-1 hover:bg-navy-700 lg:hidden" onClick={() => setMobileOpen(false)}><X size={16} /></button>
      </div>
      <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-4">
        {NAV.map(({ to, label, icon: Icon, ready, note }) =>
          ready ? (
            <NavLink key={to} to={to}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${isActive ? "bg-navy-600 font-semibold text-white" : "text-navy-100 hover:bg-navy-700"} ${!open && !mobileOpen ? "justify-center" : ""}`}
              onClick={() => setMobileOpen(false)}
              title={label}>
              <Icon size={17} className="shrink-0" />
              {(open || mobileOpen) && <span className="truncate">{label}</span>}
            </NavLink>
          ) : (
            <div key={to} className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-navy-400 ${!open && !mobileOpen ? "justify-center" : ""}`} title={`${label} — coming in P3`}>
              <Icon size={17} className="shrink-0" />
              {(open || mobileOpen) && <span className="truncate">{label}</span>}
              {(open || mobileOpen) && <span className="ml-auto rounded-full bg-navy-700 px-1.5 py-0.5 text-[10px] uppercase">{note}</span>}
            </div>
          ),
        )}
      </div>
      <div className="border-t border-navy-700 px-2 py-3">
        {(open || mobileOpen) && (
          <div className="mb-2 px-1.5">
            <div className="truncate text-xs font-semibold">{user?.name}</div>
            <div className="text-[11px] text-navy-300 capitalize">{user?.role}</div>
          </div>
        )}
        <button onClick={doLogout}
          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-navy-100 hover:bg-navy-700 ${!open && !mobileOpen ? "justify-center" : ""}`}
          title="Log out">
          <LogOut size={16} className="shrink-0" />
          {(open || mobileOpen) && <span>Log out</span>}
        </button>
      </div>
    </nav>
  );

  if (aiMode) {
    return (
      <div className="page-fade flex h-screen flex-col overflow-hidden bg-white">
        {/* AI-mode top bar: identity + logout only (no nav chrome) */}
        <header className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <CalendarDays size={22} className="shrink-0 text-sky-500" />
            <div className="min-w-0">
              <div className="truncate text-sm font-bold text-navy-800">ShiftCover</div>
              <div className="truncate text-[11px] text-slate-500">{business?.name ?? ""}</div>
            </div>
          </div>
          <button onClick={doLogout} title="Log out"
            className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700">
            <LogOut size={14} /> Log out
          </button>
        </header>
        {/* Floating mode switch: AI → Manual */}
        <button
          onClick={() => navigate("/roster")}
          title="Switch to manual mode"
          aria-label="Switch to manual mode"
          className="float-rise fixed bottom-6 right-6 z-40 flex h-14 w-14 flex-col items-center justify-center gap-0.5 rounded-full bg-navy-700 text-white shadow-lg transition-all duration-200 hover:scale-105 hover:bg-navy-600 lg:bottom-8 lg:right-8">
          <CalendarDays size={22} />
          <span className="text-[9px] font-semibold leading-none">Manual</span>
        </button>
        {/* Chat page fills the rest — its own floating switch removed via CSS-free convention */}
        <main className="min-h-0 flex-1 overflow-hidden">
          <Outlet />
        </main>
      </div>
    );
  }

  return (
    <div className="page-fade flex h-screen overflow-hidden">
      <div className={`hidden lg:block transition-all duration-300 ease-out ${open ? "w-60" : "w-16"}`} aria-hidden="true">{sidebar}</div>
      {/* Mobile drawer: separate instance so lg-hidden doesn't hide it */}
      <div className="lg:hidden">{mobileOpen && sidebar}</div>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-navy-900/50 lg:hidden" onClick={() => setMobileOpen(false)} />}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-slate-200 bg-white px-4 py-2.5 lg:hidden">
          <button onClick={() => setMobileOpen(true)} aria-label="Open navigation menu" className="rounded p-1.5 hover:bg-slate-100"><Menu size={18} /></button>
          <span className="text-sm font-bold text-navy-800">{business?.name ?? "ShiftCover"}</span>
        </header>
        <main className="min-w-0 flex-1 overflow-y-auto p-4 pb-20 lg:p-6">
          <Outlet />
        </main>
        {/* Mobile bottom nav: the highest-frequency pages always one tap away */}
        <nav aria-label="Quick navigation" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-slate-200 bg-white lg:hidden">
          {[NAV.find(n => n.to === "/roster")!, NAV.find(n => n.to === "/leave")!, NAV.find(n => n.to === "/dashboard")!].map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} aria-label={label}
              className={({ isActive }) => `flex flex-1 flex-col items-center gap-0.5 py-2 text-[10px] ${isActive ? "font-semibold text-navy-700" : "text-slate-500"}`}>
              <Icon size={18} />
              <span>{label.split(" ")[0]}</span>
            </NavLink>
          ))}
        </nav>
      </div>
      {/* Floating mode switch: Manual → AI. Hidden on the AI page itself. */}
      {!onAiPage && (
        <button
          onClick={() => navigate("/ai")}
          title="Switch to the AI Assistant"
          aria-label="Switch to the AI Assistant"
          className="float-rise fixed bottom-16 right-6 z-40 flex h-14 w-14 flex-col items-center justify-center gap-0.5 rounded-full bg-sky-600 text-white shadow-lg transition-all duration-200 hover:scale-105 hover:bg-sky-500 lg:bottom-8 lg:right-8 max-lg:bottom-20">
          <Sparkles size={22} />
          <span className="text-[9px] font-semibold leading-none">AI</span>
        </button>
      )}
      <button
        onClick={() => setOpen(!open)}
        className="fixed bottom-4 left-[248px] hidden rounded-full border border-slate-200 bg-white p-1.5 text-navy-500 shadow-md hover:bg-slate-50 lg:block"
        style={{ left: open ? 232 : 52 }}
        title={open ? "Collapse sidebar" : "Expand sidebar"}>
        {open ? <PanelLeftClose size={15} /> : <PanelLeftOpen size={15} />}
      </button>
    </div>
  );
}
