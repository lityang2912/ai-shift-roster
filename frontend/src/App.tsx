// App routes: public auth pages, owner-protected pages under OwnerLayout,
// staff-portal routes, and the forced temp-password change interception.

import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import type { ReactNode } from "react";
import { useAuth } from "./auth";
import { Loading } from "./ui";
import OwnerLayout from "./OwnerLayout";
import { ChangePasswordPage, OwnerLoginPage, OwnerRegisterPage, StaffLoginPage } from "./pages/Auth";
import { DashboardPage } from "./pages/Dashboard";
import { RosterPage } from "./pages/Roster";
import { StaffPage } from "./pages/StaffPage";
import { BranchesPage } from "./pages/Branches";
import { SettingsPage } from "./pages/Settings";
import { PortalPage } from "./pages/Portal";
import { AiAssistantPage } from "./pages/AiAssistant";
import { LeavePage } from "./pages/Leave";
import { AttendancePage } from "./pages/Attendance";
import { HistoryPage } from "./pages/History";

function Protected({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Loading label="Checking session…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  return <>{children}</>;
}

function OwnerOnly({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <Loading label="Checking session…" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (user.mustChangePassword) return <Navigate to="/change-password" replace />;
  if (user.role !== "owner") return <Navigate to="/portal" replace />;
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<OwnerLoginPage />} />
      <Route path="/register" element={<OwnerRegisterPage />} />
      <Route path="/staff-login" element={<StaffLoginPage />} />
      <Route path="/change-password" element={<Protected><ChangePasswordPage /></Protected>} />

      {/* Owner area — AI Assistant is the core entry */}
      <Route element={<OwnerOnly><OwnerLayout /></OwnerOnly>}>
        <Route index element={<Navigate to="/ai" replace />} />
        <Route path="/dashboard" element={<DashboardPage />} />
        <Route path="/roster" element={<RosterPage />} />
        <Route path="/ai" element={<AiAssistantPage />} />
        <Route path="/staff" element={<StaffPage />} />
        <Route path="/branches" element={<BranchesPage />} />
        <Route path="/leave" element={<LeavePage />} />
        <Route path="/attendance" element={<AttendancePage />} />
        <Route path="/history" element={<HistoryPage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>

      {/* Staff portal (P2 minimal: published shifts + requests) */}
      <Route path="/portal" element={<Protected><PortalPage /></Protected>} />

      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
}
