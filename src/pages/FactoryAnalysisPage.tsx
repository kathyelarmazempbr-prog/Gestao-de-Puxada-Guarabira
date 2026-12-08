import { useMemo } from 'react';
import { ArrowLeft, Building2, Clock, Route } from 'lucide-react';
import {
  HorizontalBarChart,
  MonthlyTrendChart,
  ParticipationDonutChart,
} from '../components/Charts.tsx';
import { EntityStatusBadge, TripStatusBadge } from '../components/StatusBadge.tsx';
import type { Factory, PeriodFilter, Trip } from '../types.ts';
import {
  computeFactoryAnalysis,
  computeTripMetrics,
  formatDurationHours,
  INSUFFICIENT_DATA_LABEL,
  NOT_INFORMED_LABEL,
  PERIOD_PRESET_LABELS,
} from '../utils/analytics.ts';
import { formatTripScheduleDisplay } from '../utils/scheduling.ts';
import { formatDateTime } from './TripsHistoryPage.tsx';

interface FactoryAnalysisPageProps {
  factories: Factory[];
  trips: Trip[];
  periodFilter: PeriodFilter;
  selectedFactoryId: string | null;
  onSelectFactory: (id: string | null) => void;
}

export function FactoryAnalysisPage({
  factories,
  trips,
  periodFilter,
  selectedFactoryId,
  onSelectFactory,
}: FactoryAnalysisPageProps) {
  const analyses = useMemo(
    () => computeFactoryAnalysis(factories, trips, periodFilter),
    [factories, trips, periodFilter]
  );

  const selected = selectedFactoryId
    ? analyses.find((a) => a.factory.id === selectedFactoryId) ?? null
    : null;

  if (selected) {
    const factoryTrips = trips
      .filter((t) => t.factoryId === selected.factory.id)
      .sort((a, b) => b.departureDate.localeCompare(a.departureDate));

    return (
      <div className="space-y-6">
        <div className="rounded-2xl surface-card p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onSelectFactory(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#060E23] hover:bg-blue-500/15 border border-blue-500/25 rounded-xl transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar às Fábricas
            </button>
            <div>
              <div className="flex items-center gap-3">
                <h2 className="text-xl font-bold text-white">
                  {selected.factory.code} — {selected.factory.name} ({selected.factory.uf})
                </h2>
                <EntityStatusBadge status={selected.factory.status} />
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Período: {PERIOD_PRESET_LABELS[periodFilter.preset]} · Participação: {selected.participationPct}%
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatBox
            label="Viagens no período"
            value={String(selected.tripsInPeriod)}
            subtext={`Total geral: ${selected.totalTripsAllTime} · Mês: ${selected.tripsThisMonth} · Ano: ${selected.tripsThisYear}`}
            icon={<Route className="h-4 w-4 text-cyan-300" />}
          />
          <StatBox
            label="Motoristas que atenderam"
            value={String(selected.driversServed.length)}
            subtext="Motoristas distintos no período"
            icon={<Building2 className="h-4 w-4 text-cyan-300" />}
          />
          <StatBox
            label="Tempo médio de viagem"
            value={
              selected.avgDurationHours !== null
                ? formatDurationHours(selected.avgDurationHours)
                : INSUFFICIENT_DATA_LABEL
            }
            subtext={
              selected.avgArrivalHours !== null
                ? `Média até chegada: ${formatDurationHours(selected.avgArrivalHours)}`
                : 'Dados de retorno pendentes'
            }
            icon={<Clock className="h-4 w-4 text-amber-300" />}
          />
          <StatBox
            label="Última viagem registrada"
            value={selected.lastTrip ? `#${selected.lastTrip.tripNumber}` : NOT_INFORMED_LABEL}
            subtext={selected.lastTrip ? formatDateTime(selected.lastTrip.departureDate) : 'Sem viagens'}
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <section className="surface-card rounded-2xl p-6 lg:col-span-2">
            <h3 className="text-base font-bold text-white mb-1">Evolução Mensal da Fábrica</h3>
            <p className="text-xs text-slate-400 mb-4">Volume de viagens concluídas nos últimos 6 meses</p>
            <MonthlyTrendChart
              series={selected.monthlyEvolution.map((m) => ({ label: m.label, total: m.count }))}
            />
          </section>

          <section className="surface-card rounded-2xl p-6 space-y-6">
            <div>
              <h3 className="text-sm font-bold text-white mb-3">Motoristas no Período</h3>
              <HorizontalBarChart
                data={selected.driversServed.map((d) => ({
                  id: d.driverId,
                  label: d.name,
                  sublabel: d.code,
                  value: d.count,
                }))}
              />
            </div>
            <div className="pt-4 border-t border-blue-500/15">
              <h3 className="text-sm font-bold text-white mb-3">Veículos Utilizados</h3>
              <HorizontalBarChart
                data={selected.vehiclesUsed.map((v) => ({
                  id: v.vehicleId,
                  label: v.plate,
                  value: v.count,
                }))}
              />
            </div>
          </section>
        </div>

        <section className="surface-card rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-blue-500/15">
            <h3 className="text-base font-bold text-white">
              Histórico Detalhado de Viagens ({factoryTrips.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th className="py-3.5 px-5">Pedido / Viagem</th>
                  <th className="py-3.5 px-3">Agendamento / Saída</th>
                  <th className="py-3.5 px-3">Motorista</th>
                  <th className="py-3.5 px-3">Veículo</th>
                  <th className="py-3.5 px-3">Chegada</th>
                  <th className="py-3.5 px-3">Duração</th>
                  <th className="py-3.5 px-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10">
                {factoryTrips.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      Nenhuma viagem registrada para esta fábrica.
                    </td>
                  </tr>
                ) : (
                  factoryTrips.map((t) => {
                    const schedDisplay = formatTripScheduleDisplay(t, '');
                    return (
                      <tr key={t.id} className="hover:bg-blue-500/10">
                        <td className="py-3.5 px-5 font-mono font-semibold text-white">
                          {t.orderNumbers && t.orderNumbers.length > 0 ? t.orderNumbers.join(', ') : t.tripNumber}
                        </td>
                        <td className="py-3.5 px-3 font-mono text-slate-300">
                          {schedDisplay ? (
                            <div>
                              <span className="text-cyan-200 block">{schedDisplay}</span>
                              <span className="text-[10px] text-slate-400">Saída: {formatDateTime(t.departureDate)}</span>
                            </div>
                          ) : (
                            formatDateTime(t.departureDate)
                          )}
                        </td>
                        <td className="py-3.5 px-3 text-slate-200">
                          {t.driverCode} — {t.driverName}
                        </td>
                        <td className="py-3.5 px-3 font-mono font-medium">
                          {t.vehiclePlate && t.vehiclePlate !== 'PENDENTE' ? (
                            <span className="text-cyan-300">{t.vehiclePlate}</span>
                          ) : (
                            <span className="inline-flex px-1.5 py-0.5 rounded border bg-amber-500/15 text-amber-300 border-amber-400/35 text-[10px] font-semibold">
                              Pendente
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-3 font-mono text-slate-300">{formatDateTime(t.arrivalDate)}</td>
                        <td className="py-3.5 px-3 font-mono text-slate-200">
                          {formatDurationHours(computeTripMetrics(t).totalCycleHours)}
                        </td>
                        <td className="py-3.5 px-5">
                          <TripStatusBadge status={t.status} />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-white tracking-tight">Análise de Fábricas</h2>
        <p className="text-sm text-slate-400 mt-0.5">
          Viagens concluídas, participação e histórico por unidade fabril ({PERIOD_PRESET_LABELS[periodFilter.preset]})
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="surface-card rounded-2xl p-6">
          <h3 className="text-base font-bold text-white mb-1">Comparação Entre Fábricas</h3>
          <p className="text-xs text-slate-400 mb-4">Clique em uma fábrica para ver seu histórico detalhado</p>
          <HorizontalBarChart
            data={analyses.map((a) => ({
              id: a.factory.id,
              label: `${a.factory.name} (${a.factory.uf})`,
              sublabel: a.factory.code,
              value: a.tripsInPeriod,
            }))}
            onBarClick={(id) => onSelectFactory(id)}
          />
        </section>

        <section className="surface-card rounded-2xl p-6">
          <h3 className="text-base font-bold text-white mb-1">Participação por Fábrica</h3>
          <p className="text-xs text-slate-400 mb-4">Distribuição percentual das viagens no período</p>
          <ParticipationDonutChart
            items={analyses.map((a) => ({
              id: a.factory.id,
              label: `${a.factory.code} · ${a.factory.name}`,
              value: a.tripsInPeriod,
              pct: a.participationPct,
            }))}
          />
        </section>
      </div>

      <div className="surface-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 px-5">Código</th>
                <th className="py-3.5 px-3">Fábrica</th>
                <th className="py-3.5 px-3">UF</th>
                <th className="py-3.5 px-3 text-right">Período</th>
                <th className="py-3.5 px-3 text-right">Mês</th>
                <th className="py-3.5 px-3 text-right">Ano</th>
                <th className="py-3.5 px-3 text-right">Total</th>
                <th className="py-3.5 px-3 text-right">Part. %</th>
                <th className="py-3.5 px-3">Última Viagem</th>
                <th className="py-3.5 px-5 text-right">Detalhes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10 text-xs">
              {analyses.map((a) => (
                <tr
                  key={a.factory.id}
                  onClick={() => onSelectFactory(a.factory.id)}
                  className="hover:bg-blue-500/10 transition-colors cursor-pointer"
                >
                  <td className="py-3.5 px-5 font-mono font-semibold text-cyan-300">{a.factory.code}</td>
                  <td className="py-3.5 px-3 font-semibold text-white">{a.factory.name}</td>
                  <td className="py-3.5 px-3 font-mono text-slate-300">{a.factory.uf}</td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums font-bold text-white">
                    {a.tripsInPeriod}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-300">
                    {a.tripsThisMonth}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-300">
                    {a.tripsThisYear}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-slate-300">
                    {a.totalTripsAllTime}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono tabular-nums text-cyan-300 font-semibold">
                    {a.participationPct.toFixed(1)}%
                  </td>
                  <td className="py-3.5 px-3 font-mono text-slate-400">
                    {a.lastTrip ? `#${a.lastTrip.tripNumber}` : NOT_INFORMED_LABEL}
                  </td>
                  <td className="py-3.5 px-5 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectFactory(a.factory.id);
                      }}
                      className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                    >
                      Analisar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function StatBox({
  label,
  value,
  subtext,
  icon,
}: {
  label: string;
  value: string;
  subtext: string;
  icon?: React.ReactNode;
}) {
  return (
    <div className="surface-card rounded-2xl p-5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-400">{label}</span>
        {icon}
      </div>
      <div className="mt-2 text-xl font-bold font-mono tabular-nums text-white">{value}</div>
      <p className="mt-1 text-xs text-slate-400">{subtext}</p>
    </div>
  );
}
