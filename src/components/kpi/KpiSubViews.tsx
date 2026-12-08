import { useMemo, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  Award,
  Building2,
  CalendarRange,
  ChevronRight,
  Minus,
  Truck,
  User,
} from 'lucide-react';
import type {
  Driver,
  Factory,
  KpiCode,
  KpiDefinition,
  PeriodFilter,
  Trip,
  Vehicle,
} from '../../types.ts';
import type {
  KpiDeltaSummary,
  KpiEvaluation,
  KpiGlobalFilter,
  RankingMetricKey,
} from '../../utils/kpiEngine.ts';
import {
  aggregateKpi,
  compareKpiPeriods,
  computeDriverKpiRows,
  computeDynamicRankings,
  computeFactoryKpiRows,
  computeVehicleKpiRows,
  derivePreviousGlobalFilter,
  evaluateKpiDelta,
  filterTripsForKpis,
  formatKpiValue,
  getDefinitionByCode,
} from '../../utils/kpiEngine.ts';
import {
  EntityKpiComparisonChart,
  KpiTrendSplineChart,
  MonthlyKmBarChart,
} from './KpiCharts.tsx';

export function DeltaEvaluationBadge({
  delta,
}: {
  delta: KpiDeltaSummary;
}) {
  if (delta.evaluation === null || delta.deltaPct === null) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800/70 border border-slate-700 text-[10px] font-medium text-slate-400">
        Sem base anterior
      </span>
    );
  }

  const labelMap: Record<KpiEvaluation, string> = {
    MELHORA: 'Melhora',
    PIORA: 'Piora',
    ESTABILIDADE: 'Estabilidade',
    NEUTRO: 'Volume',
  };

  const styleMap: Record<KpiEvaluation, string> = {
    MELHORA: 'bg-emerald-500/15 border-emerald-400/35 text-emerald-300',
    PIORA: 'bg-rose-500/15 border-rose-400/35 text-rose-300',
    ESTABILIDADE: 'bg-blue-500/15 border-blue-400/30 text-blue-200',
    NEUTRO: 'bg-cyan-500/15 border-cyan-400/35 text-cyan-200',
  };

  const Icon =
    delta.trendDirection === 'UP'
      ? ArrowUpRight
      : delta.trendDirection === 'DOWN'
      ? ArrowDownRight
      : Minus;

  const sign = delta.deltaPct > 0 ? '+' : '';

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold font-mono tabular-nums whitespace-nowrap shrink-0 ${styleMap[delta.evaluation]}`}
    >
      <Icon className="h-3 w-3 shrink-0" />
      {sign}
      {delta.deltaPct.toFixed(1)}% · {labelMap[delta.evaluation]}
    </span>
  );
}

const METRIC_SELECTOR_OPTIONS: KpiCode[] = ['TMA', 'TMV', 'TMC', 'TME', 'KM'];

export function FactoryPerformanceView({
  factories,
  drivers,
  vehicles,
  trips,
  definitions,
  filter,
}: {
  factories: Factory[];
  drivers?: Driver[];
  vehicles?: Vehicle[];
  trips: Trip[];
  definitions: KpiDefinition[];
  filter: KpiGlobalFilter;
}) {
  const [selectedMetric, setSelectedMetric] = useState<KpiCode>('TMV');
  const [selectedFactoryId, setSelectedFactoryId] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      computeFactoryKpiRows(factories, trips, definitions, filter, new Date(), {
        factories,
        drivers,
        vehicles,
      }),
    [factories, drivers, vehicles, trips, definitions, filter]
  );

  const activeDef = getDefinitionByCode(definitions, selectedMetric);
  const selectedRow =
    rows.find((r) => r.factory.id === selectedFactoryId) ?? rows[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-6 rounded-2xl surface-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-white">Comparativo de KPIs por Fábrica</h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Clique em qualquer unidade para abrir o detalhamento operacional.
              </p>
            </div>
            <div className="flex flex-wrap gap-1 rounded-xl bg-[#060E23] p-1 border border-blue-500/20">
              {METRIC_SELECTOR_OPTIONS.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setSelectedMetric(code)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                    selectedMetric === code
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>
          </div>

          <EntityKpiComparisonChart
            unit={activeDef.unit}
            onItemClick={(id) => setSelectedFactoryId(id)}
            data={rows.map((r) => ({
              id: r.factory.id,
              label: `${r.factory.code} — ${r.factory.name}`,
              sublabel: r.factory.uf,
              value: r[selectedMetric].value,
              consideredCount: r[selectedMetric].consideredCount,
              totalTrips: r.tripsCount,
            }))}
          />
        </div>

        <div className="xl:col-span-6 rounded-2xl surface-card p-5 space-y-4">
          {selectedRow ? (
            <>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-[11px] font-mono uppercase tracking-wider text-cyan-300">
                    Detalhamento da Fábrica · Cód. {selectedRow.factory.code}
                  </span>
                  <h3 className="text-lg font-bold text-white mt-0.5">
                    {selectedRow.factory.name} ({selectedRow.factory.uf})
                  </h3>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-blue-500/15 border border-blue-400/30 font-mono text-xs text-cyan-200">
                  {selectedRow.tripsCount} viagens
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {(['TMA', 'TMV', 'TMC', 'TME', 'KM'] as KpiCode[]).map((code) => {
                  const def = getDefinitionByCode(definitions, code);
                  const agg = selectedRow[code];
                  return (
                    <div key={code} className="rounded-xl bg-[#060E23] border border-blue-500/20 p-3">
                      <span className="text-[10px] font-mono font-bold text-cyan-300">{code}</span>
                      <p className="text-sm font-bold font-mono text-white mt-1">
                        {formatKpiValue(agg.value, def.unit)}
                      </p>
                      <p className="text-[10px] text-slate-400 mt-0.5">
                        {agg.consideredCount}/{agg.totalTrips} válidas
                      </p>
                    </div>
                  );
                })}
                <div className="rounded-xl bg-[#060E23] border border-blue-500/20 p-3">
                  <span className="text-[10px] font-mono font-bold text-cyan-300">KM / Viagem</span>
                  <p className="text-sm font-bold font-mono text-white mt-1">
                    {formatKpiValue(selectedRow.avgKmPerTrip, 'km')}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">Média por deslocamento</p>
                </div>
              </div>

              <div className="pt-2 border-t border-blue-500/15">
                <p className="text-xs font-semibold text-slate-300 mb-2">
                  Evolução mensal de {selectedMetric === 'KM' ? 'TMV' : selectedMetric} em {selectedRow.factory.name}
                </p>
                <KpiTrendSplineChart
                  series={selectedRow.monthlySeries}
                  selectedCode={selectedMetric === 'KM' ? 'TMV' : selectedMetric}
                  definition={getDefinitionByCode(definitions, selectedMetric === 'KM' ? 'TMV' : selectedMetric)}
                />
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-400 py-10 text-center">Nenhuma fábrica cadastrada.</p>
          )}
        </div>
      </div>

      {/* Comparative Table */}
      <div className="rounded-2xl surface-card overflow-hidden">
        <div className="px-5 py-4 border-b border-blue-500/15 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-cyan-400" />
            <h3 className="text-sm font-bold text-white">Tabela Comparativa por Fábrica</h3>
          </div>
          <span className="text-[11px] text-slate-400">Clique em uma linha para inspecionar</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3 px-4">Fábrica</th>
                <th className="py-3 px-3 text-right">Viagens</th>
                <th className="py-3 px-3 text-right">TMA</th>
                <th className="py-3 px-3 text-right">TMV</th>
                <th className="py-3 px-3 text-right">TMC</th>
                <th className="py-3 px-3 text-right">TME</th>
                <th className="py-3 px-4 text-right">KM Rodados</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10">
              {rows.map((row) => {
                const isSelected = selectedRow?.factory.id === row.factory.id;
                return (
                  <tr
                    key={row.factory.id}
                    onClick={() => setSelectedFactoryId(row.factory.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-blue-600/15' : 'hover:bg-blue-500/10'
                    }`}
                  >
                    <td className="py-3 px-4 font-semibold text-white whitespace-nowrap">
                      <span className="font-mono text-cyan-300 mr-2">{row.factory.code}</span>
                      {row.factory.name} ({row.factory.uf})
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-bold text-white">{row.tripsCount}</td>
                    <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMA.value, 'hours')}</td>
                    <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMV.value, 'hours')}</td>
                    <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMC.value, 'hours')}</td>
                    <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TME.value, 'hours')}</td>
                    <td className="py-3 px-4 text-right font-mono font-semibold text-cyan-200">{formatKpiValue(row.KM.value, 'km')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function DriverPerformanceKpiView({
  drivers,
  factories,
  vehicles,
  trips,
  definitions,
  filter,
}: {
  drivers: Driver[];
  factories: Factory[];
  vehicles?: Vehicle[];
  trips: Trip[];
  definitions: KpiDefinition[];
  filter: KpiGlobalFilter;
}) {
  const [selectedMetric, setSelectedMetric] = useState<KpiCode>('TMV');
  const [selectedDriverId, setSelectedDriverId] = useState<string>('');
  const [compareDriverId, setCompareDriverId] = useState<string>('');

  const entityLookup = useMemo(
    () => ({ drivers, factories, vehicles }),
    [drivers, factories, vehicles]
  );

  const rows = useMemo(
    () => computeDriverKpiRows(drivers, factories, trips, definitions, filter, new Date(), entityLookup),
    [drivers, factories, trips, definitions, filter, entityLookup]
  );

  const selectedRow = rows.find((r) => r.driver.id === selectedDriverId) ?? rows[0] ?? null;
  const compareRow = rows.find((r) => r.driver.id === compareDriverId && r.driver.id !== selectedRow?.driver.id) ?? null;

  const teamBaseline = useMemo(() => {
    const filtered = filterTripsForKpis(trips, { ...filter, driverId: 'ALL' }, new Date(), entityLookup);
    return {
      TMA: aggregateKpi(filtered, getDefinitionByCode(definitions, 'TMA')),
      TMV: aggregateKpi(filtered, getDefinitionByCode(definitions, 'TMV')),
      TMC: aggregateKpi(filtered, getDefinitionByCode(definitions, 'TMC')),
      TME: aggregateKpi(filtered, getDefinitionByCode(definitions, 'TME')),
      KM: aggregateKpi(filtered, getDefinitionByCode(definitions, 'KM')),
      tripsCount: filtered.length,
    };
  }, [trips, definitions, filter, entityLookup]);

  const driverPrevStats = useMemo(() => {
    if (!selectedRow) return null;
    const prev = derivePreviousGlobalFilter({ ...filter, driverId: selectedRow.driver.id });
    if (!prev) return null;
    const prevTrips = filterTripsForKpis(trips, prev.filter, new Date(), entityLookup);
    return {
      label: prev.label,
      TMA: aggregateKpi(prevTrips, getDefinitionByCode(definitions, 'TMA')),
      TMV: aggregateKpi(prevTrips, getDefinitionByCode(definitions, 'TMV')),
      TMC: aggregateKpi(prevTrips, getDefinitionByCode(definitions, 'TMC')),
      TME: aggregateKpi(prevTrips, getDefinitionByCode(definitions, 'TME')),
      KM: aggregateKpi(prevTrips, getDefinitionByCode(definitions, 'KM')),
      tripsCount: prevTrips.length,
    };
  }, [selectedRow, filter, trips, definitions, entityLookup]);

  const activeDef = getDefinitionByCode(definitions, selectedMetric);

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-5 rounded-2xl surface-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-white">Comparação de Motoristas</h3>
              <p className="text-xs text-slate-400">Selecione um motorista para abrir a ficha individual.</p>
            </div>
            <div className="flex flex-wrap gap-1 rounded-xl bg-[#060E23] p-1 border border-blue-500/20">
              {METRIC_SELECTOR_OPTIONS.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setSelectedMetric(code)}
                  className={`px-2 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                    selectedMetric === code ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>
          </div>

          <EntityKpiComparisonChart
            unit={activeDef.unit}
            onItemClick={(id) => setSelectedDriverId(id)}
            data={rows.slice(0, 10).map((r) => ({
              id: r.driver.id,
              label: `${r.driver.code} — ${r.driver.name}`,
              value: r[selectedMetric].value,
              consideredCount: r[selectedMetric].consideredCount,
              totalTrips: r.tripsCount,
            }))}
          />
        </div>

        {/* Individual Driver Dashboard */}
        <div className="xl:col-span-7 rounded-2xl surface-card p-5 space-y-4">
          {selectedRow ? (
            <>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-xl bg-blue-600/25 border border-cyan-400/35 flex items-center justify-center text-cyan-300">
                    <User className="h-4 w-4" />
                  </div>
                  <div>
                    <span className="text-[11px] font-mono text-cyan-300">
                      Ficha Individual · {selectedRow.driver.code}
                    </span>
                    <h3 className="text-lg font-bold text-white">{selectedRow.driver.name}</h3>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Selecionar motorista"
                    value={selectedRow.driver.id}
                    onChange={(e) => setSelectedDriverId(e.target.value)}
                    className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    {rows.map((r) => (
                      <option key={r.driver.id} value={r.driver.id} className="bg-[#08132B]">
                        {r.driver.code} — {r.driver.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Comparar com outro motorista"
                    value={compareDriverId}
                    onChange={(e) => setCompareDriverId(e.target.value)}
                    className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    <option value="" className="bg-[#08132B]">Comparar com outro motorista...</option>
                    {rows
                      .filter((r) => r.driver.id !== selectedRow.driver.id)
                      .map((r) => (
                        <option key={r.driver.id} value={r.driver.id} className="bg-[#08132B]">
                          vs {r.driver.code} — {r.driver.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-blue-500/15 text-[10px] uppercase tracking-wider text-slate-400">
                      <th className="py-2 pr-3">Indicador</th>
                      <th className="py-2 px-2 text-right">Motorista</th>
                      <th className="py-2 px-2 text-right">Média Equipe</th>
                      {compareRow && (
                        <th className="py-2 px-2 text-right">vs {compareRow.driver.code}</th>
                      )}
                      <th className="py-2 pl-2 text-right">vs Período Ant.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-blue-500/10">
                    {(['TMA', 'TMV', 'TMC', 'TME', 'KM'] as KpiCode[]).map((code) => {
                      const def = getDefinitionByCode(definitions, code);
                      const mine = selectedRow[code];
                      const team = teamBaseline[code];
                      const prev = driverPrevStats?.[code] ?? null;
                      const prevDelta = evaluateKpiDelta(mine.value, prev?.value ?? null, def.polarity);
                      return (
                        <tr key={code}>
                          <td className="py-2.5 pr-3 font-semibold text-slate-200">
                            <span className="font-mono text-cyan-300 mr-1.5">{code}</span>
                            <span className="text-[11px] text-slate-400">
                              ({mine.consideredCount}/{mine.totalTrips})
                            </span>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono font-bold text-white">
                            {formatKpiValue(mine.value, def.unit)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono text-slate-300">
                            {formatKpiValue(code === 'KM' ? team.avgPerTrip : team.value, def.unit)}
                          </td>
                          {compareRow && (
                            <td className="py-2.5 px-2 text-right font-mono text-cyan-200">
                              {formatKpiValue(compareRow[code].value, def.unit)}
                            </td>
                          )}
                          <td className="py-2.5 pl-2 text-right">
                            <DeltaEvaluationBadge delta={prevDelta} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-blue-500/15">
                <div>
                  <p className="text-xs font-semibold text-slate-300 mb-2">Fábricas atendidas</p>
                  {selectedRow.tripsByFactory.length === 0 ? (
                    <p className="text-xs text-slate-400">Sem viagens neste recorte.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {selectedRow.tripsByFactory.map((f) => (
                        <div key={f.factoryId} className="flex items-center justify-between text-xs rounded-lg bg-[#060E23] px-3 py-1.5 border border-blue-500/15">
                          <span className="text-slate-200">
                            <span className="font-mono text-cyan-300 mr-1.5">{f.code}</span>
                            {f.name} ({f.uf})
                          </span>
                          <span className="font-mono font-bold text-white">{f.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <p className="text-xs font-semibold text-slate-300 mb-2">
                    Evolução mensal ({selectedMetric === 'KM' ? 'TMV' : selectedMetric})
                  </p>
                  <KpiTrendSplineChart
                    series={selectedRow.monthlySeries}
                    selectedCode={selectedMetric === 'KM' ? 'TMV' : selectedMetric}
                    definition={getDefinitionByCode(definitions, selectedMetric === 'KM' ? 'TMV' : selectedMetric)}
                  />
                </div>
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-400 py-10 text-center">Nenhum motorista cadastrado.</p>
          )}
        </div>
      </div>

      {/* Full Driver KPI Table */}
      <div className="rounded-2xl surface-card overflow-hidden">
        <div className="px-5 py-4 border-b border-blue-500/15 flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">Tabela Completa de Performance por Motorista</h3>
          <span className="text-[11px] text-slate-400">{rows.length} motoristas</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3 px-4">Motorista</th>
                <th className="py-3 px-3 text-right">Viagens</th>
                <th className="py-3 px-3 text-right">TMA</th>
                <th className="py-3 px-3 text-right">TMV</th>
                <th className="py-3 px-3 text-right">TMC</th>
                <th className="py-3 px-3 text-right">TME</th>
                <th className="py-3 px-4 text-right">KM Rodados</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10">
              {rows.map((row) => (
                <tr
                  key={row.driver.id}
                  onClick={() => setSelectedDriverId(row.driver.id)}
                  className={`cursor-pointer transition-colors ${
                    selectedRow?.driver.id === row.driver.id ? 'bg-blue-600/15' : 'hover:bg-blue-500/10'
                  }`}
                >
                  <td className="py-3 px-4 font-semibold text-white whitespace-nowrap">
                    <span className="font-mono text-cyan-300 mr-2">{row.driver.code}</span>
                    {row.driver.name}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-white">{row.tripsCount}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMA.value, 'hours')}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMV.value, 'hours')}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMC.value, 'hours')}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TME.value, 'hours')}</td>
                  <td className="py-3 px-4 text-right font-mono font-semibold text-cyan-200">{formatKpiValue(row.KM.value, 'km')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function FleetPerformanceKpiView({
  vehicles,
  factories,
  drivers,
  trips,
  definitions,
  filter,
}: {
  vehicles: Vehicle[];
  factories?: Factory[];
  drivers?: Driver[];
  trips: Trip[];
  definitions: KpiDefinition[];
  filter: KpiGlobalFilter;
}) {
  const [selectedMetric, setSelectedMetric] = useState<KpiCode>('KM');
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');

  const rows = useMemo(
    () =>
      computeVehicleKpiRows(vehicles, trips, definitions, filter, new Date(), {
        vehicles,
        factories,
        drivers,
      }),
    [vehicles, factories, drivers, trips, definitions, filter]
  );

  const activeDef = getDefinitionByCode(definitions, selectedMetric);
  const selectedRow = rows.find((r) => r.vehicle.id === selectedVehicleId) ?? rows[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <div className="xl:col-span-5 rounded-2xl surface-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-bold text-white">Comparação da Frota (Veículos)</h3>
              <p className="text-xs text-slate-400">Clique em uma placa para ver utilização e KPIs.</p>
            </div>
            <div className="flex flex-wrap gap-1 rounded-xl bg-[#060E23] p-1 border border-blue-500/20">
              {METRIC_SELECTOR_OPTIONS.map((code) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => setSelectedMetric(code)}
                  className={`px-2 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                    selectedMetric === code ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {code}
                </button>
              ))}
            </div>
          </div>

          <EntityKpiComparisonChart
            unit={activeDef.unit}
            onItemClick={(id) => setSelectedVehicleId(id)}
            data={rows.map((r) => ({
              id: r.vehicle.id,
              label: r.vehicle.plate,
              sublabel: r.vehicle.model,
              value: r[selectedMetric].value,
              consideredCount: r[selectedMetric].consideredCount,
              totalTrips: r.tripsCount,
            }))}
          />
        </div>

        <div className="xl:col-span-7 rounded-2xl surface-card p-5 space-y-4">
          {selectedRow ? (
            <>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="h-9 w-9 rounded-xl bg-blue-600/25 border border-cyan-400/35 flex items-center justify-center text-cyan-300">
                    <Truck className="h-4 w-4" />
                  </div>
                  <div>
                    <span className="text-[11px] font-mono text-cyan-300">
                      Desempenho do Veículo
                    </span>
                    <h3 className="text-lg font-bold font-mono text-white">
                      {selectedRow.vehicle.plate}{' '}
                      {selectedRow.vehicle.model ? `· ${selectedRow.vehicle.model}` : ''}
                    </h3>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-blue-500/15 border border-blue-400/30 font-mono text-xs text-cyan-200">
                  {selectedRow.tripsCount} viagens · {formatKpiValue(selectedRow.avgKmPerTrip, 'km')}/viagem
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {(['TMA', 'TMV', 'TMC', 'TME', 'KM'] as KpiCode[]).map((code) => {
                  const def = getDefinitionByCode(definitions, code);
                  const agg = selectedRow[code];
                  return (
                    <div key={code} className="rounded-xl bg-[#060E23] border border-blue-500/20 p-3">
                      <span className="text-[10px] font-mono font-bold text-cyan-300">{code}</span>
                      <p className="text-sm font-bold font-mono text-white mt-1">
                        {formatKpiValue(agg.value, def.unit)}
                      </p>
                      <p className="text-[10px] text-slate-400 mt-0.5">
                        {agg.consideredCount}/{agg.totalTrips} válidas
                      </p>
                    </div>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl bg-[#060E23] border border-blue-500/20 p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-slate-200">Fábricas atendidas</p>
                  {selectedRow.factoriesServed.length === 0 ? (
                    <p className="text-xs text-slate-400">Sem viagens neste período.</p>
                  ) : (
                    selectedRow.factoriesServed.map((f) => (
                      <div key={f.factoryId} className="flex justify-between text-xs text-slate-300">
                        <span>{f.code} — {f.name} ({f.uf})</span>
                        <span className="font-mono font-bold text-white">{f.count}</span>
                      </div>
                    ))
                  )}
                </div>
                <div className="rounded-xl bg-[#060E23] border border-blue-500/20 p-3.5 space-y-2">
                  <p className="text-xs font-semibold text-slate-200">Motoristas que utilizaram</p>
                  {selectedRow.driversUsed.length === 0 ? (
                    <p className="text-xs text-slate-400">Sem viagens neste período.</p>
                  ) : (
                    selectedRow.driversUsed.map((d) => (
                      <div key={d.driverId} className="flex justify-between text-xs text-slate-300">
                        <span>{d.code} — {d.name}</span>
                        <span className="font-mono font-bold text-white">{d.count}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <MonthlyKmBarChart series={selectedRow.monthlySeries} />
            </>
          ) : (
            <p className="text-sm text-slate-400 py-10 text-center">Nenhum veículo cadastrado.</p>
          )}
        </div>
      </div>

      {/* Vehicle Table */}
      <div className="rounded-2xl surface-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3 px-4">Veículo</th>
                <th className="py-3 px-3 text-right">Viagens</th>
                <th className="py-3 px-3 text-right">TMA</th>
                <th className="py-3 px-3 text-right">TMV</th>
                <th className="py-3 px-3 text-right">TMC</th>
                <th className="py-3 px-3 text-right">TME</th>
                <th className="py-3 px-4 text-right">KM Rodados</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10">
              {rows.map((row) => (
                <tr
                  key={row.vehicle.id}
                  onClick={() => setSelectedVehicleId(row.vehicle.id)}
                  className={`cursor-pointer transition-colors ${
                    selectedRow?.vehicle.id === row.vehicle.id ? 'bg-blue-600/15' : 'hover:bg-blue-500/10'
                  }`}
                >
                  <td className="py-3 px-4 font-semibold text-white whitespace-nowrap">
                    <span className="font-mono text-cyan-300 mr-2">{row.vehicle.plate}</span>
                    <span className="text-slate-400">{row.vehicle.model || 'Carreta'}</span>
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-white">{row.tripsCount}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMA.value, 'hours')}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMV.value, 'hours')}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TMC.value, 'hours')}</td>
                  <td className="py-3 px-3 text-right font-mono text-slate-200">{formatKpiValue(row.TME.value, 'hours')}</td>
                  <td className="py-3 px-4 text-right font-mono font-semibold text-cyan-200">{formatKpiValue(row.KM.value, 'km')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

type ComparePresetKey =
  | 'thisVsLastMonth'
  | 'novVsOct'
  | 'thisVsLastYear'
  | 'last30VsPrev30'
  | 'custom';

function toIso(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

export function RankingsAndComparisonView({
  drivers,
  factories,
  vehicles,
  trips,
  definitions,
  filter,
}: {
  drivers: Driver[];
  factories?: Factory[];
  vehicles?: Vehicle[];
  trips: Trip[];
  definitions: KpiDefinition[];
  filter: KpiGlobalFilter;
}) {
  const [rankingMetric, setRankingMetric] = useState<RankingMetricKey>('VIAGENS');
  const [minTripsThreshold, setMinTripsThreshold] = useState<number>(1);
  const [rankingOrder, setRankingOrder] = useState<'BEST' | 'WORST'>('BEST');

  const [comparePreset, setComparePreset] = useState<ComparePresetKey>('thisVsLastMonth');
  const [customStartA, setCustomStartA] = useState('');
  const [customEndA, setCustomEndA] = useState('');
  const [customStartB, setCustomStartB] = useState('');
  const [customEndB, setCustomEndB] = useState('');

  const entityLookup = useMemo(
    () => ({ drivers, factories, vehicles }),
    [drivers, factories, vehicles]
  );

  const rankingRows = useMemo(
    () =>
      computeDynamicRankings(
        drivers,
        trips,
        definitions,
        rankingMetric,
        filter,
        minTripsThreshold,
        rankingOrder,
        new Date(),
        entityLookup
      ),
    [drivers, trips, definitions, rankingMetric, filter, minTripsThreshold, rankingOrder, entityLookup]
  );

  const comparisonReport = useMemo(() => {
    const now = new Date();
    let periodA: PeriodFilter = { preset: 'lastMonth' };
    let periodB: PeriodFilter = { preset: 'thisMonth' };
    let labelA = 'Mês anterior';
    let labelB = 'Este mês';

    if (comparePreset === 'novVsOct') {
      const y = now.getFullYear();
      periodA = { preset: 'custom', startDate: `${y}-10-01`, endDate: `${y}-10-31` };
      periodB = { preset: 'custom', startDate: `${y}-11-01`, endDate: `${y}-11-30` };
      labelA = `Outubro/${y}`;
      labelB = `Novembro/${y}`;
    } else if (comparePreset === 'thisVsLastYear') {
      periodA = { preset: 'lastYear' };
      periodB = { preset: 'thisYear' };
      labelA = String(now.getFullYear() - 1);
      labelB = String(now.getFullYear());
    } else if (comparePreset === 'last30VsPrev30') {
      const endB = new Date(now);
      const startB = new Date(now.getTime() - 29 * 86_400_000);
      const endA = new Date(startB.getTime() - 86_400_000);
      const startA = new Date(endA.getTime() - 29 * 86_400_000);
      periodA = { preset: 'custom', startDate: toIso(startA), endDate: toIso(endA) };
      periodB = { preset: 'custom', startDate: toIso(startB), endDate: toIso(endB) };
      labelA = '30 dias anteriores';
      labelB = 'Últimos 30 dias';
    } else if (comparePreset === 'custom') {
      periodA = { preset: 'custom', startDate: customStartA, endDate: customEndA };
      periodB = { preset: 'custom', startDate: customStartB, endDate: customEndB };
      labelA = customStartA && customEndA ? `${customStartA} a ${customEndA}` : 'Período A';
      labelB = customStartB && customEndB ? `${customStartB} a ${customEndB}` : 'Período B';
    }

    return compareKpiPeriods(trips, definitions, periodA, periodB, labelA, labelB, filter, now, entityLookup);
  }, [comparePreset, customStartA, customEndA, customStartB, customEndB, trips, definitions, filter, entityLookup]);

  const rankingUnit =
    rankingMetric === 'VIAGENS'
      ? 'count'
      : getDefinitionByCode(definitions, rankingMetric).unit;

  return (
    <div className="space-y-6">
      {/* Dynamic Fair Rankings */}
      <div className="rounded-2xl surface-card p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Award className="h-4 w-4 text-cyan-400" />
              <h3 className="text-base font-bold text-white">Rankings Dinâmicos com Critério Justo</h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Compare motoristas por viagens concluídas ou tempos médios, destacando a amostra mínima considerada.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1 rounded-xl bg-[#060E23] p-1 border border-blue-500/20">
              {(['VIAGENS', 'KM', 'TMV', 'TMA', 'TMC', 'TME'] as RankingMetricKey[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setRankingMetric(m)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                    rankingMetric === m ? 'bg-blue-600 text-white' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {m === 'VIAGENS' ? 'Viagens' : m}
                </button>
              ))}
            </div>

            <select
              aria-label="Mínimo de viagens válidas"
              value={minTripsThreshold}
              onChange={(e) => setMinTripsThreshold(Number(e.target.value))}
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            >
              <option value={1} className="bg-[#08132B]">Mín. 1 viagem válida</option>
              <option value={2} className="bg-[#08132B]">Mín. 2 viagens válidas</option>
              <option value={3} className="bg-[#08132B]">Mín. 3 viagens válidas</option>
              <option value={5} className="bg-[#08132B]">Mín. 5 viagens válidas</option>
            </select>

            <button
              type="button"
              onClick={() => setRankingOrder((o) => (o === 'BEST' ? 'WORST' : 'BEST'))}
              className="px-3 py-1.5 rounded-xl bg-[#060E23] border border-blue-500/25 text-xs font-medium text-cyan-200 hover:border-cyan-400/50 cursor-pointer"
            >
              {rankingOrder === 'BEST' ? 'Ordenação: Melhores primeiro' : 'Ordenação: Atenção primeiro'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {rankingRows.slice(0, 9).map((row) => (
            <div
              key={row.driver.id}
              className={`rounded-xl p-3.5 border flex items-center justify-between gap-3 ${
                row.meetsThreshold && row.value !== null
                  ? 'bg-[#060E23] border-blue-500/20'
                  : 'bg-[#050B1A] border-slate-800/70 opacity-70'
              }`}
            >
              <div className="flex items-center gap-3 min-w-0">
                <span
                  className={`h-7 w-7 rounded-lg flex items-center justify-center text-xs font-bold font-mono shrink-0 ${
                    row.rank === 1 && row.value !== null && row.meetsThreshold
                      ? 'bg-gradient-to-br from-[#2563EB] to-[#06B6D4] text-white'
                      : 'bg-blue-950/60 text-slate-300 border border-blue-500/20'
                  }`}
                >
                  #{row.rank}
                </span>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">
                    <span className="font-mono text-cyan-300 mr-1.5">{row.driver.code}</span>
                    {row.driver.name}
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">
                    {row.consideredCount} válida(s) · {row.tripsCount} total
                    {!row.meetsThreshold ? ` · Abaixo do mín. (${minTripsThreshold})` : ''}
                  </p>
                </div>
              </div>
              <div className="text-right shrink-0">
                <p className="text-xs font-bold font-mono text-white">
                  {formatKpiValue(row.value, rankingUnit)}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Period Comparison */}
      <div className="rounded-2xl surface-card p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CalendarRange className="h-4 w-4 text-cyan-400" />
              <h3 className="text-base font-bold text-white">Comparativo Analítico entre Períodos</h3>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              {comparisonReport.periodALabel} ({comparisonReport.tripsA} viagens) <ChevronRight className="inline h-3 w-3" />{' '}
              {comparisonReport.periodBLabel} ({comparisonReport.tripsB} viagens)
            </p>
          </div>

          <select
            aria-label="Selecionar modelo de comparativo entre períodos"
            value={comparePreset}
            onChange={(e) => setComparePreset(e.target.value as ComparePresetKey)}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3.5 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="thisVsLastMonth" className="bg-[#08132B]">Este mês x Mês anterior</option>
            <option value="novVsOct" className="bg-[#08132B]">Novembro x Outubro</option>
            <option value="thisVsLastYear" className="bg-[#08132B]">Ano atual x Ano anterior</option>
            <option value="last30VsPrev30" className="bg-[#08132B]">Últimos 30 dias x 30 dias anteriores</option>
            <option value="custom" className="bg-[#08132B]">Personalizado x Personalizado</option>
          </select>
        </div>

        {comparePreset === 'custom' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3.5 rounded-xl bg-[#060E23] border border-blue-500/20 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-300">Período Base (A):</span>
              <input
                type="date"
                value={customStartA}
                onChange={(e) => setCustomStartA(e.target.value)}
                className="rounded-lg bg-[#08132B] border border-blue-500/25 px-2.5 py-1 font-mono text-slate-100"
              />
              <span className="text-slate-400">a</span>
              <input
                type="date"
                value={customEndA}
                onChange={(e) => setCustomEndA(e.target.value)}
                className="rounded-lg bg-[#08132B] border border-blue-500/25 px-2.5 py-1 font-mono text-slate-100"
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-cyan-300">Período Comparado (B):</span>
              <input
                type="date"
                value={customStartB}
                onChange={(e) => setCustomStartB(e.target.value)}
                className="rounded-lg bg-[#08132B] border border-blue-500/25 px-2.5 py-1 font-mono text-slate-100"
              />
              <span className="text-slate-400">a</span>
              <input
                type="date"
                value={customEndB}
                onChange={(e) => setCustomEndB(e.target.value)}
                className="rounded-lg bg-[#08132B] border border-blue-500/25 px-2.5 py-1 font-mono text-slate-100"
              />
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {comparisonReport.metrics.map((m) => (
            <div key={m.code} className="rounded-xl bg-[#060E23] border border-blue-500/20 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white">{m.label}</span>
                <DeltaEvaluationBadge delta={m.delta} />
              </div>
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div>
                  <span className="text-[10px] text-slate-400 block">{comparisonReport.periodALabel}</span>
                  <span className="text-sm font-mono font-semibold text-slate-200">
                    {formatKpiValue(m.previous.value, m.unit)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] text-cyan-300 block">{comparisonReport.periodBLabel}</span>
                  <span className="text-sm font-mono font-bold text-white">
                    {formatKpiValue(m.current.value, m.unit)}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
