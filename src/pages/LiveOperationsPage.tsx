import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Eye,
  Radio,
  RefreshCw,
  Route,
  Search,
  Truck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { TripStatusBadge } from '../components/StatusBadge.tsx';
import { TripTimelineModal } from '../components/TripTimelineModal.tsx';
import type {
  Driver,
  DriverTimeOff,
  Occurrence,
  PlatformSettings,
  Trip,
  Vehicle,
} from '../types.ts';
import { parseDateSafe } from '../utils/analytics.ts';
import {
  computeLiveOperationsSummary,
  computeTripTimeline,
  formatChronometer,
  formatCompactElapsed,
  getDriverOperationalBadge,
  isDriverInActiveTrip,
  isTripActive,
  isVehicleInActiveTrip,
  TRIP_STEP_SEQUENCE,
} from '../utils/liveOperations.ts';
import { formatTripScheduleDisplay, getDriverTimeOffOnDate, toDateKey } from '../utils/scheduling.ts';

interface LiveOperationsPageProps {
  trips: Trip[];
  drivers: Driver[];
  vehicles: Vehicle[];
  occurrences: Occurrence[];
  timeOffs?: DriverTimeOff[];
  settings: PlatformSettings;
  isAdmin: boolean;
  wsConnected: boolean;
  onRefresh: () => void;
  onTripUpdated: () => void;
  onOpenScheduling?: () => void;
}

type StatusFilterKey =
  | 'ACTIVE'
  | 'ALL'
  | 'DISPONIVEL'
  | 'PROGRAMADA'
  | 'ASSUMIDA'
  | 'AGUARDANDO_INICIO'
  | 'EM_DESLOCAMENTO_FABRICA'
  | 'AGUARDANDO_CARREGAMENTO'
  | 'EM_CARREGAMENTO'
  | 'EM_RETORNO_REVENDA'
  | 'CONCLUIDA'
  | 'COM_OCORRENCIA'
  | 'REGISTRO_PENDENTE'
  | 'CANCELADA';

export function LiveOperationsPage({
  trips,
  drivers,
  vehicles,
  occurrences,
  timeOffs = [],
  settings,
  isAdmin,
  wsConnected,
  onRefresh,
  onTripUpdated,
  onOpenScheduling,
}: LiveOperationsPageProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('ACTIVE');
  const [search, setSearch] = useState('');
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const delayAlertHours = settings.tripDelayAlertHours || 12;

  const summary = useMemo(
    () =>
      computeLiveOperationsSummary(
        trips,
        drivers,
        vehicles,
        occurrences,
        new Date(nowMs),
        delayAlertHours,
        timeOffs
      ),
    [trips, drivers, vehicles, occurrences, nowMs, delayAlertHours, timeOffs]
  );

  const selectedTrip = useMemo(
    () => (selectedTripId ? trips.find((t) => t.id === selectedTripId) ?? null : null),
    [trips, selectedTripId]
  );

  const todayKey = useMemo(() => toDateKey(new Date(nowMs)), [nowMs]);

  const availableDrivers = useMemo(
    () =>
      drivers.filter(
        (d) =>
          d.status === 'ATIVO' &&
          !isDriverInActiveTrip(trips, d.id) &&
          !getDriverTimeOffOnDate(timeOffs, d.id, todayKey)
      ),
    [drivers, trips, timeOffs, todayKey]
  );

  const availableVehicles = useMemo(
    () => vehicles.filter((v) => v.status === 'ATIVO' && !isVehicleInActiveTrip(trips, v.id)),
    [vehicles, trips]
  );

  const filteredTrips = useMemo(() => {
    const now = new Date(nowMs);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    const term = search.trim().toLowerCase();

    return trips
      .filter((t) => {
        if (statusFilter === 'ACTIVE') {
          if (!isTripActive(t)) return false;
        } else if (statusFilter === 'COM_OCORRENCIA') {
          if (t.status !== 'COM_OCORRENCIA' && !(isTripActive(t) && t.hasOccurrence)) return false;
        } else if (statusFilter === 'REGISTRO_PENDENTE') {
          if (t.status !== 'REGISTRO_PENDENTE' && !t.pendingSync) return false;
        } else if (statusFilter === 'CONCLUIDA') {
          if (t.status !== 'CONCLUIDA') return false;
          const refDt = parseDateSafe(t.endDate || t.returnDate || t.updatedAt || t.departureDate);
          if (!refDt || refDt.getTime() < todayStart) return false;
        } else if (statusFilter !== 'ALL' && statusFilter !== 'DISPONIVEL') {
          if (statusFilter === 'EM_DESLOCAMENTO_FABRICA') {
            if (t.status !== 'EM_DESLOCAMENTO_FABRICA' && t.status !== 'EM_TRANSITO') return false;
          } else if (statusFilter === 'EM_CARREGAMENTO') {
            if (t.status !== 'EM_CARREGAMENTO' && t.status !== 'DESCARREGANDO') return false;
          } else if (statusFilter === 'EM_RETORNO_REVENDA') {
            if (t.status !== 'EM_RETORNO_REVENDA' && t.status !== 'RETORNANDO') return false;
          } else if (t.status !== statusFilter) {
            return false;
          }
        }

        if (!term) return true;
        return (
          t.tripNumber.toLowerCase().includes(term) ||
          (Boolean(t.orderNumbers) && t.orderNumbers!.some((num) => num.toLowerCase().includes(term))) ||
          t.driverName.toLowerCase().includes(term) ||
          t.driverCode.toLowerCase().includes(term) ||
          t.factoryName.toLowerCase().includes(term) ||
          t.factoryCode.toLowerCase().includes(term) ||
          (t.vehiclePlate ?? '').toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        const aAct = isTripActive(a) ? 0 : 1;
        const bAct = isTripActive(b) ? 0 : 1;
        if (aAct !== bAct) return aAct - bAct;
        return (b.lastEventAt || b.updatedAt || b.departureDate).localeCompare(
          a.lastEventAt || a.updatedAt || a.departureDate
        );
      });
  }, [trips, statusFilter, search, nowMs]);

  const completedTodayTrips = useMemo(() => {
    const now = new Date(nowMs);
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
    return trips
      .filter((t) => {
        if (t.status !== 'CONCLUIDA') return false;
        const refDt = parseDateSafe(t.endDate || t.returnDate || t.updatedAt || t.departureDate);
        return refDt !== null && refDt.getTime() >= todayStart;
      })
      .sort((a, b) => (b.endDate || b.updatedAt).localeCompare(a.endDate || a.updatedAt))
      .slice(0, 10);
  }, [trips, nowMs]);

  const statusChips: Array<{ key: StatusFilterKey; label: string; count: number }> = [
    { key: 'ACTIVE', label: 'Ativas Agora', count: summary.activeTripsCount },
    { key: 'PROGRAMADA', label: 'Programadas', count: summary.statusCounts.PROGRAMADA },
    { key: 'ASSUMIDA', label: 'Assumidas', count: summary.statusCounts.ASSUMIDA },
    { key: 'DISPONIVEL', label: 'Disponível', count: summary.statusCounts.DISPONIVEL },
    {
      key: 'EM_DESLOCAMENTO_FABRICA',
      label: 'Em deslocamento p/ fábrica',
      count: summary.statusCounts.EM_DESLOCAMENTO_FABRICA,
    },
    {
      key: 'AGUARDANDO_CARREGAMENTO',
      label: 'Aguardando carregamento',
      count: summary.statusCounts.AGUARDANDO_CARREGAMENTO,
    },
    { key: 'EM_CARREGAMENTO', label: 'Em carregamento', count: summary.statusCounts.EM_CARREGAMENTO },
    {
      key: 'EM_RETORNO_REVENDA',
      label: 'Em retorno p/ revenda',
      count: summary.statusCounts.EM_RETORNO_REVENDA,
    },
    { key: 'CONCLUIDA', label: 'Concluída (Hoje)', count: summary.statusCounts.CONCLUIDA },
    { key: 'COM_OCORRENCIA', label: 'Com ocorrência', count: summary.statusCounts.COM_OCORRENCIA },
    { key: 'REGISTRO_PENDENTE', label: 'Registro pendente', count: summary.statusCounts.REGISTRO_PENDENTE },
    { key: 'CANCELADA', label: 'Cancelada', count: summary.statusCounts.CANCELADA },
    { key: 'ALL', label: 'Todas', count: trips.length },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-cyan-400 flex items-center gap-1.5">
            <Radio className="h-3.5 w-3.5 animate-pulse" />
            Monitoramento Operacional em Tempo Real
          </p>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">
            Central de Operações Ao Vivo
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Acompanhe viagens iniciadas pelos motoristas, etapas na fábrica, filas de espera e alertas imediatos.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-semibold ${
              wsConnected
                ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                : 'bg-amber-500/15 border-amber-400/35 text-amber-200'
            }`}
          >
            {wsConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {wsConnected ? 'Tempo Real Conectado' : 'Reconectando Tempo Real...'}
          </span>
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0B1736] hover:bg-blue-500/20 border border-blue-500/25 text-xs font-semibold text-slate-100 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5 text-cyan-300" />
            Atualizar
          </button>
        </div>
      </div>

      {summary.adjustmentRequestsCount > 0 && (
        <div className="rounded-2xl bg-amber-500/15 border border-amber-400/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-100">
            <AlertTriangle className="h-4 w-4 text-amber-300 shrink-0" />
            <span>
              Há <strong className="font-mono text-white">{summary.adjustmentRequestsCount}</strong> solicitação(ões) de ajuste de escala enviada(s) por motoristas.
            </span>
          </div>
          {onOpenScheduling && (
            <button
              type="button"
              onClick={onOpenScheduling}
              className="px-3.5 py-1.5 rounded-xl bg-amber-400 text-slate-950 text-xs font-bold hover:bg-amber-300 cursor-pointer"
            >
              Revisar na Programação
            </button>
          )}
        </div>
      )}

      {/* Live Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-3.5">
        <LiveSummaryCard
          label="Viagens Programadas"
          value={summary.scheduledTripsCount}
          icon={Clock}
          tone="info"
          onClick={() => setStatusFilter('PROGRAMADA')}
        />
        <LiveSummaryCard
          label="Assumidas (Prontas)"
          value={summary.assumedTripsCount}
          icon={CheckCircle2}
          tone="royal"
          onClick={() => setStatusFilter('ASSUMIDA')}
        />
        <LiveSummaryCard
          label="Viagens em Andamento"
          value={summary.activeTripsCount}
          icon={Route}
          tone="royal"
          onClick={() => setStatusFilter('ACTIVE')}
        />
        <LiveSummaryCard
          label="Em Deslocamento Fábrica"
          value={summary.inTransitToFactoryCount}
          icon={Truck}
          tone="info"
          onClick={() => setStatusFilter('EM_DESLOCAMENTO_FABRICA')}
        />
        <LiveSummaryCard
          label="Aguardando Carregamento"
          value={summary.waitingAtFactoryCount}
          icon={Clock}
          tone="warning"
          onClick={() => setStatusFilter('AGUARDANDO_CARREGAMENTO')}
        />
        <LiveSummaryCard
          label="Em Carregamento"
          value={summary.inLoadingCount}
          icon={Building2}
          tone="info"
          onClick={() => setStatusFilter('EM_CARREGAMENTO')}
        />
        <LiveSummaryCard
          label="Em Retorno p/ Revenda"
          value={summary.returningToBaseCount}
          icon={Activity}
          tone="info"
          onClick={() => setStatusFilter('EM_RETORNO_REVENDA')}
        />
        <LiveSummaryCard
          label="Concluídas Hoje"
          value={summary.completedTodayCount}
          icon={CheckCircle2}
          tone="success"
          onClick={() => setStatusFilter('CONCLUIDA')}
        />
        <LiveSummaryCard
          label={`Atrasadas (>${delayAlertHours}h)`}
          value={summary.delayedTripsCount}
          icon={AlertTriangle}
          tone={summary.delayedTripsCount > 0 ? 'danger' : 'neutral'}
          onClick={() => setStatusFilter('ACTIVE')}
        />
        <LiveSummaryCard
          label="De Folga Hoje"
          value={summary.driversOnTimeOffTodayCount}
          icon={Users}
          tone={summary.driversOnTimeOffTodayCount > 0 ? 'warning' : 'neutral'}
          onClick={() => onOpenScheduling?.()}
        />
        <div className="col-span-2 sm:col-span-3 xl:col-span-5 rounded-2xl surface-card-indigo p-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-200">
              Capacidade e Operação Agora
            </span>
            <div className="mt-1.5 flex flex-wrap items-baseline gap-3 font-mono">
              <span className="text-xl font-extrabold text-white">
                {summary.driversInOperationCount} <span className="text-xs font-normal text-slate-300">motoristas em operação</span>
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-xl font-extrabold text-cyan-300">
                {summary.vehiclesInOperationCount} <span className="text-xs font-normal text-slate-300">veículos em operação</span>
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-xl font-extrabold text-emerald-300">
                {summary.availableDriversCount} <span className="text-xs font-normal text-slate-300">motoristas livres</span>
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-xl font-extrabold text-emerald-200">
                {summary.availableVehiclesCount} <span className="text-xs font-normal text-slate-300">carretas livres</span>
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusFilter('DISPONIVEL')}
            className="px-3.5 py-2 rounded-xl bg-blue-500/20 border border-blue-400/30 text-xs font-semibold text-cyan-200 hover:bg-blue-500/30 shrink-0 cursor-pointer"
          >
            Ver recursos livres
          </button>
        </div>
      </div>

      {/* 10 Status Filter Bar + Search */}
      <div className="rounded-2xl surface-card p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1.5">
            {statusChips.map((chip) => {
              const active = statusFilter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setStatusFilter(chip.key)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                    active
                      ? 'bg-gradient-to-r from-[#1D4ED8] to-[#0EA5E9] text-white border-cyan-300/30 shadow-sm'
                      : 'bg-[#060E23] text-slate-300 border-blue-500/20 hover:border-blue-400/40 hover:text-white'
                  }`}
                >
                  <span>{chip.label}</span>
                  <span
                    className={`font-mono text-[11px] px-1.5 py-0.2 rounded ${
                      active ? 'bg-white/20 text-white' : 'bg-blue-500/15 text-cyan-300'
                    }`}
                  >
                    {chip.count}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative sm:w-64 shrink-0">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar viagem, motorista, placa..."
              aria-label="Filtrar operações ao vivo"
              className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-8 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Main Content Area: Available Resources OR Live Trips */}
      {statusFilter === 'DISPONIVEL' ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <section className="rounded-2xl surface-card p-5 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Users className="h-4 w-4 text-cyan-400" />
              Motoristas Disponíveis ({availableDrivers.length})
            </h3>
            {availableDrivers.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">Todos os motoristas ativos estão em viagem no momento.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {availableDrivers.map((d) => (
                  <div
                    key={d.id}
                    className="rounded-xl bg-[#060E23] border border-blue-500/20 px-3.5 py-2.5 flex items-center justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-white truncate">{d.name}</p>
                      <p className="text-[11px] font-mono text-cyan-300">Cód. {d.code}</p>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/30 text-[11px] font-semibold text-emerald-200">
                      Disponível
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl surface-card p-5 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Truck className="h-4 w-4 text-cyan-400" />
              Veículos / Carretas Disponíveis ({availableVehicles.length})
            </h3>
            {availableVehicles.length === 0 ? (
              <p className="text-xs text-slate-400 py-4">Todos os veículos ativos estão alocados em viagens.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {availableVehicles.map((v) => (
                  <div
                    key={v.id}
                    className="rounded-xl bg-[#060E23] border border-blue-500/20 px-3.5 py-2.5 flex items-center justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-mono font-bold text-white">{v.plate}</p>
                      <p className="text-[11px] text-slate-400 truncate">{v.model || 'Carreta'}</p>
                    </div>
                    <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/30 text-[11px] font-semibold text-emerald-200">
                      Livre
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : (
        <section className="rounded-2xl surface-card overflow-hidden">
          <div className="px-5 py-4 border-b border-blue-500/15 flex items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-bold text-white">
                Acompanhamento em Tempo Real ({filteredTrips.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Clique em qualquer viagem para abrir a timeline detalhada das 5 etapas, localizações GPS e ocorrências.
              </p>
            </div>
          </div>

          {filteredTrips.length === 0 ? (
            <div className="py-14 px-6 text-center text-sm text-slate-400">
              Nenhuma viagem encontrada para o filtro selecionado no momento.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    <th className="py-3.5 pl-5 pr-3">Pedido(s) / Viagem</th>
                    <th className="py-3.5 px-3">Motorista</th>
                    <th className="py-3.5 px-3">Fábrica</th>
                    <th className="py-3.5 px-3">Veículo</th>
                    <th className="py-3.5 px-3">Etapa Atual & Progresso</th>
                    <th className="py-3.5 px-3">Tempo na Etapa</th>
                    <th className="py-3.5 px-3">Tempo Total</th>
                    <th className="py-3.5 pl-3 pr-5 text-right">Timeline</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-blue-500/10">
                  {filteredTrips.map((trip) => {
                    const tl = computeTripTimeline(trip, nowMs, delayAlertHours);
                    const active = isTripActive(trip);
                    const driverBadge = getDriverOperationalBadge(trips, trip.driverId, timeOffs);

                    return (
                      <tr
                        key={trip.id}
                        onClick={() => setSelectedTripId(trip.id)}
                        className="hover:bg-blue-500/10 transition-colors cursor-pointer"
                      >
                        <td className="py-3.5 pl-5 pr-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            {(() => {
                              const scheduleDisplay = formatTripScheduleDisplay(trip, '');
                              return (
                                <div className="flex flex-col gap-0.5">
                                  {trip.orderNumbers && trip.orderNumbers.length > 0 ? (
                                    <div className="flex flex-wrap items-center gap-1 max-w-[170px]">
                                      {trip.orderNumbers.slice(0, 2).map((num) => (
                                        <span
                                          key={num}
                                          className="px-1.5 py-0.5 rounded bg-blue-600/25 border border-cyan-400/30 font-mono text-[11px] font-bold text-cyan-200"
                                        >
                                          {num}
                                        </span>
                                      ))}
                                      {trip.orderNumbers.length > 2 && (
                                        <span className="px-1 py-0.5 rounded bg-white/10 text-[10px] text-slate-300">
                                          +{trip.orderNumbers.length - 2}
                                        </span>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="font-mono font-bold text-white">{trip.tripNumber}</span>
                                  )}
                                  {scheduleDisplay && (
                                    <span className="text-[10px] text-slate-400 font-mono">
                                      Agend.: {scheduleDisplay}
                                    </span>
                                  )}
                                  {trip.startKm !== undefined && (
                                    <span className="text-[10px] text-cyan-300/80 font-mono">
                                      KM Ini: {trip.startKm.toLocaleString('pt-BR')}
                                      {trip.endKm !== undefined ? ` · Fim: ${trip.endKm.toLocaleString('pt-BR')}` : ''}
                                    </span>
                                  )}
                                </div>
                              );
                            })()}
                            {trip.originSource === 'MOTORISTA' && (
                              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-400/30 text-[10px] font-semibold text-cyan-200">
                                App
                              </span>
                            )}
                          </div>
                          {trip.hasOccurrence && (
                            <span className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300">
                              <AlertTriangle className="h-3 w-3" /> Ocorrência
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-3">
                          <p className="font-semibold text-white truncate max-w-[160px]">
                            <span className="font-mono text-cyan-300 mr-1.5">{trip.driverCode}</span>
                            {trip.driverName}
                          </p>
                          {active && (
                            <p className="text-[11px] text-slate-400 truncate max-w-[160px]">
                              {driverBadge.label}
                            </p>
                          )}
                        </td>
                        <td className="py-3.5 px-3 whitespace-nowrap">
                          <span className="font-mono text-slate-400 mr-1.5">{trip.factoryCode}</span>
                          <span className="text-slate-100">
                            {trip.factoryName} ({trip.factoryUf})
                          </span>
                        </td>
                        <td className="py-3.5 px-3 font-mono font-semibold text-cyan-300 whitespace-nowrap">
                          {trip.vehiclePlate || 'Pendente'}
                        </td>
                        <td className="py-3.5 px-3">
                          <div className="flex flex-col gap-1.5">
                            <div className="flex items-center gap-1.5">
                              <TripStatusBadge status={trip.status} />
                              {tl.isDelayed && (
                                <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-400/35 text-[10px] font-bold text-rose-200">
                                  Atrasada
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1" aria-hidden="true">
                              {TRIP_STEP_SEQUENCE.map((sDef, sIdx) => {
                                const stage = tl.stages[sIdx];
                                return (
                                  <span
                                    key={sDef.step}
                                    title={sDef.label}
                                    className={`h-1.5 w-6 rounded-full ${
                                      stage?.state === 'COMPLETED'
                                        ? 'bg-cyan-400'
                                        : stage?.state === 'CURRENT'
                                        ? 'bg-amber-400 animate-pulse'
                                        : 'bg-slate-700'
                                    }`}
                                  />
                                );
                              })}
                            </div>
                          </div>
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums whitespace-nowrap">
                          {active ? (
                            <span className="font-bold text-cyan-200">
                              {formatChronometer(tl.currentStageElapsedMs)}
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3.5 px-3 font-mono tabular-nums whitespace-nowrap">
                          <span className={tl.isDelayed ? 'font-bold text-rose-300' : 'font-semibold text-white'}>
                            {formatChronometer(tl.totalElapsedMs)}
                          </span>
                        </td>
                        <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedTripId(trip.id);
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/15 border border-blue-400/30 text-xs font-semibold text-cyan-200 hover:bg-blue-500/25 cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Abrir
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Completed Today Breakdown */}
      {completedTodayTrips.length > 0 && statusFilter !== 'CONCLUIDA' && (
        <section className="rounded-2xl surface-card overflow-hidden">
          <div className="px-5 py-4 border-b border-blue-500/15 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-white">
                Viagens Finalizadas Hoje ({completedTodayTrips.length})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Tempos calculados automaticamente a partir dos registros dos motoristas (TMV, TME, TMA e TMC)
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-blue-500/15 bg-[#060E23]/80 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  <th className="py-3 pl-5 pr-3">Viagem</th>
                  <th className="py-3 px-3">Motorista</th>
                  <th className="py-3 px-3">Fábrica</th>
                  <th className="py-3 px-3">TMV (Ida)</th>
                  <th className="py-3 px-3">TME (Espera)</th>
                  <th className="py-3 px-3">TMA (Carga)</th>
                  <th className="py-3 px-3">TMC (Carregamento)</th>
                  <th className="py-3 pl-3 pr-5 text-right">KM</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10">
                {completedTodayTrips.map((trip) => {
                  const tl = computeTripTimeline(trip, nowMs, delayAlertHours);
                  return (
                    <tr
                      key={trip.id}
                      onClick={() => setSelectedTripId(trip.id)}
                      className="hover:bg-blue-500/10 cursor-pointer"
                    >
                      <td className="py-3 pl-5 pr-3 font-mono font-bold text-white">{trip.tripNumber}</td>
                      <td className="py-3 px-3 text-slate-200">
                        <span className="font-mono text-cyan-300 mr-1">{trip.driverCode}</span>
                        {trip.driverName}
                      </td>
                      <td className="py-3 px-3 text-slate-300">{trip.factoryName}</td>
                      <td className="py-3 px-3 font-mono text-slate-200">{formatCompactElapsed(tl.outboundMs)}</td>
                      <td className="py-3 px-3 font-mono text-slate-200">{formatCompactElapsed(tl.waitMs)}</td>
                      <td className="py-3 px-3 font-mono text-slate-200">{formatCompactElapsed(tl.loadingMs)}</td>
                      <td className="py-3 px-3 font-mono font-semibold text-cyan-300">
                        {formatCompactElapsed(tl.cycleMs)}
                      </td>
                      <td className="py-3 pl-3 pr-5 text-right font-mono text-slate-200">
                        {trip.kmDriven !== undefined ? `${trip.kmDriven} km` : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <TripTimelineModal
        trip={selectedTrip}
        occurrences={occurrences}
        isAdmin={isAdmin}
        delayAlertHours={delayAlertHours}
        onClose={() => setSelectedTripId(null)}
        onUpdated={() => {
          onTripUpdated();
        }}
      />
    </div>
  );
}

function LiveSummaryCard({
  label,
  value,
  icon: Icon,
  tone,
  onClick,
}: {
  label: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  tone: 'royal' | 'info' | 'warning' | 'success' | 'danger' | 'neutral';
  onClick: () => void;
}) {
  const toneStyle: Record<typeof tone, string> = {
    royal: 'surface-card-royal border-cyan-400/40',
    info: 'surface-card border-blue-500/25',
    warning: 'surface-card border-amber-400/35',
    success: 'surface-card-cyan border-cyan-400/35',
    danger: 'surface-card border-rose-400/45 bg-rose-950/20',
    neutral: 'surface-card border-blue-500/20',
  };

  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-left rounded-2xl p-4 border transition-transform hover:-translate-y-0.5 cursor-pointer ${toneStyle[tone]}`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 leading-tight">
          {label}
        </span>
        <Icon className="h-4 w-4 text-cyan-300 shrink-0" />
      </div>
      <span className="mt-2.5 block text-3xl font-extrabold font-mono text-white tabular-nums">
        {value}
      </span>
    </button>
  );
}
