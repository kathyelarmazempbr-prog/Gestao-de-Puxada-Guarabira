import { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpDown,
  ArrowUpRight,
  Award,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronRight,
  Clock,
  ExternalLink,
  Filter,
  Gauge,
  Plus,
  Radio,
  RotateCcw,
  Route,
  Target,
  TrendingUp,
  Truck,
  Users,
  Utensils,
} from 'lucide-react';
import { AnimatedNumber } from '../components/AnimatedNumber.tsx';
import {
  FactoryMonthlyMatrixChart,
  HorizontalBarChart,
  MonthlyTrendChart,
  ParticipationDonutChart,
} from '../components/Charts.tsx';
import { TripStatusBadge } from '../components/StatusBadge.tsx';
import { TripTimelineModal } from '../components/TripTimelineModal.tsx';
import type {
  Driver,
  Factory,
  GoalConfig,
  KpiDefinition,
  MealRecord,
  MileageRecord,
  NavPageId,
  Occurrence,
  PeriodFilter,
  PeriodPreset,
  Trip,
  TripStatus,
  Vehicle,
} from '../types.ts';
import {
  compareMonths,
  computeDashboardKpis,
  computeDriverPerformance,
  computeFactoryAnalysis,
  computeMonthlyEvolution,
  computeTripMetrics,
  computeVehicleAnalysis,
  filterTripsByPeriod,
  formatDurationHours,
  formatMonthLabel,
  getPeriodRange,
  INSUFFICIENT_DATA_LABEL,
  isDateInRange,
  PERIOD_PRESET_LABELS,
} from '../utils/analytics.ts';
import { formatKpiHours } from '../utils/kpiEngine.ts';
import { isTripActive, STEP_METADATA } from '../utils/liveOperations.ts';
import {
  computeExecutiveOverview,
  filterTripsByStatusCategory,
  isTripDelayed,
} from '../utils/logisticsModules.ts';
import { formatTripScheduleDisplay } from '../utils/scheduling.ts';

export interface DashboardPageProps {
  trips: Trip[];
  drivers: Driver[];
  factories: Factory[];
  vehicles: Vehicle[];
  occurrences: Occurrence[];
  mileageLogs?: MileageRecord[];
  mealExpenses?: MealRecord[];
  goals?: GoalConfig[];
  kpiDefinitions?: KpiDefinition[];
  delayAlertHours?: number;
  periodFilter: PeriodFilter;
  canCreateTrip: boolean;
  isAdmin?: boolean;
  onTripUpdated?: () => void;
  onPeriodFilterChange?: (filter: PeriodFilter) => void;
  onOpenNewTrip: () => void;
  onNavigate: (page: NavPageId) => void;
  onSelectDriver: (driverId: string) => void;
  onSelectFactory: (factoryId: string) => void;
}

function getRecentMonthOptions(): Array<{ value: string; label: string }> {
  const now = new Date();
  const names = [
    'Janeiro',
    'Fevereiro',
    'Março',
    'Abril',
    'Maio',
    'Junho',
    'Julho',
    'Agosto',
    'Setembro',
    'Outubro',
    'Novembro',
    'Dezembro',
  ];
  const opts: Array<{ value: string; label: string }> = [];
  for (let i = 0; i < 12; i++) {
    const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    opts.push({ value: key, label: `${names[dt.getMonth()]} / ${dt.getFullYear()}` });
  }
  return opts;
}

function formatDateTimeShort(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getLastMovementInfo(trip: Trip): { label: string; timestamp?: string } {
  if (trip.events && trip.events.length > 0) {
    const sorted = [...trip.events].sort((a, b) => (b.recordedAt || '').localeCompare(a.recordedAt || ''));
    const latest = sorted[0];
    const stepDef = STEP_METADATA[latest.step];
    const stepLabel = stepDef ? stepDef.label : latest.label || latest.step;
    return { label: stepLabel, timestamp: latest.recordedAt };
  }
  if (trip.returnDate) return { label: 'Chegada à Revenda', timestamp: trip.returnDate };
  if (trip.factoryDepartureDate) return { label: 'Saída da Fábrica', timestamp: trip.factoryDepartureDate };
  if (trip.unloadingStartDate) return { label: 'Entrada no Carregamento', timestamp: trip.unloadingStartDate };
  if (trip.arrivalDate) return { label: 'Chegada à Fábrica', timestamp: trip.arrivalDate };
  if (trip.departureDate) return { label: 'Saída da Revenda', timestamp: trip.departureDate };
  if (trip.assumedAt) return { label: 'Viagem Assumida', timestamp: trip.assumedAt };
  if (trip.agendamentoDateTime) return { label: 'Agendamento', timestamp: trip.agendamentoDateTime };
  return { label: 'Programada', timestamp: trip.createdAt };
}

export function DashboardPage({
  trips,
  drivers,
  factories,
  vehicles,
  occurrences,
  mileageLogs = [],
  mealExpenses = [],
  goals = [],
  kpiDefinitions = [],
  delayAlertHours = 12,
  periodFilter,
  canCreateTrip,
  isAdmin = false,
  onTripUpdated,
  onPeriodFilterChange,
  onOpenNewTrip,
  onNavigate,
  onSelectDriver,
  onSelectFactory,
}: DashboardPageProps) {
  // Horizon and Donut visual modes
  const [monthlyHorizon, setMonthlyHorizon] = useState<6 | 12>(6);
  const [monthlyChartMode, setMonthlyChartMode] = useState<'trend' | 'matrix'>('trend');
  const [donutCategory, setDonutCategory] = useState<'status' | 'factories' | 'drivers'>('status');
  const [driverSortOrder, setDriverSortOrder] = useState<'desc' | 'asc'>('desc');

  // Modal Timeline State
  const [selectedTripForTimeline, setSelectedTripForTimeline] = useState<Trip | null>(null);

  // Month comparison options
  const monthOptions = useMemo(() => getRecentMonthOptions(), []);
  const [monthA, setMonthA] = useState(monthOptions[1]?.value ?? monthOptions[0].value);
  const [monthB, setMonthB] = useState(monthOptions[0].value);

  // Filters state
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [originFilter, setOriginFilter] = useState<'ALL' | 'PLATAFORMA' | 'IMPORTACAO'>('ALL');
  const [driverFilter, setDriverFilter] = useState<string>('ALL');
  const [factoryFilter, setFactoryFilter] = useState<string>('ALL');
  const [vehicleFilter, setVehicleFilter] = useState<string>('ALL');

  const nowMs = useMemo(() => Date.now(), []);

  // Filter trips by entity scope, origin and status
  const scopedTrips = useMemo(() => {
    const entityScoped = trips.filter((t) => {
      if (originFilter === 'IMPORTACAO' && t.dataOrigin !== 'IMPORTACAO') return false;
      if (originFilter === 'PLATAFORMA' && t.dataOrigin === 'IMPORTACAO') return false;
      if (driverFilter !== 'ALL' && t.driverId !== driverFilter) return false;
      if (factoryFilter !== 'ALL' && t.factoryId !== factoryFilter) return false;
      if (vehicleFilter !== 'ALL' && t.vehicleId !== vehicleFilter) return false;
      return true;
    });

    if (statusFilter === 'ALL') return entityScoped;
    if (statusFilter === 'DELAYED') {
      return entityScoped.filter((t) => isTripDelayed(t, nowMs, delayAlertHours));
    }
    if (statusFilter === 'ACTIVE') {
      return entityScoped.filter((t) => isTripActive(t) && !isTripDelayed(t, nowMs, delayAlertHours));
    }
    return filterTripsByStatusCategory(entityScoped, statusFilter);
  }, [trips, originFilter, driverFilter, factoryFilter, vehicleFilter, statusFilter, nowMs, delayAlertHours]);

  const scopedMileageLogs = useMemo(() => {
    return mileageLogs.filter((m) => {
      if (driverFilter !== 'ALL' && m.driverId !== driverFilter) return false;
      if (vehicleFilter !== 'ALL' && m.vehicleId !== vehicleFilter) return false;
      return true;
    });
  }, [mileageLogs, driverFilter, vehicleFilter]);

  const scopedMealExpenses = useMemo(() => {
    return mealExpenses.filter((m) => {
      if (driverFilter !== 'ALL' && m.driverId !== driverFilter) return false;
      return true;
    });
  }, [mealExpenses, driverFilter]);

  const scopedDriversForGoals = useMemo(() => {
    if (driverFilter === 'ALL') return drivers;
    return drivers.filter((d) => d.id === driverFilter);
  }, [drivers, driverFilter]);

  // Executive Overview calculations
  const executiveOverview = useMemo(
    () =>
      computeExecutiveOverview({
        trips: scopedTrips,
        drivers: scopedDriversForGoals,
        mileageLogs: scopedMileageLogs,
        mealExpenses: scopedMealExpenses,
        goals,
        definitions: kpiDefinitions,
        period: periodFilter,
        delayAlertHours,
      }),
    [
      scopedTrips,
      scopedDriversForGoals,
      scopedMileageLogs,
      scopedMealExpenses,
      goals,
      kpiDefinitions,
      periodFilter,
      delayAlertHours,
    ]
  );

  const kpis = useMemo(
    () => computeDashboardKpis(scopedTrips, drivers, factories, vehicles, periodFilter),
    [scopedTrips, drivers, factories, vehicles, periodFilter]
  );

  // Trips strictly in active selected period
  const periodTrips = useMemo(
    () => filterTripsByPeriod(scopedTrips, periodFilter, new Date(), true),
    [scopedTrips, periodFilter]
  );

  // Mutually Exclusive Trip Classification:
  // Each non-cancelled trip belongs to EXACTLY ONE category:
  // 1. Concluídas: status === 'CONCLUIDA'
  // 2. Atrasadas: not concluded & delayed via isTripDelayed
  // 3. Em Rota: not concluded, not delayed, isTripActive
  // 4. Programadas: not concluded, not delayed, not en route (scheduled / assumed / awaiting start)
  const categorizedTrips = useMemo(() => {
    const concluidas: Trip[] = [];
    const atrasadas: Trip[] = [];
    const emRota: Trip[] = [];
    const programadas: Trip[] = [];
    const canceladas: Trip[] = [];

    for (const t of periodTrips) {
      if (t.status === 'CANCELADA') {
        canceladas.push(t);
      } else if (t.status === 'CONCLUIDA') {
        concluidas.push(t);
      } else if (isTripDelayed(t, nowMs, delayAlertHours)) {
        atrasadas.push(t);
      } else if (isTripActive(t)) {
        emRota.push(t);
      } else {
        programadas.push(t);
      }
    }

    return { concluidas, atrasadas, emRota, programadas, canceladas };
  }, [periodTrips, nowMs, delayAlertHours]);

  // Active Alerts count in period (occurrences + delayed trips)
  const periodOccurrences = useMemo(() => {
    const range = getPeriodRange(periodFilter, new Date());
    return occurrences.filter((o) => isDateInRange(o.date, range));
  }, [occurrences, periodFilter]);

  const totalActiveAlerts = periodOccurrences.length + categorizedTrips.atrasadas.length;

  const liveActiveTripsCount = useMemo(
    () => scopedTrips.filter((t) => isTripActive(t)).length,
    [scopedTrips]
  );

  // Performance entities
  const driverStats = useMemo(() => {
    const stats = computeDriverPerformance(drivers, scopedTrips, factories, vehicles, periodFilter);
    return [...stats].sort((a, b) => {
      if (driverSortOrder === 'desc') {
        return b.tripsInPeriod - a.tripsInPeriod;
      }
      return a.tripsInPeriod - b.tripsInPeriod;
    });
  }, [drivers, scopedTrips, factories, vehicles, periodFilter, driverSortOrder]);

  const factoryStats = useMemo(
    () => computeFactoryAnalysis(factories, scopedTrips, periodFilter),
    [factories, scopedTrips, periodFilter]
  );

  const vehicleStats = useMemo(
    () => computeVehicleAnalysis(vehicles, scopedTrips, periodFilter),
    [vehicles, scopedTrips, periodFilter]
  );

  // Monthly Evolution with selectable horizon (6 or 12 months)
  const monthlySeries = useMemo(() => {
    const series = computeMonthlyEvolution(scopedTrips, factories, monthlyHorizon);
    return series.slice(-monthlyHorizon);
  }, [scopedTrips, factories, monthlyHorizon]);

  // Month-over-Month (MoM) growth / reduction comparison
  const momGrowth = useMemo(() => {
    if (monthlySeries.length < 2) return null;
    const current = monthlySeries[monthlySeries.length - 1];
    const previous = monthlySeries[monthlySeries.length - 2];
    const diff = current.total - previous.total;
    const pct =
      previous.total > 0
        ? Number(((diff / previous.total) * 100).toFixed(1))
        : current.total > 0
        ? 100
        : 0;
    return { current, previous, diff, pct };
  }, [monthlySeries]);

  // Recent trips sorted by latest movement (descending)
  const recentTripsSorted = useMemo(() => {
    return [...periodTrips]
      .sort((a, b) => {
        const timeA = getLastMovementInfo(a).timestamp || a.departureDate || a.createdAt;
        const timeB = getLastMovementInfo(b).timestamp || b.departureDate || b.createdAt;
        return timeB.localeCompare(timeA);
      })
      .slice(0, 10);
  }, [periodTrips]);

  // Period comparison (Month A vs Month B)
  const comparison = useMemo(
    () => compareMonths(scopedTrips, drivers, factories, monthA, monthB),
    [scopedTrips, drivers, factories, monthA, monthB]
  );

  // Donut chart items depending on active toggle
  const donutItems = useMemo(() => {
    if (donutCategory === 'status') {
      const total =
        categorizedTrips.concluidas.length +
        categorizedTrips.emRota.length +
        categorizedTrips.atrasadas.length +
        categorizedTrips.programadas.length;
      if (total === 0) return [];
      const calcPct = (v: number) => Number(((v / total) * 100).toFixed(1));
      return [
        {
          id: 'concluidas',
          label: 'Concluídas',
          value: categorizedTrips.concluidas.length,
          pct: calcPct(categorizedTrips.concluidas.length),
        },
        {
          id: 'emRota',
          label: 'Em Rota',
          value: categorizedTrips.emRota.length,
          pct: calcPct(categorizedTrips.emRota.length),
        },
        {
          id: 'atrasadas',
          label: 'Atrasadas',
          value: categorizedTrips.atrasadas.length,
          pct: calcPct(categorizedTrips.atrasadas.length),
        },
        {
          id: 'programadas',
          label: 'Programadas',
          value: categorizedTrips.programadas.length,
          pct: calcPct(categorizedTrips.programadas.length),
        },
      ];
    }

    if (donutCategory === 'factories') {
      return factoryStats.map((f) => ({
        id: f.factory.id,
        label: `${f.factory.code} · ${f.factory.name}`,
        value: f.tripsInPeriod,
        pct: f.participationPct,
      }));
    }

    // drivers
    return driverStats.map((d) => ({
      id: d.driver.id,
      label: `${d.driver.code} · ${d.driver.name.split(' ').slice(0, 2).join(' ')}`,
      value: d.tripsInPeriod,
      pct: d.participationPct,
    }));
  }, [donutCategory, categorizedTrips, factoryStats, driverStats]);

  const maxDriverTrips = Math.max(1, ...driverStats.map((d) => d.tripsInPeriod));
  const maxVehicleTrips = Math.max(1, ...vehicleStats.map((v) => v.tripsInPeriod));
  const maxFactoryTrips = Math.max(1, ...factoryStats.map((f) => f.tripsInPeriod));

  const hasActiveFilters =
    statusFilter !== 'ALL' ||
    originFilter !== 'ALL' ||
    driverFilter !== 'ALL' ||
    factoryFilter !== 'ALL' ||
    vehicleFilter !== 'ALL';

  return (
    <div className="space-y-7">
      {/* =========================================================================
          PAGE HEADER & OPERATIONAL CONTEXT
      ========================================================================= */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-blue-400 font-semibold tracking-wider uppercase">
            <span>Inteligência Logística</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span>Pau Brasil Guarabira</span>
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">
            Painel Executivo da Operação
          </h2>
          <div className="flex items-center gap-2 text-xs text-slate-400 mt-1">
            <span>Visão integrada de produtividade e frotas</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span>Período: <strong className="text-slate-200 font-medium">{PERIOD_PRESET_LABELS[periodFilter.preset]}</strong></span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {liveActiveTripsCount > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('scheduling')}
              className="inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold text-cyan-200 bg-cyan-950/40 hover:bg-cyan-950/60 border border-cyan-500/30 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              <Radio className="h-3.5 w-3.5 text-cyan-400" />
              <span>{liveActiveTripsCount} {liveActiveTripsCount === 1 ? 'viagem em rota' : 'viagens em rota'}</span>
            </button>
          )}

          {canCreateTrip && (
            <button
              type="button"
              onClick={onOpenNewTrip}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg shadow-sm transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>Nova Viagem</span>
            </button>
          )}
        </div>
      </div>

      {/* =========================================================================
          BARRA DE FILTROS EXECUTIVOS (Single Authority on Page)
      ========================================================================= */}
      <div className="surface-card rounded-xl p-3.5 border border-white/[0.08] shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs flex-1">
            <span className="inline-flex items-center gap-1.5 font-semibold text-slate-400 px-1">
              <Filter className="h-3.5 w-3.5 text-blue-400" /> Filtros:
            </span>

            {/* Período Preset Quick Selector */}
            {onPeriodFilterChange && (
              <select
                aria-label="Filtrar por período"
                value={periodFilter.preset}
                onChange={(e) =>
                  onPeriodFilterChange({
                    preset: e.target.value as PeriodPreset,
                  })
                }
                className="rounded-lg bg-[#070d1e] border border-white/10 px-2.5 py-1.5 text-blue-300 font-semibold focus:border-blue-500 focus:outline-none cursor-pointer"
              >
                <option value="today">Hoje</option>
                <option value="last7">Últimos 7 dias</option>
                <option value="last15">Últimos 15 dias</option>
                <option value="thisMonth">Mês atual</option>
                <option value="lastMonth">Mês anterior</option>
                <option value="last3Months">Últimos 3 meses</option>
                <option value="thisYear">Este ano</option>
                <option value="all">Todo o período</option>
              </select>
            )}

            {/* Origem Filter */}
            <select
              aria-label="Filtrar painel por origem"
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value as 'ALL' | 'PLATAFORMA' | 'IMPORTACAO')}
              className="rounded-lg bg-[#070d1e] border border-white/10 px-2.5 py-1.5 text-slate-200 focus:border-blue-500 focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todas as Origens</option>
              <option value="PLATAFORMA">Plataforma (Tempo Real + Manual)</option>
              <option value="IMPORTACAO">Planilhas Importadas</option>
            </select>

            {/* Status Filter */}
            <select
              aria-label="Filtrar painel por status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg bg-[#070d1e] border border-white/10 px-2.5 py-1.5 text-slate-200 focus:border-blue-500 focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todos os Status</option>
              <option value="CONCLUIDA">Concluídas</option>
              <option value="ACTIVE">Em Rota</option>
              <option value="DELAYED">Atrasadas</option>
              <option value="PROGRAMADA">Programadas</option>
              <option value="CANCELADA">Canceladas</option>
            </select>

            {/* Driver Filter */}
            <select
              aria-label="Filtrar painel por motorista"
              value={driverFilter}
              onChange={(e) => setDriverFilter(e.target.value)}
              className="rounded-lg bg-[#070d1e] border border-white/10 px-2.5 py-1.5 text-slate-200 focus:border-blue-500 focus:outline-none cursor-pointer max-w-[180px] truncate"
            >
              <option value="ALL">Todos os Motoristas</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.code} — {d.name}
                </option>
              ))}
            </select>

            {/* Factory Filter */}
            <select
              aria-label="Filtrar painel por fábrica"
              value={factoryFilter}
              onChange={(e) => setFactoryFilter(e.target.value)}
              className="rounded-lg bg-[#070d1e] border border-white/10 px-2.5 py-1.5 text-slate-200 focus:border-blue-500 focus:outline-none cursor-pointer max-w-[180px] truncate"
            >
              <option value="ALL">Todas as Fábricas</option>
              {factories.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.code} — {f.name} ({f.uf})
                </option>
              ))}
            </select>

            {/* Vehicle Filter */}
            <select
              aria-label="Filtrar painel por veículo"
              value={vehicleFilter}
              onChange={(e) => setVehicleFilter(e.target.value)}
              className="rounded-lg bg-[#070d1e] border border-white/10 px-2.5 py-1.5 text-slate-200 focus:border-blue-500 focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todos os Veículos</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.plate}
                </option>
              ))}
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('ALL');
                  setOriginFilter('ALL');
                  setDriverFilter('ALL');
                  setFactoryFilter('ALL');
                  setVehicleFilter('ALL');
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-slate-200 transition-colors cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" /> Limpar Filtros
              </button>
            )}
          </div>

          <div className="text-[11px] text-slate-400 font-mono tabular-nums shrink-0">
            <strong className="text-white font-semibold">{periodTrips.length}</strong> viagem(ns) no período
          </div>
        </div>
      </div>

      {periodTrips.length === 0 && scopedTrips.length > 0 && onPeriodFilterChange && (
        <div className="rounded-xl bg-blue-950/40 border border-blue-500/20 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <p className="text-slate-300">
            Nenhuma viagem em <strong className="text-white">{PERIOD_PRESET_LABELS[periodFilter.preset]}</strong>. Existem{' '}
            <strong className="text-cyan-300 font-mono tabular-nums">{scopedTrips.length}</strong> viagem(ns) em outros períodos.
          </p>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onPeriodFilterChange({ preset: 'lastMonth' })}
              className="px-3 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 text-cyan-200 font-medium cursor-pointer"
            >
              Ver mês anterior
            </button>
            <button
              type="button"
              onClick={() => onPeriodFilterChange({ preset: 'all' })}
              className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium cursor-pointer"
            >
              Ver todo o período
            </button>
          </div>
        </div>
      )}

      {/* =========================================================================
          SEÇÃO 1 — RESUMO DA OPERAÇÃO (5 Primary KPI Cards)
          Exclusividade mútua estrita entre categorias.
      ========================================================================= */}
      <section aria-labelledby="section-operation-summary">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 id="section-operation-summary" className="text-sm font-bold text-white tracking-tight">
              Resumo da Operação
            </h3>
            <p className="text-xs text-slate-400">
              Métricas consolidadas com classificação mutuamente exclusiva no período
            </p>
          </div>
          <span className="text-xs text-slate-400 font-mono tabular-nums">
            Total no período: <strong className="text-slate-200">{periodTrips.length}</strong>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5">
          {/* Card 1: Viagens Concluídas */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18 }}
            className="rounded-xl surface-card p-4 min-h-[148px] flex flex-col justify-between border border-white/[0.08] hover:border-blue-500/30 transition-colors"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-400">
                  Viagens Concluídas
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl font-extrabold font-mono text-white tabular-nums">
                    <AnimatedNumber value={categorizedTrips.concluidas.length} />
                  </span>
                  {momGrowth && momGrowth.pct !== null && (
                    <span
                      className={`inline-flex items-center gap-0.5 text-xs font-mono font-medium ${
                        momGrowth.diff >= 0 ? 'text-emerald-400' : 'text-amber-400'
                      }`}
                    >
                      {momGrowth.diff >= 0 ? (
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      ) : (
                        <ArrowDownRight className="h-3.5 w-3.5" />
                      )}
                      {momGrowth.pct >= 0 ? `+${momGrowth.pct}%` : `${momGrowth.pct}%`}
                    </span>
                  )}
                </div>
              </div>
              <div className="h-9 w-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
                <CheckCircle2 className="h-4.5 w-4.5" />
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>Participação no período</span>
              <span className="font-mono text-slate-200 font-semibold tabular-nums">
                {periodTrips.length > 0
                  ? `${Math.round(
                      (categorizedTrips.concluidas.length / periodTrips.length) * 100
                    )}%`
                  : '0%'}
              </span>
            </div>
          </motion.div>

          {/* Card 2: Viagens em Rota */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.03 }}
            className="rounded-xl surface-card p-4 min-h-[148px] flex flex-col justify-between border border-white/[0.08] hover:border-cyan-500/30 transition-colors"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-400">
                  Viagens em Rota
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl font-extrabold font-mono text-cyan-300 tabular-nums">
                    <AnimatedNumber value={categorizedTrips.emRota.length} />
                  </span>
                  <span className="text-xs text-slate-400">em trânsito</span>
                </div>
              </div>
              <div className="h-9 w-9 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 shrink-0">
                <Route className="h-4.5 w-4.5" />
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>No prazo operacional</span>
              <button
                type="button"
                onClick={() => onNavigate('scheduling')}
                className="text-cyan-400 hover:text-cyan-300 font-medium cursor-pointer"
              >
                Ver grade →
              </button>
            </div>
          </motion.div>

          {/* Card 3: Viagens Atrasadas */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.06 }}
            className={`rounded-xl p-4 min-h-[148px] flex flex-col justify-between border transition-colors ${
              categorizedTrips.atrasadas.length > 0
                ? 'bg-rose-950/20 border-rose-500/30 text-rose-100'
                : 'surface-card border-white/[0.08] text-slate-300'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className={`text-xs font-semibold ${categorizedTrips.atrasadas.length > 0 ? 'text-rose-300' : 'text-slate-400'}`}>
                  Viagens Atrasadas
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span
                    className={`text-3xl font-extrabold font-mono tabular-nums ${
                      categorizedTrips.atrasadas.length > 0 ? 'text-rose-400' : 'text-white'
                    }`}
                  >
                    <AnimatedNumber value={categorizedTrips.atrasadas.length} />
                  </span>
                  <span className="text-xs text-slate-400">fora do SLA</span>
                </div>
              </div>
              <div
                className={`h-9 w-9 rounded-lg flex items-center justify-center shrink-0 border ${
                  categorizedTrips.atrasadas.length > 0
                    ? 'bg-rose-500/15 border-rose-500/30 text-rose-400'
                    : 'bg-white/5 border-white/10 text-slate-400'
                }`}
              >
                <Clock className="h-4.5 w-4.5" />
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>SLA: {delayAlertHours}h</span>
              {categorizedTrips.atrasadas.length > 0 ? (
                <span className="font-semibold text-rose-400">Requer atenção</span>
              ) : (
                <span className="text-emerald-400">Controlado</span>
              )}
            </div>
          </motion.div>

          {/* Card 4: Viagens Programadas */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.09 }}
            className="rounded-xl surface-card p-4 min-h-[148px] flex flex-col justify-between border border-white/[0.08] hover:border-indigo-500/30 transition-colors"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-400">
                  Viagens Programadas
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl font-extrabold font-mono text-indigo-300 tabular-nums">
                    <AnimatedNumber value={categorizedTrips.programadas.length} />
                  </span>
                  <span className="text-xs text-slate-400">a iniciar</span>
                </div>
              </div>
              <div className="h-9 w-9 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0">
                <Calendar className="h-4.5 w-4.5" />
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>Aguardando início</span>
              <button
                type="button"
                onClick={() => onNavigate('scheduling')}
                className="text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer"
              >
                Programação →
              </button>
            </div>
          </motion.div>

          {/* Card 5: Alertas Ativos */}
          <motion.div
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, delay: 0.12 }}
            onClick={() => onNavigate('occurrences')}
            className="rounded-xl surface-card p-4 min-h-[148px] flex flex-col justify-between border border-white/[0.08] hover:border-amber-500/30 transition-colors cursor-pointer"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-400">
                  Alertas Ativos
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl font-extrabold font-mono text-amber-400 tabular-nums">
                    <AnimatedNumber value={totalActiveAlerts} />
                  </span>
                  <span className="text-xs text-slate-400">
                    {totalActiveAlerts === 1 ? 'alerta' : 'alertas'}
                  </span>
                </div>
              </div>
              <div className="h-9 w-9 rounded-lg bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 shrink-0">
                <AlertTriangle className="h-4.5 w-4.5" />
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span className="truncate">
                {periodOccurrences.length} ocorr. · {categorizedTrips.atrasadas.length} atrasos
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-amber-400 shrink-0" />
            </div>
          </motion.div>
        </div>
      </section>

      {/* =========================================================================
          SEÇÃO 2 — RESULTADOS OPERACIONAIS (KM, Refeições, Metas, Tempos)
      ========================================================================= */}
      <section aria-labelledby="section-results-summary">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 id="section-results-summary" className="text-sm font-bold text-white tracking-tight">
              Resultados Operacionais
            </h3>
            <p className="text-xs text-slate-400">
              Consolidação de quilometragem, custos e eficiência temporal
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 text-xs">
          {/* KM Consolidado */}
          <div className="rounded-xl surface-card p-4 border border-white/[0.08] flex items-center justify-between">
            <div>
              <span className="text-xs font-semibold text-slate-400 block">
                KM Consolidado
              </span>
              <span className="text-xl font-extrabold font-mono text-white mt-1 block tabular-nums">
                {executiveOverview.consolidatedKm.toLocaleString('pt-BR')} km
              </span>
              <span className="text-[11px] text-slate-400 block mt-0.5">
                Total acumulado pela frota
              </span>
            </div>
            <div className="h-9 w-9 rounded-lg bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-400 shrink-0">
              <Gauge className="h-4.5 w-4.5" />
            </div>
          </div>

          {/* Despesas de Refeições */}
          <div className="rounded-xl surface-card p-4 border border-white/[0.08] flex items-center justify-between">
            <div>
              <span className="text-xs font-semibold text-slate-400 block">
                Despesas de Refeições
              </span>
              <span className="text-xl font-extrabold font-mono text-emerald-300 mt-1 block tabular-nums">
                {executiveOverview.mealTotalSpent.toLocaleString('pt-BR', {
                  style: 'currency',
                  currency: 'BRL',
                })}
              </span>
              <span className="text-[11px] text-slate-400 block mt-0.5">
                Custos de alimentação validados
              </span>
            </div>
            <div className="h-9 w-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 shrink-0">
              <Utensils className="h-4.5 w-4.5" />
            </div>
          </div>

          {/* Atingimento de Metas */}
          <div className="rounded-xl surface-card p-4 border border-white/[0.08] flex items-center justify-between">
            <div>
              <span className="text-xs font-semibold text-slate-400 block">
                Atingimento de Metas
              </span>
              <span className="text-xl font-extrabold font-mono text-white mt-1 block tabular-nums">
                {executiveOverview.goalAttainmentPct !== null
                  ? `${executiveOverview.goalAttainmentPct}%`
                  : '100%'}
              </span>
              <span className="text-[11px] text-slate-400 block mt-0.5">
                Conformidade operacional
              </span>
            </div>
            <div className="h-9 w-9 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 shrink-0">
              <Target className="h-4.5 w-4.5" />
            </div>
          </div>

          {/* TMV / TMA / TMC Médios */}
          <div className="rounded-xl surface-card p-4 border border-white/[0.08] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="text-xs font-semibold text-slate-400 block">
                TMV · TMA · TMC Médios
              </span>
              <span className="text-sm font-extrabold font-mono text-cyan-300 mt-1 block truncate tabular-nums">
                {executiveOverview.tmvHours === null &&
                executiveOverview.tmaHours === null &&
                executiveOverview.tmcHours === null
                  ? 'Dados insuficientes'
                  : `${formatKpiHours(executiveOverview.tmvHours)} · ${formatKpiHours(executiveOverview.tmaHours)} · ${formatKpiHours(executiveOverview.tmcHours)}`}
              </span>
              <span className="text-[11px] text-slate-400 block mt-0.5">
                Viagem · Atendimento · Ciclo
              </span>
            </div>
            <div className="h-9 w-9 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 shrink-0">
              <Clock className="h-4.5 w-4.5" />
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
      {/* =========================================================================
          SEÇÃO 3 — EVOLUÇÃO DA OPERAÇÃO
          - Série histórica de viagens concluídas (6 ou 12 meses)
          - Alternância entre Tendência e Matriz por Fábrica
          - Comparativo MoM integrado
      ========================================================================= */}
      <section aria-labelledby="section-evolution" className="rounded-xl surface-card p-5 lg:p-6 border border-white/[0.08] shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5">
          <div>
            <h3 id="section-evolution" className="text-sm font-bold text-white tracking-tight">
              Evolução da Operação
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Série histórica cronológica de viagens concluídas · Contabilização unitária estrita
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Horizon Selector (6 ou 12 meses) */}
            <div className="inline-flex items-center rounded-lg bg-[#070d1e] border border-white/10 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMonthlyHorizon(6)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  monthlyHorizon === 6
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                6 meses
              </button>
              <button
                type="button"
                onClick={() => setMonthlyHorizon(12)}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  monthlyHorizon === 12
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                12 meses
              </button>
            </div>

            {/* View Mode (Linha ou Fábricas) */}
            <div className="inline-flex items-center rounded-lg bg-[#070d1e] border border-white/10 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMonthlyChartMode('trend')}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  monthlyChartMode === 'trend'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Tendência
              </button>
              <button
                type="button"
                onClick={() => setMonthlyChartMode('matrix')}
                className={`px-2.5 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                  monthlyChartMode === 'matrix'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Por Fábrica
              </button>
            </div>
          </div>
        </div>

        {/* MoM Delta Notification Bar */}
        {momGrowth && (
          <div className="mb-5 rounded-xl bg-[#060E23]/90 border border-blue-500/20 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-cyan-400" />
              <span className="text-slate-300">
                Comparativo MoM ({momGrowth.current.label} vs {momGrowth.previous.label}):
              </span>
              <strong className="text-white font-mono">{momGrowth.current.total} viagens</strong>
              <span className="text-slate-400">vs</span>
              <strong className="text-slate-300 font-mono">{momGrowth.previous.total} viagens</strong>
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 font-mono font-bold px-2.5 py-0.5 rounded-full ${
                  momGrowth.diff >= 0
                    ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-400/30'
                    : 'bg-amber-500/15 text-amber-300 border border-amber-400/30'
                }`}
              >
                {momGrowth.diff >= 0 ? (
                  <ArrowUpRight className="h-3.5 w-3.5" />
                ) : (
                  <ArrowDownRight className="h-3.5 w-3.5" />
                )}
                {momGrowth.diff >= 0 ? `+${momGrowth.diff}` : momGrowth.diff} viagens (
                {momGrowth.pct >= 0 ? `+${momGrowth.pct}%` : `${momGrowth.pct}%`})
              </span>
            </div>
          </div>
        )}

        {/* Chart View */}
        <div className="min-h-[290px] flex flex-col justify-center">
          {monthlyChartMode === 'trend' ? (
            <MonthlyTrendChart
              height={300}
              series={monthlySeries.map((m) => ({ label: m.label, total: m.total }))}
            />
          ) : (
            <FactoryMonthlyMatrixChart series={monthlySeries} factories={factories} />
          )}
        </div>

        <div className="mt-5 pt-4 border-t border-white/5 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div>
            <span className="text-slate-400 block text-[11px]">Fábrica Líder</span>
            <span className="font-bold text-white mt-0.5 block truncate">
              {kpis.topFactory ? `${kpis.topFactory.code} · ${kpis.topFactory.name}` : INSUFFICIENT_DATA_LABEL}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block text-[11px]">Tempo Médio de Chegada</span>
            <span className="font-mono font-bold text-cyan-300 mt-0.5 block tabular-nums">
              {formatDurationHours(kpis.avgArrivalHours)}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block text-[11px]">Média de Viagens / Dia</span>
            <span className="font-mono font-bold text-white mt-0.5 block tabular-nums">
              {kpis.avgTripsPerDay !== null ? `${kpis.avgTripsPerDay} viag./dia` : INSUFFICIENT_DATA_LABEL}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block text-[11px]">Quilometragem Total</span>
            <span className="font-mono font-bold text-cyan-300 mt-0.5 block tabular-nums">
              {kpis.totalKmPeriod !== null
                ? `${kpis.totalKmPeriod.toLocaleString('pt-BR')} km`
                : INSUFFICIENT_DATA_LABEL}
            </span>
          </div>
        </div>

        {/* Comparativo Entre Meses Integrado */}
        <div className="mt-5 pt-4 border-t border-white/5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
            <div>
              <h4 className="text-xs font-bold text-white tracking-tight">
                Comparativo Entre Meses
              </h4>
              <p className="text-[11px] text-slate-400">
                Análise direta de volume e evolução entre períodos selecionados
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="text-slate-400 text-[11px]">Base:</span>
                <select
                  aria-label="Mês base"
                  value={monthA}
                  onChange={(e) => setMonthA(e.target.value)}
                  className="rounded-lg bg-[#070d1e] border border-white/10 px-2 py-1 text-slate-200 text-xs cursor-pointer focus:border-blue-500 focus:outline-none"
                >
                  {monthOptions.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
              <span className="text-slate-500">vs</span>
              <div className="flex items-center gap-1.5">
                <span className="text-slate-400 text-[11px]">Comparado:</span>
                <select
                  aria-label="Mês comparado"
                  value={monthB}
                  onChange={(e) => setMonthB(e.target.value)}
                  className="rounded-lg bg-[#070d1e] border border-white/10 px-2 py-1 text-slate-200 text-xs cursor-pointer focus:border-blue-500 focus:outline-none"
                >
                  {monthOptions.map((m) => (
                    <option key={m.value} value={m.value}>{m.label}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="rounded-lg bg-[#070d1e] border border-white/5 p-3">
              <span className="text-slate-400 block text-[11px]">Viagens Concluídas</span>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-xl font-extrabold font-mono text-white tabular-nums">{comparison.totalB}</span>
                <span className="text-[11px] text-slate-400">({comparison.periodBLabel})</span>
              </div>
              <span className="text-[10px] text-slate-500 block mt-0.5">vs {comparison.totalA} em {comparison.periodALabel}</span>
            </div>

            <div className="rounded-lg bg-[#070d1e] border border-white/5 p-3">
              <span className="text-slate-400 block text-[11px]">Variação (B - A)</span>
              <div className="mt-1 flex items-baseline gap-2">
                <span className={`text-xl font-extrabold font-mono tabular-nums ${comparison.deltaTrips >= 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
                  {comparison.deltaTrips > 0 ? `+${comparison.deltaTrips}` : comparison.deltaTrips}
                </span>
                <span className="text-[11px] text-slate-400">viagem(ns)</span>
              </div>
              <span className={`text-[10px] block mt-0.5 font-semibold ${comparison.deltaTrips >= 0 ? 'text-emerald-400' : 'text-amber-400'}`}>
                {comparison.deltaTrips > 0 ? `+${comparison.deltaPct}%` : comparison.deltaTrips < 0 ? `${comparison.deltaPct}%` : '0%'}
              </span>
            </div>

            <div className="rounded-lg bg-[#070d1e] border border-white/5 p-3">
              <span className="text-slate-400 block text-[11px]">Fábrica com Maior Alta</span>
              <span className="text-xs font-bold text-white block truncate mt-1">
                {comparison.topGrowingFactory ? `${comparison.topGrowingFactory.code} · ${comparison.topGrowingFactory.name}` : 'Sem evolução'}
              </span>
              <span className="text-[10px] font-mono text-cyan-300 block mt-0.5">
                {comparison.topGrowingFactory ? `+${comparison.topGrowingFactory.delta} (${comparison.topGrowingFactory.countA} → ${comparison.topGrowingFactory.countB})` : '—'}
              </span>
            </div>

            <div className="rounded-lg bg-[#070d1e] border border-white/5 p-3">
              <span className="text-slate-400 block text-[11px]">Motorista com Maior Alta</span>
              <span className="text-xs font-bold text-white block truncate mt-1">
                {comparison.topGrowingDriver ? comparison.topGrowingDriver.name : 'Sem evolução'}
              </span>
              <span className="text-[10px] font-mono text-cyan-300 block mt-0.5">
                {comparison.topGrowingDriver ? `+${comparison.topGrowingDriver.delta} (${comparison.topGrowingDriver.countA} → ${comparison.topGrowingDriver.countB})` : '—'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          SEÇÃO 4 — ANÁLISE OPERACIONAL
          - Distribuição Operacional (Donut interativo por Status, Fábrica ou Motorista)
          - Desempenho por Fábrica
          - Visão de Motoristas (com ordenação por volume)
          - Desempenho por Veículo (Frota)
      ========================================================================= */}
      <section aria-labelledby="section-operational-analysis" className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 id="section-operational-analysis" className="text-sm font-bold text-white tracking-tight">
              Análise Operacional
            </h3>
            <p className="text-xs text-slate-400">
              Distribuição por categorias, fábricas de destino, produtividade de motoristas e frota
            </p>
          </div>
        </div>

        {/* Linha 1: Distribuição Donut + Desempenho por Fábrica */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* Distribuição Operacional (Donut) */}
          <div className="rounded-xl surface-card p-5 flex flex-col justify-between border border-white/[0.08]">
            <div>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                <div>
                  <h4 className="text-xs font-bold text-white">Distribuição Operacional</h4>
                  <p className="text-[11px] text-slate-400">Participação relativa das viagens no período</p>
                </div>

                <div className="inline-flex rounded-lg bg-[#070d1e] border border-white/10 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setDonutCategory('status')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                      donutCategory === 'status' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Status
                  </button>
                  <button
                    type="button"
                    onClick={() => setDonutCategory('factories')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                      donutCategory === 'factories' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Fábricas
                  </button>
                  <button
                    type="button"
                    onClick={() => setDonutCategory('drivers')}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                      donutCategory === 'drivers' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Motoristas
                  </button>
                </div>
              </div>

              <div className="py-2">
                <ParticipationDonutChart items={donutItems} />
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>Visão: <strong className="text-cyan-300 capitalize">{donutCategory}</strong></span>
              <span className="font-mono text-slate-200 tabular-nums">
                {donutItems.reduce((acc, curr) => acc + curr.value, 0)} viagens
              </span>
            </div>
          </div>

          {/* Desempenho por Fábrica */}
          <div className="rounded-xl surface-card p-5 flex flex-col justify-between border border-white/[0.08]">
            <div>
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Building2 className="h-4 w-4 text-cyan-400" />
                    <h4 className="text-xs font-bold text-white">Desempenho por Fábrica</h4>
                  </div>
                  <p className="text-[11px] text-slate-400">Volume de viagens concluídas por unidade</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('factories')}
                  className="text-xs font-medium text-cyan-400 hover:text-cyan-300 cursor-pointer flex items-center gap-0.5"
                >
                  Fábricas <ChevronRight className="h-3 w-3" />
                </button>
              </div>

              <div className="space-y-2.5 max-h-[290px] overflow-y-auto pr-1">
                {factoryStats.length === 0 ? (
                  <p className="text-xs text-slate-400 py-8 text-center">
                    Nenhuma viagem concluída por fábrica no período.
                  </p>
                ) : (
                  factoryStats.map((fs) => {
                    const barPct =
                      maxFactoryTrips > 0
                        ? Math.max(6, Math.round((fs.tripsInPeriod / maxFactoryTrips) * 100))
                        : 0;
                    return (
                      <button
                        key={fs.factory.id}
                        type="button"
                        onClick={() => {
                          onSelectFactory(fs.factory.id);
                          onNavigate('factories');
                        }}
                        className="w-full text-left rounded-lg p-2.5 bg-[#070d1e] border border-white/5 hover:border-cyan-500/30 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="font-mono font-semibold text-cyan-300 text-[11px] tabular-nums">
                              {fs.factory.code}
                            </span>
                            <span className="font-medium text-white truncate text-xs">
                              {fs.factory.name}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono">
                              ({fs.factory.uf})
                            </span>
                          </div>
                          <span className="font-mono font-bold text-xs text-white tabular-nums shrink-0">
                            {fs.tripsInPeriod} <span className="text-[10px] text-slate-400 font-normal">({fs.participationPct.toFixed(1)}%)</span>
                          </span>
                        </div>
                        <div className="mt-2 h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-cyan-400 transition-all duration-300"
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>{factories.length} fábricas</span>
              <span className="font-mono text-cyan-300 tabular-nums">Total: {categorizedTrips.concluidas.length} concluídas</span>
            </div>
          </div>
        </div>

        {/* Linha 2: Visão de Motoristas + Desempenho por Veículo */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-stretch">
          {/* Visão de Motoristas */}
          <div className="rounded-xl surface-card p-5 flex flex-col justify-between border border-white/[0.08]">
            <div>
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-blue-400" />
                    <h4 className="text-xs font-bold text-white">Visão de Motoristas</h4>
                  </div>
                  <p className="text-[11px] text-slate-400">Produtividade individual de viagens concluídas</p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setDriverSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
                    className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-300 bg-white/5 hover:bg-white/10 border border-white/10 rounded-md transition-colors cursor-pointer"
                  >
                    <ArrowUpDown className="h-3 w-3" />
                    <span>{driverSortOrder === 'desc' ? 'Maior volume' : 'Menor volume'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onNavigate('drivers')}
                    className="text-xs font-medium text-blue-400 hover:text-blue-300 cursor-pointer flex items-center gap-0.5"
                  >
                    Motoristas <ChevronRight className="h-3 w-3" />
                  </button>
                </div>
              </div>

              <div className="space-y-2.5 max-h-[290px] overflow-y-auto pr-1">
                {driverStats.length === 0 ? (
                  <p className="text-xs text-slate-400 py-8 text-center">
                    Nenhum motorista com viagens concluídas no período.
                  </p>
                ) : (
                  driverStats.map((d, idx) => {
                    const barPct =
                      maxDriverTrips > 0
                        ? Math.max(6, Math.round((d.tripsInPeriod / maxDriverTrips) * 100))
                        : 0;
                    return (
                      <button
                        key={d.driver.id}
                        type="button"
                        onClick={() => {
                          onSelectDriver(d.driver.id);
                          onNavigate('drivers');
                        }}
                        className="w-full text-left rounded-lg p-2.5 bg-[#070d1e] border border-white/5 hover:border-blue-500/30 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="font-mono text-[10px] text-slate-400 tabular-nums">#{idx + 1}</span>
                            <span className="font-medium text-white truncate text-xs">{d.driver.name}</span>
                            <span className="text-[10px] font-mono text-slate-400">Cód. {d.driver.code}</span>
                          </div>
                          <span className="font-mono font-bold text-xs text-white tabular-nums shrink-0">
                            {d.tripsInPeriod} <span className="text-[10px] text-slate-400 font-normal">({d.participationPct.toFixed(1)}%)</span>
                          </span>
                        </div>
                        <div className="mt-2 h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-blue-500 transition-all duration-300"
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>{drivers.length} motoristas cadastrados</span>
              <span className="font-mono text-blue-300 tabular-nums">
                Média: {kpis.avgTripsPerDriver !== null ? `${kpis.avgTripsPerDriver} viag./mot.` : '—'}
              </span>
            </div>
          </div>

          {/* Desempenho por Veículo (Frota) */}
          <div className="rounded-xl surface-card p-5 flex flex-col justify-between border border-white/[0.08]">
            <div>
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Truck className="h-4 w-4 text-cyan-400" />
                    <h4 className="text-xs font-bold text-white">Utilização de Veículos</h4>
                  </div>
                  <p className="text-[11px] text-slate-400">Desempenho operacional por placa da frota</p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('vehicles')}
                  className="text-xs font-medium text-cyan-400 hover:text-cyan-300 cursor-pointer flex items-center gap-0.5"
                >
                  Veículos <ChevronRight className="h-3 w-3" />
                </button>
              </div>

              <div className="space-y-2.5 max-h-[290px] overflow-y-auto pr-1">
                {vehicleStats.length === 0 ? (
                  <p className="text-xs text-slate-400 py-8 text-center">
                    Nenhum veículo com viagens no período.
                  </p>
                ) : (
                  vehicleStats.map((vs) => {
                    const barPct =
                      maxVehicleTrips > 0
                        ? Math.max(6, Math.round((vs.tripsInPeriod / maxVehicleTrips) * 100))
                        : 0;
                    return (
                      <button
                        key={vs.vehicle.id}
                        type="button"
                        onClick={() => onNavigate('vehicles')}
                        className="w-full text-left rounded-lg p-2.5 bg-[#070d1e] border border-white/5 hover:border-cyan-500/30 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-mono font-bold text-white text-xs block">{vs.vehicle.plate}</span>
                            <span className="text-[10px] text-slate-400 block truncate">
                              {vs.vehicle.model || 'Cavalo Mecânico'} ·{' '}
                              {vs.totalKmDriven !== null ? `${vs.totalKmDriven.toLocaleString('pt-BR')} km` : 'Sem odômetro'}
                            </span>
                          </div>
                          <span className="font-mono font-bold text-xs text-cyan-300 tabular-nums shrink-0">
                            {vs.tripsInPeriod} <span className="text-[10px] text-slate-400 font-normal">({vs.participationPct.toFixed(1)}%)</span>
                          </span>
                        </div>
                        <div className="mt-2 h-1 w-full rounded-full bg-slate-800 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-cyan-500 transition-all duration-300"
                            style={{ width: `${barPct}%` }}
                          />
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-white/5 flex items-center justify-between text-xs text-slate-400">
              <span>{vehicles.length} veículos cadastrados</span>
              <span className="font-mono text-cyan-300 tabular-nums">
                Média: {kpis.avgTripsPerVehicle !== null ? `${kpis.avgTripsPerVehicle} viag./veículo` : '—'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* =========================================================================
          RESUMO OPERACIONAL — VIAGENS RECENTES
          - Tabela de viagens ordenadas pela movimentação mais recente
          - 7 colunas: Pedido/Viagem, Motorista, Fábrica, Veículo, Agendamento, Status, Última Movimentação
          - Clique na linha abre TripTimelineModal (5 etapas + rastreabilidade GPS)
      ========================================================================= */}
      <section aria-labelledby="section-recent-trips" className="rounded-xl surface-card overflow-hidden border border-white/[0.08] shadow-sm">
        <div className="px-5 py-4 border-b border-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 id="section-recent-trips" className="text-sm font-bold text-white tracking-tight">
              Viagens Recentes
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Últimas movimentações registradas na plataforma · Clique na linha para abrir linha do tempo com GPS
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('trips')}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-blue-300 hover:text-white bg-blue-600/10 hover:bg-blue-600/20 border border-blue-500/20 rounded-lg transition-colors cursor-pointer whitespace-nowrap self-start sm:self-auto"
          >
            Ver histórico completo <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#070d1e] border-b border-white/5 text-[11px] font-semibold text-slate-400">
                <th className="py-3 pl-5 pr-3">Pedido / Viagem</th>
                <th className="py-3 px-3">Motorista</th>
                <th className="py-3 px-3">Fábrica</th>
                <th className="py-3 px-3">Veículo</th>
                <th className="py-3 px-3">Agendamento</th>
                <th className="py-3 px-3">Status Atual</th>
                <th className="py-3 pl-3 pr-5 text-right">Última Movimentação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10">
              {recentTripsSorted.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 px-6 text-center text-slate-400">
                    <p className="mb-3">Nenhuma viagem encontrada para os filtros selecionados.</p>
                    {canCreateTrip && (
                      <button
                        type="button"
                        onClick={onOpenNewTrip}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" /> Registrar Viagem
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                recentTripsSorted.map((trip) => {
                  const scheduleDisplay = formatTripScheduleDisplay(trip, '');
                  const lastMovement = getLastMovementInfo(trip);
                  const hasOrders = trip.orderNumbers && trip.orderNumbers.length > 0;

                  return (
                    <tr
                      key={trip.id}
                      onClick={() => setSelectedTripForTimeline(trip)}
                      className="hover:bg-blue-500/15 transition-colors cursor-pointer group"
                      title="Clique para abrir detalhes da viagem e rastreabilidade GPS"
                    >
                      {/* 1. Pedido / Viagem */}
                      <td className="py-3.5 pl-6 pr-3 whitespace-nowrap">
                        <div className="flex flex-col gap-1">
                          <span className="font-mono font-bold text-white group-hover:text-cyan-200 transition-colors">
                            {trip.tripNumber}
                          </span>
                          {hasOrders && (
                            <div className="flex flex-wrap gap-1 max-w-[160px]">
                              {trip.orderNumbers!.slice(0, 2).map((order) => (
                                <span
                                  key={order}
                                  className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-cyan-500/15 text-cyan-200 border border-cyan-400/25"
                                >
                                  #{order}
                                </span>
                              ))}
                              {trip.orderNumbers!.length > 2 && (
                                <span className="text-[10px] font-mono text-slate-400 self-center">
                                  +{trip.orderNumbers!.length - 2}
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </td>

                      {/* 2. Motorista */}
                      <td className="py-3.5 px-3">
                        <div className="max-w-[150px]">
                          <span className="font-medium text-slate-100 block truncate">
                            {trip.driverName}
                          </span>
                          <span className="text-[10px] font-mono text-cyan-300">
                            Cód. {trip.driverCode}
                          </span>
                        </div>
                      </td>

                      {/* 3. Fábrica */}
                      <td className="py-3.5 px-3">
                        <div className="max-w-[150px]">
                          <span className="text-slate-200 block truncate">
                            {trip.factoryName}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">
                            {trip.factoryCode} ({trip.factoryUf})
                          </span>
                        </div>
                      </td>

                      {/* 4. Veículo */}
                      <td className="py-3.5 px-3 font-mono font-semibold whitespace-nowrap">
                        {trip.vehiclePlate && trip.vehiclePlate !== 'PENDENTE' ? (
                          <span className="text-cyan-300">{trip.vehiclePlate}</span>
                        ) : (
                          <span className="inline-flex px-1.5 py-0.5 rounded border bg-amber-500/15 text-amber-300 border-amber-400/35 text-[10px] font-semibold">
                            Pendente
                          </span>
                        )}
                      </td>

                      {/* 5. Agendamento */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        {scheduleDisplay ? (
                          <div className="font-mono text-[11px] text-slate-200">
                            <span>{scheduleDisplay}</span>
                          </div>
                        ) : (
                          <span className="text-slate-500 font-mono">—</span>
                        )}
                      </td>

                      {/* 6. Status Atual */}
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <TripStatusBadge status={trip.status} />
                      </td>

                      {/* 7. Última Movimentação */}
                      <td className="py-3.5 pl-3 pr-6 whitespace-nowrap text-right">
                        <div className="flex flex-col items-end">
                          <span className="font-semibold text-cyan-200 block">
                            {lastMovement.label}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400 block mt-0.5">
                            {formatDateTimeShort(lastMovement.timestamp)}
                          </span>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* =========================================================================
          MODAL DETALHADO DA VIAGEM (TripTimelineModal)
          - Linha do tempo de 5 etapas
          - Rastreabilidade GPS
          - Auditoria e horários
      ========================================================================= */}
      <TripTimelineModal
        trip={selectedTripForTimeline}
        occurrences={occurrences}
        isAdmin={isAdmin}
        delayAlertHours={delayAlertHours}
        onClose={() => setSelectedTripForTimeline(null)}
        onUpdated={() => {
          onTripUpdated?.();
        }}
      />
    </div>
  );
}
