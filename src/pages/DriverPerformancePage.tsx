import { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  Award,
  Calendar,
  Clock,
  Route,
  Trophy,
  Truck,
} from 'lucide-react';
import { AnimatedNumber } from '../components/AnimatedNumber.tsx';
import { HorizontalBarChart, MonthlyTrendChart } from '../components/Charts.tsx';
import { EntityStatusBadge, TripStatusBadge } from '../components/StatusBadge.tsx';
import type { Driver, Factory, Occurrence, PeriodFilter, Trip, Vehicle } from '../types.ts';
import {
  compareMonths,
  computeDriverPerformance,
  computeTripMetrics,
  formatDurationHours,
  INSUFFICIENT_DATA_LABEL,
  NOT_INFORMED_LABEL,
  OCCURRENCE_TYPE_LABELS,
  PERIOD_PRESET_LABELS,
} from '../utils/analytics.ts';
import { formatTripScheduleDisplay } from '../utils/scheduling.ts';
import { formatDateTime } from './TripsHistoryPage.tsx';

interface DriverPerformancePageProps {
  drivers: Driver[];
  trips: Trip[];
  factories: Factory[];
  vehicles: Vehicle[];
  occurrences: Occurrence[];
  periodFilter: PeriodFilter;
  selectedDriverId: string | null;
  onSelectDriver: (id: string | null) => void;
}

type RankingSortMode = 'most' | 'least' | 'km' | 'duration';

export function DriverPerformancePage({
  drivers,
  trips,
  factories,
  vehicles,
  occurrences,
  periodFilter,
  selectedDriverId,
  onSelectDriver,
}: DriverPerformancePageProps) {
  const [factoryFilter, setFactoryFilter] = useState('ALL');
  const [sortMode, setSortMode] = useState<RankingSortMode>('most');

  const allStats = useMemo(
    () => computeDriverPerformance(drivers, trips, factories, vehicles, periodFilter, new Date(), factoryFilter),
    [drivers, trips, factories, vehicles, periodFilter, factoryFilter]
  );

  const evolutionByDriver = useMemo(() => {
    const now = new Date();
    const currKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const prevDt = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevKey = `${prevDt.getFullYear()}-${String(prevDt.getMonth() + 1).padStart(2, '0')}`;
    const cmp = compareMonths(trips, drivers, factories, prevKey, currKey);
    const map = new Map<string, number>();
    for (const d of cmp.driverBreakdown) {
      map.set(d.id, d.delta);
    }
    return map;
  }, [trips, drivers, factories]);

  const sortedStats = useMemo(() => {
    const copy = [...allStats];
    if (sortMode === 'least') {
      copy.sort((a, b) => a.tripsInPeriod - b.tripsInPeriod || a.driver.name.localeCompare(b.driver.name, 'pt-BR'));
    } else if (sortMode === 'km') {
      copy.sort((a, b) => (b.totalKmDriven ?? -1) - (a.totalKmDriven ?? -1));
    } else if (sortMode === 'duration') {
      copy.sort((a, b) => (a.avgDurationHours ?? Infinity) - (b.avgDurationHours ?? Infinity));
    }
    return copy;
  }, [allStats, sortMode]);

  const teamAvgTrips = useMemo(() => {
    if (allStats.length === 0) return 0;
    const total = allStats.reduce((sum, s) => sum + s.tripsInPeriod, 0);
    return Number((total / allStats.length).toFixed(2));
  }, [allStats]);

  const selectedProfile = selectedDriverId
    ? allStats.find((s) => s.driver.id === selectedDriverId) ?? null
    : null;

  if (selectedProfile) {
    const driverTrips = trips
      .filter((t) => t.driverId === selectedProfile.driver.id)
      .sort((a, b) => b.departureDate.localeCompare(a.departureDate));
    const driverOccurrences = occurrences.filter((o) => o.driverId === selectedProfile.driver.id);
    const diffFromAvg = Number((selectedProfile.tripsInPeriod - teamAvgTrips).toFixed(2));

    return (
      <div className="space-y-6">
        <div className="rounded-2xl surface-card p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => onSelectDriver(null)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#060E23] hover:bg-blue-500/15 border border-blue-500/25 rounded-xl transition-colors cursor-pointer"
            >
              <ArrowLeft className="h-4 w-4" />
              Voltar ao Ranking
            </button>
            <div>
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-xl font-bold text-white">{selectedProfile.driver.name}</h2>
                <EntityStatusBadge status={selectedProfile.driver.status} />
              </div>
              <p className="text-xs text-slate-400 mt-1 font-mono">
                Código: {selectedProfile.driver.code} · Cadastro:{' '}
                {new Date(selectedProfile.driver.createdAt).toLocaleDateString('pt-BR')} · Posição no período: #
                {selectedProfile.rank}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="rounded-xl surface-card-royal px-4 py-2.5 text-right text-white">
              <p className="text-[11px] text-blue-100">Participação</p>
              <p className="text-lg font-bold font-mono tabular-nums text-cyan-200">
                {selectedProfile.participationPct.toFixed(1)}%
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <ProfileStat
            label="Viagens no período"
            valueNode={<AnimatedNumber value={selectedProfile.tripsInPeriod} />}
            subtext={`Total geral: ${selectedProfile.totalTripsAllTime} · Mês: ${selectedProfile.tripsThisMonth} · Ano: ${selectedProfile.tripsThisYear}`}
            icon={<Route className="h-4 w-4 text-cyan-300" />}
            accentClass="bg-blue-500/20 border border-blue-400/30"
          />
          <ProfileStat
            label="Comparativo com média da equipe"
            valueText={`${diffFromAvg >= 0 ? '+' : ''}${diffFromAvg}`}
            subtext={`Média da equipe no período: ${teamAvgTrips} viagens`}
            icon={<Award className="h-4 w-4 text-cyan-300" />}
            accentClass="bg-cyan-500/20 border border-cyan-400/30"
          />
          <ProfileStat
            label="Média de duração"
            valueText={
              selectedProfile.avgDurationHours !== null
                ? formatDurationHours(selectedProfile.avgDurationHours)
                : INSUFFICIENT_DATA_LABEL
            }
            subtext={
              selectedProfile.daysInTrip !== null
                ? `Dias em viagem no período: ${selectedProfile.daysInTrip}`
                : 'Requer data de encerramento/retorno'
            }
            icon={<Clock className="h-4 w-4 text-amber-300" />}
            accentClass="bg-amber-500/15 border border-amber-400/30"
          />
          <ProfileStat
            label="Quilômetros percorridos"
            valueText={
              selectedProfile.totalKmDriven !== null
                ? `${selectedProfile.totalKmDriven.toLocaleString('pt-BR')} km`
                : INSUFFICIENT_DATA_LABEL
            }
            subtext={
              selectedProfile.lastTrip
                ? `Última viagem: #${selectedProfile.lastTrip.tripNumber}`
                : 'Nenhuma viagem registrada'
            }
            icon={<Truck className="h-4 w-4 text-cyan-300" />}
            accentClass="bg-blue-500/20 border border-blue-400/30"
          />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <section className="rounded-2xl surface-card p-6 lg:col-span-2">
            <h3 className="text-base font-bold text-white mb-1">Evolução Mensal do Motorista</h3>
            <p className="text-xs text-slate-400 mb-4">Quantidade de viagens concluídas nos últimos 6 meses</p>
            <MonthlyTrendChart
              series={selectedProfile.monthlyEvolution.map((m) => ({ label: m.label, total: m.count }))}
            />
          </section>

          <section className="rounded-2xl surface-card p-6">
            <h3 className="text-base font-bold text-white mb-1">Viagens por Fábrica</h3>
            <p className="text-xs text-slate-400 mb-4">Distribuição por destino no período</p>
            <HorizontalBarChart
              data={selectedProfile.tripsByFactory.map((f) => ({
                id: f.factoryId,
                label: f.name,
                sublabel: f.code,
                value: f.count,
              }))}
            />
          </section>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <section className="rounded-2xl surface-card p-6">
            <h3 className="text-base font-bold text-white mb-1">Veículos Utilizados</h3>
            <p className="text-xs text-slate-400 mb-4">Quantidade de viagens por carreta no período</p>
            <HorizontalBarChart
              data={selectedProfile.tripsByVehicle.map((v) => ({
                id: v.vehicleId,
                label: v.plate,
                value: v.count,
              }))}
              emptyText="Nenhuma viagem registrada no período."
            />
          </section>

          <section className="rounded-2xl surface-card p-6">
            <h3 className="text-base font-bold text-white mb-1">
              Ocorrências Registradas ({driverOccurrences.length})
            </h3>
            <p className="text-xs text-slate-400 mb-4">Histórico de ocorrências vinculadas ao motorista</p>
            {driverOccurrences.length === 0 ? (
              <p className="text-sm text-slate-400 py-8 text-center">
                Nenhuma ocorrência registrada para este motorista.
              </p>
            ) : (
              <div className="space-y-2.5 max-h-60 overflow-y-auto">
                {driverOccurrences.map((occ) => (
                  <div key={occ.id} className="rounded-xl bg-amber-500/10 border border-amber-400/25 p-3 text-xs">
                    <div className="flex items-center justify-between text-slate-300 mb-1">
                      <span className="font-semibold text-amber-300">
                        {OCCURRENCE_TYPE_LABELS[occ.type]} · Viagem #{occ.tripNumber}
                      </span>
                      <span className="font-mono text-slate-400">{formatDateTime(occ.date)}</span>
                    </div>
                    <p className="text-slate-200">{occ.description}</p>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <section className="rounded-2xl surface-card overflow-hidden">
          <div className="px-6 py-4 border-b border-blue-500/15">
            <h3 className="text-base font-bold text-white">
              Histórico Completo de Viagens ({driverTrips.length})
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th className="py-3.5 px-5">Pedido / Viagem</th>
                  <th className="py-3.5 px-3">Agendamento / Saída</th>
                  <th className="py-3.5 px-3">Fábrica</th>
                  <th className="py-3.5 px-3">Veículo</th>
                  <th className="py-3.5 px-3">Duração</th>
                  <th className="py-3.5 px-3">KM</th>
                  <th className="py-3.5 px-5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10">
                {driverTrips.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      Nenhuma viagem registrada para este motorista.
                    </td>
                  </tr>
                ) : (
                  driverTrips.map((t) => {
                    const m = computeTripMetrics(t);
                    const schedDisplay = formatTripScheduleDisplay(t, '');
                    return (
                      <tr key={t.id} className="hover:bg-blue-500/10 transition-colors">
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
                          {t.factoryCode} — {t.factoryName} ({t.factoryUf})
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
                        <td className="py-3.5 px-3 font-mono text-slate-300">
                          {formatDurationHours(m.totalCycleHours)}
                        </td>
                        <td className="py-3.5 px-3 font-mono text-slate-300">
                          {m.kmDriven !== null ? `${m.kmDriven.toLocaleString('pt-BR')} km` : NOT_INFORMED_LABEL}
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

  const topThree = allStats.slice(0, 3);
  const maxPeriodTrips = Math.max(1, ...allStats.map((s) => s.tripsInPeriod));

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-white tracking-tight">
            Desempenho dos Motoristas
          </h2>
          <p className="text-sm text-slate-400 mt-0.5">
            Ranking de viagens concluídas ({PERIOD_PRESET_LABELS[periodFilter.preset]}) · Média da equipe:{' '}
            <span className="font-mono font-semibold text-cyan-300">{teamAvgTrips}</span> viagens/motorista
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Filtrar desempenho por fábrica"
            value={factoryFilter}
            onChange={(e) => setFactoryFilter(e.target.value)}
            className="rounded-xl bg-[#0B1736] border border-blue-500/25 px-3.5 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todas as fábricas</option>
            {factories.map((f) => (
              <option key={f.id} value={f.id} className="bg-[#08132B]">
                {f.code} — {f.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Ordenação do ranking"
            value={sortMode}
            onChange={(e) => setSortMode(e.target.value as RankingSortMode)}
            className="rounded-xl bg-[#0B1736] border border-blue-500/25 px-3.5 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="most" className="bg-[#08132B]">Maior número de viagens</option>
            <option value="least" className="bg-[#08132B]">Menor número de viagens</option>
            <option value="km" className="bg-[#08132B]">Maior quilometragem</option>
            <option value="duration" className="bg-[#08132B]">Menor tempo médio</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        {topThree.map((item, idx) => {
          const delta = evolutionByDriver.get(item.driver.id) ?? 0;
          const isFirst = idx === 0 && item.tripsInPeriod > 0;
          return (
            <motion.button
              key={item.driver.id}
              type="button"
              onClick={() => onSelectDriver(item.driver.id)}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, delay: idx * 0.05 }}
              className={`text-left rounded-2xl p-6 transition-all cursor-pointer ${
                isFirst
                  ? 'surface-card-royal text-white hover:-translate-y-0.5'
                  : 'surface-card-interactive'
              }`}
            >
              <div className="flex items-center justify-between gap-2 mb-3">
                <span
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono font-bold ${
                    isFirst
                      ? 'bg-white/15 text-white border border-white/25'
                      : 'bg-blue-500/15 text-cyan-300 border border-blue-400/25'
                  }`}
                >
                  <Trophy className="h-3.5 w-3.5" /> #{item.rank} Lugar
                </span>
                <span className={`text-xs font-mono ${isFirst ? 'text-blue-100' : 'text-slate-400'}`}>
                  Cód. {item.driver.code}
                </span>
              </div>

              <h3 className="text-sm font-bold truncate text-white">{item.driver.name}</h3>

              <div className="mt-4 flex items-baseline justify-between gap-3">
                <div>
                  <span className="text-3xl font-extrabold font-mono tabular-nums text-white">
                    {item.tripsInPeriod}
                  </span>
                  <span className={`ml-1.5 text-xs ${isFirst ? 'text-blue-100' : 'text-slate-400'}`}>
                    {item.tripsInPeriod === 1 ? 'viagem' : 'viagens'}
                  </span>
                </div>

                <div className="text-right text-xs font-mono">
                  <div className="font-semibold text-cyan-300">
                    {item.participationPct.toFixed(1)}%
                  </div>
                  <div
                    className={`inline-flex items-center gap-0.5 ${
                      delta > 0
                        ? 'text-cyan-300'
                        : delta < 0
                        ? 'text-amber-300'
                        : 'text-slate-400'
                    }`}
                  >
                    {delta > 0 ? (
                      <ArrowUpRight className="h-3 w-3" />
                    ) : delta < 0 ? (
                      <ArrowDownRight className="h-3 w-3" />
                    ) : null}
                    {delta > 0 ? `+${delta}` : delta} vs mês ant.
                  </div>
                </div>
              </div>
            </motion.button>
          );
        })}
      </div>

      <div className="rounded-2xl surface-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 px-5">Pos.</th>
                <th className="py-3.5 px-3">Código</th>
                <th className="py-3.5 px-3">Motorista</th>
                <th className="py-3.5 px-3">Desempenho</th>
                <th className="py-3.5 px-3 text-right">Período</th>
                <th className="py-3.5 px-3 text-right">Evolução Mês</th>
                <th className="py-3.5 px-3 text-right">Part. %</th>
                <th className="py-3.5 px-3 text-right">Duração Média</th>
                <th className="py-3.5 px-3 text-right">KM</th>
                <th className="py-3.5 px-5 text-right">Ficha</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10 text-xs">
              {sortedStats.map((item) => {
                const delta = evolutionByDriver.get(item.driver.id) ?? 0;
                const barPct =
                  item.tripsInPeriod > 0
                    ? Math.max(8, Math.round((item.tripsInPeriod / maxPeriodTrips) * 100))
                    : 0;
                return (
                  <tr
                    key={item.driver.id}
                    className="hover:bg-blue-500/10 transition-colors cursor-pointer"
                    onClick={() => onSelectDriver(item.driver.id)}
                  >
                    <td className="py-4 px-5 font-mono font-bold text-cyan-300">#{item.rank}</td>
                    <td className="py-4 px-3 font-mono text-slate-400">{item.driver.code}</td>
                    <td className="py-4 px-3 font-semibold text-white">
                      <div className="flex items-center gap-2">
                        <span>{item.driver.name}</span>
                        {item.driver.status === 'INATIVO' && <EntityStatusBadge status="INATIVO" />}
                      </div>
                    </td>
                    <td className="py-4 px-3 min-w-[120px]">
                      <div className="h-2 w-28 rounded-full bg-[#060E23] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#2563EB] to-[#22D3EE]"
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-4 px-3 text-right font-mono tabular-nums font-bold text-white">
                      {item.tripsInPeriod}
                    </td>
                    <td className="py-4 px-3 text-right font-mono tabular-nums font-medium">
                      <span
                        className={
                          delta > 0 ? 'text-cyan-300' : delta < 0 ? 'text-amber-300' : 'text-slate-400'
                        }
                      >
                        {delta > 0 ? `+${delta}` : delta}
                      </span>
                    </td>
                    <td className="py-4 px-3 text-right font-mono tabular-nums text-cyan-300 font-semibold">
                      {item.participationPct.toFixed(1)}%
                    </td>
                    <td className="py-4 px-3 text-right font-mono tabular-nums text-slate-300">
                      {formatDurationHours(item.avgDurationHours)}
                    </td>
                    <td className="py-4 px-3 text-right font-mono tabular-nums text-slate-300">
                      {item.totalKmDriven !== null
                        ? `${item.totalKmDriven.toLocaleString('pt-BR')} km`
                        : NOT_INFORMED_LABEL}
                    </td>
                    <td className="py-4 px-5 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectDriver(item.driver.id);
                        }}
                        className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap cursor-pointer"
                      >
                        Ver ficha
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <section className="rounded-2xl surface-card p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h3 className="text-base font-bold text-white">Comparativo Visual da Equipe</h3>
            <p className="text-xs text-slate-400">
              Clique em um motorista para abrir a ficha completa de desempenho
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-400">
            <Calendar className="h-3.5 w-3.5 text-cyan-400" /> {PERIOD_PRESET_LABELS[periodFilter.preset]}
          </span>
        </div>
        <HorizontalBarChart
          data={sortedStats.map((s) => ({
            id: s.driver.id,
            label: s.driver.name,
            sublabel: s.driver.code,
            value: s.tripsInPeriod,
          }))}
          onBarClick={(id) => onSelectDriver(id)}
        />
      </section>
    </div>
  );
}

function ProfileStat({
  label,
  valueNode,
  valueText,
  subtext,
  icon,
  accentClass,
}: {
  label: string;
  valueNode?: React.ReactNode;
  valueText?: string;
  subtext: string;
  icon: React.ReactNode;
  accentClass: string;
}) {
  return (
    <div className="rounded-2xl surface-card-interactive p-5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-slate-400">{label}</span>
        <span className={`h-8 w-8 rounded-xl ${accentClass} flex items-center justify-center`}>
          {icon}
        </span>
      </div>
      <div className="mt-2.5 text-xl font-bold font-mono tabular-nums text-white">
        {valueNode ?? valueText}
      </div>
      <p className="mt-1 text-xs text-slate-400">{subtext}</p>
    </div>
  );
}
