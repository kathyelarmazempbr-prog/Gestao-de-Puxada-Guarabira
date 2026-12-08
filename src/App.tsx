import { useCallback, useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Building2,
  CalendarClock,
  ClipboardList,
  FileSpreadsheet,
  Gauge,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  PlusCircle,
  Radio,
  Search,
  Settings,
  Target,
  Truck,
  Upload,
  UserCheck,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import { AuthScreen } from './components/AuthScreen.tsx';
import { BrandLogo } from './components/BrandLogo.tsx';
import { PeriodFilterBar } from './components/PeriodFilterBar.tsx';
import { TripModal } from './components/TripModal.tsx';
import { testConnection } from './lib/firebase.ts';
import { resolveStandaloneFirebaseSession, setStandaloneActiveUser } from './services/firebaseClientAdapter.ts';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { DriverMobileApp } from './pages/DriverMobileApp.tsx';
import { DriverPerformancePage } from './pages/DriverPerformancePage.tsx';
import {
  DriversManagementPage,
  FactoriesManagementPage,
  VehiclesManagementPage,
} from './pages/EntitiesManagementPage.tsx';
import { FactoryAnalysisPage } from './pages/FactoryAnalysisPage.tsx';
import { GoalsPage } from './pages/GoalsPage.tsx';
import { ImportCenterPage } from './pages/ImportCenterPage.tsx';
import { LiveOperationsPage } from './pages/LiveOperationsPage.tsx';
import { MealsPage } from './pages/MealsPage.tsx';
import { MileagePage } from './pages/MileagePage.tsx';
import { OccurrencesPage } from './pages/OccurrencesPage.tsx';
import { PerformanceCenterPage } from './pages/PerformanceCenterPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SchedulingPage } from './pages/SchedulingPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { formatDateTime, TripsHistoryPage } from './pages/TripsHistoryPage.tsx';
import { VehicleAnalysisPage } from './pages/VehicleAnalysisPage.tsx';
import { api, setAuthToken, subscribeRealtimeSocket } from './services/api.ts';
import type { OperationalDataResponse } from './services/api.ts';
import { subscribeFirestoreRealtimeSignal } from './services/firestoreSync.ts';
import type { NavPageId, PeriodFilter, Trip, UserAccount } from './types.ts';
import { OCCURRENCE_TYPE_LABELS } from './utils/analytics.ts';
import { isTripActive, isTripTerminal } from './utils/liveOperations.ts';

interface MenuItem {
  id: NavPageId | 'register-trip';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  requiresWrite?: boolean;
}

const MENU_ITEMS: MenuItem[] = [
  { id: 'dashboard', label: 'Geral', icon: LayoutDashboard },
  { id: 'scheduling', label: 'Programação', icon: CalendarClock, requiresWrite: true },
  { id: 'performance-center', label: 'Indicadores', icon: BarChart3 },
  { id: 'trips', label: 'Histórico de Viagens', icon: ClipboardList },
  { id: 'meals', label: 'Refeições', icon: Utensils },
  { id: 'drivers', label: 'Motorista', icon: Users },
  { id: 'vehicles', label: 'Veículo', icon: Truck },
  { id: 'factories', label: 'Fábrica', icon: Building2 },
  { id: 'occurrences', label: 'Ocorrência', icon: AlertTriangle },
  { id: 'settings', label: 'Configuração', icon: Settings },
];

function getUserInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'US';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [bootstrapped, setBootstrapped] = useState(true);
  const [envPasscodeConfigured, setEnvPasscodeConfigured] = useState(false);
  const [standaloneFirebase, setStandaloneFirebase] = useState(false);
  const [user, setUser] = useState<UserAccount | null>(null);

  const [data, setData] = useState<OperationalDataResponse | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const [activePage, setActivePage] = useState<NavPageId>('dashboard');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [periodFilter, setPeriodFilter] = useState<PeriodFilter>({ preset: 'thisMonth' });
  const [globalSearch, setGlobalSearch] = useState('');
  const [notificationsOpen, setNotificationsOpen] = useState(false);

  const [tripModalOpen, setTripModalOpen] = useState(false);
  const [editingTrip, setEditingTrip] = useState<Trip | null>(null);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [selectedFactoryId, setSelectedFactoryId] = useState<string | null>(null);
  const [preselectedOccTrip, setPreselectedOccTrip] = useState<Trip | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [schedulingInitialAction, setSchedulingInitialAction] = useState<'new-trip' | 'new-timeoff' | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    setTimeout(() => {
      setToastMsg((curr) => (curr === msg ? null : curr));
    }, 4500);
  }, []);

  useEffect(() => {
    let active = true;
    testConnection().catch(() => false);
    api
      .getAuthStatus()
      .then(async (status) => {
        if (!active) return;
        setBootstrapped(status.bootstrapped);
        setEnvPasscodeConfigured(status.envPasscodeConfigured);
        setStandaloneFirebase(Boolean(status.standaloneFirebase));
        if (status.standaloneFirebase) {
          try {
            const session = await resolveStandaloneFirebaseSession();
            if (active && session?.user) {
              setAuthToken(session.token);
              setUser(session.user);
            }
          } catch {
            // Keep user on AuthScreen if no session is stored
          }
        }
        if (active) setAuthReady(true);
      })
      .catch(() => {
        if (active) setAuthReady(true);
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshData = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) {
      setLoadingData(true);
    }
    setDataError(null);
    try {
      const snapshot = await api.getData();
      setData(snapshot);
    } catch (err) {
      setDataError(err instanceof Error ? err.message : 'Erro ao carregar dados operacionais.');
    } finally {
      if (!opts?.silent) {
        setLoadingData(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    refreshData();

    const unsubWs = subscribeRealtimeSocket(
      () => {
        refreshData({ silent: true });
      },
      (connected) => setWsConnected(connected)
    );

    const unsubFs = subscribeFirestoreRealtimeSignal(
      user,
      () => {
        refreshData({ silent: true });
      },
      standaloneFirebase ? (connected) => setWsConnected(connected) : undefined
    );

    return () => {
      unsubWs();
      unsubFs();
    };
  }, [user, standaloneFirebase, refreshData]);

  function handleLogout() {
    setAuthToken(null);
    setStandaloneActiveUser(null);
    setUser(null);
    setData(null);
    setWsConnected(false);
    setBootstrapped(true);
  }

  const navigateToPage = useCallback(
    (pageId: NavPageId, options?: { openModal?: 'import' | 'new-trip' | 'new-timeoff' }) => {
      // 1. Immediately close active modals/popovers from previous tab to guarantee isolation
      setImportModalOpen(false);
      setTripModalOpen(false);
      setEditingTrip(null);
      setNotificationsOpen(false);
      setMobileMenuOpen(false);

      if (pageId !== 'driver-performance') setSelectedDriverId(null);
      if (pageId !== 'factory-analysis') setSelectedFactoryId(null);

      // 2. Set the target tab
      setActivePage(pageId);

      // 3. Dispatch requested modal strictly in its proper target tab
      if (options?.openModal === 'import') {
        if (pageId === 'trips') {
          setImportModalOpen(true);
        }
      } else if (options?.openModal === 'new-trip') {
        if (pageId === 'scheduling') {
          setSchedulingInitialAction('new-trip');
        }
      } else if (options?.openModal === 'new-timeoff') {
        if (pageId === 'scheduling') {
          setSchedulingInitialAction('new-timeoff');
        }
      }
    },
    []
  );

  // Strict boundary: whenever activePage changes, force-close any modal from other tabs
  useEffect(() => {
    setImportModalOpen(false);
    setTripModalOpen(false);
    setEditingTrip(null);
    setNotificationsOpen(false);
    if (activePage === 'import-center') {
      navigateToPage('trips', { openModal: 'import' });
    }
  }, [activePage, navigateToPage]);

  function handleMenuClick(id: MenuItem['id']) {
    setMobileMenuOpen(false);
    if (id === 'register-trip') {
      navigateToPage('scheduling', { openModal: 'new-trip' });
      return;
    }
    navigateToPage(id);
  }

  if (!authReady) {
    return (
      <div className="min-h-screen app-workspace-canvas flex items-center justify-center text-sm text-slate-300">
        Carregando plataforma...
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        bootstrapped={bootstrapped}
        envPasscodeConfigured={envPasscodeConfigured}
        onAuthenticated={(authenticatedUser) => {
          setUser(authenticatedUser);
          setBootstrapped(true);
        }}
      />
    );
  }

  if (user.role === 'MOTORISTA') {
    return (
      <DriverMobileApp
        user={user}
        data={data}
        loadingData={loadingData}
        wsConnected={wsConnected}
        onRefresh={() => refreshData({ silent: true })}
        onLogout={handleLogout}
      />
    );
  }

  const isAdmin = user.role === 'ADMINISTRADOR';
  const canCreateOrEditTrip =
    user.role === 'ADMINISTRADOR' || user.role === 'SUPERVISOR' || user.role === 'OPERADOR';
  const canDeleteTrip =
    user.role === 'ADMINISTRADOR' ||
    (user.role === 'OPERADOR' && Boolean(data?.settings.allowOperatorDelete));
  const activeLiveTripsCount = (data?.trips ?? []).filter((t) => isTripActive(t)).length;
  const adjustmentRequestsCount = (data?.trips ?? []).filter(
    (t) => !isTripTerminal(t) && Boolean(t.adjustmentRequestedAt)
  ).length;

  const visibleMenu = MENU_ITEMS.filter((item) => !item.requiresWrite || canCreateOrEditTrip);
  const activeMenuMeta = MENU_ITEMS.find((item) => item.id === activePage);
  const userInitials = getUserInitials(user.name);

  return (
    <div className="relative min-h-screen app-workspace-canvas text-slate-100 flex overflow-x-clip">
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-[#020612]/70 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Corporate Navy Sidebar */}
      <aside
        aria-label="Menu principal"
        className={`no-print fixed lg:sticky top-0 left-0 z-40 h-screen app-navy-panel text-slate-100 border-r border-blue-500/15 flex flex-col lg:transition-[width] lg:duration-200 shadow-2xl shadow-black/40 ${
          sidebarCollapsed ? 'lg:w-[74px]' : 'lg:w-[244px]'
        } ${
          mobileMenuOpen
            ? 'translate-x-0 w-[244px] visible pointer-events-auto transition-transform duration-200'
            : '-translate-x-full w-[244px] invisible pointer-events-none lg:visible lg:pointer-events-auto lg:translate-x-0'
        }`}
      >
        <div className="h-16 px-4 border-b border-blue-500/15 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo size="sm" />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <span className="block text-sm font-bold text-white truncate tracking-tight">
                  Puxada Pau Brasil
                </span>
                <span className="block text-[10px] font-semibold uppercase tracking-[0.12em] text-cyan-300 truncate">
                  Guarabira · PB
                </span>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
            className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-blue-500/15 transition-colors cursor-pointer"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Fechar menu"
            className="lg:hidden p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-blue-500/15"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto overflow-x-visible p-3 space-y-1">
          {visibleMenu.map((item) => {
            const Icon = item.icon;
            const isActive = item.id === activePage;
            return (
              <div key={item.id} className="relative group">
                <button
                  type="button"
                  onClick={() => handleMenuClick(item.id)}
                  aria-label={sidebarCollapsed ? item.label : undefined}
                  aria-current={isActive ? 'page' : undefined}
                  className={`w-full flex items-center gap-3 px-3 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    sidebarCollapsed ? 'lg:justify-center lg:px-0' : ''
                  } ${
                    isActive
                      ? 'bg-blue-600/20 text-white border border-blue-500/30'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 transition-colors ${
                      isActive ? 'text-blue-400' : 'text-slate-400 group-hover:text-slate-200'
                    }`}
                  />
                  {!sidebarCollapsed && (
                    <span className="flex-1 flex items-center justify-between gap-2 min-w-0">
                      <span className="truncate">{item.label}</span>
                      {item.id === 'scheduling' && adjustmentRequestsCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 font-mono text-[10px] font-bold shrink-0 tabular-nums">
                          {adjustmentRequestsCount}
                        </span>
                      )}
                    </span>
                  )}
                </button>

                {sidebarCollapsed && (
                  <span
                    role="tooltip"
                    className="hidden lg:group-hover:block pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2.5 z-50 px-2.5 py-1.5 rounded-md bg-[#0e1830] border border-white/10 text-[11px] font-medium text-white whitespace-nowrap shadow-xl"
                  >
                    {item.label}
                  </span>
                )}
              </div>
            );
          })}
        </nav>

        <div className="p-3 border-t border-blue-500/15 shrink-0">
          {!sidebarCollapsed ? (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-blue-950/50 border border-blue-500/20">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-gradient-to-br from-[#2563EB] to-[#06B6D4] flex items-center justify-center text-xs font-bold text-white shrink-0">
                  {userInitials}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">{user.name}</p>
                  <p className="text-[10px] font-mono text-cyan-300/85 truncate">{user.role}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                aria-label="Sair da plataforma"
                title="Sair"
                className="p-1.5 rounded-lg text-slate-300 hover:text-rose-300 hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Sair da plataforma"
              title="Sair"
              className="w-full flex justify-center p-2.5 rounded-xl text-slate-300 hover:text-rose-300 hover:bg-white/10 transition-colors cursor-pointer"
            >
              <LogOut className="h-4 w-4" />
            </button>
          )}
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="relative z-10 flex-1 min-w-0 flex flex-col">
        {/* Executive Compact Top Header (h-14) */}
        <header className="no-print sticky top-0 z-30 h-14 bg-[#070d1e]/90 backdrop-blur-md border-b border-white/[0.07] px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menu"
              className="lg:hidden p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/5 cursor-pointer"
            >
              <Menu className="h-5 w-5" />
            </button>
            <nav aria-label="Breadcrumb" className="min-w-0 flex items-center gap-2 text-xs">
              <span className="hidden sm:inline text-slate-400 font-medium truncate">
                Puxada Pau Brasil
              </span>
              <span className="hidden sm:inline text-slate-600" aria-hidden="true">/</span>
              <span className="text-sm font-semibold text-white tracking-tight truncate">
                {activeMenuMeta?.label ?? 'Geral'}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <div className="relative hidden md:block">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={globalSearch}
                onChange={(e) => {
                  setGlobalSearch(e.target.value);
                  if (e.target.value.trim() && activePage !== 'trips') {
                    setActivePage('trips');
                  }
                }}
                placeholder="Buscar viagem, motorista, placa..."
                aria-label="Busca global"
                className="w-48 xl:w-64 rounded-lg bg-[#0e1830] border border-white/10 pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder-slate-400 focus:border-blue-500 focus:outline-none transition-colors"
              />
            </div>

            <div className="relative shrink-0">
              <button
                type="button"
                onClick={() => setNotificationsOpen((v) => !v)}
                aria-label="Notificações operacionais"
                className="relative p-2 rounded-lg bg-[#0e1830] border border-white/10 text-slate-300 hover:text-white hover:border-blue-500/40 transition-colors cursor-pointer"
              >
                <Bell className="h-4 w-4" />
                {(data?.occurrences.length ?? 0) > 0 && (
                  <>
                    <span className="absolute -top-1 -right-1 h-4 min-w-[16px] px-1 rounded-full bg-amber-500 text-[10px] font-bold text-slate-950 flex items-center justify-center font-mono tabular-nums">
                      {data?.occurrences.length}
                    </span>
                    <span className="sr-only">{data?.occurrences.length} ocorrências</span>
                  </>
                )}
              </button>

              {notificationsOpen && (
                <div className="absolute right-0 mt-2 w-80 rounded-xl surface-card shadow-2xl p-4 z-50">
                  <div className="flex items-center justify-between mb-3 pb-2 border-b border-white/5">
                    <span className="text-xs font-bold text-white">Ocorrências Recentes</span>
                    <button
                      type="button"
                      onClick={() => setNotificationsOpen(false)}
                      aria-label="Fechar notificações"
                      className="text-slate-400 hover:text-white cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  {!data || data.occurrences.length === 0 ? (
                    <p className="text-xs text-slate-400 py-3 text-center">
                      Nenhuma ocorrência registrada no momento.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                      {data.occurrences.slice(0, 5).map((occ) => (
                        <div key={occ.id} className="rounded-lg bg-[#0a1224] border border-white/5 p-2.5 text-xs">
                          <div className="flex justify-between items-center text-amber-300 font-semibold mb-1">
                            <span>{OCCURRENCE_TYPE_LABELS[occ.type]}</span>
                            <span className="font-mono text-slate-400 text-[11px] tabular-nums">#{occ.tripNumber}</span>
                          </div>
                          <p className="text-slate-300 line-clamp-2 leading-relaxed">{occ.description}</p>
                          <p className="text-[10px] text-slate-400 mt-1 font-mono tabular-nums">{formatDateTime(occ.date)}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {canCreateOrEditTrip && (
              <button
                type="button"
                onClick={() => {
                  navigateToPage('scheduling', { openModal: 'new-trip' });
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="h-4 w-4" />
                <span>Nova Viagem</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => navigateToPage('settings')}
              title={`${user.name} (${user.role})`}
              aria-label={`Perfil de ${user.name}`}
              className="hidden sm:flex h-8 w-8 rounded-lg bg-blue-600/20 border border-blue-500/30 text-blue-300 items-center justify-center text-xs font-bold shrink-0 cursor-pointer hover:bg-blue-600/30 transition-colors"
            >
              {userInitials}
            </button>
          </div>
        </header>

        {/* Full-Width Spacious Viewport */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 lg:py-7 w-full max-w-[1680px] mx-auto">
          {toastMsg && (
            <div
              role="status"
              className="mb-6 rounded-xl bg-cyan-500/15 border border-cyan-400/35 px-4 py-3 text-sm text-cyan-100 flex items-center justify-between shadow-lg"
            >
              <span className="font-medium">{toastMsg}</span>
              <button
                type="button"
                onClick={() => setToastMsg(null)}
                aria-label="Fechar aviso"
                className="text-cyan-200 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}

          {dataError && (
            <div
              role="alert"
              className="mb-6 rounded-xl bg-rose-500/15 border border-rose-400/35 px-4 py-3 text-sm text-rose-200"
            >
              {dataError}
            </div>
          )}

          {loadingData && !data ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="h-40 rounded-2xl surface-card opacity-60" />
              ))}
            </div>
          ) : data ? (
            <motion.div
              key={activePage}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            >
              {activePage === 'dashboard' && (
                <DashboardPage
                  trips={data.trips}
                  drivers={data.drivers}
                  factories={data.factories}
                  vehicles={data.vehicles}
                  occurrences={data.occurrences}
                  mileageLogs={data.mileageLogs ?? []}
                  mealExpenses={data.mealExpenses ?? []}
                  goals={data.goals ?? []}
                  kpiDefinitions={data.settings.kpiDefinitions ?? []}
                  delayAlertHours={data.settings.tripDelayAlertHours ?? 12}
                  periodFilter={periodFilter}
                  canCreateTrip={canCreateOrEditTrip}
                  isAdmin={isAdmin}
                  onTripUpdated={() => refreshData({ silent: true })}
                  onPeriodFilterChange={setPeriodFilter}
                  onOpenNewTrip={() => {
                    navigateToPage('scheduling', { openModal: 'new-trip' });
                  }}
                  onNavigate={navigateToPage}
                  onSelectDriver={(id) => setSelectedDriverId(id)}
                  onSelectFactory={(id) => setSelectedFactoryId(id)}
                />
              )}

              {activePage === 'live-operations' && (
                <LiveOperationsPage
                  trips={data.trips}
                  drivers={data.drivers}
                  vehicles={data.vehicles}
                  occurrences={data.occurrences}
                  timeOffs={data.timeOffs ?? []}
                  settings={data.settings}
                  isAdmin={isAdmin}
                  wsConnected={wsConnected}
                  onRefresh={() => refreshData()}
                  onTripUpdated={() => refreshData({ silent: true })}
                  onOpenScheduling={
                    canCreateOrEditTrip ? () => navigateToPage('scheduling') : undefined
                  }
                />
              )}

              {activePage === 'scheduling' && canCreateOrEditTrip && (
                <SchedulingPage
                  trips={data.trips}
                  timeOffs={data.timeOffs ?? []}
                  drivers={data.drivers}
                  factories={data.factories}
                  vehicles={data.vehicles}
                  currentUser={user}
                  allowSimultaneousDriverTrips={Boolean(data.settings.allowSimultaneousDriverTrips)}
                  onRefresh={() => refreshData()}
                  onToast={showToast}
                  initialAction={schedulingInitialAction}
                  onClearInitialAction={() => setSchedulingInitialAction(null)}
                />
              )}

              {activePage === 'performance-center' && (
                <PerformanceCenterPage
                  trips={data.trips}
                  drivers={data.drivers}
                  factories={data.factories}
                  vehicles={data.vehicles}
                  settings={data.settings}
                  isAdmin={isAdmin}
                  periodFilter={periodFilter}
                  onPeriodFilterChange={setPeriodFilter}
                  onSettingsUpdated={refreshData}
                />
              )}

              {activePage === 'trips' && (
                <>
                  <TripsHistoryPage
                    trips={data.trips}
                    drivers={data.drivers}
                    factories={data.factories}
                    vehicles={data.vehicles}
                    occurrences={data.occurrences}
                    periodFilter={periodFilter}
                    globalSearch={globalSearch}
                    canEdit={canCreateOrEditTrip}
                    canDelete={canDeleteTrip}
                    isAdmin={isAdmin}
                    delayAlertHours={data.settings.tripDelayAlertHours ?? 12}
                    onEditTrip={(trip) => {
                      setEditingTrip(trip);
                      setTripModalOpen(true);
                    }}
                    onRegisterOccurrence={(trip) => {
                      setPreselectedOccTrip(trip);
                      navigateToPage('occurrences');
                    }}
                    onTripUpdated={() => refreshData({ silent: true })}
                    onDeleted={() => {
                      showToast('Viagem excluída. Indicadores recalculados.');
                      refreshData();
                    }}
                    onOpenImport={isAdmin ? () => setImportModalOpen(true) : undefined}
                    onShowAllPeriods={() => setPeriodFilter({ preset: 'all' })}
                  />

                  {/* Central de Importação EXCLUSIVA da aba Histórico de Viagens */}
                  {importModalOpen && isAdmin && (
                    <div
                      className="fixed inset-0 z-50 bg-[#020612]/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
                      role="dialog"
                      aria-modal="true"
                      aria-label="Central de Importação de Planilhas"
                    >
                      <div className="surface-card rounded-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto p-6 relative border border-cyan-500/30 shadow-2xl">
                        <div className="flex items-center justify-between mb-4 border-b border-cyan-500/20 pb-3">
                          <div>
                            <h2 className="text-base font-bold text-white flex items-center gap-2">
                              <Upload className="h-4 w-4 text-cyan-400" />
                              Central de Importação de Planilhas (Excel / CSV)
                            </h2>
                            <p className="text-xs text-slate-400 mt-0.5">
                              Histórico de Viagens &bull; Puxada Pau Brasil Guarabira
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setImportModalOpen(false)}
                            aria-label="Fechar central de importação"
                            className="text-slate-400 hover:text-white cursor-pointer p-1.5 rounded-lg bg-white/5 hover:bg-white/10 transition-colors"
                          >
                            <X className="h-5 w-5" />
                          </button>
                        </div>
                        <ImportCenterPage
                          importBatches={data?.importBatches ?? []}
                          trips={data?.trips ?? []}
                          userRole={user.role}
                          onRefreshData={async () => {
                            await refreshData();
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Edição de Viagem Histórica EXCLUSIVA de Histórico de Viagens */}
                  {tripModalOpen && (
                    <TripModal
                      open={tripModalOpen}
                      editingTrip={editingTrip}
                      drivers={data.drivers}
                      factories={data.factories}
                      vehicles={data.vehicles}
                      allTrips={data.trips}
                      existingTripCount={data.trips.length}
                      requiredTripFields={data.settings.requiredTripFields ?? []}
                      onClose={() => {
                        setTripModalOpen(false);
                        setEditingTrip(null);
                      }}
                      onSaved={(savedTrip, isEdit) => {
                        setTripModalOpen(false);
                        setEditingTrip(null);
                        showToast(
                          isEdit
                            ? `Viagem #${savedTrip.tripNumber} atualizada com sucesso. Indicadores recalculados.`
                            : `Viagem #${savedTrip.tripNumber} registrada com sucesso. Dashboards atualizados.`
                        );
                        refreshData();
                      }}
                    />
                  )}
                </>
              )}

              {activePage === 'mileage' && (
                <MileagePage
                  mileageLogs={data.mileageLogs ?? []}
                  drivers={data.drivers}
                  vehicles={data.vehicles}
                  trips={data.trips}
                  userRole={user.role}
                  onRefreshData={() => refreshData()}
                />
              )}

              {activePage === 'meals' && (
                <MealsPage
                  mealExpenses={data.mealExpenses ?? []}
                  drivers={data.drivers}
                  trips={data.trips}
                  userRole={user.role}
                  onRefreshData={() => refreshData()}
                />
              )}

              {activePage === 'goals' && (
                <GoalsPage
                  goals={data.goals ?? []}
                  drivers={data.drivers}
                  factories={data.factories}
                  trips={data.trips}
                  mileageLogs={data.mileageLogs ?? []}
                  mealExpenses={data.mealExpenses ?? []}
                  kpiDefinitions={data.settings.kpiDefinitions ?? []}
                  userRole={user.role}
                  onRefreshData={() => refreshData()}
                />
              )}

              {activePage === 'import-center' && (
                <div className="surface-card rounded-2xl p-8 text-center text-slate-300">
                  Redirecionando para Central de Importação em Histórico de Viagens...
                </div>
              )}

              {activePage === 'driver-performance' && (
                <DriverPerformancePage
                  drivers={data.drivers}
                  trips={data.trips}
                  factories={data.factories}
                  vehicles={data.vehicles}
                  occurrences={data.occurrences}
                  periodFilter={periodFilter}
                  selectedDriverId={selectedDriverId}
                  onSelectDriver={setSelectedDriverId}
                />
              )}

              {activePage === 'factory-analysis' && (
                <FactoryAnalysisPage
                  factories={data.factories}
                  trips={data.trips}
                  periodFilter={periodFilter}
                  selectedFactoryId={selectedFactoryId}
                  onSelectFactory={setSelectedFactoryId}
                />
              )}

              {activePage === 'vehicle-analysis' && (
                <VehicleAnalysisPage
                  vehicles={data.vehicles}
                  trips={data.trips}
                  periodFilter={periodFilter}
                />
              )}

              {activePage === 'drivers' && (
                <DriversManagementPage
                  drivers={data.drivers}
                  trips={data.trips}
                  factories={data.factories}
                  vehicles={data.vehicles}
                  canManage={isAdmin}
                  onChanged={refreshData}
                  onOpenProfile={(driverId) => {
                    setSelectedDriverId(driverId);
                    navigateToPage('driver-performance');
                  }}
                />
              )}

              {activePage === 'factories' && (
                <FactoriesManagementPage
                  factories={data.factories}
                  trips={data.trips}
                  canManage={isAdmin}
                  onChanged={refreshData}
                  onOpenAnalysis={(factoryId) => {
                    setSelectedFactoryId(factoryId);
                    navigateToPage('factory-analysis');
                  }}
                />
              )}

              {activePage === 'vehicles' && (
                <VehiclesManagementPage
                  vehicles={data.vehicles}
                  trips={data.trips}
                  canManage={isAdmin}
                  onChanged={refreshData}
                />
              )}

              {activePage === 'occurrences' && (
                <OccurrencesPage
                  occurrences={data.occurrences}
                  trips={data.trips}
                  canCreate={canCreateOrEditTrip}
                  canDelete={isAdmin}
                  preselectedTrip={preselectedOccTrip}
                  onClearPreselectedTrip={() => setPreselectedOccTrip(null)}
                  onChanged={refreshData}
                />
              )}

              {activePage === 'reports' && (
                <ReportsPage
                  trips={data.trips}
                  drivers={data.drivers}
                  factories={data.factories}
                  vehicles={data.vehicles}
                  occurrences={data.occurrences}
                  mileageLogs={data.mileageLogs ?? []}
                  mealExpenses={data.mealExpenses ?? []}
                  periodFilter={periodFilter}
                />
              )}

              {activePage === 'settings' && (
                <SettingsPage
                  currentUser={user}
                  settings={data.settings}
                  users={data.users}
                  drivers={data.drivers}
                  auditLogs={data.auditLogs}
                  onChanged={refreshData}
                  onOpenImport={isAdmin ? () => navigateToPage('trips', { openModal: 'import' }) : undefined}
                />
              )}
            </motion.div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
