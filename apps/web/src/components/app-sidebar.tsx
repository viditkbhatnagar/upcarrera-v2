import { Link, useRouterState } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useAccess } from "@/components/applications/use-access";
import {
  LayoutDashboard,
  GraduationCap,
  ClipboardList,
  ListChecks,
  Tags,
  Building2,
  Wallet,
  TrendingUp,
  Headphones,
  BarChart3,
  Settings,
  ChevronDown,
  FileText,
  Users,
  BookOpen,
  CalendarRange,
  Briefcase,
  UserCheck,
  UsersRound,
  Network,
  Target,
  Users2,
  ShieldCheck,
  PhoneCall,
  RefreshCw,
  ScrollText,
  Library,
} from "lucide-react";

import { BrandLogo } from "@/components/brand/brand-logo";

type SubItem = {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  search?: Record<string, unknown>;
};

type NavItem = {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  badge?: string;
  search?: Record<string, unknown>;
  children?: SubItem[];
};

const BASE_ITEMS: NavItem[] = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  {
    to: "/students",
    label: "Student Management",
    icon: GraduationCap,
    // Badge removed: it was hard-coded to "248" against 844 applications and
    // 1,541 students (QA AP11). A raw total is noise on a nav item anyway — the
    // badge worth having is "items awaiting your action", which needs the Phase 1
    // stage engine to exist first.
    children: [
      { to: "/students/applications", label: "Applications", icon: FileText },
      { to: "/students/students", label: "Students", icon: Users },
    ],
  },
  {
    to: "/enrollment",
    label: "Enrollment Management",
    icon: ClipboardList,
    children: [
      { to: "/enrollment", label: "Enrollment Dashboard", icon: LayoutDashboard },
      { to: "/enrollment/students", label: "Student Enrollments", icon: GraduationCap },
      { to: "/enrollment/university-wise", label: "University-wise", icon: Building2 },
      { to: "/enrollment/intake-wise", label: "Intake-wise", icon: CalendarRange },
      { to: "/enrollment/re-registration", label: "Re-registration", icon: RefreshCw },
    ],
  },
  {
    to: "/universities",
    label: "University Master",
    icon: Building2,
    children: [
      { to: "/universities/universities", label: "Universities", icon: Building2 },
      { to: "/universities/courses", label: "Courses", icon: BookOpen },
      { to: "/universities/intakes", label: "Intakes", icon: CalendarRange },
      { to: "/universities/fee-structure", label: "Fee Structure", icon: Wallet },
    ],
  },
  {
    to: "/fees",
    label: "Fee Management",
    icon: Wallet,
    children: [
      { to: "/fees/dashboard", label: "Fee Dashboard", icon: LayoutDashboard },
      { to: "/fees/summary", label: "Fee Summary", icon: FileText },
      { to: "/fees/collection", label: "Fee Collection", icon: Wallet },
      { to: "/fees/payment-verification", label: "Payment Verification", icon: ShieldCheck },
    ],
  },
  { to: "/commissions", label: "Commission Management", icon: TrendingUp },
  // Badge removed for the same reason as Student Management above: "12" was a
  // hard-coded prototype value, not a live count.
  { to: "/support", label: "Student Support", icon: Headphones },
  { to: "/calls", label: "Call History", icon: PhoneCall },
  {
    to: "/counsellors",
    label: "Counsellor Management",
    icon: Briefcase,
    children: [
      { to: "/counsellors/counsellors", label: "Counsellors", icon: UserCheck },
      { to: "/counsellors/teams", label: "Teams", icon: UsersRound },
      { to: "/counsellors/groups", label: "Groups", icon: Network },
      { to: "/counsellors/targets", label: "Targets", icon: Target },
    ],
  },
  {
    to: "/administration",
    label: "Administration",
    icon: Settings,
    children: [
      { to: "/administration/users", label: "User Management", icon: Users2 },
      { to: "/administration/roles", label: "Role & Permissions", icon: ShieldCheck },
      { to: "/administration/audit-logs", label: "Audit Logs", icon: ScrollText },
      { to: "/administration/system-settings", label: "Settings", icon: Settings },
    ],
  },
];

// Counsellor portal menu — mirrors the TTII counsellor-login modules, limited to
// what an admission CRM has and the counsellor role can actually reach: the backend
// scopes applications/enrolments/performance to the logged-in counsellor
// (record-access role_key 'counsellor' = own records) and grants them crm:catalog.view
// for Courses. (TTII's Payments/Reports need extra grants; Training/Resources are
// LMS modules this CRM doesn't have — see the handover note.)
const COUNSELLOR_ITEMS: NavItem[] = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { to: "/students/applications", label: "Applications", icon: FileText },
  { to: "/students/students", label: "My Enrollments", icon: GraduationCap },
  { to: "/counsellors/targets", label: "Performance", icon: BarChart3 },
  { to: "/universities/courses", label: "Courses", icon: BookOpen },
  { to: "/reports", label: "Reports", icon: ScrollText },
  { to: "/settings", label: "Settings", icon: Settings },
];

/**
 * Role-aware navigation, derived from GET /auth/me/access (role_key — never a
 * hard-coded role id). Counsellors get their own scoped menu; Accounts gains
 * Fees › Registration fees; Student Affairs gains a Verification queue shortcut.
 * Admin / Super Admin see both. The server still enforces every route; this only
 * hides what a role cannot use.
 */
function buildNav(roleKey: string | null | undefined): NavItem[] {
  if (roleKey === "counsellor") return COUNSELLOR_ITEMS;

  const isAccounts = roleKey === "accounts";
  const isSA = roleKey === "student_affairs";
  // Operations / Admission team (migration 009) owns Verification Pending.
  const isOps = roleKey === "operations";
  const isAdmin = roleKey === "admin" || roleKey === "super_admin";

  let items = BASE_ITEMS.map((item) => {
    if (item.to === "/fees" && (isAccounts || isAdmin)) {
      return {
        ...item,
        children: [
          ...(item.children ?? []),
          {
            to: "/fees/registration-verification",
            label: "Registration fees",
            icon: ShieldCheck,
          },
        ],
      };
    }
    // Master Settings (WS6) — admin-only. The server enforces crm:catalog.* on
    // every route; this only reveals the screens to roles that can use them.
    if (item.to === "/administration" && isAdmin) {
      return {
        ...item,
        children: [
          ...(item.children ?? []),
          {
            to: "/administration/document-checklist",
            label: "Document Checklist",
            // Distinct from Enrollment Management's ClipboardList (LOW 9).
            icon: ListChecks,
          },
          {
            to: "/administration/document-types",
            label: "Document Types",
            icon: Tags,
          },
          {
            to: "/administration/eligibility-rules",
            label: "Eligibility Rules",
            icon: ScrollText,
          },
          {
            to: "/administration/content",
            label: "Content Management",
            icon: Library,
          },
          {
            to: "/administration/clients",
            label: "Clients",
            icon: Building2,
          },
        ],
      };
    }
    return item;
  });

  // Finance screens are backed by crm:finance.view / crm:finance.manage, held
  // only by accounts + admin (Super Admin bypasses). Hide them from every other
  // role so nobody lands on a menu that 403s.
  if (!isAccounts && !isAdmin) {
    items = items.filter((i) => i.to !== "/fees" && i.to !== "/commissions");
  }

  // The spec's "Verification Pending" tab: every application waiting for the
  // admission team (Enroll Now / Reject). Student Affairs keeps it during the
  // hand-over to Operations.
  if (isOps || isSA || isAdmin) {
    const verificationQueue: NavItem = {
      to: "/students/applications",
      label: "Verification Pending",
      icon: UserCheck,
      search: { stage: "sa_verification" },
    };
    const studentsIndex = items.findIndex((i) => i.to === "/students");
    const at = studentsIndex >= 0 ? studentsIndex + 1 : items.length;
    items = [...items.slice(0, at), verificationQueue, ...items.slice(at)];
  }

  return items;
}

interface AppSidebarProps {
  collapsed: boolean;
  mobileOpen: boolean;
  onNavigate: () => void;
}

export function AppSidebar({ collapsed, mobileOpen, onNavigate }: AppSidebarProps) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const access = useAccess();
  const items = useMemo(() => buildNav(access.data?.role_key), [access.data?.role_key]);

  const toggleExpand = (key: string) => {
    setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <aside
      className={[
        // Always rendered; on mobile it slides in as a drawer, on lg it is pinned.
        "fixed inset-y-0 left-0 z-50 flex flex-col bg-sidebar text-sidebar-foreground transition-transform duration-300",
        // Mobile is always full width (collapse is a desktop affordance only).
        "w-[260px]",
        collapsed ? "lg:w-[72px] lg:items-center" : "lg:w-[260px]",
        // Off-canvas on mobile unless open; always on-canvas from lg up.
        mobileOpen ? "translate-x-0" : "-translate-x-full",
        "lg:translate-x-0",
      ].join(" ")}
    >
      {/* Brand */}
      <div
        className={[
          "flex items-center gap-3 py-6",
          collapsed ? "px-3 justify-center" : "px-6",
        ].join(" ")}
      >
        <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-white shadow-elevated">
          <BrandLogo variant="mark" className="h-7 w-7" alt="upCarrera" />
        </div>
        {!collapsed && (
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold tracking-tight">upCarrera Education</div>
            <div className="truncate text-[11px] text-sidebar-muted">Admission & Student Success</div>
          </div>
        )}
      </div>

      {!collapsed && <div className="mx-4 mb-2 h-px bg-white/10" />}

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto scrollbar-thin px-3 py-2 w-full">
        {!collapsed && (
          <div className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-wider text-sidebar-muted">
            Workspace
          </div>
        )}
        <ul className="space-y-1">
          {items.map((item) => {
            const active = pathname === item.to || pathname.startsWith(`${item.to}/`);
            const isOpen = expanded[item.to] || active;
            const Icon = item.icon;
            const hasChildren = !!item.children && item.children.length > 0;

            return (
              <li key={item.to}>
                <div className="relative">
                  {active && !collapsed && (
                    <span className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-accent" />
                  )}
                  <Link
                    to={item.to as any}
                    search={item.search as any}
                    onClick={onNavigate}
                    className={[
                      "group flex items-center gap-3 rounded-xl text-sm font-medium transition-all",
                      collapsed ? "justify-center px-2 py-2.5" : "px-3 py-2.5",
                      active
                        ? "bg-sidebar-active text-white"
                        : "text-sidebar-muted hover:bg-sidebar-hover hover:text-white",
                    ].join(" ")}
                    title={collapsed ? item.label : undefined}
                  >
                    <Icon
                      className={[
                        "h-[18px] w-[18px] shrink-0 transition-colors",
                        active ? "text-accent" : "text-sidebar-muted group-hover:text-white",
                      ].join(" ")}
                    />
                    {!collapsed && <span className="flex-1 truncate">{item.label}</span>}
                    {!collapsed && item.badge && (
                      <span
                        className={[
                          "rounded-full px-2 py-0.5 text-[10px] font-semibold",
                          active
                            ? "bg-accent text-accent-foreground"
                            : "bg-white/10 text-sidebar-muted group-hover:bg-white/15 group-hover:text-white",
                        ].join(" ")}
                      >
                        {item.badge}
                      </span>
                    )}
                    {!collapsed && hasChildren && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          toggleExpand(item.to);
                        }}
                        className="ml-auto grid h-5 w-5 place-items-center rounded-md hover:bg-white/10 transition"
                      >
                        <ChevronDown
                          className={[
                            "h-3.5 w-3.5 text-sidebar-muted transition-transform duration-200",
                            isOpen ? "rotate-180" : "",
                          ].join(" ")}
                        />
                      </button>
                    )}
                  </Link>
                </div>

                {/* Sub-items */}
                {!collapsed && hasChildren && isOpen && (
                  <ul className="mt-1 ml-6 space-y-1 border-l border-white/10 pl-3">
                    {item.children!.map((child) => {
                      const childActive = pathname === child.to;
                      const ChildIcon = child.icon;
                      return (
                        <li key={child.to}>
                          <Link
                            to={child.to as any}
                            search={child.search as any}
                            onClick={onNavigate}
                            className={[
                              "group flex items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-all",
                              childActive
                                ? "bg-sidebar-active/60 text-white"
                                : "text-sidebar-muted hover:bg-sidebar-hover hover:text-white",
                            ].join(" ")}
                          >
                            <ChildIcon
                              className={[
                                "h-[16px] w-[16px] shrink-0 transition-colors",
                                childActive ? "text-accent" : "text-sidebar-muted group-hover:text-white",
                              ].join(" ")}
                            />
                            <span className="truncate">{child.label}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Help card */}
      {!collapsed && (
        <div className="m-4 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
          <div className="text-xs font-semibold text-white">Need a hand?</div>
          <p className="mt-1 text-[11px] leading-relaxed text-sidebar-muted">
            Check the playbook or ping the ops team for workflow help.
          </p>
          <button className="mt-3 w-full rounded-lg bg-accent px-3 py-2 text-xs font-semibold text-accent-foreground transition hover:bg-accent-hover">
            Open Help Center
          </button>
        </div>
      )}
    </aside>
  );
}
