import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  Award,
  Building2,
  Clock,
  Gauge,
  Route,
  SlidersHorizontal,
  Truck,
  Users,
} from 'lucide-react';
import {
  EntityKpiComparisonChart,
  KpiSparkline,
  KpiTrendSplineChart,
  MonthlyKmBarChart,
  TripsVsKmChart,
} from '../components/kpi/KpiCharts.tsx';
import { KpiFormulaSettingsTab } from '../components/kpi/KpiFormulaSettingsTab.tsx';
import { KpiGlobalFilterBar } from '../components/kpi/KpiGlobalFilterBar.tsx';
import {
  DeltaEvaluationBadge,
  DriverPerformanceKpiView,
  FactoryPerformanceView,
  FleetPerformanceKpiView,
  RankingsAndComparisonView,
} from '../components/kpi/KpiSubViews.tsx';
import type {
  Driver,
  Factory,
  KpiCode,
  PeriodFilter,
  PlatformSettings,
  Trip,
  Vehicle,
} from '../types.ts';
import {
  formatMonthLabel,
  getMonthKey,
  getTripAnchorDate,
  isTripRealized,
  PERIOD_PRESET_LABELS,
} from '../utils/analytics.ts';
import type { KpiGlobalFilter } from '../utils/kpiEngine.ts';
import {
  computeDriverKpiRows,
  computeFactoryKpiRows,
  computeKpiDashboardCards,
  computeKpiMonthlySeries,
  computeVehicleKpiRows,
  computeWaitHotspots,
  DEFAULT_KPI_GLOBAL_FILTER,
  filterTripsByEntity,
  filterTripsForKpis,
  formatKpiHours,
  formatKpiValue,
  getDefinitionByCode,
} from '../utils/kpiEngine.ts';

interface PerformanceCenterPageProps {
  trips: Trip[];
  drivers: Driver[];
  factories: Factory[];
  vehicles: Vehicle[];
  settings: PlatformSettings;
  isAdmin: boolean;
  periodFilter?: PeriodFilter;
  onPeriodFilterChange?: (next: PeriodFilter) => void;
  onSettingsUpdated: () => void;
}

type CenterTab =
  | 'overview'
  | 'factories'
  | 'drivers'
  | 'fleet'
  | 'rankings'
  | 'settings';

const SUB_TABS: Array<{ id: CenterTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Dashboard de Performance', icon: Gauge },
  { id: 'factories', label: 'Performance por Fábrica', icon: Building2 },
  { id: 'drivers', label: 'Performance dos Motoristas', icon: Users },
  { id: 'fleet', label: 'Performance da Frota', icon: Truck },
  { id: 'rankings', label: 'Rankings & Comparativo', icon: Award },
  { id: 'settings', label: 'Fórmulas e Config.', icon: SlidersHorizontal },
];

function deriveSyncedHeaderPeriod(filter: KpiGlobalFilter, referenceDate = new Date()): PeriodFilter {
  if (filter.monthKey !== 'ALL') {
    const thisMonthKey = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;
    const prevDt = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1);
    const lastMonthKey = `${prevDt.getFullYear()}-${String(prevDt.getMonth() + 1).padStart(2, '0')}`;
    if (filter.monthKey === thisMonthKey) return { preset: 'thisMonth' };
    if (filter.monthKey === lastMonthKey) return { preset: 'lastMonth' };
    return { preset: 'all' };
  }
  if (filter.year !== 'ALL') {
    if (filter.year === String(referenceDate.getFullYear())) return { preset: 'thisYear' };
    if (filter.year === String(referenceDate.getFullYear() - 1)) return { preset: 'lastYear' };
    return { preset: 'all' };
  }
  return filter.period;
}

export function PerformanceCenterPage({
  trips,
  drivers,
  factories,
  vehicles,
  settings,
  isAdmin,
  periodFilter,
  onPeriodFilterChange,
  onSettingsUpdated,
}: PerformanceCenterPageProps) {
  const [activeTab, setActiveTab] = useState<CenterTab>('overview');
  const [filter, setFilter] = useState<KpiGlobalFilter>(() => ({
    ...DEFAULT_KPI_GLOBAL_FILTER,
    period: periodFilter ?? DEFAULT_KPI_GLOBAL_FILTER.period,
  }));
  const [trendCode, setTrendCode] = useState<Exclude<KpiCode, 'KM'>>('TMV');
  const [compareMetric, setCompareMetric] = useState<KpiCode>('TMV');

  const lastSyncedHeaderPeriodRef = useRef<PeriodFilter | undefined>(periodFilter);

  useEffect(() => {
    if (!periodFilter) return;
    const prevExt = lastSyncedHeaderPeriodRef.current;
    const isSameAsLastExternal =
      prevExt &&
      prevExt.preset === periodFilter.preset &&
      (prevExt.startDate ?? '') === (periodFilter.startDate ?? '') &&
      (prevExt.endDate ?? '') === (periodFilter.endDate ?? '');
    if (isSameAsLastExternal) return;

    lastSyncedHeaderPeriodRef.current = periodFilter;
    setFilter((prev) => ({
      ...prev,
      period: periodFilter,
      monthKey: 'ALL',
      year: 'ALL',
    }));
  }, [periodFilter]);

  function handleFilterChange(next: KpiGlobalFilter) {
    setFilter(next);
    if (onPeriodFilterChange) {
      const synced = deriveSyncedHeaderPeriod(next);
      lastSyncedHeaderPeriodRef.current = synced;
      onPeriodFilterChange(synced);
    }
  }

  const definitions = settings.kpiDefinitions ?? [];
  const unconfirmedCount = definitions.filter((d) => !d.confirmed).length;

  const entityLookup = useMemo(
    () => ({ factories, drivers, vehicles }),
    [factories, drivers, vehicles]
  );

  const realizedTripsTotal = useMemo(() => trips.filter(isTripRealized), [trips]);

  const entityScopedRealized = useMemo(
    () => filterTripsByEntity(trips, filter, entityLookup),
    [trips, filter, entityLookup]
  );

  const latestAvailableMonth = useMemo(() => {
    const source = entityScopedRealized.length > 0 ? entityScopedRealized : realizedTripsTotal;
    const keys = source
      .map((t) => getMonthKey(getTripAnchorDate(t)))
      .filter((k): k is string => Boolean(k))
      .sort((a, b) => b.localeCompare(a));
    return keys[0] ?? null;
  }, [entityScopedRealized, realizedTripsTotal]);

  const filteredTrips = useMemo(
    () => filterTripsForKpis(trips, filter, new Date(), entityLookup),
    [trips, filter, entityLookup]
  );

  const kpiCards = useMemo(
    () => computeKpiDashboardCards(trips, definitions, filter, new Date(), entityLookup),
    [trips, definitions, filter, entityLookup]
  );

  const effectiveYear =
    filter.year !== 'ALL'
      ? filter.year
      : filter.period.preset === 'lastYear'
      ? String(new Date().getFullYear() - 1)
      : filter.period.preset === 'thisYear'
      ? String(new Date().getFullYear())
      : 'ALL';

  const monthlySeries = useMemo(
    () =>
      computeKpiMonthlySeries(
        trips,
        definitions,
        filter,
        6,
        new Date(),
        effectiveYear,
        entityLookup,
        filter.monthKey
      ),
    [trips, definitions, filter, effectiveYear, entityLookup]
  );

  const factoryRows = useMemo(
    () => computeFactoryKpiRows(factories, trips, definitions, filter, new Date(), entityLookup),
    [factories, trips, definitions, filter, entityLookup]
  );

  const driverRows = useMemo(
    () => computeDriverKpiRows(drivers, factories, trips, definitions, filter, new Date(), entityLookup),
    [drivers, factories, trips, definitions, filter, entityLookup]
  );

  const vehicleRows = useMemo(
    () => computeVehicleKpiRows(vehicles, trips, definitions, filter, new Date(), entityLookup),
    [vehicles, trips, definitions, filter, entityLookup]
  );

  const tmeDef = getDefinitionByCode(definitions, 'TME');
  const waitHotspots = useMemo(
    () => computeWaitHotspots(factories, trips, tmeDef, filter, new Date(), entityLookup),
    [factories, trips, tmeDef, filter, entityLookup]
  );

  const compareDef = getDefinitionByCode(definitions, compareMetric);
  const trendDef = getDefinitionByCode(definitions, trendCode);

  const activePeriodText =
    filter.monthKey !== 'ALL'
      ? formatMonthLabel(filter.monthKey)
      : filter.year !== 'ALL'
      ? `Ano ${filter.year}`
      : PERIOD_PRESET_LABELS[filter.period.preset];

  return (
    <div className="space-y-6">
      {/* Module Header + Sub-tabs */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-blue-600/20 border border-cyan-400/30 text-[10px] font-mono font-bold uppercase tracking-wider text-cyan-300">
              <Activity className="h-3 w-3" />
              Central de Desempenho
            </span>
            <span className="text-[11px] font-mono text-slate-400">
              {filteredTrips.length} viagem(ns) concluída(s) no recorte · {activePeriodText}
            </span>
          </div>
          <h2 className="text-2xl font-bold text-white tracking-tight mt-1">
            Indicadores Operacionais (KPIs) e Produtividade
          </h2>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-2xl bg-[#060E23] p-1.5 border border-blue-500/20">
          {SUB_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-gradient-to-r from-[#1D4ED8] to-[#0EA5E9] text-white shadow-md shadow-blue-950/40'
                    : 'text-slate-300 hover:text-white hover:bg-blue-500/10'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Formula validation notice when unconfirmed */}
      {unconfirmedCount > 0 && activeTab !== 'settings' && (
        <div className="rounded-2xl bg-amber-500/10 border border-amber-400/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-100">
            <AlertCircle className="h-4 w-4 text-amber-300 shrink-0 mt-0.5" />
            <span>
              {unconfirmedCount} fórmula(s) de KPI ainda utilizam a definição inicial sugerida e aguardam validação operacional.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className="px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-xs font-semibold text-amber-200 whitespace-nowrap cursor-pointer self-start sm:self-auto"
          >
            Revisar e confirmar fórmulas
          </button>
        </div>
      )}

      {activeTab !== 'settings' && (
        <KpiGlobalFilterBar
          value={filter}
          onChange={handleFilterChange}
          factories={factories}
          drivers={drivers}
          vehicles={vehicles}
          trips={trips}
        />
      )}

      {activeTab !== 'settings' && filteredTrips.length === 0 && realizedTripsTotal.length > 0 && (
        <div className="rounded-2xl bg-blue-950/50 border border-cyan-400/35 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {entityScopedRealized.length > 0 ? (
            <>
              <p className="text-xs text-slate-200">
                Nenhuma viagem concluída no recorte <strong className="text-white">{activePeriodText}</strong>, mas há{' '}
                <strong className="text-cyan-300 font-mono">{entityScopedRealized.length}</strong> viagem(ns) concluída(s) na base histórica
                {latestAvailableMonth ? ` (mais recente: ${formatMonthLabel(latestAvailableMonth)})` : ''}.
              </p>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {latestAvailableMonth && (
                  <button
                    type="button"
                    onClick={() =>
                      handleFilterChange({
                        ...filter,
                        period: { preset: 'all' },
                        monthKey: latestAvailableMonth,
                        year: 'ALL',
                      })
                    }
                    className="px-3 py-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 text-xs font-semibold text-cyan-200 cursor-pointer"
                  >
                    Ver {formatMonthLabel(latestAvailableMonth)}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    handleFilterChange({
                      ...filter,
                      period: { preset: 'all' },
                      monthKey: 'ALL',
                      year: 'ALL',
                    })
                  }
                  className="px-3 py-1.5 rounded-xl bg-blue-600/25 hover:bg-blue-600/40 border border-blue-400/35 text-xs font-semibold text-white cursor-pointer"
                >
                  Ver todo o período
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="text-xs text-slate-200">
                Nenhuma viagem concluída corresponde aos filtros de entidade/origem selecionados, mas há{' '}
                <strong className="text-cyan-300 font-mono">{realizedTripsTotal.length}</strong> viagem(ns) concluída(s) na base histórica.
              </p>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    handleFilterChange({
                      ...DEFAULT_KPI_GLOBAL_FILTER,
                      period: { preset: 'all' },
                    })
                  }
                  className="px-3 py-1.5 rounded-xl bg-blue-600/25 hover:bg-blue-600/40 border border-blue-400/35 text-xs font-semibold text-white cursor-pointer"
                >
                  Limpar filtros e ver tudo
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === 'overview' && (
        <div className="space-y-6">
          {/* 5 Top KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4">
            {kpiCards.map((card, idx) => {
              const isHero = idx === 1; // TMV highlighted subtly like reference
              return (
                <div
                  key={card.definition.code}
                  className={`rounded-2xl p-4 flex flex-col justify-between gap-3 ${
                    isHero ? 'surface-card-cyan' : 'surface-card-interactive'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-blue-600/25 border border-cyan-400/30 font-mono text-[11px] font-bold text-cyan-200">
                        {card.definition.acronym}
                      </span>
                      <span className="text-[10px] font-mono text-slate-400">
                        {card.definition.unit === 'hours' ? 'horas' : 'km'}
                      </span>
                    </div>
                    <p className="text-xs font-semibold text-slate-200 mt-2 truncate" title={card.definition.name}>
                      {card.definition.name}
                    </p>
                    <p
                      className={`mt-1.5 font-mono font-bold tracking-tight ${
                        card.current.value === null
                          ? 'text-sm text-slate-400'
                          : 'text-xl text-white'
                      }`}
                    >
                      {formatKpiValue(card.current.value, card.definition.unit)}
                    </p>
                  </div>

                  <KpiSparkline
                    points={card.sparkline}
                    stroke={idx % 2 === 0 ? '#38BDF8' : '#22D3EE'}
                  />

                  <div className="space-y-1.5 pt-1 border-t border-blue-500/15">
                    <div className="flex items-center justify-between gap-1">
                      <DeltaEvaluationBadge delta={card.delta} />
                    </div>
                    <p className="text-[10px] text-slate-400 leading-tight">
                      {card.current.totalTrips === 0
                        ? 'Sem viagens concluídas no recorte selecionado'
                        : card.current.value === null
                        ? `0/${card.current.totalTrips} considerada(s) — sem registros de ${card.definition.formulaLabel}`
                        : `${card.current.consideredCount} viagem(ns) considerada(s)${
                            card.current.incompleteCount > 0
                              ? ` · ${card.current.incompleteCount} incompleta(s)`
                              : ''
                          }`}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Row 1 of Charts: KPI Evolution + Monthly KM */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <div className="xl:col-span-7 rounded-2xl surface-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-white">Evolução dos KPIs</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {trendDef.name} — fórmula: {trendDef.formulaLabel}
                  </p>
                </div>
                <div className="flex gap-1 rounded-xl bg-[#060E23] p-1 border border-blue-500/20">
                  {(['TMA', 'TMV', 'TMC', 'TME'] as Array<Exclude<KpiCode, 'KM'>>).map((code) => (
                    <button
                      key={code}
                      type="button"
                      onClick={() => setTrendCode(code)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                        trendCode === code ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      {code}
                    </button>
                  ))}
                </div>
              </div>
              <KpiTrendSplineChart
                series={monthlySeries}
                selectedCode={trendCode}
                definition={trendDef}
              />
            </div>

            <div className="xl:col-span-5 rounded-2xl surface-card p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-white">KM Rodados por Mês</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Volume consolidado de quilometragem com registro real
                  </p>
                </div>
                <Route className="h-4 w-4 text-cyan-400 shrink-0" />
              </div>
              <MonthlyKmBarChart series={monthlySeries} />
            </div>
          </div>

          {/* Metric switcher for Entity Comparison Charts (Charts 3, 4, 5) */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#060E23]/90 border border-blue-500/20 px-4 py-3">
            <span className="text-xs font-semibold text-slate-200">
              Indicador comparado nos gráficos por Fábrica, Motorista e Veículo:
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(['TMA', 'TMV', 'TMC', 'TME', 'KM'] as KpiCode[]).map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setCompareMetric(code)}
                  className={`px-3 py-1 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                    compareMetric === code
                      ? 'bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] text-white'
                      : 'bg-[#0B1736] text-slate-300 hover:text-white border border-blue-500/20'
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>
          </div>

          {/* Row 2 of Charts: Factory Comparison + Driver Comparison + Vehicle Comparison */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            <div className="rounded-2xl surface-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">
                  Comparação por Fábrica ({compareMetric})
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveTab('factories')}
                  className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                >
                  Detalhar
                </button>
              </div>
              <EntityKpiComparisonChart
                unit={compareDef.unit}
                onItemClick={() => setActiveTab('factories')}
                data={factoryRows.map((r) => ({
                  id: r.factory.id,
                  label: `${r.factory.code} — ${r.factory.name}`,
                  sublabel: r.factory.uf,
                  value: r[compareMetric].value,
                  consideredCount: r[compareMetric].consideredCount,
                  totalTrips: r.tripsCount,
                }))}
              />
            </div>

            <div className="rounded-2xl surface-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">
                  Comparação por Motorista ({compareMetric})
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveTab('drivers')}
                  className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                >
                  Detalhar
                </button>
              </div>
              <EntityKpiComparisonChart
                unit={compareDef.unit}
                onItemClick={() => setActiveTab('drivers')}
                data={driverRows.slice(0, 7).map((r) => ({
                  id: r.driver.id,
                  label: `${r.driver.code} — ${r.driver.name}`,
                  value: r[compareMetric].value,
                  consideredCount: r[compareMetric].consideredCount,
                  totalTrips: r.tripsCount,
                }))}
              />
            </div>

            <div className="rounded-2xl surface-card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white">
                  Comparação por Veículo ({compareMetric})
                </h3>
                <button
                  type="button"
                  onClick={() => setActiveTab('fleet')}
                  className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                >
                  Detalhar
                </button>
              </div>
              <EntityKpiComparisonChart
                unit={compareDef.unit}
                onItemClick={() => setActiveTab('fleet')}
                data={vehicleRows.slice(0, 7).map((r) => ({
                  id: r.vehicle.id,
                  label: r.vehicle.plate,
                  sublabel: r.vehicle.model,
                  value: r[compareMetric].value,
                  consideredCount: r[compareMetric].consideredCount,
                  totalTrips: r.tripsCount,
                }))}
              />
            </div>
          </div>

          {/* Row 3: Chart 6 (Trips x KM) + Wait Hotspots (TME) */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
            <div className="xl:col-span-7 rounded-2xl surface-card p-5 space-y-4">
              <div>
                <h3 className="text-base font-bold text-white">Viagens x KM Rodados</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Correlação mensal entre volume de deslocamentos e quilometragem total percorrida
                </p>
              </div>
              <TripsVsKmChart series={monthlySeries} />
            </div>

            <div className="xl:col-span-5 rounded-2xl surface-card p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-bold text-white">Pontos Críticos de Espera (TME)</h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Unidades com maior tempo médio de espera registrado
                  </p>
                </div>
                <Clock className="h-4 w-4 text-cyan-400 shrink-0" />
              </div>

              {waitHotspots.length === 0 ? (
                <div className="rounded-xl bg-[#060E23] border border-blue-500/20 p-5 text-center space-y-1.5">
                  <p className="text-xs font-semibold text-slate-200">
                    Nenhum tempo de espera calculado neste recorte
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Preencha os eventos de espera/descarga no registro da viagem ({tmeDef.formulaLabel}) para identificar gargalos por fábrica.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {waitHotspots.map((spot) => (
                    <div
                      key={spot.factoryId}
                      className="rounded-xl bg-[#060E23] border border-blue-500/20 p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-white truncate">
                          <span className="font-mono text-cyan-300 mr-1.5">{spot.code}</span>
                          {spot.name} ({spot.uf})
                        </p>
                        <p className="text-[10px] text-slate-400 mt-0.5">
                          {spot.consideredCount} de {spot.totalTrips} viagem(ns) com espera registrada
                        </p>
                      </div>
                      <span className="font-mono text-sm font-bold text-amber-300 shrink-0">
                        {formatKpiHours(spot.avgWaitHours)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {activeTab === 'factories' && (
        <FactoryPerformanceView
          factories={factories}
          drivers={drivers}
          vehicles={vehicles}
          trips={trips}
          definitions={definitions}
          filter={filter}
        />
      )}

      {activeTab === 'drivers' && (
        <DriverPerformanceKpiView
          drivers={drivers}
          factories={factories}
          vehicles={vehicles}
          trips={trips}
          definitions={definitions}
          filter={filter}
        />
      )}

      {activeTab === 'fleet' && (
        <FleetPerformanceKpiView
          vehicles={vehicles}
          factories={factories}
          drivers={drivers}
          trips={trips}
          definitions={definitions}
          filter={filter}
        />
      )}

      {activeTab === 'rankings' && (
        <RankingsAndComparisonView
          drivers={drivers}
          factories={factories}
          vehicles={vehicles}
          trips={trips}
          definitions={definitions}
          filter={filter}
        />
      )}

      {activeTab === 'settings' && (
        <KpiFormulaSettingsTab
          settings={settings}
          isAdmin={isAdmin}
          onSaved={onSettingsUpdated}
        />
      )}
    </div>
  );
}
