import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  Calendar,
  CalendarClock,
  CalendarDays,
  CalendarOff,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Edit3,
  ListFilter,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import { TripStatusBadge } from '../components/StatusBadge.tsx';
import { api } from '../services/api.ts';
import {
  mirrorScheduleCreateToFirestore,
  mirrorTimeOffToFirestore,
} from '../services/firestoreSync.ts';
import type {
  Driver,
  DriverTimeOff,
  Factory,
  TimeOffStatus,
  Trip,
  UserAccount,
  Vehicle,
} from '../types.ts';
import {
  buildWeeklyAgenda,
  formatScheduleWindowLabel,
  formatTripScheduleDisplay,
  getTripScheduledDateKey,
  getTripScheduledTime,
  getWeekStartMonday,
  isDateInTimeOff,
  isTimeOffActive,
  resolveTripSchedule,
  TIME_OFF_STATUS_META,
  toDateKey,
  validateScheduleConflicts,
  validateScheduleTimeWindow,
  validateTimeOffConflicts,
} from '../utils/scheduling.ts';
import type { ScheduleConflictReport } from '../utils/scheduling.ts';
import { isTripActive, isTripTerminal } from '../utils/liveOperations.ts';

interface SchedulingPageProps {
  trips: Trip[];
  timeOffs: DriverTimeOff[];
  drivers: Driver[];
  factories: Factory[];
  vehicles: Vehicle[];
  currentUser: UserAccount;
  allowSimultaneousDriverTrips?: boolean;
  onRefresh: () => void;
  onToast: (msg: string) => void;
  initialAction?: 'new-trip' | 'new-timeoff' | null;
  onClearInitialAction?: () => void;
}

type SchedulingTab = 'weekly' | 'monthly' | 'list' | 'timeoffs';
type ListStatusFilter = 'PENDING' | 'PROGRAMADA' | 'ASSUMIDA' | 'ACTIVE' | 'ADJUSTMENTS' | 'CANCELADA' | 'ALL';

const MONTH_NAMES_PT = [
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

function formatDateBr(dateKey?: string): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey || '—';
  const [y, m, d] = dateKey.split('-');
  return `${d}/${m}/${y}`;
}

function addDaysToDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  return toDateKey(dt);
}

const TIME_OFF_TONE_CLASS: Record<'neutral' | 'info' | 'warning' | 'success' | 'danger', string> = {
  neutral: 'text-slate-200 bg-slate-800/80 border-slate-600/60',
  info: 'text-blue-200 bg-blue-500/20 border-blue-400/35',
  warning: 'text-amber-200 bg-amber-500/15 border-amber-400/35',
  success: 'text-emerald-200 bg-emerald-500/15 border-emerald-400/35',
  danger: 'text-rose-200 bg-rose-500/18 border-rose-400/35',
};

export function SchedulingPage({
  trips,
  timeOffs,
  drivers,
  factories,
  vehicles,
  currentUser,
  allowSimultaneousDriverTrips = false,
  onRefresh,
  onToast,
  initialAction,
  onClearInitialAction,
}: SchedulingPageProps) {
  const isAdmin = currentUser.role === 'ADMINISTRADOR';
  const canScheduleTrips = isAdmin || currentUser.role === 'OPERADOR';
  const canManageTimeOffs = isAdmin;

  const activeDrivers = useMemo(() => drivers.filter((d) => d.status === 'ATIVO'), [drivers]);
  const activeFactories = useMemo(() => factories.filter((f) => f.status === 'ATIVO'), [factories]);
  const activeVehicles = useMemo(() => vehicles.filter((v) => v.status === 'ATIVO'), [vehicles]);

  const [tab, setTab] = useState<SchedulingTab>('weekly');
  const [weekRefDate, setWeekRefDate] = useState(() => new Date());
  const [monthCursor, setMonthCursor] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [selectedMonthDayKey, setSelectedMonthDayKey] = useState(() => toDateKey(new Date()));

  const [listFilter, setListFilter] = useState<ListStatusFilter>('PENDING');
  const [search, setSearch] = useState('');
  const [driverFilterId, setDriverFilterId] = useState('');
  const [factoryFilterId, setFactoryFilterId] = useState('');
  const [timeOffStatusFilter, setTimeOffStatusFilter] = useState<'ALL' | TimeOffStatus>('ALL');

  // Schedule trip modal state
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [editingScheduleTrip, setEditingScheduleTrip] = useState<Trip | null>(null);
  const [schDriverId, setSchDriverId] = useState('');
  const [schFactoryId, setSchFactoryId] = useState('');
  const [schVehicleId, setSchVehicleId] = useState('');
  const [schDate, setSchDate] = useState('');
  const [schStartTime, setSchStartTime] = useState('');
  const [schEndTime, setSchEndTime] = useState('');
  const [schStartKm, setSchStartKm] = useState('');
  const [schNotes, setSchNotes] = useState('');
  const [schOverrideTimeOff, setSchOverrideTimeOff] = useState(false);
  const [schClearAdjustment, setSchClearAdjustment] = useState(true);
  const [schSaving, setSchSaving] = useState(false);
  const [schError, setSchError] = useState<string | null>(null);
  const [serverConflictReport, setServerConflictReport] = useState<ScheduleConflictReport | null>(null);

  // Time-off modal state
  const [timeOffModalOpen, setTimeOffModalOpen] = useState(false);
  const [editingTimeOff, setEditingTimeOff] = useState<DriverTimeOff | null>(null);
  const [toDriverId, setToDriverId] = useState('');
  const [toDate, setToDate] = useState(() => toDateKey(new Date()));
  const [toEndDate, setToEndDate] = useState('');
  const [toStatus, setToStatus] = useState<TimeOffStatus>('PROGRAMADA');
  const [toReason, setToReason] = useState('Folga semanal');
  const [toNotes, setToNotes] = useState('');
  const [toSaving, setToSaving] = useState(false);
  const [toError, setToError] = useState<string | null>(null);

  // Inline confirmation ids
  const [confirmCancelTripId, setConfirmCancelTripId] = useState<string | null>(null);
  const [confirmDeleteTimeOffId, setConfirmDeleteTimeOffId] = useState<string | null>(null);

  const operationalTrips = useMemo(
    () => trips.filter((t) => t.dataOrigin !== 'IMPORTACAO'),
    [trips]
  );

  // Summary metrics
  const summary = useMemo(() => {
    const scheduledCount = operationalTrips.filter((t) => t.status === 'PROGRAMADA').length;
    const assumedCount = operationalTrips.filter((t) => t.status === 'ASSUMIDA').length;
    const activeTimeOffsCount = timeOffs.filter(isTimeOffActive).length;
    const adjustmentRequestsCount = operationalTrips.filter(
      (t) => !isTripTerminal(t) && Boolean(t.adjustmentRequestedAt)
    ).length;
    return { scheduledCount, assumedCount, activeTimeOffsCount, adjustmentRequestsCount };
  }, [operationalTrips, timeOffs]);

  // Live conflict check (instant local + authoritative server confirmation)
  const localConflictReport = useMemo(() => {
    if (!scheduleModalOpen || !schDriverId || !schVehicleId || !schDate) {
      return { hasBlockingConflict: false, hasTimeOffConflict: false, conflicts: [] };
    }
    return validateScheduleConflicts({
      tripIdToIgnore: editingScheduleTrip?.id,
      driverId: schDriverId,
      vehicleId: schVehicleId,
      scheduledDate: schDate,
      scheduledTime: schStartTime || undefined,
      overrideTimeOff: schOverrideTimeOff,
      trips: operationalTrips,
      timeOffs,
      allowSimultaneousDriverTrips,
    });
  }, [
    scheduleModalOpen,
    editingScheduleTrip?.id,
    schDriverId,
    schVehicleId,
    schDate,
    schStartTime,
    schOverrideTimeOff,
    operationalTrips,
    timeOffs,
    allowSimultaneousDriverTrips,
  ]);

  useEffect(() => {
    if (!scheduleModalOpen || !schDriverId || !schVehicleId || !schDate) {
      setServerConflictReport(null);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      api
        .checkScheduleConflicts({
          tripIdToIgnore: editingScheduleTrip?.id,
          driverId: schDriverId,
          vehicleId: schVehicleId,
          scheduledDate: schDate,
          scheduledTime: schStartTime || undefined,
          overrideTimeOff: schOverrideTimeOff,
        })
        .then((report) => {
          if (active) setServerConflictReport(report);
        })
        .catch(() => {
          if (active) setServerConflictReport(null);
        });
    }, 120);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [scheduleModalOpen, editingScheduleTrip?.id, schDriverId, schVehicleId, schDate, schStartTime, schOverrideTimeOff]);

  const effectiveConflictReport = serverConflictReport ?? localConflictReport;

  const timeOffPreviewConflicts = useMemo(() => {
    if (!timeOffModalOpen || !toDriverId || !toDate) return [];
    return validateTimeOffConflicts({
      driverId: toDriverId,
      date: toDate,
      endDate: toEndDate || undefined,
      status: toStatus,
      trips: operationalTrips,
    });
  }, [timeOffModalOpen, toDriverId, toDate, toEndDate, toStatus, operationalTrips]);

  // Weekly agenda computation
  const weekStart = useMemo(() => getWeekStartMonday(weekRefDate), [weekRefDate]);
  const weeklyDays = useMemo(
    () => buildWeeklyAgenda(operationalTrips, timeOffs, weekStart),
    [operationalTrips, timeOffs, weekStart]
  );

  // Monthly calendar cells (Monday-aligned)
  const monthlyCells = useMemo(() => {
    const firstOfMonth = new Date(monthCursor.year, monthCursor.month, 1);
    const daysInMonth = new Date(monthCursor.year, monthCursor.month + 1, 0).getDate();
    const startWeekday = (firstOfMonth.getDay() + 6) % 7; // 0 = Monday .. 6 = Sunday
    const cells: Array<{
      dateKey: string;
      dayNum: number;
      inCurrentMonth: boolean;
      dayTrips: Trip[];
      dayTimeOffs: DriverTimeOff[];
    }> = [];

    const gridStart = new Date(monthCursor.year, monthCursor.month, 1 - startWeekday);
    const totalCells = Math.ceil((startWeekday + daysInMonth) / 7) * 7;

    for (let i = 0; i < totalCells; i++) {
      const dt = new Date(gridStart);
      dt.setDate(gridStart.getDate() + i);
      const dateKey = toDateKey(dt);
      const dayTrips = operationalTrips.filter(
        (t) => t.status !== 'CANCELADA' && getTripScheduledDateKey(t) === dateKey
      );
      const dayTimeOffs = timeOffs.filter((tf) => isDateInTimeOff(dateKey, tf));
      cells.push({
        dateKey,
        dayNum: dt.getDate(),
        inCurrentMonth: dt.getMonth() === monthCursor.month,
        dayTrips,
        dayTimeOffs,
      });
    }
    return cells;
  }, [monthCursor, operationalTrips, timeOffs]);

  const selectedMonthDayTrips = useMemo(
    () =>
      operationalTrips
        .filter((t) => getTripScheduledDateKey(t) === selectedMonthDayKey)
        .sort((a, b) => getTripScheduledTime(a).localeCompare(getTripScheduledTime(b))),
    [operationalTrips, selectedMonthDayKey]
  );

  const selectedMonthDayTimeOffs = useMemo(
    () => timeOffs.filter((tf) => isDateInTimeOff(selectedMonthDayKey, tf)),
    [timeOffs, selectedMonthDayKey]
  );

  // List filter computation
  const filteredScheduleTrips = useMemo(() => {
    const q = search.trim().toLowerCase();
    return operationalTrips
      .filter((t) => {
        if (listFilter === 'PENDING') {
          if (t.status !== 'PROGRAMADA' && t.status !== 'ASSUMIDA') return false;
        } else if (listFilter === 'PROGRAMADA') {
          if (t.status !== 'PROGRAMADA') return false;
        } else if (listFilter === 'ASSUMIDA') {
          if (t.status !== 'ASSUMIDA') return false;
        } else if (listFilter === 'ACTIVE') {
          if (!isTripActive(t)) return false;
        } else if (listFilter === 'ADJUSTMENTS') {
          if (isTripTerminal(t) || !t.adjustmentRequestedAt) return false;
        } else if (listFilter === 'CANCELADA') {
          if (t.status !== 'CANCELADA') return false;
        }

        if (driverFilterId && t.driverId !== driverFilterId) return false;
        if (factoryFilterId && t.factoryId !== factoryFilterId) return false;

        if (!q) return true;
        return (
          t.tripNumber.toLowerCase().includes(q) ||
          t.driverName.toLowerCase().includes(q) ||
          t.driverCode.toLowerCase().includes(q) ||
          t.factoryName.toLowerCase().includes(q) ||
          t.vehiclePlate.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const ka = `${getTripScheduledDateKey(a)} ${getTripScheduledTime(a) || '99:99'}`;
        const kb = `${getTripScheduledDateKey(b)} ${getTripScheduledTime(b) || '99:99'}`;
        return ka.localeCompare(kb);
      });
  }, [operationalTrips, listFilter, driverFilterId, factoryFilterId, search]);

  const filteredTimeOffs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return timeOffs
      .filter((tf) => {
        if (timeOffStatusFilter !== 'ALL' && tf.status !== timeOffStatusFilter) return false;
        if (driverFilterId && tf.driverId !== driverFilterId) return false;
        if (!q) return true;
        return (
          tf.driverName.toLowerCase().includes(q) ||
          tf.driverCode.toLowerCase().includes(q) ||
          (tf.reason ?? '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [timeOffs, timeOffStatusFilter, driverFilterId, search]);

  function openNewScheduleModal(presetDriverId?: string, presetDate?: string) {
    setEditingScheduleTrip(null);
    setSchDriverId(presetDriverId || '');
    setSchFactoryId('');
    setSchVehicleId('');
    setSchDate(presetDate || '');
    setSchStartTime('');
    setSchEndTime('');
    setSchStartKm('');
    setSchNotes('');
    setSchOverrideTimeOff(false);
    setSchClearAdjustment(true);
    setSchError(null);
    setServerConflictReport(null);
    setScheduleModalOpen(true);
  }

  function openEditScheduleModal(trip: Trip) {
    const resolved = resolveTripSchedule(trip);
    setEditingScheduleTrip(trip);
    setSchDriverId(trip.driverId);
    setSchFactoryId(trip.factoryId);
    setSchVehicleId(trip.vehicleId);
    setSchDate(resolved.dateKey);
    setSchStartTime(resolved.startTime);
    setSchEndTime(resolved.endTime);
    setSchStartKm(trip.startKm !== undefined ? String(trip.startKm) : '');
    setSchNotes(trip.notes ?? '');
    setSchOverrideTimeOff(Boolean(trip.overrideTimeOff));
    setSchClearAdjustment(Boolean(trip.adjustmentRequestedAt));
    setSchError(null);
    setServerConflictReport(null);
    setScheduleModalOpen(true);
  }

  function openNewTimeOffModal(presetDriverId?: string, presetDate?: string) {
    setEditingTimeOff(null);
    setToDriverId(presetDriverId || activeDrivers[0]?.id || '');
    setToDate(presetDate || toDateKey(new Date()));
    setToEndDate('');
    setToStatus('PROGRAMADA');
    setToReason('Folga semanal');
    setToNotes('');
    setToError(null);
    setTimeOffModalOpen(true);
  }

  function openEditTimeOffModal(tf: DriverTimeOff) {
    setEditingTimeOff(tf);
    setToDriverId(tf.driverId);
    setToDate(tf.date);
    setToEndDate(tf.endDate ?? '');
    setToStatus(tf.status);
    setToReason(tf.reason ?? '');
    setToNotes(tf.notes ?? '');
    setToError(null);
    setTimeOffModalOpen(true);
  }

  useEffect(() => {
    if (initialAction === 'new-trip') {
      openNewScheduleModal();
      onClearInitialAction?.();
    } else if (initialAction === 'new-timeoff') {
      openNewTimeOffModal();
      onClearInitialAction?.();
    }
  }, [initialAction]);

  async function handleSaveSchedule(e: FormEvent) {
    e.preventDefault();
    if (!schDriverId || !schFactoryId || !schVehicleId || !schDate) {
      setSchError('Preencha motorista, fábrica, veículo e data do agendamento.');
      return;
    }
    const windowCheck = validateScheduleTimeWindow(schStartTime, schEndTime);
    if (!windowCheck.valid) {
      setSchError(windowCheck.error || 'Horário de agendamento inválido.');
      return;
    }
    setSchSaving(true);
    setSchError(null);
    try {
      const startTimeClean = schStartTime.trim() || undefined;
      const endTimeClean = schEndTime.trim() || undefined;
      if (editingScheduleTrip) {
        await api.updateSchedule(editingScheduleTrip.id, {
          driverId: schDriverId,
          factoryId: schFactoryId,
          vehicleId: schVehicleId,
          scheduledDate: schDate,
          scheduledTime: startTimeClean,
          agendamentoStartTime: startTimeClean,
          agendamentoEndTime: endTimeClean,
          startKm: schStartKm !== '' ? Number(schStartKm) : undefined,
          notes: schNotes.trim() || undefined,
          overrideTimeOff: schOverrideTimeOff,
          clearAdjustmentRequest: schClearAdjustment,
        });
        onToast(`Programação #${editingScheduleTrip.tripNumber} atualizada com sucesso.`);
      } else {
        const created = await api.createSchedule({
          driverId: schDriverId,
          factoryId: schFactoryId,
          vehicleId: schVehicleId,
          scheduledDate: schDate,
          scheduledTime: startTimeClean,
          agendamentoStartTime: startTimeClean,
          agendamentoEndTime: endTimeClean,
          startKm: schStartKm !== '' ? Number(schStartKm) : undefined,
          notes: schNotes.trim() || undefined,
          overrideTimeOff: schOverrideTimeOff,
        });
        mirrorScheduleCreateToFirestore(created).catch(() => undefined);
        onToast(`Viagem #${created.tripNumber} programada para ${formatTripScheduleDisplay(created)}.`);
      }
      setScheduleModalOpen(false);
      onRefresh();
    } catch (err) {
      setSchError(err instanceof Error ? err.message : 'Erro ao salvar programação.');
    } finally {
      setSchSaving(false);
    }
  }

  async function handleQuickMoveNextDay(trip: Trip) {
    const currDate = getTripScheduledDateKey(trip) || toDateKey(new Date());
    const nextDay = addDaysToDateKey(currDate, 1);
    try {
      await api.updateSchedule(trip.id, {
        scheduledDate: nextDay,
        clearAdjustmentRequest: true,
      });
      onToast(`Viagem #${trip.tripNumber} reprogramada para ${formatDateBr(nextDay)}.`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Não foi possível mover a viagem para o dia seguinte.');
    }
  }

  async function handleDismissAdjustment(trip: Trip) {
    try {
      await api.updateSchedule(trip.id, { clearAdjustmentRequest: true });
      onToast(`Solicitação de ajuste da viagem #${trip.tripNumber} marcada como tratada.`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Erro ao limpar solicitação.');
    }
  }

  async function handleCancelScheduledTrip(trip: Trip) {
    try {
      await api.updateSchedule(trip.id, { status: 'CANCELADA', clearAdjustmentRequest: true });
      setConfirmCancelTripId(null);
      onToast(`Viagem #${trip.tripNumber} cancelada.`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Erro ao cancelar viagem.');
    }
  }

  async function handleSaveTimeOff(e: FormEvent) {
    e.preventDefault();
    if (!toDriverId || !toDate) {
      setToError('Selecione o motorista e a data da folga.');
      return;
    }
    if (toEndDate && toEndDate < toDate) {
      setToError('A data final não pode ser anterior à data inicial.');
      return;
    }
    setToSaving(true);
    setToError(null);
    try {
      if (editingTimeOff) {
        const res = await api.updateTimeOff(editingTimeOff.id, {
          driverId: toDriverId,
          date: toDate,
          endDate: toEndDate || undefined,
          status: toStatus,
          reason: toReason.trim() || undefined,
          notes: toNotes.trim() || undefined,
        });
        mirrorTimeOffToFirestore(res.timeOff).catch(() => undefined);
        onToast(`Folga de ${res.timeOff.driverName} atualizada.`);
      } else {
        const res = await api.createTimeOff({
          driverId: toDriverId,
          date: toDate,
          endDate: toEndDate || undefined,
          status: toStatus,
          reason: toReason.trim() || undefined,
          notes: toNotes.trim() || undefined,
        });
        mirrorTimeOffToFirestore(res.timeOff).catch(() => undefined);
        onToast(`Folga programada para ${res.timeOff.driverName} em ${formatDateBr(toDate)}.`);
      }
      setTimeOffModalOpen(false);
      onRefresh();
    } catch (err) {
      setToError(err instanceof Error ? err.message : 'Erro ao salvar folga.');
    } finally {
      setToSaving(false);
    }
  }

  async function handleUpdateTimeOffStatus(tf: DriverTimeOff, nextStatus: TimeOffStatus) {
    try {
      const res = await api.updateTimeOff(tf.id, { status: nextStatus });
      mirrorTimeOffToFirestore(res.timeOff).catch(() => undefined);
      onToast(`Folga de ${tf.driverName} marcada como ${TIME_OFF_STATUS_META[nextStatus].label}.`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Erro ao alterar status da folga.');
    }
  }

  async function handleDeleteTimeOff(tf: DriverTimeOff) {
    try {
      await api.deleteTimeOff(tf.id);
      setConfirmDeleteTimeOffId(null);
      onToast(`Folga de ${tf.driverName} removida.`);
      onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Erro ao excluir folga.');
    }
  }

  const visibleGridDrivers = useMemo(() => {
    if (!driverFilterId) return activeDrivers;
    return drivers.filter((d) => d.id === driverFilterId);
  }, [activeDrivers, drivers, driverFilterId]);

  const weekLabel = `${weeklyDays[0]?.shortLabel ?? ''} — ${weeklyDays[6]?.shortLabel ?? ''}`;

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-blue-400 font-semibold tracking-wider uppercase">
            <span>Escala & Folgas</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span>Gestão Operacional</span>
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">
            Programação Operacional
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Planejamento de escalas, viagens atribuídas e controle de folgas
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canManageTimeOffs && (
            <button
              type="button"
              onClick={() => openNewTimeOffModal()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0e1830] hover:bg-white/10 border border-white/10 text-xs font-semibold text-amber-300 transition-colors cursor-pointer"
            >
              <CalendarOff className="h-4 w-4" />
              <span>Programar Folga</span>
            </button>
          )}
          {canScheduleTrips && (
            <button
              type="button"
              onClick={() => openNewScheduleModal()}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-xs font-semibold text-white transition-colors cursor-pointer shadow-sm"
            >
              <Plus className="h-4 w-4" />
              <span>Programar Viagem</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => {
            setTab('list');
            setListFilter('PROGRAMADA');
          }}
          className="text-left rounded-2xl surface-card-royal border border-cyan-400/35 p-4 hover:-translate-y-0.5 transition-transform cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Viagens Programadas
            </span>
            <Calendar className="h-4 w-4 text-cyan-300" />
          </div>
          <span className="mt-2 block text-3xl font-extrabold font-mono text-white">
            {summary.scheduledCount}
          </span>
          <span className="text-[11px] text-cyan-200/80">Aguardando aceite do motorista</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('list');
            setListFilter('ASSUMIDA');
          }}
          className="text-left rounded-2xl surface-card border border-blue-500/25 p-4 hover:-translate-y-0.5 transition-transform cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Assumidas (Prontas)
            </span>
            <CheckCircle2 className="h-4 w-4 text-emerald-300" />
          </div>
          <span className="mt-2 block text-3xl font-extrabold font-mono text-white">
            {summary.assumedCount}
          </span>
          <span className="text-[11px] text-slate-400">Confirmadas pelo motorista</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('timeoffs')}
          className="text-left rounded-2xl surface-card border border-amber-400/30 p-4 hover:-translate-y-0.5 transition-transform cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Folgas Programadas
            </span>
            <CalendarOff className="h-4 w-4 text-amber-300" />
          </div>
          <span className="mt-2 block text-3xl font-extrabold font-mono text-white">
            {summary.activeTimeOffsCount}
          </span>
          <span className="text-[11px] text-amber-200/80">Bloqueio automático de conflitos</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setTab('list');
            setListFilter('ADJUSTMENTS');
          }}
          className={`text-left rounded-2xl p-4 border hover:-translate-y-0.5 transition-transform cursor-pointer ${
            summary.adjustmentRequestsCount > 0
              ? 'surface-card border-amber-400/50 bg-amber-950/20'
              : 'surface-card border-blue-500/20'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
              Solicitações de Ajuste
            </span>
            <AlertTriangle
              className={`h-4 w-4 ${
                summary.adjustmentRequestsCount > 0 ? 'text-amber-300 animate-pulse' : 'text-slate-400'
              }`}
            />
          </div>
          <span className="mt-2 block text-3xl font-extrabold font-mono text-white">
            {summary.adjustmentRequestsCount}
          </span>
          <span className="text-[11px] text-slate-400">Pedidos de alteração de escala</span>
        </button>
      </div>

      {/* Navigation Tabs + Global Filter Row */}
      <div className="rounded-2xl surface-card p-3.5 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Visualizações de programação">
          {[
            { id: 'weekly', label: 'Agenda Semanal', icon: CalendarDays },
            { id: 'monthly', label: 'Agenda Mensal', icon: Calendar },
            { id: 'list', label: 'Lista de Programações', icon: ListFilter },
            { id: 'timeoffs', label: 'Folgas dos Motoristas', icon: CalendarOff },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id as SchedulingTab)}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border transition-all cursor-pointer ${
                  active
                    ? 'bg-gradient-to-r from-[#1D4ED8] to-[#0EA5E9] text-white border-cyan-300/30 shadow-sm'
                    : 'bg-[#060E23] text-slate-300 border-blue-500/20 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {item.label}
                {item.id === 'list' && summary.adjustmentRequestsCount > 0 && (
                  <span className="px-1.5 py-0.2 rounded bg-amber-400 text-slate-950 font-mono text-[10px] font-extrabold">
                    {summary.adjustmentRequestsCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filtrar por motorista"
            value={driverFilterId}
            onChange={(e) => setDriverFilterId(e.target.value)}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
          >
            <option value="" className="bg-[#08132B]">Todos os motoristas</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id} className="bg-[#08132B]">
                {d.code} — {d.name}
              </option>
            ))}
          </select>

          {tab === 'list' && (
            <select
              aria-label="Filtrar por fábrica"
              value={factoryFilterId}
              onChange={(e) => setFactoryFilterId(e.target.value)}
              className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
            >
              <option value="" className="bg-[#08132B]">Todas as fábricas</option>
              {factories.map((f) => (
                <option key={f.id} value={f.id} className="bg-[#08132B]">
                  {f.code} — {f.name}
                </option>
              ))}
            </select>
          )}

          {(tab === 'list' || tab === 'timeoffs') && (
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar motorista, placa, nº..."
                aria-label="Buscar na programação"
                className="w-48 rounded-xl bg-[#060E23] border border-blue-500/25 pl-8 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
          )}
        </div>
      </div>

      {/* TAB 1: WEEKLY AGENDA */}
      {tab === 'weekly' && (
        <section className="rounded-2xl surface-card overflow-hidden">
          <div className="px-5 py-4 border-b border-blue-500/15 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-white">Escala Semanal por Motorista</h3>
              <p className="text-xs text-slate-400">
                Semana de <span className="font-mono text-cyan-300">{weekLabel}</span> · Clique em uma célula vazia para programar rapidamente
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  setWeekRefDate((d) => {
                    const next = new Date(d);
                    next.setDate(next.getDate() - 7);
                    return next;
                  })
                }
                aria-label="Semana anterior"
                className="p-2 rounded-xl bg-[#060E23] border border-blue-500/25 text-slate-200 hover:border-cyan-400 cursor-pointer"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setWeekRefDate(new Date())}
                className="px-3 py-2 rounded-xl bg-[#060E23] border border-blue-500/25 text-xs font-semibold text-cyan-200 hover:border-cyan-400 cursor-pointer"
              >
                Semana Atual
              </button>
              <button
                type="button"
                onClick={() =>
                  setWeekRefDate((d) => {
                    const next = new Date(d);
                    next.setDate(next.getDate() + 7);
                    return next;
                  })
                }
                aria-label="Próxima semana"
                className="p-2 rounded-xl bg-[#060E23] border border-blue-500/25 text-slate-200 hover:border-cyan-400 cursor-pointer"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs min-w-[960px]">
              <thead>
                <tr className="border-b border-blue-500/15 bg-[#060E23]/90">
                  <th className="py-3 pl-5 pr-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400 w-48">
                    Motorista
                  </th>
                  {weeklyDays.map((day) => (
                    <th
                      key={day.dateKey}
                      className={`py-3 px-2.5 text-center border-l border-blue-500/10 ${
                        day.isToday ? 'bg-blue-600/15' : ''
                      }`}
                    >
                      <span className="block text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                        {day.weekdayLabel.replace('-FEIRA', '')}
                      </span>
                      <span className="block font-mono text-xs text-white font-bold mt-0.5">
                        {day.shortLabel}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10">
                {visibleGridDrivers.map((driver) => (
                  <tr key={driver.id} className="hover:bg-blue-500/5">
                    <td className="py-3 pl-5 pr-3 align-top">
                      <p className="font-bold text-white truncate max-w-[175px]">{driver.name}</p>
                      <p className="text-[11px] font-mono text-cyan-300">Cód. {driver.code}</p>
                    </td>
                    {weeklyDays.map((day) => {
                      const driverTrips = day.trips.filter((t) => t.driverId === driver.id);
                      const driverOff = day.timeOffs.find((tf) => tf.driverId === driver.id);
                      return (
                        <td
                          key={day.dateKey}
                          className={`p-2 align-top border-l border-blue-500/10 min-w-[130px] ${
                            day.isToday ? 'bg-blue-600/5' : ''
                          }`}
                        >
                          <div className="space-y-1.5">
                            {driverOff && (
                              <div className="rounded-lg bg-amber-500/15 border border-amber-400/35 px-2 py-1.5 text-[11px]">
                                <div className="flex items-center justify-between gap-1">
                                  <span className="font-bold text-amber-200">FOLGA</span>
                                  {canManageTimeOffs && (
                                    <button
                                      type="button"
                                      onClick={() => openEditTimeOffModal(driverOff)}
                                      className="text-amber-200 hover:text-white cursor-pointer"
                                      aria-label={`Editar folga de ${driver.name}`}
                                    >
                                      <Edit3 className="h-3 w-3" />
                                    </button>
                                  )}
                                </div>
                                {driverOff.reason && (
                                  <p className="text-[10px] text-amber-100/80 truncate">{driverOff.reason}</p>
                                )}
                              </div>
                            )}

                            {driverTrips.map((t) => {
                              const resolved = resolveTripSchedule(t);
                              const windowLbl = formatScheduleWindowLabel(resolved.startTime, resolved.endTime);
                              return (
                                <button
                                  key={t.id}
                                  type="button"
                                  onClick={() => canScheduleTrips && openEditScheduleModal(t)}
                                  className={`w-full text-left rounded-lg px-2 py-1.5 border transition-colors cursor-pointer ${
                                    t.adjustmentRequestedAt
                                      ? 'bg-amber-500/15 border-amber-400/45'
                                      : t.status === 'ASSUMIDA'
                                      ? 'bg-emerald-500/15 border-emerald-400/35'
                                      : t.status === 'PROGRAMADA'
                                      ? 'bg-blue-600/20 border-cyan-400/35 hover:border-cyan-300'
                                      : 'bg-[#060E23] border-blue-500/25'
                                  }`}
                                >
                                  <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                                    <span className="font-bold text-white">#{t.tripNumber}</span>
                                    <span className="text-cyan-300 truncate">{windowLbl || t.vehiclePlate}</span>
                                  </div>
                                  <p className="text-[11px] font-semibold text-slate-100 truncate mt-0.5">
                                    {t.factoryName}
                                  </p>
                                  <div className="flex items-center justify-between gap-1 mt-0.5 text-[10px] text-slate-400">
                                    <span className="font-mono">{t.vehiclePlate}</span>
                                    <span>{t.status === 'PROGRAMADA' ? 'Prog.' : t.status === 'ASSUMIDA' ? 'Assumida' : t.status === 'CONCLUIDA' ? 'Concl.' : 'Ativa'}</span>
                                  </div>
                                  {t.adjustmentRequestedAt && (
                                    <span className="mt-1 block text-[10px] font-bold text-amber-300">
                                      Ajuste solicitado
                                    </span>
                                  )}
                                </button>
                              );
                            })}

                            {canScheduleTrips && driverTrips.length === 0 && !driverOff && (
                              <button
                                type="button"
                                onClick={() => openNewScheduleModal(driver.id, day.dateKey)}
                                className="w-full py-2 rounded-lg border border-dashed border-blue-500/20 text-[11px] text-slate-500 hover:text-cyan-300 hover:border-cyan-400/45 transition-colors cursor-pointer"
                              >
                                + Programar
                              </button>
                            )}
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 2: MONTHLY AGENDA */}
      {tab === 'monthly' && (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-5">
          <section className="xl:col-span-2 rounded-2xl surface-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  {MONTH_NAMES_PT[monthCursor.month]} {monthCursor.year}
                </h3>
                <p className="text-xs text-slate-400">Clique em um dia para inspecionar viagens e folgas</p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setMonthCursor((curr) =>
                      curr.month === 0
                        ? { year: curr.year - 1, month: 11 }
                        : { year: curr.year, month: curr.month - 1 }
                    )
                  }
                  aria-label="Mês anterior"
                  className="p-2 rounded-xl bg-[#060E23] border border-blue-500/25 text-slate-200 hover:border-cyan-400 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const now = new Date();
                    setMonthCursor({ year: now.getFullYear(), month: now.getMonth() });
                    setSelectedMonthDayKey(toDateKey(now));
                  }}
                  className="px-3 py-2 rounded-xl bg-[#060E23] border border-blue-500/25 text-xs font-semibold text-cyan-200 cursor-pointer"
                >
                  Hoje
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setMonthCursor((curr) =>
                      curr.month === 11
                        ? { year: curr.year + 1, month: 0 }
                        : { year: curr.year, month: curr.month + 1 }
                    )
                  }
                  aria-label="Próximo mês"
                  className="p-2 rounded-xl bg-[#060E23] border border-blue-500/25 text-slate-200 hover:border-cyan-400 cursor-pointer"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-bold uppercase tracking-wider text-slate-400">
              {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((lbl) => (
                <div key={lbl} className="py-1.5">
                  {lbl}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {monthlyCells.map((cell) => {
                const isSelected = cell.dateKey === selectedMonthDayKey;
                const isToday = cell.dateKey === toDateKey(new Date());
                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    onClick={() => setSelectedMonthDayKey(cell.dateKey)}
                    className={`min-h-[82px] rounded-xl p-2 text-left border transition-all flex flex-col justify-between cursor-pointer ${
                      isSelected
                        ? 'bg-blue-600/25 border-cyan-400 shadow-md'
                        : cell.inCurrentMonth
                        ? 'bg-[#060E23] border-blue-500/20 hover:border-blue-400/45'
                        : 'bg-[#040916]/50 border-blue-500/10 opacity-45'
                    }`}
                  >
                    <div className="flex items-center justify-between w-full">
                      <span
                        className={`font-mono text-xs font-bold ${
                          isToday
                            ? 'px-1.5 py-0.5 rounded bg-cyan-400 text-slate-950'
                            : 'text-slate-200'
                        }`}
                      >
                        {cell.dayNum}
                      </span>
                      {cell.dayTrips.some((t) => Boolean(t.adjustmentRequestedAt)) && (
                        <span className="h-2 w-2 rounded-full bg-amber-400" title="Solicitação de ajuste" />
                      )}
                    </div>
                    <div className="space-y-1 mt-1">
                      {cell.dayTrips.length > 0 && (
                        <span className="block px-1.5 py-0.5 rounded bg-blue-500/25 text-cyan-200 font-mono text-[10px] font-semibold truncate">
                          {cell.dayTrips.length} {cell.dayTrips.length === 1 ? 'viagem' : 'viagens'}
                        </span>
                      )}
                      {cell.dayTimeOffs.length > 0 && (
                        <span className="block px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-200 font-mono text-[10px] font-semibold truncate">
                          {cell.dayTimeOffs.length} {cell.dayTimeOffs.length === 1 ? 'folga' : 'folgas'}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Day Detail Panel */}
          <section className="rounded-2xl surface-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-cyan-300">
                  Detalhes do Dia
                </p>
                <h3 className="text-lg font-extrabold font-mono text-white">
                  {formatDateBr(selectedMonthDayKey)}
                </h3>
              </div>
              {canScheduleTrips && (
                <button
                  type="button"
                  onClick={() => openNewScheduleModal(undefined, selectedMonthDayKey)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] text-xs font-semibold text-white cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Programar
                </button>
              )}
            </div>

            <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
              {selectedMonthDayTrips.length === 0 && selectedMonthDayTimeOffs.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">
                  Nenhuma viagem ou folga registrada para esta data.
                </p>
              ) : (
                <>
                  {selectedMonthDayTimeOffs.map((tf) => (
                    <div
                      key={tf.id}
                      className="rounded-xl bg-amber-500/12 border border-amber-400/35 p-3 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-amber-200">
                          FOLGA — {tf.driverCode} · {tf.driverName}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                            TIME_OFF_TONE_CLASS[TIME_OFF_STATUS_META[tf.status].tone]
                          }`}
                        >
                          {TIME_OFF_STATUS_META[tf.status].label}
                        </span>
                      </div>
                      {tf.reason && <p className="text-slate-300">{tf.reason}</p>}
                    </div>
                  ))}

                  {selectedMonthDayTrips.map((t) => {
                    const resolved = resolveTripSchedule(t);
                    const windowLbl = formatScheduleWindowLabel(resolved.startTime, resolved.endTime);
                    return (
                      <div
                        key={t.id}
                        className="rounded-xl bg-[#060E23] border border-blue-500/25 p-3 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-white">
                            #{t.tripNumber} {windowLbl ? `· ${windowLbl}` : ''}
                          </span>
                          <TripStatusBadge status={t.status} />
                        </div>
                        <p className="font-semibold text-cyan-200">
                          {t.driverCode} — {t.driverName}
                        </p>
                        <p className="text-slate-300">
                          {t.factoryName} ({t.factoryUf}) · <span className="font-mono">{t.vehiclePlate}</span>
                        </p>
                        {canScheduleTrips && !isTripTerminal(t) && (
                          <button
                            type="button"
                            onClick={() => openEditScheduleModal(t)}
                            className="text-[11px] font-semibold text-cyan-300 hover:underline cursor-pointer"
                          >
                            Editar / Reprogramar
                          </button>
                        )}
                      </div>
                    );
                  })}
                </>
              )}
            </div>

            {canManageTimeOffs && (
              <button
                type="button"
                onClick={() => openNewTimeOffModal(undefined, selectedMonthDayKey)}
                className="w-full py-2.5 rounded-xl bg-[#060E23] border border-amber-400/35 text-xs font-semibold text-amber-200 hover:bg-amber-500/15 cursor-pointer"
              >
                + Programar Folga nesta data
              </button>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: SCHEDULE LIST */}
      {tab === 'list' && (
        <section className="rounded-2xl surface-card overflow-hidden">
          <div className="p-4 border-b border-blue-500/15 flex flex-wrap gap-1.5">
            {(
              [
                { key: 'PENDING', label: 'Aguardando / Assumidas' },
                { key: 'PROGRAMADA', label: 'Programadas' },
                { key: 'ASSUMIDA', label: 'Assumidas' },
                { key: 'ACTIVE', label: 'Em Execução' },
                {
                  key: 'ADJUSTMENTS',
                  label: `Solicitações de Ajuste (${summary.adjustmentRequestsCount})`,
                },
                { key: 'CANCELADA', label: 'Canceladas' },
                { key: 'ALL', label: 'Todas' },
              ] as Array<{ key: ListStatusFilter; label: string }>
            ).map((chip) => {
              const active = listFilter === chip.key;
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setListFilter(chip.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                    active
                      ? 'bg-gradient-to-r from-[#1D4ED8] to-[#0EA5E9] text-white border-cyan-300/30'
                      : 'bg-[#060E23] text-slate-300 border-blue-500/20 hover:text-white'
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>

          {filteredScheduleTrips.length === 0 ? (
            <div className="py-14 px-6 text-center text-sm text-slate-400">
              Nenhuma viagem programada encontrada para os filtros selecionados.
            </div>
          ) : (
            <div className="divide-y divide-blue-500/10">
              {filteredScheduleTrips.map((trip) => {
                const canModify =
                  canScheduleTrips &&
                  (trip.status === 'PROGRAMADA' ||
                    trip.status === 'ASSUMIDA' ||
                    trip.status === 'AGUARDANDO_INICIO');

                return (
                  <div
                    key={trip.id}
                    className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-blue-500/5"
                  >
                    <div className="space-y-1.5 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-extrabold text-white">
                          #{trip.tripNumber}
                        </span>
                        <TripStatusBadge status={trip.status} />
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#060E23] border border-blue-500/25 font-mono text-[11px] text-cyan-200">
                          <Clock className="h-3 w-3" />
                          {formatTripScheduleDisplay(trip)}
                        </span>
                        {trip.overrideTimeOff && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/35 text-[10px] font-semibold text-amber-200">
                            Liberação excepcional (Folga)
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-300">
                        <span>
                          Motorista:{' '}
                          <strong className="text-white">
                            {trip.driverCode} — {trip.driverName}
                          </strong>
                        </span>
                        <span>
                          Fábrica:{' '}
                          <strong className="text-cyan-200">
                            {trip.factoryCode} — {trip.factoryName} ({trip.factoryUf})
                          </strong>
                        </span>
                        <span>
                          Veículo: <strong className="font-mono text-white">{trip.vehiclePlate}</strong>
                        </span>
                      </div>

                      {trip.notes && <p className="text-xs text-slate-400">{trip.notes}</p>}

                      {trip.adjustmentRequestedAt && (
                        <div className="mt-2 rounded-xl bg-amber-500/15 border border-amber-400/40 px-3 py-2 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <strong className="text-amber-300">Solicitação de Ajuste do Motorista:</strong>{' '}
                            {trip.adjustmentRequestReason || 'Sem motivo informado'}
                          </div>
                          {canScheduleTrips && (
                            <button
                              type="button"
                              onClick={() => handleDismissAdjustment(trip)}
                              className="text-[11px] font-semibold underline text-amber-200 hover:text-white cursor-pointer"
                            >
                              Dispensar aviso
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {canModify && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => openEditScheduleModal(trip)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-500/15 border border-blue-400/30 text-xs font-semibold text-cyan-200 hover:bg-blue-500/25 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                          Alterar / Reprogramar
                        </button>
                        <button
                          type="button"
                          onClick={() => handleQuickMoveNextDay(trip)}
                          className="px-3 py-1.5 rounded-xl bg-[#060E23] border border-blue-500/25 text-xs font-semibold text-slate-200 hover:border-cyan-400 cursor-pointer"
                        >
                          +1 Dia
                        </button>
                        {confirmCancelTripId === trip.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleCancelScheduledTrip(trip)}
                              className="px-2.5 py-1.5 rounded-xl bg-rose-600 text-xs font-bold text-white cursor-pointer"
                            >
                              Confirmar cancelamento
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmCancelTripId(null)}
                              className="px-2 py-1.5 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
                            >
                              Voltar
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmCancelTripId(trip.id)}
                            className="px-3 py-1.5 rounded-xl bg-rose-500/15 border border-rose-400/35 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 cursor-pointer"
                          >
                            Cancelar
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* TAB 4: DRIVER TIME-OFFS (FOLGAS) */}
      {tab === 'timeoffs' && (
        <section className="rounded-2xl surface-card overflow-hidden">
          <div className="p-4 border-b border-blue-500/15 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { key: 'ALL', label: 'Todas' },
                  { key: 'PROGRAMADA', label: 'Programadas' },
                  { key: 'CONFIRMADA', label: 'Confirmadas' },
                  { key: 'ALTERADA', label: 'Alteradas' },
                  { key: 'CANCELADA', label: 'Canceladas' },
                ] as Array<{ key: 'ALL' | TimeOffStatus; label: string }>
              ).map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => setTimeOffStatusFilter(chip.key)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                    timeOffStatusFilter === chip.key
                      ? 'bg-gradient-to-r from-[#1D4ED8] to-[#0EA5E9] text-white border-cyan-300/30'
                      : 'bg-[#060E23] text-slate-300 border-blue-500/20 hover:text-white'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>

            {canManageTimeOffs && (
              <button
                type="button"
                onClick={() => openNewTimeOffModal()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500/20 border border-amber-400/40 text-xs font-bold text-amber-200 hover:bg-amber-500/30 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                Nova Folga
              </button>
            )}
          </div>

          {filteredTimeOffs.length === 0 ? (
            <div className="py-14 px-6 text-center text-sm text-slate-400">
              Nenhuma folga cadastrada para os filtros atuais.
            </div>
          ) : (
            <div className="divide-y divide-blue-500/10">
              {filteredTimeOffs.map((tf) => {
                const conflicts = validateTimeOffConflicts({
                  driverId: tf.driverId,
                  date: tf.date,
                  endDate: tf.endDate,
                  status: tf.status,
                  trips,
                });
                const statusMeta = TIME_OFF_STATUS_META[tf.status];

                return (
                  <div
                    key={tf.id}
                    className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-blue-500/5"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-white text-sm">
                          {tf.driverCode} — {tf.driverName}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                            TIME_OFF_TONE_CLASS[statusMeta.tone]
                          }`}
                        >
                          {statusMeta.label}
                        </span>
                        <span className="font-mono text-xs text-cyan-300">
                          {formatDateBr(tf.date)}
                          {tf.endDate && tf.endDate !== tf.date ? ` até ${formatDateBr(tf.endDate)}` : ''}
                        </span>
                      </div>
                      {tf.reason && <p className="text-xs text-slate-300">Motivo: {tf.reason}</p>}
                      {tf.notes && <p className="text-xs text-slate-400">{tf.notes}</p>}
                      {conflicts.length > 0 && (
                        <p className="text-xs text-amber-300 flex items-center gap-1.5 mt-1">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          {conflicts[0].message}
                        </p>
                      )}
                    </div>

                    {canManageTimeOffs && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <select
                          aria-label={`Status da folga de ${tf.driverName}`}
                          value={tf.status}
                          onChange={(e) => handleUpdateTimeOffStatus(tf, e.target.value as TimeOffStatus)}
                          className="rounded-xl bg-[#060E23] border border-blue-500/25 px-2.5 py-1.5 text-xs text-slate-100"
                        >
                          <option value="PROGRAMADA" className="bg-[#08132B]">Programada</option>
                          <option value="CONFIRMADA" className="bg-[#08132B]">Confirmada</option>
                          <option value="ALTERADA" className="bg-[#08132B]">Alterada</option>
                          <option value="CANCELADA" className="bg-[#08132B]">Cancelada</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => openEditTimeOffModal(tf)}
                          aria-label={`Editar folga de ${tf.driverName}`}
                          className="p-2 rounded-xl bg-blue-500/15 border border-blue-400/30 text-cyan-200 hover:bg-blue-500/25 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        {confirmDeleteTimeOffId === tf.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleDeleteTimeOff(tf)}
                              className="px-2.5 py-1.5 rounded-xl bg-rose-600 text-xs font-bold text-white cursor-pointer"
                            >
                              Confirmar
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteTimeOffId(null)}
                              className="px-2 py-1.5 rounded-xl bg-slate-800 text-xs text-slate-300 cursor-pointer"
                            >
                              Não
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteTimeOffId(tf.id)}
                            aria-label={`Excluir folga de ${tf.driverName}`}
                            className="p-2 rounded-xl bg-rose-500/15 border border-rose-400/30 text-rose-200 hover:bg-rose-500/25 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* MODAL: SCHEDULE / REPROGRAM TRIP */}
      {scheduleModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#020612]/80 backdrop-blur-xs p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-modal-title"
        >
          <div className="w-full max-w-xl rounded-2xl surface-card shadow-2xl overflow-hidden my-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-blue-500/20 bg-gradient-to-r from-[#091533] via-[#0F2352] to-[#0A193D]">
              <div className="flex items-center gap-2.5">
                <Truck className="h-5 w-5 text-cyan-300" />
                <div>
                  <h3 id="schedule-modal-title" className="text-base font-bold text-white">
                    {editingScheduleTrip
                      ? `Reprogramar Viagem #${editingScheduleTrip.tripNumber}`
                      : 'Programar Nova Viagem'}
                  </h3>
                  <p className="text-[11px] text-cyan-200/80">
                    Atribuição centralizada para execução pelo motorista
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setScheduleModalOpen(false)}
                aria-label="Fechar janela de programação"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSchedule} className="p-6 space-y-4 max-h-[82vh] overflow-y-auto">
              {schError && (
                <div role="alert" className="rounded-xl bg-rose-500/15 border border-rose-400/35 p-3 text-xs text-rose-200">
                  {schError}
                </div>
              )}

              {editingScheduleTrip?.adjustmentRequestedAt && (
                <div className="rounded-xl bg-amber-500/15 border border-amber-400/35 p-3 text-xs text-amber-100 space-y-1">
                  <p className="font-bold text-amber-300">Solicitação de ajuste do motorista:</p>
                  <p>{editingScheduleTrip.adjustmentRequestReason}</p>
                </div>
              )}

              {/* Live Conflict Banners */}
              {effectiveConflictReport.conflicts.length > 0 && (
                <div className="space-y-2">
                  {effectiveConflictReport.conflicts.map((c, idx) => (
                    <div
                      key={`${c.code}-${idx}`}
                      role="alert"
                      className={`rounded-xl p-3 border text-xs flex items-start gap-2 ${
                        c.severity === 'blocking'
                          ? 'bg-rose-500/15 border-rose-400/40 text-rose-200'
                          : 'bg-amber-500/15 border-amber-400/40 text-amber-200'
                      }`}
                    >
                      <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{c.message}</span>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="sch-driver" className="block text-xs font-medium text-slate-200 mb-1">
                    Motorista *
                  </label>
                  <select
                    id="sch-driver"
                    required
                    value={schDriverId}
                    onChange={(e) => setSchDriverId(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    <option value="" className="bg-[#08132B]">Selecione...</option>
                    {activeDrivers.map((d) => (
                      <option key={d.id} value={d.id} className="bg-[#08132B]">
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="sch-vehicle" className="block text-xs font-medium text-slate-200 mb-1">
                    Veículo / Carreta *
                  </label>
                  <select
                    id="sch-vehicle"
                    required
                    value={schVehicleId}
                    onChange={(e) => setSchVehicleId(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    <option value="" className="bg-[#08132B]">Selecione...</option>
                    {activeVehicles.map((v) => (
                      <option key={v.id} value={v.id} className="bg-[#08132B]">
                        {v.plate} {v.model ? `· ${v.model}` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="sch-factory" className="block text-xs font-medium text-slate-200 mb-1">
                    Fábrica de Destino *
                  </label>
                  <select
                    id="sch-factory"
                    required
                    value={schFactoryId}
                    onChange={(e) => setSchFactoryId(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    <option value="" className="bg-[#08132B]">Selecione...</option>
                    {activeFactories.map((f) => (
                      <option key={f.id} value={f.id} className="bg-[#08132B]">
                        {f.code} — {f.name} ({f.uf})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label htmlFor="sch-date" className="block text-xs font-medium text-slate-200 mb-1">
                      Data do agendamento *
                    </label>
                    <input
                      id="sch-date"
                      type="date"
                      required
                      value={schDate}
                      onChange={(e) => setSchDate(e.target.value)}
                      className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="sch-start-time" className="block text-xs font-medium text-slate-200 mb-1">
                      Horário inicial
                    </label>
                    <input
                      id="sch-start-time"
                      type="time"
                      value={schStartTime}
                      onChange={(e) => setSchStartTime(e.target.value)}
                      className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label htmlFor="sch-end-time" className="block text-xs font-medium text-slate-200 mb-1">
                      Horário final
                    </label>
                    <input
                      id="sch-end-time"
                      type="time"
                      value={schEndTime}
                      onChange={(e) => setSchEndTime(e.target.value)}
                      className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>

                  {schDate && (
                    <div className="sm:col-span-3 flex items-center justify-between rounded-xl bg-[#060E23]/80 border border-cyan-400/25 px-3 py-1.5 text-[11px]">
                      <span className="text-slate-400">Agendamento formatado:</span>
                      <span className="font-mono font-bold text-cyan-200">
                        {formatDateBr(schDate)}
                        {formatScheduleWindowLabel(schStartTime, schEndTime)
                          ? ` — ${formatScheduleWindowLabel(schStartTime, schEndTime)}`
                          : ''}
                      </span>
                    </div>
                  )}
                </div>

                <div>
                  <label htmlFor="sch-km" className="block text-xs font-medium text-slate-200 mb-1">
                    KM Inicial (opcional)
                  </label>
                  <input
                    id="sch-km"
                    type="number"
                    min={0}
                    value={schStartKm}
                    onChange={(e) => setSchStartKm(e.target.value)}
                    placeholder="Ex.: 142500"
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div className="flex items-end">
                  {effectiveConflictReport.hasTimeOffConflict && isAdmin && (
                    <label className="inline-flex items-center gap-2 rounded-xl bg-amber-500/15 border border-amber-400/35 px-3 py-2 text-xs text-amber-200 cursor-pointer w-full">
                      <input
                        type="checkbox"
                        checked={schOverrideTimeOff}
                        onChange={(e) => setSchOverrideTimeOff(e.target.checked)}
                        className="h-4 w-4 rounded"
                      />
                      Liberar viagem excepcionalmente na folga
                    </label>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="sch-notes" className="block text-xs font-medium text-slate-200 mb-1">
                    Observações / Instruções ao Motorista
                  </label>
                  <textarea
                    id="sch-notes"
                    rows={2}
                    value={schNotes}
                    onChange={(e) => setSchNotes(e.target.value)}
                    placeholder="Ex.: Carregamento prioritário de lata, conferir documentação na portaria"
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                {editingScheduleTrip?.adjustmentRequestedAt && (
                  <label className="sm:col-span-2 inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={schClearAdjustment}
                      onChange={(e) => setSchClearAdjustment(e.target.checked)}
                      className="h-4 w-4 rounded"
                    />
                    Marcar solicitação de ajuste do motorista como resolvida ao salvar
                  </label>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-blue-500/15">
                <button
                  type="button"
                  onClick={() => setScheduleModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800/80 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={schSaving || effectiveConflictReport.hasBlockingConflict}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] disabled:opacity-45 text-xs font-bold text-white cursor-pointer"
                >
                  {schSaving
                    ? 'Salvando...'
                    : editingScheduleTrip
                    ? 'Salvar Alterações'
                    : 'Confirmar Programação'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: DRIVER TIME-OFF (FOLGA) */}
      {timeOffModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#020612]/80 backdrop-blur-xs p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="timeoff-modal-title"
        >
          <div className="w-full max-w-lg rounded-2xl surface-card shadow-2xl overflow-hidden my-auto">
            <div className="flex items-center justify-between px-6 py-4 border-b border-blue-500/20 bg-gradient-to-r from-[#1D1508] via-[#271C0B] to-[#0A193D]">
              <div className="flex items-center gap-2.5">
                <CalendarOff className="h-5 w-5 text-amber-300" />
                <h3 id="timeoff-modal-title" className="text-base font-bold text-white">
                  {editingTimeOff ? 'Editar Folga do Motorista' : 'Programar Folga do Motorista'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTimeOffModalOpen(false)}
                aria-label="Fechar janela de folga"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveTimeOff} className="p-6 space-y-4">
              {toError && (
                <div role="alert" className="rounded-xl bg-rose-500/15 border border-rose-400/35 p-3 text-xs text-rose-200">
                  {toError}
                </div>
              )}

              {timeOffPreviewConflicts.length > 0 && (
                <div className="rounded-xl bg-amber-500/15 border border-amber-400/40 p-3 text-xs text-amber-200 space-y-1">
                  {timeOffPreviewConflicts.map((c, idx) => (
                    <p key={idx} className="flex items-start gap-1.5">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{c.message}</span>
                    </p>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="to-driver" className="block text-xs font-medium text-slate-200 mb-1">
                    Motorista *
                  </label>
                  <select
                    id="to-driver"
                    required
                    value={toDriverId}
                    onChange={(e) => setToDriverId(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    <option value="" className="bg-[#08132B]">Selecione...</option>
                    {drivers.map((d) => (
                      <option key={d.id} value={d.id} className="bg-[#08132B]">
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="to-date" className="block text-xs font-medium text-slate-200 mb-1">
                    Data Inicial *
                  </label>
                  <input
                    id="to-date"
                    type="date"
                    required
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="to-end-date" className="block text-xs font-medium text-slate-200 mb-1">
                    Data Final (opcional)
                  </label>
                  <input
                    id="to-end-date"
                    type="date"
                    value={toEndDate}
                    min={toDate}
                    onChange={(e) => setToEndDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="to-status" className="block text-xs font-medium text-slate-200 mb-1">
                    Status
                  </label>
                  <select
                    id="to-status"
                    value={toStatus}
                    onChange={(e) => setToStatus(e.target.value as TimeOffStatus)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    <option value="PROGRAMADA" className="bg-[#08132B]">Programada</option>
                    <option value="CONFIRMADA" className="bg-[#08132B]">Confirmada</option>
                    <option value="ALTERADA" className="bg-[#08132B]">Alterada</option>
                    <option value="CANCELADA" className="bg-[#08132B]">Cancelada</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="to-reason" className="block text-xs font-medium text-slate-200 mb-1">
                    Motivo
                  </label>
                  <input
                    id="to-reason"
                    type="text"
                    value={toReason}
                    onChange={(e) => setToReason(e.target.value)}
                    placeholder="Ex.: Folga semanal"
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="to-notes" className="block text-xs font-medium text-slate-200 mb-1">
                    Observações
                  </label>
                  <textarea
                    id="to-notes"
                    rows={2}
                    value={toNotes}
                    onChange={(e) => setToNotes(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-blue-500/15">
                <button
                  type="button"
                  onClick={() => setTimeOffModalOpen(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800/80 border border-slate-700 text-xs font-medium text-slate-200 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={toSaving}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-600 to-amber-500 hover:from-amber-500 hover:to-amber-400 text-xs font-bold text-slate-950 cursor-pointer"
                >
                  {toSaving ? 'Salvando...' : 'Salvar Folga'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
