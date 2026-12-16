import { useEffect, useState, type ComponentType } from "react";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import { NavLink, Navigate, Route, Routes } from "react-router";
import { Globe, KeyRound, LayoutDashboard, LogOut, Mail, Menu, Server, SlidersHorizontal, Users, X } from "lucide-react";
import "./styles.css";
import { getMe, logout, onUnauthorized, type Me } from "../shared/http";
import { adminApi } from "./api";
import { AdminLogin } from "./Login";
import { OverviewPage } from "./pages/Overview";
import { MailboxesPage } from "./pages/Mailboxes";
import { DomainsPage } from "./pages/Domains";
import { ServicesPage } from "./pages/Services";
import { AccountPage } from "./pages/Account";
import { SettingsPage } from "./pages/Settings";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 5_000 } },
});

export default function AdminApp() {
  useEffect(() => {
    document.title = "Postmaster";
  }, []);
  return (
    <QueryClientProvider client={queryClient}>
      <SessionGate />
    </QueryClientProvider>
  );
}

function SessionGate() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: getMe, staleTime: Infinity });

  useEffect(() => {
    onUnauthorized(() => qc.setQueryData(["me"], null));
    return () => onUnauthorized(null);
  }, [qc]);

  if (me.isPending) return null;
  const user = me.data;
  if (!user || user.role === "user")
    return (
      <AdminLogin
        notAdmin={user?.role === "user" ? user.email : undefined}
        onSignedIn={(next) => qc.setQueryData(["me"], next)}
      />
    );
  return <Shell me={user} />;
}

function NavItem({ to, icon: Icon, label, count, onNavigate }: {
  to: string;
  icon: ComponentType<{ size?: number }>;
  label: string;
  count?: number | null;
  onNavigate: () => void;
}) {
  return (
    <NavLink
      to={to}
      end
      onClick={onNavigate}
      className={({ isActive }) => `nav-item nav-link ${isActive ? "active" : ""}`}
    >
      <Icon size={18} />
      <span>{label}</span>
      {count ? <span className="nav-count">{count}</span> : null}
    </NavLink>
  );
}

function Shell({ me }: { me: Me }) {
  const qc = useQueryClient();
  const isSuper = me.role === "super";
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const ping = useQuery({ queryKey: ["ping"], queryFn: adminApi.ping, staleTime: Infinity });
  const mailboxes = useQuery({ queryKey: ["mailboxes"], queryFn: adminApi.mailboxes });
  const domains = useQuery({ queryKey: ["domains"], queryFn: adminApi.domains });
  const close = () => setSidebarOpen(false);

  async function signOut() {
    await logout();
    qc.clear();
    qc.setQueryData(["me"], null);
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">
            <Mail size={20} />
          </div>
          <span>Postmaster</span>
        </div>
        <button className="close-sidebar" onClick={close} aria-label="Close navigation">
          <X />
        </button>
        <div className="workspace-label">WORKSPACE</div>
        <nav>
          <NavItem to="/admin" icon={LayoutDashboard} label="Overview" onNavigate={close} />
          <NavItem
            to="/admin/mailboxes"
            icon={Users}
            label="Mailboxes"
            count={mailboxes.data?.mailboxes.length}
            onNavigate={close}
          />
          <NavItem
            to="/admin/domains"
            icon={Globe}
            label="Domains"
            count={domains.data?.domains.length}
            onNavigate={close}
          />
        </nav>
        <div className="workspace-label secondary">{isSuper ? "SYSTEM" : "ACCOUNT"}</div>
        <nav>
          {isSuper && <NavItem to="/admin/services" icon={Server} label="Services" onNavigate={close} />}
          {isSuper && <NavItem to="/admin/settings" icon={SlidersHorizontal} label="Settings" onNavigate={close} />}
          <NavItem to="/admin/account" icon={KeyRound} label="My account" onNavigate={close} />
          <a className="nav-item nav-link" href="/webmail">
            <Mail size={18} />
            <span>Open webmail</span>
          </a>
        </nav>
        <div className="sidebar-bottom">
          <div className="profile">
            <div className="avatar">{me.email.slice(0, 2).toUpperCase()}</div>
            <div>
              <strong>{me.email}</strong>
              <span>{isSuper ? "Super admin" : `Admin · ${me.domain}`}</span>
            </div>
            <button onClick={signOut} title="Sign out" aria-label="Sign out" className="logout-button">
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      {sidebarOpen && <button className="scrim" onClick={close} aria-label="Close menu" />}

      <main>
        <header className="topbar">
          <button className="menu-button" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
            <Menu />
          </button>
          <div style={{ flex: 1 }} />
          <div className="top-actions">
            <span className="server-select">
              {ping.data?.hostname ?? "…"}
              {ping.data && <small style={{ marginLeft: 8, opacity: 0.6 }}>v{ping.data.version}</small>}
            </span>
          </div>
        </header>
        <div className="content">
          <Routes>
            <Route index element={<OverviewPage me={me} />} />
            <Route path="mailboxes" element={<MailboxesPage me={me} />} />
            <Route path="domains" element={<DomainsPage me={me} />} />
            {isSuper && <Route path="services" element={<ServicesPage />} />}
            {isSuper && <Route path="settings" element={<SettingsPage />} />}
            <Route path="account" element={<AccountPage me={me} />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
