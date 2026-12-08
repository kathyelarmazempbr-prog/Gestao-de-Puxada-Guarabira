import { Filter, RotateCcw } from 'lucide-react';
import type { Driver, Factory, PeriodPreset, Trip, Vehicle } from '../../types.ts';
import { formatMonthLabel, getMonthKey, getTripAnchorDate, parseDateSafe, PERIOD_PRESET_LABELS } from '../../utils/analytics.ts';
import type { KpiGlobalFilter, KpiOriginFilter } from '../../utils/kpiEngine.ts';
import { DEFAULT_KPI_GLOBAL_FILTER } from '../../utils/kpiEngine.ts';

interface KpiGlobalFilterBarProps {
  value: KpiGlobalFilter;
  onChange: (next: KpiGlobalFilter) => void;
  factories: Factory[];
  drivers: Driver[];
  vehicles: Vehicle[];
  trips: Trip[];
}

const PRESET_OPTIONS: PeriodPreset[] = [
  'thisMonth',
  'lastMonth',
  'last3Months',
  'last6Months',
  'thisYear',
  'lastYear',
  'last7',
  'last15',
  'today',
  'all',
  'custom',
];

export function KpiGlobalFilterBar({
  value,
  onChange,
  factories,
  drivers,
  vehicles,
  trips,
}: KpiGlobalFilterBarProps) {
  const yearSet = new Set<string>();
  const monthSet = new Set<string>();
  const now = new Date();
  yearSet.add(String(now.getFullYear()));
  yearSet.add(String(now.getFullYear() - 1));
  for (let i = 0; i < 6; i++) {
    const dt = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthSet.add(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
  }
  for (const t of trips) {
    const anchor = getTripAnchorDate(t);
    const dt = parseDateSafe(anchor);
    if (dt) yearSet.add(String(dt.getFullYear()));
    const mk = getMonthKey(anchor);
    if (mk) monthSet.add(mk);
  }

  const years = Array.from(yearSet).sort((a, b) => b.localeCompare(a));
  const months = Array.from(monthSet).sort((a, b) => b.localeCompare(a));

  const isDirty =
    value.period.preset !== DEFAULT_KPI_GLOBAL_FILTER.period.preset ||
    value.monthKey !== 'ALL' ||
    value.year !== 'ALL' ||
    value.factoryId !== 'ALL' ||
    value.driverId !== 'ALL' ||
    value.vehicleId !== 'ALL' ||
    (value.originFilter ?? 'ALL') !== 'ALL';

  return (
    <div className="rounded-2xl surface-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Filter className="h-4 w-4 text-cyan-400" />
          <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
            Filtros Integrados de Desempenho
          </span>
        </div>
        {isDirty && (
          <button
            type="button"
            onClick={() => onChange(DEFAULT_KPI_GLOBAL_FILTER)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#060E23] border border-blue-500/25 text-[11px] font-medium text-cyan-300 hover:text-white hover:border-cyan-400/50 transition-colors cursor-pointer"
          >
            <RotateCcw className="h-3 w-3" />
            Limpar filtros
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7 gap-2.5">
        <div>
          <label htmlFor="kpi-filter-period" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Período
          </label>
          <select
            id="kpi-filter-period"
            value={value.period.preset}
            onChange={(e) =>
              onChange({
                ...value,
                period: {
                  preset: e.target.value as PeriodPreset,
                  startDate: value.period.startDate,
                  endDate: value.period.endDate,
                },
                monthKey: 'ALL',
                year: 'ALL',
              })
            }
            className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            {PRESET_OPTIONS.map((p) => (
              <option key={p} value={p} className="bg-[#08132B]">
                {PERIOD_PRESET_LABELS[p]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="kpi-filter-month" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Mês específico
          </label>
          <select
            id="kpi-filter-month"
            value={value.monthKey}
            onChange={(e) => {
              const mk = e.target.value;
              onChange({
                ...value,
                monthKey: mk,
                year: mk !== 'ALL' ? 'ALL' : value.year,
                period: mk !== 'ALL' ? { preset: 'all' } : value.period,
              });
            }}
            className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os meses</option>
            {months.map((mk) => (
              <option key={mk} value={mk} className="bg-[#08132B]">
                {formatMonthLabel(mk)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="kpi-filter-year" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Ano
          </label>
          <select
            id="kpi-filter-year"
            value={value.year}
            onChange={(e) => {
              const yr = e.target.value;
              onChange({
                ...value,
                year: yr,
                monthKey: yr !== 'ALL' ? 'ALL' : value.monthKey,
                period: yr !== 'ALL' ? { preset: 'all' } : value.period,
              });
            }}
            className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os anos</option>
            {years.map((yr) => (
              <option key={yr} value={yr} className="bg-[#08132B]">
                {yr}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="kpi-filter-factory" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Fábrica
          </label>
          <select
            id="kpi-filter-factory"
            value={value.factoryId}
            onChange={(e) => onChange({ ...value, factoryId: e.target.value })}
            className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todas as fábricas</option>
            {factories.map((f) => (
              <option key={f.id} value={f.id} className="bg-[#08132B]">
                {f.code} — {f.name} ({f.uf})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="kpi-filter-driver" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Motorista
          </label>
          <select
            id="kpi-filter-driver"
            value={value.driverId}
            onChange={(e) => onChange({ ...value, driverId: e.target.value })}
            className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os motoristas</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id} className="bg-[#08132B]">
                {d.code} — {d.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="kpi-filter-vehicle" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Veículo
          </label>
          <select
            id="kpi-filter-vehicle"
            value={value.vehicleId}
            onChange={(e) => onChange({ ...value, vehicleId: e.target.value })}
            className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os veículos</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id} className="bg-[#08132B]">
                {v.plate}{v.model ? ` — ${v.model}` : ''}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="kpi-filter-origin" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Origem dos Dados
          </label>
          <select
            id="kpi-filter-origin"
            value={value.originFilter ?? 'ALL'}
            onChange={(e) =>
              onChange({ ...value, originFilter: e.target.value as KpiOriginFilter })
            }
            className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todas as origens</option>
            <option value="PLATAFORMA" className="bg-[#08132B]">Plataforma (Tempo Real + Manual)</option>
            <option value="IMPORTACAO" className="bg-[#08132B]">Planilhas Importadas</option>
          </select>
        </div>
      </div>

      {value.period.preset === 'custom' && (
        <div className="flex flex-wrap items-center gap-3 pt-1 border-t border-blue-500/15">
          <div className="flex items-center gap-2">
            <label htmlFor="kpi-custom-start" className="text-[11px] text-slate-400">De:</label>
            <input
              id="kpi-custom-start"
              type="date"
              value={value.period.startDate ?? ''}
              onChange={(e) =>
                onChange({ ...value, period: { ...value.period, startDate: e.target.value } })
              }
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-2">
            <label htmlFor="kpi-custom-end" className="text-[11px] text-slate-400">Até:</label>
            <input
              id="kpi-custom-end"
              type="date"
              value={value.period.endDate ?? ''}
              onChange={(e) =>
                onChange({ ...value, period: { ...value.period, endDate: e.target.value } })
              }
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-1.5 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
            />
          </div>
        </div>
      )}
    </div>
  );
}
