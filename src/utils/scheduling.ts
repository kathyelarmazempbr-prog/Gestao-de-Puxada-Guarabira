import type { DriverTimeOff, TimeOffStatus, Trip } from '../types.ts';
import { parseDateSafe } from './analytics.ts';
import { isTripActive, isTripTerminal } from './liveOperations.ts';

export const TIME_OFF_STATUS_META: Record<
  TimeOffStatus,
  { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }
> = {
  PROGRAMADA: { label: 'Programada', tone: 'neutral' },
  CONFIRMADA: { label: 'Confirmada', tone: 'success' },
  ALTERADA: { label: 'Alterada', tone: 'warning' },
  CANCELADA: { label: 'Cancelada', tone: 'danger' },
};

export const WEEKDAY_NAMES_PT = [
  'DOMINGO',
  'SEGUNDA-FEIRA',
  'TERÇA-FEIRA',
  'QUARTA-FEIRA',
  'QUINTA-FEIRA',
  'SEXTA-FEIRA',
  'SÁBADO',
] as const;

export function toDateKey(value?: string | Date | null): string {
  if (!value) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
      const parsed = parseDateSafe(trimmed);
      if (parsed) {
        return toDateKey(parsed);
      }
      return trimmed.slice(0, 10);
    }
  }
  const dt = value instanceof Date ? value : parseDateSafe(value);
  if (!dt || Number.isNaN(dt.getTime())) return '';
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export interface ResolvedTripSchedule {
  dateKey: string;
  startTime: string;
  endTime: string;
}

function extractTimeToken(value?: string | null): string {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (/^\d{2}:\d{2}$/.test(trimmed)) return trimmed;
  const match = trimmed.match(/T(\d{2}:\d{2})/);
  return match ? match[1] : '';
}

export function resolveTripSchedule(
  trip: Pick<
    Trip,
    | 'scheduledDate'
    | 'scheduledTime'
    | 'agendamentoStartTime'
    | 'agendamentoEndTime'
    | 'agendamentoDateTime'
    | 'puxadaDate'
    | 'departureDate'
  >
): ResolvedTripSchedule {
  const dateKey =
    (trip.scheduledDate && /^\d{4}-\d{2}-\d{2}$/.test(trip.scheduledDate.trim())
      ? trip.scheduledDate.trim()
      : '') ||
    toDateKey(trip.agendamentoDateTime) ||
    toDateKey(trip.puxadaDate) ||
    toDateKey(trip.departureDate);

  const startTime =
    extractTimeToken(trip.agendamentoStartTime) ||
    extractTimeToken(trip.scheduledTime) ||
    extractTimeToken(trip.agendamentoDateTime);

  const endTime = extractTimeToken(trip.agendamentoEndTime);

  return {
    dateKey,
    startTime,
    endTime,
  };
}

export function formatScheduleWindowLabel(startTime?: string, endTime?: string): string {
  const s = extractTimeToken(startTime);
  const e = extractTimeToken(endTime);
  if (s && e) return `${s} às ${e}`;
  if (s) return s;
  if (e) return `até ${e}`;
  return '';
}

export function formatDateBrShort(dateKey?: string): string {
  const normalized = toDateKey(dateKey);
  if (!normalized) return '';
  const [y, m, d] = normalized.split('-');
  return `${d}/${m}/${y}`;
}

export function formatTripScheduleDisplay(
  trip: Pick<
    Trip,
    | 'scheduledDate'
    | 'scheduledTime'
    | 'agendamentoStartTime'
    | 'agendamentoEndTime'
    | 'agendamentoDateTime'
    | 'puxadaDate'
    | 'departureDate'
  >,
  fallback = 'Não informado'
): string {
  const resolved = resolveTripSchedule(trip);
  if (!resolved.dateKey) return fallback;
  const dateBr = formatDateBrShort(resolved.dateKey);
  const windowLabel = formatScheduleWindowLabel(resolved.startTime, resolved.endTime);
  return windowLabel ? `${dateBr} — ${windowLabel}` : dateBr;
}

export function validateScheduleTimeWindow(
  startTime?: string,
  endTime?: string
): { valid: boolean; error?: string } {
  const s = (startTime || '').trim();
  const e = (endTime || '').trim();
  if (s && !/^\d{2}:\d{2}$/.test(s)) {
    return { valid: false, error: 'Horário inicial do agendamento inválido.' };
  }
  if (e && !/^\d{2}:\d{2}$/.test(e)) {
    return { valid: false, error: 'Horário final do agendamento inválido.' };
  }
  if (e && !s) {
    return { valid: false, error: 'Informe o horário inicial do agendamento antes do horário final.' };
  }
  if (s && e && e < s) {
    return { valid: false, error: 'O horário final do agendamento não pode ser anterior ao horário inicial.' };
  }
  return { valid: true };
}

function parseOdometerNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, '');
  if (!trimmed) return null;
  let normalized = trimmed;
  if (normalized.includes(',') && normalized.includes('.')) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (normalized.includes(',')) {
    normalized = normalized.replace(',', '.');
  }
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

export function validateStartOdometer(raw: unknown): { valid: boolean; value?: number; error?: string } {
  const num = parseOdometerNumber(raw);
  if (num === null) {
    return { valid: false, error: 'Informe a quilometragem inicial (KM) válida antes de iniciar a viagem.' };
  }
  if (num < 0) {
    return { valid: false, error: 'A quilometragem inicial não pode ser negativa.' };
  }
  return { valid: true, value: Number(num.toFixed(1)) };
}

export function validateEndOdometer(
  startKm: number | undefined,
  rawEndKm: unknown
): { valid: boolean; value?: number; kmDriven?: number; error?: string } {
  const num = parseOdometerNumber(rawEndKm);
  if (num === null) {
    return { valid: false, error: 'Informe a quilometragem final (KM) para finalizar a viagem.' };
  }
  if (num < 0) {
    return { valid: false, error: 'A quilometragem final não pode ser negativa.' };
  }
  if (typeof startKm === 'number' && Number.isFinite(startKm) && num < startKm) {
    return {
      valid: false,
      error: `KM final (${num.toLocaleString('pt-BR')}) não pode ser menor que o KM inicial (${startKm.toLocaleString('pt-BR')}).`,
    };
  }
  const value = Number(num.toFixed(1));
  const kmDriven =
    typeof startKm === 'number' && Number.isFinite(startKm)
      ? Math.max(0, Math.round(value - startKm))
      : undefined;
  return { valid: true, value, kmDriven };
}

export function getTripScheduledDateKey(
  trip: Pick<
    Trip,
    | 'scheduledDate'
    | 'scheduledTime'
    | 'agendamentoStartTime'
    | 'agendamentoEndTime'
    | 'agendamentoDateTime'
    | 'puxadaDate'
    | 'departureDate'
  >
): string {
  return resolveTripSchedule(trip).dateKey;
}

export function getTripScheduledTime(
  trip: Pick<
    Trip,
    | 'scheduledDate'
    | 'scheduledTime'
    | 'agendamentoStartTime'
    | 'agendamentoEndTime'
    | 'agendamentoDateTime'
    | 'puxadaDate'
    | 'departureDate'
  >
): string {
  return resolveTripSchedule(trip).startTime;
}

export function isTimeOffActive(tf: Pick<DriverTimeOff, 'status'>): boolean {
  return tf.status !== 'CANCELADA';
}

export function isDateInTimeOff(dateKey: string, tf: DriverTimeOff): boolean {
  if (!dateKey || !isTimeOffActive(tf)) return false;
  const start = tf.date;
  const end = tf.endDate && tf.endDate >= start ? tf.endDate : start;
  return dateKey >= start && dateKey <= end;
}

export function getDriverTimeOffOnDate(
  timeOffs: DriverTimeOff[],
  driverId: string,
  dateKey: string
): DriverTimeOff | null {
  if (!driverId || !dateKey) return null;
  return timeOffs.find((tf) => tf.driverId === driverId && isDateInTimeOff(dateKey, tf)) ?? null;
}

export type ScheduleConflictCode =
  | 'DRIVER_ON_TIME_OFF'
  | 'DRIVER_IN_PROGRESS'
  | 'DRIVER_SCHEDULE_CONFLICT'
  | 'VEHICLE_IN_USE'
  | 'VEHICLE_SCHEDULE_CONFLICT';

export interface ScheduleConflictItem {
  code: ScheduleConflictCode;
  severity: 'blocking' | 'warning';
  message: string;
  relatedId?: string;
}

export interface ScheduleConflictReport {
  hasBlockingConflict: boolean;
  hasTimeOffConflict: boolean;
  conflicts: ScheduleConflictItem[];
}

function parseMinutesFromTime(hhmm?: string): number | null {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

export function validateScheduleConflicts(params: {
  tripIdToIgnore?: string;
  driverId: string;
  vehicleId: string;
  scheduledDate: string;
  scheduledTime?: string;
  overrideTimeOff?: boolean;
  trips: Trip[];
  timeOffs: DriverTimeOff[];
  allowSimultaneousDriverTrips?: boolean;
  now?: Date;
}): ScheduleConflictReport {
  const {
    tripIdToIgnore,
    driverId,
    vehicleId,
    scheduledDate,
    scheduledTime,
    overrideTimeOff = false,
    trips,
    timeOffs,
    allowSimultaneousDriverTrips = false,
    now = new Date(),
  } = params;

  const conflicts: ScheduleConflictItem[] = [];
  const todayKey = toDateKey(now);

  // 1. Driver Time-Off check
  if (driverId && scheduledDate) {
    const timeOff = getDriverTimeOffOnDate(timeOffs, driverId, scheduledDate);
    if (timeOff) {
      conflicts.push({
        code: 'DRIVER_ON_TIME_OFF',
        severity: overrideTimeOff ? 'warning' : 'blocking',
        message: overrideTimeOff
          ? `Motorista possui folga (${TIME_OFF_STATUS_META[timeOff.status].label}) nesta data — liberação excepcional autorizada pelo administrador.`
          : `Motorista está de folga (${TIME_OFF_STATUS_META[timeOff.status].label}) em ${scheduledDate}${timeOff.reason ? `: ${timeOff.reason}` : ''}.`,
        relatedId: timeOff.id,
      });
    }
  }

  const otherTrips = trips.filter(
    (t) => t.id !== tripIdToIgnore && t.status !== 'CANCELADA' && t.dataOrigin !== 'IMPORTACAO'
  );

  // 2. Driver active trip in progress
  if (driverId && !allowSimultaneousDriverTrips && (!scheduledDate || scheduledDate <= todayKey)) {
    const activeDriverTrip = otherTrips.find((t) => t.driverId === driverId && isTripActive(t));
    if (activeDriverTrip) {
      conflicts.push({
        code: 'DRIVER_IN_PROGRESS',
        severity: 'blocking',
        message: `Motorista já está vinculado à viagem ativa #${activeDriverTrip.tripNumber} (${activeDriverTrip.factoryName}).`,
        relatedId: activeDriverTrip.id,
      });
    }
  }

  // 3. Driver overlapping scheduled trip on the same day
  if (driverId && scheduledDate) {
    const sameDayDriverTrips = otherTrips.filter(
      (t) =>
        t.driverId === driverId &&
        !isTripTerminal(t) &&
        getTripScheduledDateKey(t) === scheduledDate
    );
    const targetMins = parseMinutesFromTime(scheduledTime);
    for (const other of sameDayDriverTrips) {
      const otherTime = getTripScheduledTime(other);
      const otherMins = parseMinutesFromTime(otherTime);
      const farApartTimes =
        targetMins !== null && otherMins !== null && Math.abs(targetMins - otherMins) >= 360;
      conflicts.push({
        code: 'DRIVER_SCHEDULE_CONFLICT',
        severity: farApartTimes ? 'warning' : 'blocking',
        message: farApartTimes
          ? `Motorista possui outra viagem (#${other.tripNumber} às ${otherTime}) no mesmo dia.`
          : `Conflito de agenda: motorista já possui a viagem #${other.tripNumber}${otherTime ? ` às ${otherTime}` : ''} programada para ${scheduledDate}.`,
        relatedId: other.id,
      });
    }
  }

  // 4. Vehicle currently in an active trip
  if (vehicleId && (!scheduledDate || scheduledDate <= todayKey)) {
    const activeVehicleTrip = otherTrips.find((t) => t.vehicleId === vehicleId && isTripActive(t));
    if (activeVehicleTrip) {
      conflicts.push({
        code: 'VEHICLE_IN_USE',
        severity: 'blocking',
        message: `Veículo já está em execução na viagem #${activeVehicleTrip.tripNumber} com ${activeVehicleTrip.driverName}.`,
        relatedId: activeVehicleTrip.id,
      });
    }
  }

  // 5. Vehicle already reserved on the same date
  if (vehicleId && scheduledDate) {
    const sameDayVehicleTrips = otherTrips.filter(
      (t) =>
        t.vehicleId === vehicleId &&
        !isTripTerminal(t) &&
        getTripScheduledDateKey(t) === scheduledDate
    );
    for (const other of sameDayVehicleTrips) {
      // Avoid duplicate message if we already flagged active trip for the exact same record
      if (conflicts.some((c) => c.code === 'VEHICLE_IN_USE' && c.relatedId === other.id)) continue;
      const otherTime = getTripScheduledTime(other);
      conflicts.push({
        code: 'VEHICLE_SCHEDULE_CONFLICT',
        severity: 'blocking',
        message: `Veículo já reservado na data ${scheduledDate} para a viagem #${other.tripNumber}${otherTime ? ` (${otherTime})` : ''}.`,
        relatedId: other.id,
      });
    }
  }

  return {
    hasBlockingConflict: conflicts.some((c) => c.severity === 'blocking'),
    hasTimeOffConflict: conflicts.some((c) => c.code === 'DRIVER_ON_TIME_OFF'),
    conflicts,
  };
}

export function validateTimeOffConflicts(params: {
  driverId: string;
  date: string;
  endDate?: string;
  status: TimeOffStatus;
  trips: Trip[];
}): ScheduleConflictItem[] {
  if (params.status === 'CANCELADA') return [];
  const start = params.date;
  const end = params.endDate && params.endDate >= start ? params.endDate : start;
  const conflicts: ScheduleConflictItem[] = [];

  for (const t of params.trips) {
    if (t.driverId !== params.driverId || t.dataOrigin === 'IMPORTACAO' || isTripTerminal(t)) continue;
    const tDate = getTripScheduledDateKey(t);
    if (tDate >= start && tDate <= end) {
      conflicts.push({
        code: 'DRIVER_SCHEDULE_CONFLICT',
        severity: isTripActive(t) ? 'blocking' : 'warning',
        message: `Motorista possui viagem #${t.tripNumber} (${t.factoryName}) prevista em ${tDate}.`,
        relatedId: t.id,
      });
    }
  }
  return conflicts;
}

export function canDriverAssumeTrip(
  trip: Trip,
  allTrips: Trip[],
  timeOffs: DriverTimeOff[],
  now = new Date()
): { allowed: boolean; reason?: string } {
  if (trip.status !== 'PROGRAMADA' && trip.status !== 'AGUARDANDO_INICIO') {
    return {
      allowed: false,
      reason: 'Apenas viagens programadas aguardando confirmação podem ser assumidas.',
    };
  }

  const otherActive = allTrips.find(
    (t) => t.id !== trip.id && t.driverId === trip.driverId && isTripActive(t)
  );
  if (otherActive) {
    return {
      allowed: false,
      reason: `Finalize ou conclua a viagem atual #${otherActive.tripNumber} antes de assumir outra viagem.`,
    };
  }

  const vehicleBusy = allTrips.find(
    (t) => t.id !== trip.id && t.vehicleId === trip.vehicleId && isTripActive(t)
  );
  if (vehicleBusy) {
    return {
      allowed: false,
      reason: `O veículo ${trip.vehiclePlate} está em operação na viagem #${vehicleBusy.tripNumber}.`,
    };
  }

  if (!trip.overrideTimeOff) {
    const todayKey = toDateKey(now);
    const schedKey = getTripScheduledDateKey(trip);
    const todayOff = getDriverTimeOffOnDate(timeOffs, trip.driverId, todayKey);
    const schedOff = schedKey ? getDriverTimeOffOnDate(timeOffs, trip.driverId, schedKey) : null;
    const blockingOff = todayOff || schedOff;
    if (blockingOff) {
      return {
        allowed: false,
        reason: `Você está de folga oficial (${TIME_OFF_STATUS_META[blockingOff.status].label}) em ${blockingOff.date}. Não é permitido assumir viagem em dia de folga sem autorização do administrador.`,
      };
    }
  }

  return { allowed: true };
}

export function canDriverStartTripStep1(
  trip: Trip,
  allTrips: Trip[],
  timeOffs: DriverTimeOff[],
  now = new Date()
): { allowed: boolean; reason?: string } {
  if (trip.status === 'PROGRAMADA') {
    return {
      allowed: false,
      reason: 'Assuma a viagem primeiro clicando em ASSUMIR VIAGEM.',
    };
  }
  if (!trip.overrideTimeOff) {
    const todayKey = toDateKey(now);
    const todayOff = getDriverTimeOffOnDate(timeOffs, trip.driverId, todayKey);
    if (todayOff) {
      return {
        allowed: false,
        reason: `Operação bloqueada: há uma folga ativa registrada para hoje (${todayKey}). Contate o administrador caso haja alteração autorizada.`,
      };
    }
  }
  const vehicleBusy = allTrips.find(
    (t) => t.id !== trip.id && t.vehicleId === trip.vehicleId && isTripActive(t)
  );
  if (vehicleBusy) {
    return {
      allowed: false,
      reason: `Veículo ${trip.vehiclePlate} está alocado em outra operação ativa (#${vehicleBusy.tripNumber}).`,
    };
  }
  return { allowed: true };
}

export interface CategorizedDriverTrips {
  currentExecutionTrip: Trip | null;
  nextScheduledTrip: Trip | null;
  today: Trip[];
  upcoming: Trip[];
  inProgress: Trip[];
  completed: Trip[];
  cancelled: Trip[];
}

export function categorizeDriverTrips(trips: Trip[], now = new Date()): CategorizedDriverTrips {
  const todayKey = toDateKey(now);

  const operationalTrips = trips.filter((t) => t.dataOrigin !== 'IMPORTACAO');

  const inProgress = operationalTrips
    .filter((t) => isTripActive(t))
    .sort((a, b) => (b.assumedAt || b.updatedAt).localeCompare(a.assumedAt || a.updatedAt));

  const scheduled = operationalTrips
    .filter((t) => t.status === 'PROGRAMADA')
    .sort((a, b) => {
      const ka = `${getTripScheduledDateKey(a)} ${getTripScheduledTime(a) || '99:99'}`;
      const kb = `${getTripScheduledDateKey(b)} ${getTripScheduledTime(b) || '99:99'}`;
      return ka.localeCompare(kb);
    });

  const today = [
    ...inProgress.filter((t) => getTripScheduledDateKey(t) === todayKey),
    ...scheduled.filter((t) => getTripScheduledDateKey(t) === todayKey),
  ];

  const upcoming = scheduled.filter((t) => getTripScheduledDateKey(t) > todayKey);

  const completed = trips
    .filter((t) => t.status === 'CONCLUIDA')
    .sort((a, b) => (b.endDate || b.returnDate || b.departureDate).localeCompare(a.endDate || a.returnDate || a.departureDate));

  const cancelled = trips
    .filter((t) => t.status === 'CANCELADA')
    .sort((a, b) => (b.updatedAt || b.departureDate).localeCompare(a.updatedAt || a.departureDate));

  const currentExecutionTrip = inProgress[0] ?? null;
  const nextScheduledTrip =
    scheduled.find((t) => getTripScheduledDateKey(t) >= todayKey) ?? scheduled[0] ?? null;

  return {
    currentExecutionTrip,
    nextScheduledTrip,
    today,
    upcoming,
    inProgress,
    completed,
    cancelled,
  };
}

export function getWeekStartMonday(refDate = new Date()): Date {
  const dt = new Date(refDate.getFullYear(), refDate.getMonth(), refDate.getDate(), 0, 0, 0, 0);
  const day = dt.getDay(); // 0 = Sun, 1 = Mon
  const diff = day === 0 ? -6 : 1 - day;
  dt.setDate(dt.getDate() + diff);
  return dt;
}

export interface AgendaDayBucket {
  dateKey: string;
  date: Date;
  weekdayLabel: string;
  shortLabel: string;
  isToday: boolean;
  trips: Trip[];
  timeOffs: DriverTimeOff[];
}

export function buildWeeklyAgenda(
  trips: Trip[],
  timeOffs: DriverTimeOff[],
  weekStart: Date,
  now = new Date()
): AgendaDayBucket[] {
  const todayKey = toDateKey(now);
  const days: AgendaDayBucket[] = [];

  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart);
    d.setDate(weekStart.getDate() + i);
    const dateKey = toDateKey(d);
    const weekdayLabel = WEEKDAY_NAMES_PT[d.getDay()];
    const shortLabel = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;

    const dayTrips = trips
      .filter(
        (t) =>
          t.status !== 'CANCELADA' &&
          t.dataOrigin !== 'IMPORTACAO' &&
          getTripScheduledDateKey(t) === dateKey
      )
      .sort((a, b) => getTripScheduledTime(a).localeCompare(getTripScheduledTime(b)));

    const dayTimeOffs = timeOffs.filter((tf) => isDateInTimeOff(dateKey, tf));

    days.push({
      dateKey,
      date: d,
      weekdayLabel,
      shortLabel,
      isToday: dateKey === todayKey,
      trips: dayTrips,
      timeOffs: dayTimeOffs,
    });
  }

  return days;
}
