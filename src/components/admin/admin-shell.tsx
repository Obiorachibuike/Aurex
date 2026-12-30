"use client";

import {
  AlertTriangle, ArrowLeftRight, BarChart3, Bell, Bot, Boxes, Building2, ChevronLeft, ChevronRight, ClipboardList, Clock,
  CreditCard, ExternalLink, FileText, FolderTree, History, ImageIcon, Landmark, LayoutDashboard, LifeBuoy, Lock, LogOut, Menu,
  Package, Percent, PlusCircle, Receipt, RotateCcw, Search, Settings, ShieldCheck, ShoppingCart, Store, Tags,
  Timer, TrendingUp, Truck, Upload, UserCog, Users, Wallet, X, MessageSquare } from "lucide-react";
import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { logoutAction } from "@/actions/auth";
import { ThemeSwitcher } from "@/components/theme/theme-switcher";
import { Logo } from "@/components/ui/bits";
import { cn } from "@/lib/utils";
import { permissionGranted } from "@/lib/auth/permissions";

type NavItem = { href: string; label: string; permission: string; icon: typeof Package; badge?: number; exact?: boolean };
type NavGroup = { title: string; items: NavItem[] };

export type AdminAlerts = { lowStock: number; outOfStock: number; wholesalePending: number; openTickets: number; refundsOpen: number; toFulfil: number; pending: number };
export type AdminUser = { name: string; roleName: string; isMainAdmin: boolean };

const RECENT_KEY = "aurex-admin-recent";

function buildGroups(alerts: AdminAlerts): NavGroup[] {
  return [
    {
      title: "Overview",
      items: [
        { href: "/admin", label: "Dashboard", permission: "admin.access", icon: LayoutDashboard, exact: true },
        { href: "/admin/analytics", label: "Analytics", permission: "admin.access", icon: BarChart3 },
        { href: "/admin/analyst", label: "AI Business Analyst", permission: "ai.analyst", icon: Bot },
        { href: "/admin/insights", label: "Business Intelligence", permission: "ai.analyst", icon: TrendingUp },
        { href: "/admin/advisory", label: "AI Advisory & Risk", permission: "ai.view", icon: Bot },
        { href: "/admin/payments", label: "Reports", permission: "payments.manage", icon: FileText },
        { href: "/admin/settings", label: "Notifications", permission: "settings.manage", icon: Bell, badge: alerts.openTickets + alerts.refundsOpen || undefined },
      ],
    },
    {
      title: "Product Management",
      items: [
        { href: "/admin/products", label: "All Products", permission: "products.manage", icon: Package },
        { href: "/admin/products/new", label: "Add New Product", permission: "products.manage", icon: PlusCircle },
        { href: "/admin/catalog", label: "Categories & Brands", permission: "products.manage", icon: FolderTree },
        { href: "/admin/products/import", label: "Bulk Product Import", permission: "products.manage", icon: Upload },
        { href: "/admin/products/images", label: "Image Review", permission: "products.manage", icon: ImageIcon },
        { href: "/admin/product-requests", label: "Product Requests", permission: "products.manage", icon: ClipboardList },
        { href: "/admin/questions", label: "Product Q&A", permission: "marketing.manage", icon: MessageSquare },
        { href: "/admin/inventory", label: "Barcode Management", permission: "inventory.manage", icon: Receipt },
      ],
    },
    {
      title: "Sales and Orders",
      items: [
        { href: "/admin/orders", label: "All Orders", permission: "orders.view", icon: ShoppingCart, badge: alerts.toFulfil || undefined },
        { href: "/admin/pos", label: "POS Transactions", permission: "pos.access", icon: Receipt },
        { href: "/admin/orders?status=DELIVERED", label: "Sales History", permission: "orders.view", icon: History },
        { href: "/admin/payments", label: "Returns & Refunds", permission: "payments.manage", icon: RotateCcw, badge: alerts.refundsOpen || undefined },
        { href: "/admin/shifts", label: "POS Shifts & Offline Queue", permission: "pos.shift", icon: Timer },
        { href: "/admin/returns", label: "Returns & Restocking", permission: "inventory.returns", icon: RotateCcw },
      ],
    },
    {
      title: "Agents",
      items: [
        { href: "/admin/agents/sales", label: "Sales Agent", permission: "agents.sales", icon: TrendingUp },
        { href: "/admin/agents/orders", label: "Order Agent", permission: "agents.orders", icon: ShoppingCart, badge: alerts.toFulfil + alerts.pending || undefined },
        { href: "/admin/agents/customers", label: "Customer Agent", permission: "agents.customers", icon: Users, badge: alerts.openTickets + alerts.wholesalePending || undefined },
      ],
    },
    {
      title: "Inventory",
      items: [
        { href: "/admin/inventory", label: "Stock Overview", permission: "inventory.manage", icon: Boxes, exact: true },
        { href: "/admin/inventory", label: "Stock Adjustments", permission: "inventory.manage", icon: ArrowLeftRight },
        { href: "/admin/inventory?view=low", label: "Low Stock Alerts", permission: "inventory.manage", icon: AlertTriangle, badge: alerts.lowStock + alerts.outOfStock || undefined },
        { href: "/admin/inventory", label: "Inventory History", permission: "inventory.manage", icon: Clock },
        { href: "/admin/branches", label: "Branches & Warehouses", permission: "branches.manage", icon: Building2 },
        { href: "/admin/warehouse", label: "Warehouse Operations", permission: "warehouses.view", icon: Boxes },
        { href: "/admin/transfers", label: "Stock Transfers", permission: "inventory.transfer", icon: ArrowLeftRight },
        { href: "/admin/inventory/reconciliation", label: "Inventory Reconciliation", permission: "inventory.reconcile", icon: ClipboardList },
      ],
    },
    {
      title: "Customers",
      items: [
        { href: "/admin/customers", label: "All Customers", permission: "customers.view", icon: Users, exact: true },
        { href: "/admin/customers", label: "Customer Groups", permission: "customers.manage", icon: Tags },
        { href: "/admin/customers", label: "Customer Activity", permission: "customers.view", icon: TrendingUp },
        { href: "/admin/finance/customers", label: "Customer Finance", permission: "customer_finance.view", icon: Wallet },
      ],
    },
    {
      title: "Business Management",
      items: [
        { href: "/admin/staff", label: "Staff Management", permission: "staff.manage", icon: UserCog },
        { href: "/admin/roles", label: "Roles & Permissions", permission: "staff.manage", icon: ShieldCheck },
        { href: "/admin/global", label: "International & Currency", permission: "settings.manage", icon: Landmark },
        { href: "/admin/settings", label: "Store Management", permission: "settings.manage", icon: Store },
        { href: "/admin/suppliers", label: "Suppliers", permission: "procurement.manage", icon: Truck },
        { href: "/admin/purchase-orders", label: "Purchase Orders", permission: "procurement.manage", icon: ClipboardList },
        { href: "/admin/requisitions", label: "Purchase Requisitions", permission: "procurement.manage", icon: FileText },
        { href: "/admin/receiving", label: "Goods Received", permission: "goods.receive", icon: Package },
        { href: "/admin/supplier-invoices", label: "Supplier Invoices", permission: "finance.view", icon: FileText },
      ],
    },
    {
      title: "Finance",
      items: [
        { href: "/admin/documents", label: "Document Register", permission: "documents.view", icon: FileText },
        { href: "/admin/finance", label: "Financial Dashboard", permission: "finance.view", icon: Wallet },
        { href: "/admin/ledger", label: "General Ledger", permission: "finance.view", icon: Landmark },
        { href: "/admin/receivables", label: "Receivables", permission: "customers.view", icon: Users },
        { href: "/admin/credit", label: "Customer Credit", permission: "customer_finance.view", icon: CreditCard },
        { href: "/admin/finance/customers", label: "Customer Debt Ledger", permission: "customer_finance.view", icon: Users },
        { href: "/admin/supplier-invoices", label: "Payables", permission: "finance.view", icon: FileText },
        { href: "/admin/payments", label: "Payments", permission: "payments.manage", icon: CreditCard },
        { href: "/admin/payments", label: "Revenue", permission: "payments.manage", icon: Wallet },
        { href: "/admin/payments", label: "Financial Reports", permission: "payments.manage", icon: FileText },
      ],
    },
    {
      title: "Marketing",
      items: [
        { href: "/admin/crm", label: "CRM & Automation", permission: "marketing.view", icon: Users },
        { href: "/admin/crm/contacts", label: "Customer Directory", permission: "customers.view", icon: Users },
        { href: "/admin/loyalty", label: "Loyalty & Referrals", permission: "customers.view", icon: Tags },
        { href: "/admin/whatsapp", label: "WhatsApp Commerce", permission: "whatsapp.view", icon: Bot },
        { href: "/admin/marketing", label: "Discounts", permission: "marketing.manage", icon: Percent },
        { href: "/admin/marketing", label: "Promotions", permission: "marketing.manage", icon: TrendingUp },
        { href: "/admin/marketing", label: "Coupons", permission: "marketing.manage", icon: Tags },
      ],
    },
    {
      title: "System",
      items: [
        { href: "/admin/settings", label: "General Settings", permission: "settings.manage", icon: Settings, exact: true },
        { href: "/admin/settings", label: "Payment Settings", permission: "settings.manage", icon: CreditCard },
        { href: "/admin/settings", label: "Notification Settings", permission: "settings.manage", icon: Bell },
        { href: "/admin/settings", label: "Security Settings", permission: "settings.manage", icon: Lock },
        { href: "/admin/audit", label: "Audit Logs", permission: "audit.view", icon: FileText },
        { href: "/admin/ai", label: "AI Assistant", permission: "ai.manage", icon: Bot },
        { href: "/admin/analyst", label: "AI Business Analyst", permission: "ai.analyst", icon: TrendingUp },
        { href: "/admin/support", label: "Support", permission: "support.manage", icon: LifeBuoy, badge: alerts.openTickets || undefined },
        { href: "/admin/shipping", label: "Delivery", permission: "settings.manage", icon: Truck },
      ],
    },
  ];
}

function useIsActive(href: string, exact?: boolean) {
  const pathname = usePathname();
  const [path] = href.split("?");
  if (exact) return pathname === path;
  return pathname === path || pathname.startsWith(`${path}/`);
}

function NavList({ groups, permissions, collapsed, onNavigate }: { groups: NavGroup[]; permissions: Set<string>; collapsed: boolean; onNavigate?: () => void }) {
  const visible = useMemo(() => {
    const granted = [...permissions];
    // Navigation and server guards share the same rule: a resource `manage` grant implies its
    // granular actions (e.g. inventory.manage → inventory.edit) for custom roles too.
    return groups
      .map((g) => ({ ...g, items: g.items.filter((i) => permissionGranted(granted, i.permission)) }))
      .filter((g) => g.items.length > 0);
  }, [groups, permissions]);
  // Several entries intentionally share one page (e.g. Stock Overview /
  // Stock Adjustments / Inventory History all open /admin/inventory).
  // Only the first matching entry is highlighted so the sidebar stays calm.
  const seenHrefs = new Set<string>();
  return (
    <nav aria-label="Admin" className="space-y-5 px-2 pb-3">
      {visible.map((group) => (
        <div key={group.title}>
          {collapsed ? <div className="gold-rule mx-3 mb-2" aria-hidden /> : <p className="px-3 pb-1.5 text-[0.65rem] font-semibold tracking-[0.16em] text-faint uppercase">{group.title}</p>}
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const suppress = seenHrefs.has(item.href);
              seenHrefs.add(item.href);
              return <NavRow key={`${group.title}-${item.label}`} item={item} collapsed={collapsed} onNavigate={onNavigate} suppressActive={suppress} />;
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function NavRow({ item, collapsed, onNavigate, suppressActive }: { item: NavItem; collapsed: boolean; onNavigate?: () => void; suppressActive?: boolean }) {
  const isActive = useIsActive(item.href, item.exact);
  const active = !suppressActive && isActive;
  const Icon = item.icon;
  return (
    <li>
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        title={collapsed ? item.label : undefined}
        className={cn(
          "group flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm whitespace-nowrap transition-colors",
          collapsed && "justify-center px-0",
          active ? "bg-card font-medium text-gold-bright" : "text-muted hover:bg-card/60 hover:text-ink",
        )}
      >
        <Icon className={cn("size-4 shrink-0", active ? "text-gold-bright" : "text-faint group-hover:text-muted")} aria-hidden />
        {collapsed ? null : <span className="min-w-0 flex-1 truncate">{item.label}</span>}
        {!collapsed && item.badge ? <span className="rounded-full bg-gold/15 px-1.5 py-0.5 text-[11px] font-semibold text-gold-bright tabular-nums">{item.badge > 99 ? "99+" : item.badge}</span> : null}
      </Link>
    </li>
  );
}

function Breadcrumbs() {
  const pathname = usePathname();
  const segments = pathname.split("/").filter(Boolean);
  const crumbs = segments.map((seg, i) => ({ href: `/${segments.slice(0, i + 1).join("/")}`, label: seg.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) }));
  return (
    <nav aria-label="Breadcrumb" className="no-scrollbar flex min-w-0 items-center gap-1 overflow-x-auto text-xs text-faint">
      <Link href="/admin" className="shrink-0 hover:text-gold-bright">Admin</Link>
      {crumbs.slice(1).map((c) => (
        <span key={c.href} className="flex shrink-0 items-center gap-1">
          <ChevronRight className="size-3" aria-hidden />
          <Link href={c.href} className="hover:text-gold-bright">{c.label}</Link>
        </span>
      ))}
    </nav>
  );
}

function GlobalSearch({ onNavigate }: { onNavigate?: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"products" | "orders" | "customers" | "inventory">("products");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onClose = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClose);
    return () => document.removeEventListener("mousedown", onClose);
  }, []);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const term = q.trim();
    if (!term) return;
    const base = { products: "/admin/products", orders: "/admin/orders", customers: "/admin/customers", inventory: "/admin/inventory" }[scope];
    router.push(`${base}?q=${encodeURIComponent(term)}`);
    setOpen(false);
    onNavigate?.();
  };

  return (
    <div ref={ref} className="relative min-w-0 flex-1 sm:max-w-sm">
      <form onSubmit={submit} role="search">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" aria-hidden />
        <input
          type="search"
          value={q}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          placeholder="Search products, orders, customers…"
          aria-label="Search the admin dashboard"
          className="input w-full pr-3 pl-9"
        />
      </form>
      {open ? (
        <div className="card absolute z-50 mt-2 w-full p-2 shadow-xl">
          <p className="px-2 pt-1 pb-2 text-[11px] tracking-wider text-faint uppercase">Search in</p>
          <div className="flex flex-wrap gap-1 px-1 pb-1">
            {(["products", "orders", "customers", "inventory"] as const).map((s) => (
              <button key={s} type="button" onClick={() => setScope(s)} aria-pressed={scope === s} className={cn("rounded-full px-3 py-1 text-xs capitalize", scope === s ? "bg-gold/15 font-medium text-gold-bright" : "text-muted hover:bg-card")}>
                {s}
              </button>
            ))}
          </div>
          <button type="button" onClick={submit} className="btn btn-ghost btn-sm w-full justify-start">
            <Search className="size-3.5" aria-hidden /> Search “{q || "…"}” in {scope}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function QuickActions({ onNavigate }: { onNavigate?: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onClose = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClose);
    return () => document.removeEventListener("mousedown", onClose);
  }, []);
  const actions: [string, string][] = [
    ["/admin/products/new", "Add product"],
    ["/admin/pos", "New POS sale"],
    ["/admin/products/import", "Bulk import"],
    ["/admin/catalog", "Add category / brand"],
    ["/admin/inventory", "Adjust stock"],
    ["/admin/marketing", "Create coupon"],
  ];
  return (
    <div ref={ref} className="relative hidden sm:block">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label="Quick actions" className="btn btn-gold btn-sm">
        <PlusCircle className="size-4" aria-hidden /> <span className="hidden 2xl:inline">Quick actions</span>
      </button>
      {open ? (
        <div role="menu" className="card absolute right-0 z-50 mt-2 w-56 max-w-[calc(100vw-2rem)] p-1.5 shadow-xl">
          {actions.map(([href, label]) => (
            <Link key={label} href={href} role="menuitem" onClick={() => { setOpen(false); onNavigate?.(); }} className="block rounded-lg px-3 py-2 text-sm text-muted hover:bg-card/70 hover:text-ink">
              {label}
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function NotificationCenter({ alerts }: { alerts: AdminAlerts }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onClose = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClose);
    return () => document.removeEventListener("mousedown", onClose);
  }, []);
  const total = alerts.lowStock + alerts.outOfStock + alerts.wholesalePending + alerts.openTickets + alerts.refundsOpen + alerts.toFulfil;
  const rows: [string, number, string][] = [
    ["Orders to fulfil", alerts.toFulfil, "/admin/orders?status=PAID"],
    ["Low stock", alerts.lowStock, "/admin/inventory?view=low"],
    ["Out of stock", alerts.outOfStock, "/admin/inventory?view=out"],
    ["Wholesale applications", alerts.wholesalePending, "/admin/wholesale"],
    ["Refund requests", alerts.refundsOpen, "/admin/payments"],
    ["Open support tickets", alerts.openTickets, "/admin/support"],
  ];
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} aria-label={`Notifications, ${total} need attention`} className="btn btn-ghost btn-icon relative">
        <Bell className="size-5" aria-hidden />
        {total > 0 ? <span className="absolute top-1 right-1 flex h-[1.15rem] min-w-[1.15rem] items-center justify-center rounded-full bg-gold px-1 text-[0.65rem] font-bold text-on-gold tabular-nums">{total > 99 ? "99+" : total}</span> : null}
      </button>
      {open ? (
        <div role="menu" className="card absolute right-0 z-50 mt-2 w-72 max-w-[calc(100vw-2rem)] p-1.5 shadow-xl">
          <p className="px-3 pt-2 pb-1 text-[11px] tracking-wider text-faint uppercase">Needs attention</p>
          {rows.map(([label, count, href]) => (
            <Link key={label} href={href} role="menuitem" onClick={() => setOpen(false)} className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-muted hover:bg-card/70 hover:text-ink">
              <span>{label}</span>
              <span className={cn("tabular-nums", count ? "font-semibold text-gold-bright" : "text-faint")}>{count}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function UserMenu({ user }: { user: AdminUser }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onClose = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClose);
    return () => document.removeEventListener("mousedown", onClose);
  }, []);
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} className="flex items-center gap-2 rounded-full border border-line py-1 pr-3 pl-1 hover:border-gold/50">
        <span className="sr-only">Account menu:</span>
        <span className="flex size-7 items-center justify-center rounded-full bg-gold/15 text-xs font-bold text-gold-bright" aria-hidden>
          {user.name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase()}
        </span>
        <span className="hidden max-w-32 truncate text-sm font-medium 2xl:block">{user.name}</span>
        <ChevronRight className="hidden size-3.5 rotate-90 text-faint 2xl:block" aria-hidden />
      </button>
      {open ? (
        <div role="menu" className="card absolute right-0 z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] p-1.5 shadow-xl">
          <div className="border-b border-line px-3 py-2.5">
            <p className="truncate text-sm font-medium">{user.name}</p>
            <p className="truncate text-xs text-faint">{user.isMainAdmin ? `Main admin · ${user.roleName}` : user.roleName}</p>
          </div>
          <div className="flex items-center justify-between px-3 py-2">
            <span className="text-sm text-muted">Theme</span>
            <ThemeSwitcher />
          </div>
          <Link href="/" target="_blank" rel="noreferrer" role="menuitem" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted hover:bg-card/70 hover:text-ink">
            <ExternalLink className="size-4" aria-hidden /> View website (new tab)
          </Link>
          <Link href="/admin" role="menuitem" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-muted hover:bg-card/70 hover:text-ink">
            <LayoutDashboard className="size-4" aria-hidden /> Dashboard
          </Link>
          <form action={logoutAction}>
            <button role="menuitem" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-muted hover:bg-card/70 hover:text-ink">
              <LogOut className="size-4" aria-hidden /> Sign out
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}

function RecentlyVisited({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const [recent, setRecent] = useState<{ href: string; label: string }[]>([]);
  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as { href: string; label: string }[];
      const label = pathname.split("/").filter(Boolean).map((s) => s.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())).join(" / ") || "Dashboard";
      const next = [{ href: pathname, label }, ...stored.filter((r) => r.href !== pathname)].slice(0, 5);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional localStorage hydration
      setRecent(next);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  }, [pathname]);
  if (recent.length < 2) return null;
  return (
    <div className="px-2 pb-3">
      <p className="px-3 pb-1.5 text-[0.65rem] font-semibold tracking-[0.16em] text-faint uppercase">Recently visited</p>
      <ul className="space-y-0.5">
        {recent.slice(1).map((r) => (
          <li key={r.href}>
            <Link href={r.href} onClick={onNavigate} className="block truncate rounded-lg px-3 py-1.5 text-xs text-faint hover:bg-card/60 hover:text-ink">
              {r.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AdminShell({ user, permissions, alerts, children, logoUrl }: { user: AdminUser; permissions: string[]; alerts: AdminAlerts; children: ReactNode; logoUrl?: string | null }) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const groups = useMemo(() => buildGroups(alerts), [alerts]);
  const permSet = useMemo(() => new Set(permissions), [permissions]);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional localStorage hydration after mount
      setCollapsed(localStorage.getItem("aurex-admin-sidebar") === "collapsed");
    } catch {
      /* ignore */
    }
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      const next = !c;
      try {
        localStorage.setItem("aurex-admin-sidebar", next ? "collapsed" : "expanded");
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const sidebarBody = (onNavigate?: () => void) => (
    <>
      <div className="flex items-center justify-between gap-3 px-4 py-4">
        <Logo compact logoUrl={logoUrl} />
        <span className="badge badge-gold">Admin</span>
      </div>
      <div className="px-2">
        <Link href="/" target="_blank" rel="noreferrer" onClick={onNavigate} className="btn btn-outline btn-sm mb-3 w-full">
          <ExternalLink className="size-3.5" aria-hidden /> View Website
        </Link>
      </div>
      <NavList groups={groups} permissions={permSet} collapsed={false} onNavigate={onNavigate} />
      <RecentlyVisited onNavigate={onNavigate} />
      <div className="border-t border-line p-4 text-sm">
        <p className="truncate font-medium">{user.name}</p>
        <p className="truncate text-xs text-faint">{user.isMainAdmin ? `Main admin · ${user.roleName}` : user.roleName}</p>
        <div className="mt-3 flex gap-2">
          <Link href="/" className="btn btn-outline btn-sm flex-1"><ExternalLink className="size-3.5" aria-hidden /> Store</Link>
          <form action={logoutAction} className="flex-1"><button className="btn btn-ghost btn-sm w-full">Sign out</button></form>
        </div>
      </div>
    </>
  );

  return (
    <div className={cn("min-h-dvh lg:grid", collapsed ? "lg:grid-cols-[4.5rem_1fr]" : "lg:grid-cols-[16rem_1fr]")}>
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh overflow-y-auto border-r border-line bg-surface lg:block" aria-label="Admin sidebar">
        <div className="flex items-center justify-between px-2 pt-3">
          <button type="button" onClick={toggleCollapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} aria-expanded={!collapsed} className="btn btn-ghost btn-icon btn-sm ml-auto">
            {collapsed ? <ChevronRight className="size-4" aria-hidden /> : <ChevronLeft className="size-4" aria-hidden />}
          </button>
        </div>
        {collapsed ? (
          <div className="px-2">
            <Link href="/" target="_blank" rel="noreferrer" title="View Website" aria-label="View Website" className="btn btn-outline btn-sm mb-3 w-full px-0">
              <ExternalLink className="size-3.5" aria-hidden />
            </Link>
          </div>
        ) : null}
        <NavList groups={groups} permissions={permSet} collapsed={collapsed} />
        {!collapsed ? <RecentlyVisited /> : null}
        {!collapsed ? (
          <div className="border-t border-line p-4 text-sm">
            <p className="truncate font-medium">{user.name}</p>
            <p className="truncate text-xs text-faint">{user.isMainAdmin ? `Main admin · ${user.roleName}` : user.roleName}</p>
            <div className="mt-3 flex gap-2">
              <Link href="/" className="btn btn-outline btn-sm flex-1"><ExternalLink className="size-3.5" aria-hidden /> Store</Link>
              <form action={logoutAction} className="flex-1"><button className="btn btn-ghost btn-sm w-full">Sign out</button></form>
            </div>
          </div>
        ) : null}
      </aside>

      {/* Mobile drawer: focus-trapped, Escape-dismissible and screen-reader labelled. */}
      <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm lg:hidden" />
          <Dialog.Content className="fixed inset-y-0 left-0 z-50 w-[86vw] max-w-72 overflow-y-auto border-r border-line bg-surface shadow-2xl outline-none lg:hidden">
            <Dialog.Title className="sr-only">Admin navigation</Dialog.Title>
            <Dialog.Description className="sr-only">Browse dashboard, sales, inventory, finance and system areas.</Dialog.Description>
            <div className="flex justify-end p-2">
              <Dialog.Close asChild>
                <button type="button" aria-label="Close navigation" className="btn btn-ghost btn-icon btn-sm"><X className="size-5" aria-hidden /></button>
              </Dialog.Close>
            </div>
            {sidebarBody(() => setDrawerOpen(false))}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <div className="min-w-0">
        <header className="sticky top-0 z-40 border-b border-line bg-bg/90 backdrop-blur-md supports-[backdrop-filter]:bg-bg/75">
          <div className="flex h-16 items-center gap-2 px-4 sm:gap-3 sm:px-8">
            <button type="button" onClick={() => setDrawerOpen(true)} aria-label="Open navigation" className="btn btn-ghost btn-icon lg:hidden">
              <Menu className="size-5" aria-hidden />
            </button>
            <div className="hidden min-w-0 md:block"><Breadcrumbs /></div>
            <GlobalSearch />
            <div className="ml-auto flex items-center gap-1 sm:gap-2">
              <QuickActions />
              <ThemeSwitcher className="hidden sm:block" />
              <NotificationCenter alerts={alerts} />
              <UserMenu user={user} />
            </div>
          </div>
          <div className="px-4 pb-2 md:hidden"><Breadcrumbs /></div>
        </header>
        <main id="main" className="min-w-0 px-4 py-6 sm:px-8 sm:py-8">{children}</main>
      </div>
    </div>
  );
}
