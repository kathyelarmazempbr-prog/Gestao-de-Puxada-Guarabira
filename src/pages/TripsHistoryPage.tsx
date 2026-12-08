import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Printer,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { TripStatusBadge } from '../components/StatusBadge.tsx';
import { TripTimelineModal } from '../components/TripTimelineModal.tsx';
import { api } from '../services/api.ts';
import type { DataOriginSource, Driver, Factory, Occurrence, PeriodFilter, Trip, TripStatus, Vehicle } from '../types.ts';
import { DATA_ORIGIN_META } from '../utils/logisticsModules.ts';
import {
  computeTripMetrics,
  filterTripsByPeriod,
  formatDurationHours,
  NOT_INFORMED_LABEL,
  TRIP_STATUS_META,
} from '../utils/analytics.ts';
import { exportToCsv, exportToExcel, exportToPdf } from '../utils/export.ts';
import { formatTripScheduleDisplay } from '../utils/scheduling.ts';

interface TripsHistoryPageProps {
  trips: Trip[];
  drivers: Driver[];
  factories: Factory[];
  vehicles: Vehicle[];
  occurrences: Occurrence[];
  periodFilter: PeriodFilter;
  globalSearch: string;
  canEdit: boolean;
  canDelete: boolean;
  isAdmin?: boolean;
  delayAlertHours?: number;
  onEditTrip: (trip: Trip) => void;
  onRegisterOccurrence: (trip: Trip) => void;
  onTripUpdated?: () => void;
  onDeleted: (tripId: string) => void;
  onOpenImport?: () => void;
  onShowAllPeriods?: () => void;
}

type SortField = 'departureDate' | 'tripNumber' | 'driverName' | 'factoryName' | 'status';

export function TripsHistoryPage({
  trips,
  drivers,
  factories,
  vehicles,
  occurrences,
  periodFilter,
  globalSearch,
  canEdit,
  canDelete,
  isAdmin = false,
  delayAlertHours = 12,
  onEditTrip,
  onRegisterOccurrence,
  onTripUpdated,
  onDeleted,
  onOpenImport,
  onShowAllPeriods,
}: TripsHistoryPageProps) {
  const [search, setSearch] = useState('');
  const [driverFilter, setDriverFilter] = useState('ALL');
  const [factoryFilter, setFactoryFilter] = useState('ALL');
  const [vehicleFilter, setVehicleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [originFilter, setOriginFilter] = useState<'ALL' | 'PLATAFORMA' | DataOriginSource>('ALL');
  const [pendingOnly, setPendingOnly] = useState(false);
  const [sortField, setSortField] = useState<SortField>('departureDate');
  const [sortAsc, setSortAsc] = useState(false);

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [detailTripId, setDetailTripId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Trip | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const pendingTripsTotal = useMemo(
    () => trips.filter((t) => t.isIncomplete || (t.importPendingFields?.length ?? 0) > 0).length,
    [trips]
  );

  const filteredTrips = useMemo(() => {
    const periodMatched = filterTripsByPeriod(trips, periodFilter, new Date(), true);
    const term = (search || globalSearch).trim().toLowerCase();

    return periodMatched
      .filter((t) => {
        if (driverFilter !== 'ALL' && t.driverId !== driverFilter) return false;
        if (factoryFilter !== 'ALL' && t.factoryId !== factoryFilter) return false;
        if (vehicleFilter !== 'ALL' && t.vehicleId !== vehicleFilter) return false;
        if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
        if (originFilter === 'PLATAFORMA' && t.dataOrigin === 'IMPORTACAO') return false;
        if (
          originFilter !== 'ALL' &&
          originFilter !== 'PLATAFORMA' &&
          (t.dataOrigin || 'MANUAL') !== originFilter
        ) {
          return false;
        }
        if (pendingOnly && !t.isIncomplete && (t.importPendingFields?.length ?? 0) === 0) {
          return false;
        }
        if (!term) return true;
        return (
          t.tripNumber.toLowerCase().includes(term) ||
          (Boolean(t.orderNumbers) && t.orderNumbers!.some((num) => num.toLowerCase().includes(term))) ||
          (t.nfSaida ?? '').toLowerCase().includes(term) ||
          (t.nfChegada ?? '').toLowerCase().includes(term) ||
          t.driverName.toLowerCase().includes(term) ||
          t.driverCode.toLowerCase().includes(term) ||
          t.factoryName.toLowerCase().includes(term) ||
          t.factoryCode.toLowerCase().includes(term) ||
          (t.vehiclePlate ?? '').toLowerCase().includes(term)
        );
      })
      .sort((a, b) => {
        const valA = String(a[sortField] ?? '');
        const valB = String(b[sortField] ?? '');
        const cmp = valA.localeCompare(valB, 'pt-BR');
        return sortAsc ? cmp : -cmp;
      });
  }, [
    trips,
    periodFilter,
    search,
    globalSearch,
    driverFilter,
    factoryFilter,
    vehicleFilter,
    statusFilter,
    originFilter,
    pendingOnly,
    sortField,
    sortAsc,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredTrips.length / pageSize));
  useEffect(() => {
    if (page > totalPages) setPage(1);
  }, [page, totalPages]);

  const paginatedTrips = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filteredTrips.slice(start, start + pageSize);
  }, [filteredTrips, page, pageSize]);

  function toggleSort(field: SortField) {
    if (sortField === field) {
      setSortAsc((v) => !v);
    } else {
      setSortField(field);
      setSortAsc(field !== 'departureDate');
    }
  }

  const exportColumns = [
    {
      header: 'Pedido(s)',
      accessor: (t: Trip) =>
        t.orderNumbers && t.orderNumbers.length > 0 ? t.orderNumbers.join(', ') : t.tripNumber,
    },
    {
      header: 'Agendamento',
      accessor: (t: Trip) => formatTripScheduleDisplay(t, NOT_INFORMED_LABEL),
    },
    { header: 'Saída Revenda', accessor: (t: Trip) => formatDateTime(t.departureDate) },
    { header: 'Cód. Motorista', accessor: (t: Trip) => t.driverCode },
    { header: 'Motorista', accessor: (t: Trip) => t.driverName },
    { header: 'Cód. Fábrica', accessor: (t: Trip) => t.factoryCode },
    { header: 'Fábrica', accessor: (t: Trip) => `${t.factoryName}/${t.factoryUf}` },
    {
      header: 'Veículo',
      accessor: (t: Trip) =>
        t.vehiclePlate && t.vehiclePlate !== 'PENDENTE' ? t.vehiclePlate : 'Pendente de veículo',
    },
    { header: 'Chegada', accessor: (t: Trip) => formatDateTime(t.arrivalDate) },
    { header: 'Retorno', accessor: (t: Trip) => (t.returnDate ? formatDateTime(t.returnDate) : NOT_INFORMED_LABEL) },
    {
      header: 'KM Inicial',
      accessor: (t: Trip) => (t.startKm !== undefined ? t.startKm : NOT_INFORMED_LABEL),
    },
    {
      header: 'KM Final',
      accessor: (t: Trip) => (t.endKm !== undefined ? t.endKm : NOT_INFORMED_LABEL),
    },
    {
      header: 'KM Rodados',
      accessor: (t: Trip) => {
        const km = computeTripMetrics(t).kmDriven;
        return km !== null ? km : NOT_INFORMED_LABEL;
      },
    },
    {
      header: 'Duração',
      accessor: (t: Trip) => formatDurationHours(computeTripMetrics(t).totalCycleHours),
    },
    {
      header: 'Origem',
      accessor: (t: Trip) => DATA_ORIGIN_META[t.dataOrigin || 'MANUAL'].shortLabel,
    },
    { header: 'NF Saída', accessor: (t: Trip) => t.nfSaida || '—' },
    { header: 'NF Chegada', accessor: (t: Trip) => t.nfChegada || '—' },
    { header: 'Status', accessor: (t: Trip) => TRIP_STATUS_META[t.status].label },
  ];

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteTrip(deleteTarget.id);
      onDeleted(deleteTarget.id);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : 'Erro ao excluir viagem.');
    } finally {
      setDeleting(false);
    }
  }

  const detailTrip = detailTripId ? trips.find((t) => t.id === detailTripId) ?? null : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-blue-400 font-semibold tracking-wider uppercase">
            <span>Operação & Rastreabilidade</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400 font-mono tabular-nums">{filteredTrips.length} viagem(ns)</span>
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">
            Histórico de Viagens
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <button
            type="button"
            onClick={() => exportToExcel('historico-viagens', 'Viagens', exportColumns, filteredTrips)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B1736] hover:bg-blue-500/15 border border-blue-500/25 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-cyan-400" />
            Excel
          </button>
          <button
            type="button"
            onClick={() => exportToCsv('historico-viagens', exportColumns, filteredTrips)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B1736] hover:bg-blue-500/15 border border-blue-500/25 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-blue-400" />
            CSV
          </button>
          <button
            type="button"
            onClick={() =>
              exportToPdf(
                'historico-viagens',
                'Histórico de Viagens',
                `${filteredTrips.length} registros`,
                exportColumns,
                filteredTrips
              )
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B1736] hover:bg-blue-500/15 border border-blue-500/25 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="h-3.5 w-3.5 text-amber-300" />
            PDF
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-200 bg-[#0B1736] hover:bg-blue-500/15 border border-blue-500/25 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
          >
            <Printer className="h-3.5 w-3.5 text-slate-400" />
            Imprimir
          </button>
          {isAdmin && onOpenImport && (
            <button
              type="button"
              onClick={onOpenImport}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl transition-all whitespace-nowrap cursor-pointer shadow-md"
            >
              <Upload className="h-3.5 w-3.5" />
              Importar Planilha (Admin)
            </button>
          )}
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="rounded-2xl surface-card p-4 space-y-3 no-print">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
          <div className="relative sm:col-span-2 lg:col-span-2">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Pedido, NF, motorista, placa..."
              aria-label="Pesquisar histórico de viagens"
              className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <select
            aria-label="Filtrar por motorista"
            value={driverFilter}
            onChange={(e) => {
              setDriverFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os motoristas</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id} className="bg-[#08132B]">
                {d.code} — {d.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por fábrica"
            value={factoryFilter}
            onChange={(e) => {
              setFactoryFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todas as fábricas</option>
            {factories.map((f) => (
              <option key={f.id} value={f.id} className="bg-[#08132B]">
                {f.code} — {f.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por veículo"
            value={vehicleFilter}
            onChange={(e) => {
              setVehicleFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os veículos</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id} className="bg-[#08132B]">
                {v.plate}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os status</option>
            {(Object.keys(TRIP_STATUS_META) as TripStatus[]).map((s) => (
              <option key={s} value={s} className="bg-[#08132B]">
                {TRIP_STATUS_META[s].label}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por origem dos dados"
            value={originFilter}
            onChange={(e) => {
              setOriginFilter(e.target.value as 'ALL' | 'PLATAFORMA' | DataOriginSource);
              setPage(1);
            }}
            className="rounded-xl bg-[#060E23] border border-cyan-500/30 px-3 py-2 text-xs text-cyan-200 focus:border-cyan-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todas as origens</option>
            <option value="PLATAFORMA" className="bg-[#08132B]">Plataforma (Tempo Real + Manual)</option>
            <option value="IMPORTACAO" className="bg-[#08132B]">Planilhas Importadas</option>
            <option value="TEMPO_REAL" className="bg-[#08132B]">Tempo Real (Motorista)</option>
            <option value="MANUAL" className="bg-[#08132B]">Lançamento Manual</option>
          </select>
        </div>

        {(pendingTripsTotal > 0 || pendingOnly) && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-blue-500/15 text-xs">
            <label className="inline-flex items-center gap-2 text-amber-200 cursor-pointer">
              <input
                type="checkbox"
                checked={pendingOnly}
                onChange={(e) => {
                  setPendingOnly(e.target.checked);
                  setPage(1);
                }}
              />
              <span>
                Exibir apenas registros com pendências para ajuste ({pendingTripsTotal})
              </span>
            </label>
          </div>
        )}
      </div>

      {filteredTrips.length === 0 && trips.length > 0 && periodFilter.preset !== 'all' && onShowAllPeriods && (
        <div className="rounded-xl bg-cyan-500/10 border border-cyan-400/35 px-4 py-3 text-xs text-cyan-100 flex flex-wrap items-center justify-between gap-2 no-print">
          <span>
            Nenhuma viagem encontrada no filtro de período atual, mas existem <strong>{trips.length}</strong> registro(s) na base histórica.
          </span>
          <button
            type="button"
            onClick={onShowAllPeriods}
            className="px-3 py-1.5 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/40 font-semibold text-cyan-200 cursor-pointer"
          >
            Mostrar Todo o Período
          </button>
        </div>
      )}

      {deleteError && (
        <div role="alert" className="rounded-xl bg-rose-500/15 border border-rose-400/35 px-4 py-3 text-sm text-rose-200">
          {deleteError}
        </div>
      )}

      {/* Modern Paginated Table */}
      <div className="rounded-2xl surface-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 pl-3.5 pr-2">
                  <button
                    type="button"
                    onClick={() => toggleSort('tripNumber')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                  >
                    Pedido(s) / Viagem <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="py-3.5 px-2">
                  <button
                    type="button"
                    onClick={() => toggleSort('departureDate')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                  >
                    Saída <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="py-3.5 px-2">
                  <button
                    type="button"
                    onClick={() => toggleSort('driverName')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                  >
                    Motorista <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="py-3.5 px-2">
                  <button
                    type="button"
                    onClick={() => toggleSort('factoryName')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                  >
                    Fábrica <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="py-3.5 px-2">Veículo</th>
                <th className="py-3.5 px-2">Chegada</th>
                <th className="py-3.5 px-2">Retorno</th>
                <th className="py-3.5 px-2">Duração</th>
                <th className="py-3.5 px-2">
                  <button
                    type="button"
                    onClick={() => toggleSort('status')}
                    className="inline-flex items-center gap-1 hover:text-white cursor-pointer"
                  >
                    Status <ArrowUpDown className="h-3 w-3" />
                  </button>
                </th>
                <th className="py-3.5 pl-2 pr-3.5 text-right no-print">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10 text-xs">
              {paginatedTrips.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-14 px-4 text-center text-slate-400">
                    Nenhuma viagem encontrada para os filtros selecionados.
                  </td>
                </tr>
              ) : (
                paginatedTrips.map((trip) => {
                  const metrics = computeTripMetrics(trip);
                  return (
                    <tr key={trip.id} className="hover:bg-blue-500/10 transition-colors">
                      <td className="py-3 pl-3.5 pr-2 font-mono font-semibold text-white whitespace-nowrap">
                        {(() => {
                          const scheduleDisplay = formatTripScheduleDisplay(trip, '');
                          return (
                            <div className="flex flex-col gap-1">
                              {trip.orderNumbers && trip.orderNumbers.length > 0 ? (
                                <div className="flex flex-wrap items-center gap-1 max-w-[170px]">
                                  {trip.orderNumbers.slice(0, 2).map((num) => (
                                    <span
                                      key={num}
                                      className="px-1.5 py-0.5 rounded bg-blue-600/25 border border-cyan-400/30 text-[11px] font-bold text-cyan-200"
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
                                <span>{trip.tripNumber}</span>
                              )}
                              {scheduleDisplay && (
                                <span className="text-[10px] text-slate-400 font-mono">
                                  Agend.: {scheduleDisplay}
                                </span>
                              )}
                              {(trip.startKm !== undefined || trip.endKm !== undefined) && (
                                <span className="text-[10px] text-cyan-300/80 font-mono">
                                  KM: {trip.startKm !== undefined ? trip.startKm.toLocaleString('pt-BR') : '—'}
                                  {trip.endKm !== undefined ? ` → ${trip.endKm.toLocaleString('pt-BR')}` : ''}
                                </span>
                              )}
                              <div className="flex flex-wrap items-center gap-1 mt-0.5">
                                {trip.dataOrigin && (
                                  <span
                                    className={`inline-flex px-1.5 py-0.5 rounded border text-[9px] font-semibold ${
                                      trip.dataOrigin === 'IMPORTACAO'
                                        ? 'bg-amber-500/15 text-amber-200 border-amber-400/35'
                                        : trip.dataOrigin === 'TEMPO_REAL'
                                        ? 'bg-emerald-500/15 text-emerald-200 border-emerald-400/35'
                                        : 'bg-blue-500/15 text-blue-200 border-blue-400/35'
                                    }`}
                                  >
                                    {DATA_ORIGIN_META[trip.dataOrigin].shortLabel}
                                  </span>
                                )}
                                {(trip.isIncomplete || (trip.importPendingFields?.length ?? 0) > 0) && (
                                  <span
                                    title={trip.importWarnings?.join(' · ') || 'Registro importado com pendência para revisar'}
                                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border bg-amber-500/20 text-amber-300 border-amber-400/45 text-[9px] font-semibold"
                                  >
                                    <AlertTriangle className="h-2.5 w-2.5" />
                                    Pendência
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })()}
                      </td>
                      <td className="py-3 px-2 font-mono tabular-nums text-slate-300 whitespace-nowrap text-[11px]">
                        {formatDateTime(trip.departureDate)}
                      </td>
                      <td
                        className="py-3 px-2 text-slate-100 font-medium max-w-[138px] truncate"
                        title={`${trip.driverCode} — ${trip.driverName}`}
                      >
                        <span className="font-mono text-cyan-300 mr-1.5">{trip.driverCode}</span>
                        <span>{trip.driverName}</span>
                      </td>
                      <td
                        className="py-3 px-2 text-slate-200 max-w-[132px] truncate whitespace-nowrap"
                        title={`${trip.factoryCode} — ${trip.factoryName} (${trip.factoryUf})`}
                      >
                        <span className="font-mono text-slate-400 mr-1.5">{trip.factoryCode}</span>
                        <span>{trip.factoryName} ({trip.factoryUf})</span>
                      </td>
                      <td className="py-3 px-2 font-mono font-medium whitespace-nowrap">
                        {trip.vehiclePlate && trip.vehiclePlate !== 'PENDENTE' ? (
                          <span className="text-cyan-300">{trip.vehiclePlate}</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border bg-amber-500/15 text-amber-300 border-amber-400/35 text-[10px] font-semibold">
                            Pendente de veículo
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-2 font-mono tabular-nums text-slate-300 whitespace-nowrap text-[11px]">
                        {formatDateTime(trip.arrivalDate)}
                      </td>
                      <td className="py-3 px-2 font-mono tabular-nums text-slate-400 whitespace-nowrap text-[11px]">
                        {trip.returnDate ? formatDateTime(trip.returnDate) : '—'}
                      </td>
                      <td className="py-3 px-2 font-mono tabular-nums text-slate-200 whitespace-nowrap">
                        {metrics.totalCycleHours !== null ? formatDurationHours(metrics.totalCycleHours) : '—'}
                      </td>
                      <td className="py-3 px-2 whitespace-nowrap">
                        <TripStatusBadge status={trip.status} />
                      </td>
                      <td className="py-3 pl-2 pr-3.5 text-right whitespace-nowrap no-print">
                        <div className="inline-flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => setDetailTripId(trip.id)}
                            aria-label={`Visualizar viagem ${trip.tripNumber}`}
                            title="Visualizar timeline e detalhes"
                            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-blue-500/20 transition-colors cursor-pointer"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                onClick={() => onEditTrip(trip)}
                                aria-label={`Editar viagem ${trip.tripNumber}`}
                                title="Editar viagem"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-blue-500/20 transition-colors cursor-pointer"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onRegisterOccurrence(trip)}
                                aria-label={`Registrar ocorrência na viagem ${trip.tripNumber}`}
                                title="Registrar ocorrência"
                                className="p-1.5 rounded-lg text-slate-400 hover:text-amber-300 hover:bg-amber-500/15 transition-colors cursor-pointer"
                              >
                                <AlertCircle className="h-3.5 w-3.5" />
                              </button>
                            </>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(trip)}
                              aria-label={`Excluir viagem ${trip.tripNumber}`}
                              title="Excluir viagem"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 transition-colors cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Modern Pagination Bar */}
        <div className="px-5 py-3.5 border-t border-blue-500/15 bg-[#060E23]/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-400 no-print">
          <div className="flex items-center gap-2">
            <span>Exibindo</span>
            <select
              aria-label="Itens por página"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
              className="rounded-lg bg-[#0B1736] border border-blue-500/25 px-2 py-1 text-slate-100 focus:outline-none"
            >
              <option value={10} className="bg-[#08132B]">10</option>
              <option value={25} className="bg-[#08132B]">25</option>
              <option value={50} className="bg-[#08132B]">50</option>
            </select>
            <span>de {filteredTrips.length} registros</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              aria-label="Página anterior"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0B1736] border border-blue-500/25 text-slate-200 disabled:opacity-40 hover:bg-blue-500/15 cursor-pointer"
            >
              <ChevronLeft className="h-3.5 w-3.5" /> Anterior
            </button>
            <span className="font-mono text-slate-200 font-medium px-2">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              aria-label="Próxima página"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0B1736] border border-blue-500/25 text-slate-200 disabled:opacity-40 hover:bg-blue-500/15 cursor-pointer"
            >
              Próxima <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* 5-Stage Timeline & Audit Detail Modal */}
      <TripTimelineModal
        trip={detailTrip}
        occurrences={occurrences}
        isAdmin={isAdmin}
        delayAlertHours={delayAlertHours}
        onClose={() => setDetailTripId(null)}
        onUpdated={() => {
          onTripUpdated?.();
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Excluir viagem #${deleteTarget?.tripNumber ?? ''}?`}
        description="Esta ação removerá permanentemente o registro da viagem e suas ocorrências vinculadas, recalculando todos os indicadores da plataforma."
        loading={deleting}
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export function formatDateTime(val?: string): string {
  if (!val) return NOT_INFORMED_LABEL;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return val;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}
