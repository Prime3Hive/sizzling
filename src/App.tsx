import React, { lazy as reactLazy, Suspense } from "react";
import { ThemeProvider } from "next-themes";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./hooks/useAuth";
import { RoleProvider, useRoles } from "./hooks/useRoles";
import { Can } from "./components/Can";
import * as Sentry from "@sentry/react";
import AppShell from "./components/shell/AppShell";
import SmoothScroll from "./components/shell/SmoothScroll";
import SessionTimeoutWarning from "./components/SessionTimeoutWarning";
import PageLoader from "./components/PageLoader";
import FileReady from "./components/FileReady";
import NoAccess from "./components/NoAccess";
import { SecondStepGate } from "./components/security/SecondStepGate";
import { useNavAccess } from "./components/shell/useNavAccess";
import { WORKSPACES, landingOf } from "./components/shell/navigation";
import { PORTAL_URL, isMarketingHost } from "./config/site";
import { SMS_ENABLED } from "./config/features";

/**
 * lazy() wrapper that survives stale deploys. When a code-split chunk fails to
 * load (its hashed filename was replaced by a newer build), reload the page once
 * so the browser fetches the fresh index.html + new chunk names. If it still
 * fails after one reload, surface the real error.
 */
function lazy<T extends React.ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  return reactLazy(async () => {
    const RELOAD_KEY = "chunk-reload-attempted";
    try {
      const mod = await factory();
      sessionStorage.removeItem(RELOAD_KEY);
      return mod;
    } catch (err) {
      if (!sessionStorage.getItem(RELOAD_KEY)) {
        sessionStorage.setItem(RELOAD_KEY, "1");
        window.location.reload();
        return new Promise<{ default: T }>(() => {}); // hold render until reload
      }
      throw err;
    }
  });
}

const Home              = lazy(() => import("./pages/Home"));
const Inbox             = lazy(() => import("./pages/Inbox"));
const People            = lazy(() => import("./pages/People"));
const Operations        = lazy(() => import("./pages/Operations"));
const AdminHub          = lazy(() => import("./pages/AdminHub"));
const Me                = lazy(() => import("./pages/Me"));
const Work              = lazy(() => import("./pages/Work"));
const Help              = lazy(() => import("./pages/Help"));
// The executive dashboard lives under Finance › Overview.
const Dashboard         = lazy(() => import("./pages/Dashboard"));
const Auth              = lazy(() => import("./pages/Auth"));
const Expenses          = lazy(() => import("./pages/Expenses"));
const Budgets           = lazy(() => import("./pages/Budgets"));
const Reports           = lazy(() => import("./pages/Reports"));
const Inventory         = lazy(() => import("./pages/business/Inventory"));
const InventoryRequests = lazy(() => import("./pages/business/InventoryRequests"));
const InventoryItem     = lazy(() => import("./pages/business/InventoryItem"));
const Production        = lazy(() => import("./pages/business/Production"));
const Yaji              = lazy(() => import("./pages/business/Yaji"));
const Payments          = lazy(() => import("./pages/business/Payments"));
const BankReconciliation = lazy(() => import("./pages/business/BankReconciliation"));
const Analytics         = lazy(() => import("./pages/business/Analytics"));
const Catalogue         = lazy(() => import("./pages/business/Catalogue"));
const Customers         = lazy(() => import("./pages/business/Customers"));
const Sms               = lazy(() => import("./pages/business/Sms"));
const Suppliers         = lazy(() => import("./pages/business/Suppliers"));
const Invoices          = lazy(() => import("./pages/business/Invoices"));
const SharedInvoice     = lazy(() => import("./pages/SharedInvoice"));
const Finance           = lazy(() => import("./pages/business/Finance"));
const UserManagement    = lazy(() => import("./pages/UserManagement"));
const StaffProfiles     = lazy(() => import("./pages/StaffProfiles"));
const NJCSupplies       = lazy(() => import("./pages/NJCSupplies"));
const ProfitLoss        = lazy(() => import("./pages/ProfitLoss"));
const Commission        = lazy(() => import("./pages/Commission"));
const Payroll           = lazy(() => import("./pages/Payroll"));
const Attendance        = lazy(() => import("./pages/Attendance"));
const MyProfile         = lazy(() => import("./pages/MyProfile"));
const StaffPortal       = lazy(() => import("./pages/StaffPortal"));
const LeaveAdmin        = lazy(() => import("./pages/LeaveAdmin"));
const CompanyCalendar   = lazy(() => import("./pages/CompanyCalendar"));
const MyPayslip         = lazy(() => import("./pages/MyPayslip"));
const CompanyFiles      = lazy(() => import("./pages/admin/CompanyFiles"));
const BankAccounts      = lazy(() => import("./pages/admin/BankAccounts"));
const Messages          = lazy(() => import("./pages/admin/Messages"));
const Accounting        = lazy(() => import("./pages/admin/Accounting"));
const AuditLog          = lazy(() => import("./pages/admin/AuditLog"));
const RolesAccess       = lazy(() => import("./pages/admin/RolesAccess"));
const Security          = lazy(() => import("./pages/Security"));
const StaffReportsAdmin = lazy(() => import("./pages/admin/StaffReportsAdmin"));
const Contact           = lazy(() => import("./pages/Contact"));
const Landing           = lazy(() => import("./pages/Landing"));
const Feedback          = lazy(() => import("./pages/Feedback"));
const PendingApproval   = lazy(() => import("./pages/PendingApproval"));
const Procurement       = lazy(() => import("./pages/Procurement"));
const NotFound          = lazy(() => import("./pages/NotFound"));


const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      // Going back to a page within half an hour shows what it last held at
      // once, and refreshes in the background if it is more than 5 minutes old.
      gcTime: 30 * 60 * 1000,
      retry: 1,
    },
  },
});

// Requires authentication. By default also blocks pending users (redirect to /pending-approval).
// Pass allowPending for routes that pending users should be able to reach (dashboard, my-profile).
const ProtectedRoute = ({
  children,
  allowPending = false,
}: {
  children: React.ReactNode;
  allowPending?: boolean;
}) => {
  const { user, loading: authLoading } = useAuth();
  const { isPending, loading: roleLoading } = useRoles();
  if (authLoading || roleLoading) return <PageLoader />;
  if (!user) return <Navigate to="/auth" replace />;
  if (isPending && !allowPending) return <Navigate to="/pending-approval" replace />;
  return <>{children}</>;
};

// /finance opens the first Finance page this person can use, as the sidebar
// link does. With none, it says so.
const FinanceIndex = () => {
  const access = useNavAccess();
  if (access.loading) return <PageLoader />;
  // Invoices and expenses used to be Finance pages; an old link or bookmark
  // to /finance still lands someone on the first of them they can open.
  const to = (['finance', 'sales', 'buying'] as const)
    .map((id) => landingOf(WORKSPACES.find((w) => w.id === id)!, access))
    .find(Boolean) ?? null;
  return to ? <Navigate to={to} replace /> : <NoAccess />;
};

// sizzlingspicesng.com shows the public home page; every other address
// (portal.sizzlingspicesng.com, localhost, previews) is the portal.
const onMarketingHost = typeof window !== "undefined" && isMarketingHost(window.location.hostname);

// A portal address opened on the home page's domain (an old bookmark, a typed
// /auth) carries on to the same page of the portal.
const ToPortal = () => {
  React.useEffect(() => {
    const { pathname, search, hash } = window.location;
    window.location.replace(`${PORTAL_URL}${pathname}${search}${hash}`);
  }, []);
  return <PageLoader />;
};

const App = () => (
  <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
    <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <AuthProvider>
        <SessionTimeoutWarning />
        <RoleProvider>
          <Toaster />
          <FileReady />
          <BrowserRouter>
            <SmoothScroll />
            <Suspense fallback={<PageLoader />}>
            {onMarketingHost ? (
            <Routes>
              <Route path="/" element={<Landing />} />
              <Route path="/feedback" element={<Feedback />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="*" element={<ToPortal />} />
            </Routes>
            ) : (
            <Routes>
              {/* The public home page, for previewing away from its own domain */}
              <Route path="/home" element={<Landing />} />
              <Route path="/auth" element={<Auth />} />
              {/* Public, no-login contact + newsletter page */}
              <Route path="/contact" element={<Contact />} />
              {/* Public, no-login customer feedback form */}
              <Route path="/feedback" element={<Feedback />} />
              {/* Public, no-login view of one invoice, opened from a secure link */}
              <Route path="/i/:token" element={<SharedInvoice />} />
              <Route path="/" element={<SecondStepGate><AppShell /></SecondStepGate>}>
                <Route index element={
                  <ProtectedRoute allowPending>
                    <Navigate to="/dashboard" replace />
                  </ProtectedRoute>
                } />
                {/* Pending users land here until approved */}
                <Route path="pending-approval" element={
                  <ProtectedRoute allowPending>
                    <PendingApproval />
                  </ProtectedRoute>
                } />
                {/* Open to all authenticated users (including pending) */}
                <Route path="dashboard" element={
                  <ProtectedRoute allowPending>
                    <Home />
                  </ProtectedRoute>
                } />
                <Route path="me" element={
                  <ProtectedRoute allowPending>
                    <Me />
                  </ProtectedRoute>
                } />
                <Route path="work" element={
                  <ProtectedRoute allowPending>
                    <Work />
                  </ProtectedRoute>
                } />
                <Route path="help" element={
                  <ProtectedRoute allowPending>
                    <Help />
                  </ProtectedRoute>
                } />
                {/* The phone's old "More" tab is now Work. */}
                <Route path="more" element={<Navigate to="/work" replace />} />
                <Route path="inbox" element={
                  <ProtectedRoute>
                    <Inbox />
                  </ProtectedRoute>
                } />
                <Route path="operations" element={
                  <ProtectedRoute>
                    <Operations />
                  </ProtectedRoute>
                } />
                <Route path="people" element={
                  <Can permission="staff_record.view" all roles={['admin', 'hr']} redirect="/dashboard">
                    <People />
                  </Can>
                } />
                <Route path="admin" element={
                  <Can permission={["user.view", "audit_log.view", "bank_account.view"]} roles={['admin']} redirect="/dashboard">
                    <AdminHub />
                  </Can>
                } />
                <Route path="finance" element={<ProtectedRoute><FinanceIndex /></ProtectedRoute>} />
                <Route path="finance/overview" element={
                  <Can permission="financial_report.view" all roles={['admin']} redirect="/expenses">
                    <Dashboard />
                  </Can>
                } />
                {/* Open to a login that is still waiting: a password reset must work for them too. */}
                <Route path="security" element={
                  <ProtectedRoute allowPending>
                    <Security />
                  </ProtectedRoute>
                } />
                <Route path="my-profile" element={
                  <ProtectedRoute allowPending>
                    <MyProfile />
                  </ProtectedRoute>
                } />
                {/* Requires approved role (pending users → /pending-approval) */}
                <Route path="staff-portal" element={
                  <ProtectedRoute>
                    <StaffPortal />
                  </ProtectedRoute>
                } />
                <Route path="leave" element={
                  <Can permission="leave.edit" all roles={['admin']} redirect="/staff-portal?tab=leave">
                    <LeaveAdmin />
                  </Can>
                } />
                <Route path="calendar" element={
                  <ProtectedRoute>
                    <CompanyCalendar />
                  </ProtectedRoute>
                } />
                {/* Birthdays are now one layer of the company calendar. */}
                <Route path="birthdays" element={<Navigate to="/calendar" replace />} />
                {/* The KPI module was removed; an old link or bookmark goes home. */}
                <Route path="business/kpi" element={<Navigate to="/dashboard" replace />} />
                <Route path="my-payslip" element={
                  <ProtectedRoute>
                    <MyPayslip />
                  </ProtectedRoute>
                } />
                <Route path="business/inventory-requests" element={
                  <ProtectedRoute>
                    <InventoryRequests />
                  </ProtectedRoute>
                } />
                {/* Module-permission-gated routes */}
                <Route path="expenses" element={
                  <Can permission="expense.view" all module="budgets" redirect="/dashboard">
                    <Expenses />
                  </Can>
                } />
                <Route path="budgets" element={
                  <Can permission="expense.view" all module="budgets" redirect="/dashboard">
                    <Budgets />
                  </Can>
                } />
                <Route path="reports" element={
                  <Can permission="financial_report.view" all module="reports" redirect="/dashboard">
                    <Reports />
                  </Can>
                } />
                {/* The old business hub is now Operations. */}
                <Route path="business" element={<Navigate to="/operations" replace />} />
                <Route path="business/inventory" element={
                  <Can permission="item.view" module="inventory" redirect="/dashboard">
                    <Inventory />
                  </Can>
                } />
                <Route path="business/inventory/item/:skuId" element={
                  <Can permission="item.view" module="inventory" redirect="/dashboard">
                    <InventoryItem />
                  </Can>
                } />
                <Route path="business/production" element={
                  <Can permission="production.view" module="production" redirect="/dashboard">
                    <Production />
                  </Can>
                } />
                <Route path="business/yaji" element={
                  <Can permission={["yaji.view", "production.view"]} module="yaji" legacyAlso="production" redirect="/dashboard">
                    <Yaji />
                  </Can>
                } />
                {/* SKU Catalog consolidated into the single Inventory module */}
                <Route path="business/sku-management" element={<Navigate to="/business/inventory" replace />} />
                <Route path="business/payments" element={
                  <Can permission="receipt.view" module="sales" redirect="/dashboard">
                    <Payments />
                  </Can>
                } />
                <Route path="business/analytics" element={
                  <Can permission="stock_report.view" module="inventory" redirect="/dashboard">
                    <Analytics />
                  </Can>
                } />
                <Route path="business/catalogue" element={
                  <Can permission="item.view" module="inventory" redirect="/dashboard">
                    <Catalogue />
                  </Can>
                } />
                <Route path="business/suppliers" element={
                  <Can permission="supplier.view" roles={['admin', 'manager']} legacyAlso="inventory" redirect="/dashboard">
                    <Suppliers />
                  </Can>
                } />
                <Route path="business/customers" element={
                  <Can permission="customer.view" module="invoices" redirect="/dashboard">
                    <Customers />
                  </Can>
                } />
                {/* Off until Termii is connected: see src/config/features.ts */}
                <Route path="business/sms" element={SMS_ENABLED ? (
                  <Can permission="sms.view" module="sms" redirect="/dashboard">
                    <Sms />
                  </Can>
                ) : <Navigate to="/business/customers" replace />} />
                {/* :id opens that invoice over the list, so each invoice has its own link */}
                <Route path="business/invoices/:id?" element={
                  <Can permission="invoice.view" module="invoices" redirect="/dashboard">
                    <Invoices />
                  </Can>
                } />
                <Route path="business/finance" element={
                  <Can permission="journal.view" module="finance" redirect="/dashboard">
                    <Finance />
                  </Can>
                } />
                <Route path="business/bank-reconciliation" element={<Can permission="bank_reconciliation.view" module="finance" redirect="/dashboard"><BankReconciliation /></Can>} />
                {/* Role-gated routes */}
                <Route path="users" element={
                  <Can permission="user.view" roles={['admin']} redirect="/dashboard">
                    <UserManagement />
                  </Can>
                } />
                <Route path="department-permissions" element={<Navigate to="/users?tab=departments" replace />} />
                <Route path="company-files" element={
                  <Can permission={["company_settings.configure", "everything.view"]} roles={['admin']} redirect="/dashboard">
                    <CompanyFiles />
                  </Can>
                } />
                <Route path="bank-accounts" element={
                  <Can permission="bank_account.view" roles={['admin']} redirect="/dashboard">
                    <BankAccounts />
                  </Can>
                } />
                <Route path="messages" element={
                  <Can permission="company_settings.configure" roles={['admin']} redirect="/dashboard">
                    <Messages />
                  </Can>
                } />
                <Route path="accounting" element={
                  <Can permission="journal.view" roles={['admin']} redirect="/dashboard">
                    <Accounting />
                  </Can>
                } />
                <Route path="roles" element={
                  <Can permission="user.view" roles={['admin']} redirect="/dashboard">
                    <RolesAccess />
                  </Can>
                } />
                <Route path="audit-log" element={
                  <Can permission="audit_log.view" roles={['admin']} redirect="/dashboard">
                    <AuditLog />
                  </Can>
                } />
                <Route path="staff-reports" element={
                  <Can permission="expense.approve" roles={['admin']} redirect="/dashboard">
                    <StaffReportsAdmin />
                  </Can>
                } />
                <Route path="staff-profiles" element={
                  <Can permission="staff_record.view" all roles={['admin', 'hr']} redirect="/dashboard">
                    <StaffProfiles />
                  </Can>
                } />
                <Route path="njc-supplies" element={
                  <Can permission="invoice.view" all roles={['admin']} redirect="/dashboard">
                    <NJCSupplies />
                  </Can>
                } />
                <Route path="profit-loss" element={
                  <Can permission="financial_report.view" all roles={['admin']} redirect="/dashboard">
                    <ProfitLoss />
                  </Can>
                } />
                <Route path="payroll" element={
                  <Can permission="payroll.view" all roles={['admin']} redirect="/dashboard">
                    <Payroll />
                  </Can>
                } />
                <Route path="commission" element={
                  <Can permission="commission.view" all roles={['admin']} redirect="/dashboard">
                    <Commission />
                  </Can>
                } />
                {/* HR marks and submits; the page itself shows admin-only
                    approval controls to admins. */}
                <Route path="attendance" element={
                  <Can permission="attendance.create" feature="mark_attendance" redirect="/dashboard">
                    <Attendance />
                  </Can>
                } />
                <Route path="procurement" element={
                  <Can permission="purchase_order.view" roles={['admin', 'manager']} redirect="/dashboard">
                    <Procurement />
                  </Can>
                } />
                {/* Unknown address: say so inside the shell, with the menu still there.
                    ADD ALL CUSTOM ROUTES ABOVE THIS CATCH-ALL. */}
                <Route path="*" element={
                  <ProtectedRoute allowPending>
                    <NotFound />
                  </ProtectedRoute>
                } />
              </Route>
            </Routes>
            )}
            </Suspense>
          </BrowserRouter>
        </RoleProvider>
      </AuthProvider>
    </TooltipProvider>
    </QueryClientProvider>
  </ThemeProvider>
);

const SentryApp = Sentry.withErrorBoundary(App, {
  // The message is deliberately fixed. A thrown Error here carries whatever the
  // failing layer put in it — a PostgREST body with table and constraint names,
  // a bundler path, a minified frame — and none of that helps the person
  // looking at the screen. The real error goes to Sentry, which is where anyone
  // who can act on it is looking.
  fallback: ({ resetError }) => (
    <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-8 text-center">
      <div className="text-4xl">⚠️</div>
      <h1 className="text-2xl font-bold">Something went wrong</h1>
      <p className="text-muted-foreground max-w-md text-sm">
        An unexpected error occurred and has been reported. Try again, and if it
        keeps happening let an administrator know what you were doing.
      </p>
      <button
        onClick={resetError}
        className="px-4 py-2 bg-primary text-primary-foreground rounded-md text-sm font-medium hover:opacity-90"
      >
        Try Again
      </button>
    </div>
  ),
  showDialog: false,
});

export default SentryApp;
