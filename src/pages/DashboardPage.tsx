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
          PAGE HEADER & LIVE NAVIGATION STRIP
      ========================================================================= */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-cyan-400">
            Logistics Intelligence · Pau Brasil Guarabira
          </p>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">
            Painel Executivo da Operação
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Gestão integrada de viagens, desempenho de frota e inteligência logística · Período:{' '}
            <span className="font-semibold text-cyan-200">
              {PERIOD_PRESET_LABELS[periodFilter.preset]}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {liveActiveTripsCount > 0 && (
            <button
              type="button"
              onClick={() => onNavigate('live-operations')}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-cyan-200 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/40 rounded-xl transition-all whitespace-nowrap cursor-pointer shadow-sm"
            >
              <Radio className="h-3.5 w-3.5 animate-pulse text-cyan-300" />
              {liveActiveTripsCount}{' '}
              {liveActiveTripsCount === 1 ? 'viagem em rota agora' : 'viagens em rota agora'}
            </button>
          )}

          {canCreateTrip && (
            <button
              type="button"
              onClick={onOpenNewTrip}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl shadow-lg shadow-blue-950/50 transition-all whitespace-nowrap cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Nova Viagem
            </button>
          )}
        </div>
      </div>

      {/* =========================================================================
          BARRA DE FILTROS GERAIS (Top Bar)
      ========================================================================= */}
      <div className="surface-card rounded-2xl p-4 border border-blue-500/20 shadow-md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs flex-1">
            <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-cyan-300 px-1">
              <Filter className="h-3.5 w-3.5" /> Filtros:
            </span>

            {/* Período Preset Quick Selector */}
            {onPeriodFilterChange && (
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Filtrar por período"
                  value={periodFilter.preset}
                  onChange={(e) =>
                    onPeriodFilterChange({
                      preset: e.target.value as PeriodPreset,
                    })
                  }
                  className="rounded-xl bg-[#060E23] border border-cyan-500/30 px-3 py-1.5 text-cyan-200 font-medium focus:border-cyan-400 focus:outline-none cursor-pointer"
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
              </div>
            )}

            {/* Status Filter */}
            <select
              aria-label="Filtrar painel por status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-slate-100 focus:border-cyan-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todos os Status</option>
              <option value="CONCLUIDA">Concluídas</option>
              <option value="ACTIVE">Em Rota (Sem Atraso)</option>
              <option value="DELAYED">Atrasadas</option>
              <option value="PROGRAMADA">Programadas</option>
              <option value="CANCELADA">Canceladas</option>
            </select>

            {/* Driver Filter */}
            <select
              aria-label="Filtrar painel por motorista"
              value={driverFilter}
              onChange={(e) => setDriverFilter(e.target.value)}
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-slate-100 focus:border-cyan-400 focus:outline-none cursor-pointer"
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
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-slate-100 focus:border-cyan-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todas as Fábricas</option>
              {factories.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.code} — {f.name} ({f.uf})
                </option>
              ))}
            </select>

            {/* Origin Filter */}
            <select
              aria-label="Filtrar painel por origem"
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value as 'ALL' | 'PLATAFORMA' | 'IMPORTACAO')}
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-slate-100 focus:border-cyan-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todas as Origens</option>
              <option value="PLATAFORMA">Plataforma (Tempo Real + Manual)</option>
              <option value="IMPORTACAO">Planilhas Importadas</option>
            </select>

            {/* Vehicle Filter */}
            <select
              aria-label="Filtrar painel por veículo"
              value={vehicleFilter}
              onChange={(e) => setVehicleFilter(e.target.value)}
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-slate-100 focus:border-cyan-400 focus:outline-none cursor-pointer"
            >
              <option value="ALL">Todos os Veículos</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.plate} {v.model ? `(${v.model})` : ''}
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
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.14] text-slate-200 transition-colors cursor-pointer"
              >
                <RotateCcw className="h-3 w-3" /> Limpar Filtros
              </button>
            )}
          </div>

          <div className="text-[11px] text-slate-400 font-mono">
            Mostrando <strong className="text-white">{periodTrips.length}</strong> viagem(ns) no período
          </div>
        </div>
      </div>

      {periodTrips.length === 0 && scopedTrips.length > 0 && onPeriodFilterChange && (
        <div className="rounded-2xl bg-blue-950/50 border border-cyan-400/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-xs text-slate-200">
            Nenhuma viagem encontrada em <strong className="text-white">{PERIOD_PRESET_LABELS[periodFilter.preset]}</strong>, mas há{' '}
            <strong className="text-cyan-300 font-mono">{scopedTrips.length}</strong> viagem(ns) registrada(s) em outros períodos.
          </p>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onPeriodFilterChange({ preset: 'lastMonth' })}
              className="px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-xs font-semibold text-cyan-200 cursor-pointer"
            >
              Ver mês anterior
            </button>
            <button
              type="button"
              onClick={() => onPeriodFilterChange({ preset: 'all' })}
              className="px-3 py-1.5 rounded-xl bg-blue-600/25 hover:bg-blue-600/40 border border-blue-400/35 text-xs font-semibold text-white cursor-pointer"
            >
              Ver todo o período
            </button>
          </div>
        </div>
      )}

      {/* =========================================================================
          SEÇÃO 1: INDICADORES PRINCIPAIS (Top 5 Cards)
          1. Quantidade de Viagens Concluídas
          2. Quantidade de Viagens em Rota
          3. Quantidade de Viagens Atrasadas
          4. Quantidade de Viagens Programadas
          5. Quantidade de Alertas Ativos
          Exclusividade mútua estrita entre viagens.
      ========================================================================= */}
      <div>
        <div className="flex items-center justify-between mb-3.5">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-cyan-400 animate-pulse" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              1. Indicadores Principais da Operação
            </h3>
          </div>
          <span className="text-[11px] text-slate-400 font-mono">
            Exclusividade mútua · Sem duplicidade
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
          {/* Card 1: Quantidade de Viagens Concluídas */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}
            className="rounded-2xl surface-card-royal text-white p-5 min-h-[160px] flex flex-col justify-between hover:-translate-y-0.5 transition-transform border border-blue-400/30 shadow-lg shadow-blue-950/40"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold text-blue-100 uppercase tracking-wider">
                  Viagens Concluídas
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl sm:text-4xl leading-none font-extrabold font-mono text-white">
                    <AnimatedNumber value={categorizedTrips.concluidas.length} />
                  </span>
                  {momGrowth && momGrowth.pct !== null && (
                    <span
                      className={`inline-flex items-center gap-0.5 text-xs font-mono font-semibold ${
                        momGrowth.diff >= 0 ? 'text-cyan-200' : 'text-amber-300'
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
              <div className="h-10 w-10 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
                <CheckCircle2 className="h-5 w-5 text-white" />
              </div>
            </div>

            <div className="mt-3 pt-3 border-t border-white/20 flex items-center justify-between text-[11px] text-blue-100">
              <span>Finalizadas no período</span>
              <span className="font-mono font-semibold text-white">
                {periodTrips.length > 0
                  ? `${Math.round(
                      (categorizedTrips.concluidas.length / periodTrips.length) * 100
                    )}% do total`
                  : '0%'}
              </span>
            </div>
          </motion.div>

          {/* Card 2: Quantidade de Viagens em Rota */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, delay: 0.04 }}
            className="rounded-2xl surface-card-cyan text-white p-5 min-h-[160px] flex flex-col justify-between hover:-translate-y-0.5 transition-transform border border-cyan-400/30 shadow-lg shadow-cyan-950/30"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold text-cyan-200 uppercase tracking-wider">
                  Viagens em Rota
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl sm:text-4xl leading-none font-extrabold font-mono text-cyan-100">
                    <AnimatedNumber value={categorizedTrips.emRota.length} />
                  </span>
                  <span className="text-xs text-cyan-300/80">em trânsito</span>
                </div>
              </div>
              <div className="h-10 w-10 rounded-xl bg-cyan-500/20 border border-cyan-400/35 flex items-center justify-center shrink-0">
                <Route className="h-5 w-5 text-cyan-300" />
              </div>
            </div>

            <div className="mt-3 pt-3 border-t border-cyan-400/20 flex items-center justify-between gap-2 text-[11px] text-cyan-200">
              <span>Iniciadas e no prazo</span>
              <button
                type="button"
                onClick={() => onNavigate('live-operations')}
                className="font-semibold text-white hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                Ver ao vivo →
              </button>
            </div>
          </motion.div>

          {/* Card 3: Quantidade de Viagens Atrasadas */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, delay: 0.08 }}
            className={`rounded-2xl p-5 min-h-[160px] flex flex-col justify-between hover:-translate-y-0.5 transition-transform border shadow-lg ${
              categorizedTrips.atrasadas.length > 0
                ? 'bg-gradient-to-br from-rose-950/60 via-[#1A0E1F] to-[#0A0512] border-rose-500/40 shadow-rose-950/40 text-rose-100'
                : 'surface-card border-blue-500/20 text-slate-300'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p
                  className={`text-[11px] font-semibold uppercase tracking-wider ${
                    categorizedTrips.atrasadas.length > 0 ? 'text-rose-300' : 'text-slate-400'
                  }`}
                >
                  Viagens Atrasadas
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span
                    className={`text-3xl sm:text-4xl leading-none font-extrabold font-mono ${
                      categorizedTrips.atrasadas.length > 0 ? 'text-rose-300' : 'text-white'
                    }`}
                  >
                    <AnimatedNumber value={categorizedTrips.atrasadas.length} />
                  </span>
                  <span className="text-xs text-slate-400">fora do SLA</span>
                </div>
              </div>
              <div
                className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 border ${
                  categorizedTrips.atrasadas.length > 0
                    ? 'bg-rose-500/20 border-rose-400/40 text-rose-300'
                    : 'bg-white/5 border-white/10 text-slate-400'
                }`}
              >
                <Clock className="h-5 w-5" />
              </div>
            </div>

            <div className="mt-3 pt-3 border-t border-rose-500/20 flex items-center justify-between text-[11px] text-slate-300">
              <span>Tolerância: {delayAlertHours}h</span>
              {categorizedTrips.atrasadas.length > 0 ? (
                <span className="font-semibold text-rose-300">Atenção crítica</span>
              ) : (
                <span className="text-emerald-400">Sob controle</span>
              )}
            </div>
          </motion.div>

          {/* Card 4: Quantidade de Viagens Programadas */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, delay: 0.12 }}
            className="rounded-2xl surface-card-indigo text-white p-5 min-h-[160px] flex flex-col justify-between hover:-translate-y-0.5 transition-transform border border-indigo-500/30 shadow-lg shadow-indigo-950/30"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold text-indigo-200 uppercase tracking-wider">
                  Viagens Programadas
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl sm:text-4xl leading-none font-extrabold font-mono text-indigo-100">
                    <AnimatedNumber value={categorizedTrips.programadas.length} />
                  </span>
                  <span className="text-xs text-indigo-300/80">a iniciar</span>
                </div>
              </div>
              <div className="h-10 w-10 rounded-xl bg-indigo-500/20 border border-indigo-400/35 flex items-center justify-center shrink-0">
                <Calendar className="h-5 w-5 text-indigo-300" />
              </div>
            </div>

            <div className="mt-3 pt-3 border-t border-indigo-400/20 flex items-center justify-between gap-2 text-[11px] text-indigo-200">
              <span>Agendadas para execução</span>
              <button
                type="button"
                onClick={() => onNavigate('scheduling')}
                className="font-semibold text-cyan-300 hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                Agendamentos →
              </button>
            </div>
          </motion.div>

          {/* Card 5: Quantidade de Alertas Ativos */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2, delay: 0.16 }}
            onClick={() => onNavigate('occurrences')}
            className="rounded-2xl surface-card p-5 min-h-[160px] flex flex-col justify-between hover:-translate-y-0.5 transition-transform border border-amber-500/30 shadow-lg shadow-amber-950/20 cursor-pointer text-slate-200"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-[11px] font-semibold text-amber-300 uppercase tracking-wider">
                  Alertas Ativos
                </p>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-3xl sm:text-4xl leading-none font-extrabold font-mono text-amber-300">
                    <AnimatedNumber value={totalActiveAlerts} />
                  </span>
                  <span className="text-xs text-slate-400">
                    {totalActiveAlerts === 1 ? 'alerta' : 'alertas'}
                  </span>
                </div>
              </div>
              <div className="h-10 w-10 rounded-xl bg-amber-500/20 border border-amber-400/35 flex items-center justify-center shrink-0">
                <AlertTriangle className="h-5 w-5 text-amber-300" />
              </div>
            </div>

            <div className="mt-3 pt-3 border-t border-amber-500/20 flex items-center justify-between text-[11px] text-slate-300">
              <span className="truncate">
                {periodOccurrences.length} ocorr. · {categorizedTrips.atrasadas.length} atrasos
              </span>
              <ChevronRight className="h-3.5 w-3.5 text-amber-300 shrink-0" />
            </div>
          </motion.div>
        </div>

        {/* Compact Logistics Intelligence Strip (KM, Refeições, Metas, Tempos) */}
        <div className="mt-4 grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                KM Consolidado
              </span>
              <span className="text-lg font-extrabold font-mono text-white mt-0.5 block">
                {executiveOverview.consolidatedKm.toLocaleString('pt-BR')} km
              </span>
            </div>
            <Gauge className="h-5 w-5 text-cyan-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                Despesas de Refeições
              </span>
              <span className="text-lg font-extrabold font-mono text-emerald-300 mt-0.5 block">
                {executiveOverview.mealTotalSpent.toLocaleString('pt-BR', {
                  style: 'currency',
                  currency: 'BRL',
                })}
              </span>
            </div>
            <Utensils className="h-5 w-5 text-emerald-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-3 flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                Atingimento de Metas
              </span>
              <span className="text-lg font-extrabold font-mono text-white mt-0.5 block">
                {executiveOverview.goalAttainmentPct !== null
                  ? `${executiveOverview.goalAttainmentPct}%`
                  : '100%'}
              </span>
            </div>
            <Target className="h-5 w-5 text-cyan-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="text-[10px] uppercase font-semibold text-slate-400 block">
                TMV / TMA / TMC Médios
              </span>
              <span className="text-sm font-extrabold font-mono text-cyan-300 mt-0.5 block truncate">
                {executiveOverview.tmvHours === null &&
                executiveOverview.tmaHours === null &&
                executiveOverview.tmcHours === null
                  ? 'Sem registros suficientes'
                  : `${formatKpiHours(executiveOverview.tmvHours)} · ${formatKpiHours(executiveOverview.tmaHours)} · ${formatKpiHours(executiveOverview.tmcHours)}`}
              </span>
            </div>
            <Clock className="h-5 w-5 text-cyan-400 shrink-0" />
          </div>
        </div>
      </div>

      {/* =========================================================================
          SEÇÃO 2: EVOLUÇÃO MENSAL DE VIAGENS
          - Viagens concluídas por mês em ordem cronológica
          - Alternar entre últimos 6 meses / últimos 12 meses
          - Comparativo MoM de crescimento/redução
          - Cada viagem conta estritamente como 1
      ========================================================================= */}
      <section className="rounded-2xl surface-card p-6 lg:p-7 border border-blue-500/20 shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-cyan-400" />
              <h3 className="text-lg font-bold text-white tracking-tight">
                2. Evolução Mensal de Viagens
              </h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Série histórica de viagens concluídas em ordem cronológica · Cada viagem conta
              estritamente como 1
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Horizon Selector (6 ou 12 meses) */}
            <div className="inline-flex items-center rounded-xl bg-[#060E23] border border-blue-500/20 p-1">
              <button
                type="button"
                onClick={() => setMonthlyHorizon(6)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  monthlyHorizon === 6
                    ? 'bg-gradient-to-r from-[#1D4ED8] to-[#0EA5E9] text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Últimos 6 meses
              </button>
              <button
                type="button"
                onClick={() => setMonthlyHorizon(12)}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  monthlyHorizon === 12
                    ? 'bg-gradient-to-r from-[#1D4ED8] to-[#0EA5E9] text-white shadow-sm'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Últimos 12 meses
              </button>
            </div>

            {/* View Mode (Linha ou Fábricas) */}
            <div className="inline-flex items-center rounded-xl bg-[#060E23] border border-blue-500/20 p-1">
              <button
                type="button"
                onClick={() => setMonthlyChartMode('trend')}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  monthlyChartMode === 'trend'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/30'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Tendência
              </button>
              <button
                type="button"
                onClick={() => setMonthlyChartMode('matrix')}
                className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  monthlyChartMode === 'matrix'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/30'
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

        <div className="mt-6 pt-5 border-t border-blue-500/15 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <span className="text-slate-400 block">Fábrica Líder</span>
            <span className="font-bold text-white mt-1 block truncate">
              {kpis.topFactory ? `${kpis.topFactory.code} · ${kpis.topFactory.name}` : INSUFFICIENT_DATA_LABEL}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Tempo Médio de Chegada</span>
            <span className="font-mono font-bold text-cyan-300 mt-1 block">
              {formatDurationHours(kpis.avgArrivalHours)}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Média de Viagens / Dia</span>
            <span className="font-mono font-bold text-white mt-1 block">
              {kpis.avgTripsPerDay !== null ? `${kpis.avgTripsPerDay} viag./dia` : INSUFFICIENT_DATA_LABEL}
            </span>
          </div>
          <div>
            <span className="text-slate-400 block">Quilometragem Total</span>
            <span className="font-mono font-bold text-cyan-300 mt-1 block">
              {kpis.totalKmPeriod !== null
                ? `${kpis.totalKmPeriod.toLocaleString('pt-BR')} km`
                : INSUFFICIENT_DATA_LABEL}
            </span>
          </div>
        </div>
      </section>

      {/* =========================================================================
          SEÇÃO 3: VIAGENS POR FÁBRICA E POR MOTORISTA (2 Colunas)
          - Por Fábrica: viagens concluídas, código, nome, UF, % participação
          - Por Motorista: viagens concluídas, código, nome, % participação, ordenação decrescente/crescente
      ========================================================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Coluna 1: Viagens por Fábrica */}
        <section className="rounded-2xl surface-card p-6 lg:p-7 flex flex-col justify-between border border-blue-500/20 shadow-md">
          <div>
            <div className="flex items-center justify-between gap-3 mb-5">
              <div>
                <div className="flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-cyan-400" />
                  <h3 className="text-base font-bold text-white">Viagens por Fábrica</h3>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Viagens concluídas, UF e participação no total do período
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('factory-analysis')}
                className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap cursor-pointer flex items-center gap-1"
              >
                Analisar <ChevronRight className="h-3 w-3" />
              </button>
            </div>

            <div className="space-y-3">
              {factoryStats.length === 0 ? (
                <p className="text-sm text-slate-400 py-8 text-center">
                  Nenhuma viagem concluída por fábrica neste período.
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
                        onNavigate('factory-analysis');
                      }}
                      className="w-full text-left rounded-xl p-3.5 bg-[#060E23]/80 border border-blue-500/20 hover:border-cyan-400/50 hover:bg-blue-500/10 transition-all cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2.5 text-xs">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-cyan-300">
                              {fs.factory.code}
                            </span>
                            <span className="font-semibold text-white truncate">
                              {fs.factory.name}
                            </span>
                            <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-cyan-500/20 text-cyan-200 border border-cyan-400/30">
                              {fs.factory.uf}
                            </span>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="font-mono font-extrabold text-sm text-white">
                            {fs.tripsInPeriod}{' '}
                            <span className="text-[10px] text-slate-400">
                              ({fs.participationPct.toFixed(1)}%)
                            </span>
                          </span>
                        </div>
                      </div>

                      <div className="mt-2.5 h-1.5 w-full rounded-full bg-[#040916] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] transition-all duration-300"
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-blue-500/15 flex items-center justify-between text-xs text-slate-400">
            <span>{factories.length} fábricas cadastradas</span>
            <span className="font-mono text-cyan-300">
              Total: {categorizedTrips.concluidas.length} concluídas
            </span>
          </div>
        </section>

        {/* Coluna 2: Viagens por Motorista */}
        <section className="rounded-2xl surface-card-indigo text-white p-6 lg:p-7 flex flex-col justify-between border border-blue-400/30 shadow-md">
          <div>
            <div className="flex items-center justify-between gap-3 mb-5">
              <div>
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-cyan-300" />
                  <h3 className="text-base font-bold text-white">Viagens por Motorista</h3>
                </div>
                <p className="text-xs text-slate-300 mt-0.5">
                  Viagens concluídas, participação e ordenação por volume
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setDriverSortOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'))
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 bg-white/10 hover:bg-white/20 border border-white/20 rounded-lg transition-colors cursor-pointer"
                  title="Alternar ordenação por volume"
                >
                  <ArrowUpDown className="h-3 w-3" />
                  {driverSortOrder === 'desc' ? 'Maior volume' : 'Menor volume'}
                </button>
                <button
                  type="button"
                  onClick={() => onNavigate('driver-performance')}
                  className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap cursor-pointer flex items-center gap-1"
                >
                  Ranking <ChevronRight className="h-3 w-3" />
                </button>
              </div>
            </div>

            <div className="space-y-3">
              {driverStats.length === 0 ? (
                <p className="text-sm text-slate-400 py-8 text-center">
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
                        onNavigate('driver-performance');
                      }}
                      className="w-full text-left rounded-xl p-3.5 bg-[#060E23]/80 border border-blue-500/20 hover:border-cyan-400/50 hover:bg-blue-500/15 transition-all cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2.5 text-xs">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg text-[10px] font-mono font-bold bg-cyan-500/20 text-cyan-200 border border-cyan-400/30 shrink-0">
                            #{idx + 1}
                          </span>
                          <div className="min-w-0">
                            <span className="font-semibold text-white block truncate">
                              {d.driver.name}
                            </span>
                            <span className="text-[10px] font-mono text-slate-400">
                              Cód. {d.driver.code}
                            </span>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="font-mono font-extrabold text-sm text-white">
                            {d.tripsInPeriod}{' '}
                            <span className="text-[10px] text-cyan-300">
                              ({d.participationPct.toFixed(1)}%)
                            </span>
                          </span>
                        </div>
                      </div>

                      <div className="mt-2.5 h-1.5 w-full rounded-full bg-[#040916] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#2563EB] to-[#22D3EE] transition-all duration-300"
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-blue-400/20 flex items-center justify-between text-xs text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <Award className="h-4 w-4 text-cyan-300" />
              Média:{' '}
              {kpis.avgTripsPerDriver !== null
                ? `${kpis.avgTripsPerDriver} viag./mot.`
                : INSUFFICIENT_DATA_LABEL}
            </span>
            <span className="font-mono text-cyan-300">{drivers.length} motoristas habilitados</span>
          </div>
        </section>
      </div>

      {/* =========================================================================
          SEÇÃO 4: VIAGENS POR VEÍCULO E DISTRIBUIÇÃO (2 Colunas)
          - Desempenho e utilização da frota (viagens por placa e % participação)
          - Gráfico de distribuição Donut com 3 visualizações (Status / Fábrica / Motorista)
      ========================================================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Coluna 1: Frota & Utilização */}
        <section className="rounded-2xl surface-card p-6 lg:p-7 flex flex-col justify-between border border-blue-500/20 shadow-md">
          <div>
            <div className="flex items-center justify-between gap-3 mb-5">
              <div>
                <div className="flex items-center gap-2">
                  <Truck className="h-4 w-4 text-cyan-400" />
                  <h3 className="text-base font-bold text-white">Desempenho por Veículo</h3>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Viagens concluídas, quilometragem acumulada e taxa de utilização
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('vehicle-analysis')}
                className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap cursor-pointer flex items-center gap-1"
              >
                Frota <ChevronRight className="h-3 w-3" />
              </button>
            </div>

            <div className="space-y-3">
              {vehicleStats.length === 0 ? (
                <p className="text-sm text-slate-400 py-8 text-center">
                  Nenhum veículo com viagens no período selecionado.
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
                      onClick={() => onNavigate('vehicle-analysis')}
                      className="w-full text-left rounded-xl p-3.5 bg-[#060E23]/80 border border-blue-500/20 hover:border-cyan-400/50 hover:bg-blue-500/10 transition-all cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2.5 text-xs">
                        <div className="min-w-0">
                          <span className="font-mono font-bold text-white block">
                            {vs.vehicle.plate}
                          </span>
                          <span className="text-[10px] text-slate-400 block truncate">
                            {vs.vehicle.model || 'Cavalo Mecânico'} ·{' '}
                            {vs.totalKmDriven !== null
                              ? `${vs.totalKmDriven.toLocaleString('pt-BR')} km`
                              : 'Sem odômetro'}
                          </span>
                        </div>

                        <div className="text-right shrink-0">
                          <span className="font-mono font-extrabold text-sm text-cyan-300">
                            {vs.tripsInPeriod}{' '}
                            <span className="text-[10px] text-slate-400">
                              ({vs.participationPct.toFixed(1)}%)
                            </span>
                          </span>
                        </div>
                      </div>

                      <div className="mt-2.5 h-1.5 w-full rounded-full bg-[#040916] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#0284C7] to-[#38BDF8] transition-all duration-300"
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-blue-500/15 flex items-center justify-between text-xs text-slate-400">
            <span>{vehicles.length} carretas cadastradas</span>
            <span className="font-mono text-cyan-300">
              {kpis.avgTripsPerVehicle !== null
                ? `${kpis.avgTripsPerVehicle} viag./veículo`
                : INSUFFICIENT_DATA_LABEL}
            </span>
          </div>
        </section>

        {/* Coluna 2: Gráfico de Distribuição Donut */}
        <section className="rounded-2xl surface-card p-6 lg:p-7 flex flex-col justify-between border border-blue-500/20 shadow-md">
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5">
              <div>
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-cyan-400" />
                  <h3 className="text-base font-bold text-white">Distribuição Operacional</h3>
                </div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Participação percentual interativa no período
                </p>
              </div>

              {/* Toggle de Categoria do Donut */}
              <div className="inline-flex rounded-xl bg-[#060E23] border border-blue-500/20 p-1 text-[11px] self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setDonutCategory('status')}
                  className={`px-3 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                    donutCategory === 'status'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Status
                </button>
                <button
                  type="button"
                  onClick={() => setDonutCategory('factories')}
                  className={`px-3 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                    donutCategory === 'factories'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Fábricas
                </button>
                <button
                  type="button"
                  onClick={() => setDonutCategory('drivers')}
                  className={`px-3 py-1 rounded-lg font-semibold cursor-pointer transition-colors ${
                    donutCategory === 'drivers'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-white'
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

          <div className="mt-5 pt-4 border-t border-blue-500/15 flex items-center justify-between text-xs text-slate-400">
            <span>
              Visão ativa:{' '}
              <strong className="text-cyan-300 capitalize">{donutCategory}</strong>
            </span>
            <span className="font-mono text-white">
              {donutItems.reduce((acc, curr) => acc + curr.value, 0)} viagens representadas
            </span>
          </div>
        </section>
      </div>

      {/* =========================================================================
          SEÇÃO 5: COMPARATIVO ENTRE PERÍODOS
          - Período A vs Período B (meses selecionáveis)
          - Viagens concluídas em A e B
          - Diferença absoluta (A - B)
          - Variação percentual tratada com segurança
          - Indicador visual claro (crescimento/redução)
          - Barras comparativas e destaques de fábrica e motorista
      ========================================================================= */}
      <section className="rounded-2xl surface-card p-6 lg:p-7 border border-blue-500/20 shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-cyan-400" />
              <h3 className="text-lg font-bold text-white tracking-tight">
                5. Comparativo Entre Períodos
              </h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Análise comparativa de produtividade, crescimento e evolução entre dois meses
            </p>
          </div>

          {/* Selectors de Mês Base e Comparado */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400 font-semibold">Base:</span>
              <select
                aria-label="Mês base (Período A)"
                value={monthA}
                onChange={(e) => setMonthA(e.target.value)}
                className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-slate-100 font-medium focus:border-cyan-400 focus:outline-none cursor-pointer"
              >
                {monthOptions.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <span className="text-cyan-400 font-bold px-1">vs</span>

            <div className="flex items-center gap-1.5">
              <span className="text-slate-400 font-semibold">Comparado:</span>
              <select
                aria-label="Mês comparado (Período B)"
                value={monthB}
                onChange={(e) => setMonthB(e.target.value)}
                className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-slate-100 font-medium focus:border-cyan-400 focus:outline-none cursor-pointer"
              >
                {monthOptions.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Cards de Métricas Comparativas */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          {/* Card Volume B vs A */}
          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4">
            <p className="text-xs text-slate-400">Total de Viagens Concluídas</p>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-extrabold font-mono text-white">
                {comparison.totalB}
              </span>
              <span className="text-xs font-mono text-slate-400">
                ({comparison.periodBLabel})
              </span>
            </div>
            <p className="mt-1 text-xs font-mono text-slate-400">
              vs <strong className="text-slate-200">{comparison.totalA}</strong> em {comparison.periodALabel}
            </p>
          </div>

          {/* Card Variação Absoluta e Percentual */}
          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4">
            <p className="text-xs text-slate-400">Variação no Período (B - A)</p>
            <div className="mt-2 flex items-baseline gap-2">
              <span
                className={`text-2xl font-extrabold font-mono ${
                  comparison.deltaTrips > 0
                    ? 'text-cyan-300'
                    : comparison.deltaTrips < 0
                    ? 'text-amber-300'
                    : 'text-white'
                }`}
              >
                {comparison.deltaTrips > 0 ? `+${comparison.deltaTrips}` : comparison.deltaTrips}
              </span>
              <span className="text-xs text-slate-400">viagem(ns)</span>
            </div>
            <div className="mt-1 text-xs font-mono font-semibold">
              {comparison.deltaTrips > 0 ? (
                <span className="inline-flex items-center gap-0.5 text-cyan-300">
                  <ArrowUpRight className="h-3.5 w-3.5" />
                  Crescimento de {comparison.deltaPct !== null ? `+${comparison.deltaPct}%` : '—'}
                </span>
              ) : comparison.deltaTrips < 0 ? (
                <span className="inline-flex items-center gap-0.5 text-amber-300">
                  <ArrowDownRight className="h-3.5 w-3.5" />
                  Redução de {comparison.deltaPct !== null ? `${comparison.deltaPct}%` : '—'}
                </span>
              ) : (
                <span className="text-slate-400">Estabilidade (0% de variação)</span>
              )}
            </div>
          </div>

          {/* Card Fábrica que mais cresceu */}
          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4">
            <p className="text-xs text-slate-400">Fábrica com Maior Crescimento</p>
            <p className="mt-2 text-sm font-bold text-white truncate">
              {comparison.topGrowingFactory
                ? `${comparison.topGrowingFactory.code} · ${comparison.topGrowingFactory.name}`
                : INSUFFICIENT_DATA_LABEL}
            </p>
            <p className="mt-1 text-xs font-mono font-semibold text-cyan-300">
              {comparison.topGrowingFactory
                ? `+${comparison.topGrowingFactory.delta} (${comparison.topGrowingFactory.countA} → ${comparison.topGrowingFactory.countB})`
                : 'Sem evolução'}
            </p>
          </div>

          {/* Card Motorista que mais evoluiu */}
          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4">
            <p className="text-xs text-slate-400">Motorista com Maior Evolução</p>
            <p className="mt-2 text-sm font-bold text-white truncate">
              {comparison.topGrowingDriver
                ? comparison.topGrowingDriver.name
                : INSUFFICIENT_DATA_LABEL}
            </p>
            <p className="mt-1 text-xs font-mono font-semibold text-cyan-300">
              {comparison.topGrowingDriver
                ? `+${comparison.topGrowingDriver.delta} (${comparison.topGrowingDriver.countA} → ${comparison.topGrowingDriver.countB})`
                : 'Sem evolução'}
            </p>
          </div>
        </div>

        {/* Visual Comparative Breakdown Bar */}
        <div className="rounded-xl bg-[#060E23]/80 border border-blue-500/15 p-4">
          <div className="flex items-center justify-between text-xs text-slate-300 mb-2">
            <span>
              {comparison.periodALabel}: <strong className="text-white">{comparison.totalA}</strong>
            </span>
            <span className="font-semibold text-cyan-300">
              {comparison.periodBLabel}: <strong className="text-white">{comparison.totalB}</strong>
            </span>
          </div>

          {/* Side by side proportional bars */}
          {(() => {
            const maxVal = Math.max(1, comparison.totalA, comparison.totalB);
            const pctA = Math.round((comparison.totalA / maxVal) * 100);
            const pctB = Math.round((comparison.totalB / maxVal) * 100);
            return (
              <div className="space-y-2">
                <div className="h-3 w-full rounded-full bg-[#040916] overflow-hidden flex items-center">
                  <div
                    className="h-full rounded-full bg-slate-500 transition-all duration-300"
                    style={{ width: `${Math.max(6, pctA)}%` }}
                    title={`${comparison.periodALabel}: ${comparison.totalA} viagens`}
                  />
                </div>
                <div className="h-3 w-full rounded-full bg-[#040916] overflow-hidden flex items-center">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] transition-all duration-300"
                    style={{ width: `${Math.max(6, pctB)}%` }}
                    title={`${comparison.periodBLabel}: ${comparison.totalB} viagens`}
                  />
                </div>
              </div>
            );
          })()}
        </div>
      </section>

      {/* =========================================================================
          SEÇÃO 6: RESUMO OPERACIONAL — VIAGENS RECENTES
          - Tabela de viagens recentes ordenadas pela movimentação mais recente
          - Colunas:
            1. Pedido (número do pedido / chips de pedidos vinculados ou tripNumber)
            2. Motorista
            3. Fábrica
            4. Veículo
            5. Agendamento (Data + Horário via formatTripScheduleDisplay)
            6. Status Atual (TripStatusBadge)
            7. Última Movimentação (etapa registrada + data/hora)
          - Clique na linha abre TripTimelineModal (5 etapas + rastreabilidade GPS)
          - Botão de navegação rápida para ver todas as viagens
      ========================================================================= */}
      <section className="rounded-2xl surface-card overflow-hidden border border-blue-500/20 shadow-md">
        <div className="px-6 py-5 border-b border-blue-500/15 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-cyan-400" />
              <h3 className="text-base font-bold text-white">
                6. Resumo Operacional — Viagens Recentes
              </h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Ordenadas pela movimentação mais recente · Clique em uma linha para abrir a linha do
              tempo com GPS
            </p>
          </div>

          <button
            type="button"
            onClick={() => onNavigate('trips')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-cyan-200 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/35 rounded-xl transition-all cursor-pointer whitespace-nowrap"
          >
            Ver todas as viagens <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#060E23]/90 border-b border-blue-500/15 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 pl-6 pr-3">Pedido / Viagem</th>
                <th className="py-3.5 px-3">Motorista</th>
                <th className="py-3.5 px-3">Fábrica</th>
                <th className="py-3.5 px-3">Veículo</th>
                <th className="py-3.5 px-3">Agendamento</th>
                <th className="py-3.5 px-3">Status Atual</th>
                <th className="py-3.5 pl-3 pr-6 text-right">Última Movimentação</th>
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
