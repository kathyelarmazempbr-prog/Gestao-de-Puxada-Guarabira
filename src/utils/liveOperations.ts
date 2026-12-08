import type {
  Driver,
  DriverTimeOff,
  GpsCoordinates,
  Occurrence,
  Trip,
  TripEventRecord,
  TripStatus,
  TripStepKey,
  Vehicle,
} from '../types.ts';
import { parseDateSafe } from './analytics.ts';

export interface StepDefinition {
  step: TripStepKey;
  order: number;
  label: string;
  shortLabel: string;
  buttonLabel: string;
  helperText: string;
  resultingStatus: TripStatus;
  tripTimestampField: keyof Pick<
    Trip,
    'departureDate' | 'arrivalDate' | 'unloadingStartDate' | 'factoryDepartureDate' | 'returnDate'
  >;
}

export const TRIP_STEP_SEQUENCE: StepDefinition[] = [
  {
    step: 'SAIDA_REVENDA',
    order: 1,
    label: 'Saída da Revenda',
    shortLabel: 'Saída Revenda',
    buttonLabel: 'INICIAR VIAGEM — SAÍDA DA REVENDA',
    helperText: 'Registra o horário oficial de partida da revenda rumo à fábrica selecionada.',
    resultingStatus: 'EM_DESLOCAMENTO_FABRICA',
    tripTimestampField: 'departureDate',
  },
  {
    step: 'CHEGADA_FABRICA',
    order: 2,
    label: 'Chegada à Fábrica',
    shortLabel: 'Chegada Fábrica',
    buttonLabel: 'REGISTRAR CHEGADA À FÁBRICA',
    helperText: 'Finaliza o deslocamento de ida (TMV) e inicia a contagem de espera na fila (TME).',
    resultingStatus: 'AGUARDANDO_CARREGAMENTO',
    tripTimestampField: 'arrivalDate',
  },
  {
    step: 'ENTRADA_CARREGAMENTO',
    order: 3,
    label: 'Entrada no Carregamento',
    shortLabel: 'Em Carregamento',
    buttonLabel: 'REGISTRAR ENTRADA NO CARREGAMENTO',
    helperText: 'Encerra o tempo de espera na fila (TME) e inicia o tempo de atendimento/doca (TMA).',
    resultingStatus: 'EM_CARREGAMENTO',
    tripTimestampField: 'unloadingStartDate',
  },
  {
    step: 'SAIDA_CARREGAMENTO',
    order: 4,
    label: 'Saída da Fábrica',
    shortLabel: 'Saída Fábrica',
    buttonLabel: 'REGISTRAR SAÍDA DA FÁBRICA',
    helperText: 'Conclui o atendimento e carregamento na fábrica e inicia o deslocamento de retorno à revenda.',
    resultingStatus: 'EM_RETORNO_REVENDA',
    tripTimestampField: 'factoryDepartureDate',
  },
  {
    step: 'CHEGADA_REVENDA',
    order: 5,
    label: 'Chegada à Revenda',
    shortLabel: 'Concluída',
    buttonLabel: 'FINALIZAR VIAGEM — CHEGADA À REVENDA',
    helperText: 'Encerra a viagem, fecha o ciclo total (TMC) e libera o motorista e o veículo.',
    resultingStatus: 'CONCLUIDA',
    tripTimestampField: 'returnDate',
  },
];

export const STEP_METADATA: Record<TripStepKey, StepDefinition> = Object.fromEntries(
  TRIP_STEP_SEQUENCE.map((def) => [def.step, def])
) as Record<TripStepKey, StepDefinition>;

export const ACTIVE_TRIP_STATUSES: ReadonlySet<TripStatus> = new Set<TripStatus>([
  'ASSUMIDA',
  'AGUARDANDO_INICIO',
  'EM_DESLOCAMENTO_FABRICA',
  'AGUARDANDO_CARREGAMENTO',
  'EM_CARREGAMENTO',
  'EM_RETORNO_REVENDA',
  'COM_OCORRENCIA',
  'REGISTRO_PENDENTE',
  // Legacy active statuses
  'EM_TRANSITO',
  'DESCARREGANDO',
  'RETORNANDO',
]);

export function isTripActive(trip: Pick<Trip, 'status' | 'dataOrigin'>): boolean {
  if (trip.dataOrigin === 'IMPORTACAO') return false;
  return ACTIVE_TRIP_STATUSES.has(trip.status);
}

export function isTripScheduled(trip: Pick<Trip, 'status' | 'dataOrigin'>): boolean {
  if (trip.dataOrigin === 'IMPORTACAO') return false;
  return trip.status === 'PROGRAMADA';
}

export function isTripTerminal(trip: Pick<Trip, 'status'>): boolean {
  return trip.status === 'CONCLUIDA' || trip.status === 'CANCELADA';
}

export function isDriverInActiveTrip(trips: Trip[], driverId: string): boolean {
  return trips.some((t) => t.driverId === driverId && isTripActive(t));
}

export function isVehicleInActiveTrip(trips: Trip[], vehicleId: string): boolean {
  return trips.some((t) => t.vehicleId === vehicleId && isTripActive(t));
}

export function getNextAllowedStep(trip: Trip | null): StepDefinition | null {
  if (!trip) {
    return TRIP_STEP_SEQUENCE[0];
  }
  if (isTripTerminal(trip) || trip.status === 'PROGRAMADA') {
    return null;
  }

  switch (trip.status) {
    case 'ASSUMIDA':
    case 'AGUARDANDO_INICIO':
      return STEP_METADATA.SAIDA_REVENDA;
    case 'EM_DESLOCAMENTO_FABRICA':
    case 'EM_TRANSITO':
      return STEP_METADATA.CHEGADA_FABRICA;
    case 'AGUARDANDO_CARREGAMENTO':
      return STEP_METADATA.ENTRADA_CARREGAMENTO;
    case 'EM_CARREGAMENTO':
    case 'DESCARREGANDO':
      return STEP_METADATA.SAIDA_CARREGAMENTO;
    case 'EM_RETORNO_REVENDA':
    case 'RETORNANDO':
      return STEP_METADATA.CHEGADA_REVENDA;
    case 'COM_OCORRENCIA':
    case 'REGISTRO_PENDENTE': {
      // Infer strictly from recorded timestamps
      if (!getStepTimestampFromTrip(trip, 'SAIDA_REVENDA')) return STEP_METADATA.SAIDA_REVENDA;
      if (!trip.arrivalDate) return STEP_METADATA.CHEGADA_FABRICA;
      if (!trip.unloadingStartDate && !trip.unloadingDate) return STEP_METADATA.ENTRADA_CARREGAMENTO;
      if (!trip.factoryDepartureDate && !trip.unloadingEndDate) return STEP_METADATA.SAIDA_CARREGAMENTO;
      if (!trip.returnDate && !trip.endDate) return STEP_METADATA.CHEGADA_REVENDA;
      return null;
    }
    default:
      return null;
  }
}

export interface StepValidationResult {
  valid: boolean;
  errorMessage?: string;
  expectedStep?: StepDefinition;
}

export function validateStepTransition(trip: Trip | null, requestedStep: TripStepKey): StepValidationResult {
  if (trip && isTripTerminal(trip)) {
    return {
      valid: false,
      errorMessage:
        trip.status === 'CONCLUIDA'
          ? 'Esta viagem já foi concluída e não pode receber novos eventos operacionais.'
          : 'Esta viagem foi cancelada e não pode receber novos eventos.',
    };
  }

  if (trip && trip.status === 'PROGRAMADA') {
    return {
      valid: false,
      errorMessage: 'Assuma a viagem primeiro clicando em ASSUMIR VIAGEM antes de iniciar a operação.',
    };
  }

  const next = getNextAllowedStep(trip);
  if (!next) {
    return {
      valid: false,
      errorMessage: 'Não há etapa pendente para esta viagem.',
    };
  }

  if (next.step === requestedStep) {
    return { valid: true, expectedStep: next };
  }

  const requestedDef = STEP_METADATA[requestedStep];
  if (requestedDef && requestedDef.order < next.order) {
    return {
      valid: false,
      expectedStep: next,
      errorMessage: `A etapa "${requestedDef.label}" já foi registrada anteriormente. Próxima etapa obrigatória: ${next.label}.`,
    };
  }

  const previousStepDef = TRIP_STEP_SEQUENCE.find((s) => s.order === (requestedDef?.order ?? 1) - 1);
  if (requestedStep === 'SAIDA_CARREGAMENTO' && next.step === 'ENTRADA_CARREGAMENTO') {
    return {
      valid: false,
      expectedStep: next,
      errorMessage:
        'Não é possível registrar a saída da fábrica. Primeiro, registre a entrada no carregamento.',
    };
  }

  if (requestedStep === 'CHEGADA_REVENDA' && next.step !== 'CHEGADA_REVENDA') {
    return {
      valid: false,
      expectedStep: next,
      errorMessage: `Não é possível finalizar a viagem. Primeiro, registre: ${next.label}.`,
    };
  }

  return {
    valid: false,
    expectedStep: next,
    errorMessage: previousStepDef
      ? `Não é possível registrar "${requestedDef?.label ?? requestedStep}". Primeiro, conclua a etapa "${next.label}".`
      : `Etapa fora da sequência operacional. Próxima etapa esperada: ${next.label}.`,
  };
}

export function getStepTimestampFromTrip(trip: Trip, step: TripStepKey): string | undefined {
  const fromEvents = trip.events?.find((ev) => ev.step === step)?.recordedAt;
  if (fromEvents) return fromEvents;

  switch (step) {
    case 'SAIDA_REVENDA':
      if (
        trip.status === 'PROGRAMADA' ||
        trip.status === 'ASSUMIDA' ||
        trip.status === 'AGUARDANDO_INICIO'
      ) {
        return undefined;
      }
      return trip.departureDate;
    case 'CHEGADA_FABRICA':
      return trip.arrivalDate || trip.waitStartDate;
    case 'ENTRADA_CARREGAMENTO':
      return trip.unloadingStartDate || trip.unloadingDate;
    case 'SAIDA_CARREGAMENTO':
      return trip.factoryDepartureDate || trip.unloadingEndDate;
    case 'CHEGADA_REVENDA':
      return trip.returnDate || trip.endDate;
  }
}

export interface TimelineStageView {
  step: TripStepKey;
  order: number;
  label: string;
  shortLabel: string;
  state: 'COMPLETED' | 'CURRENT' | 'PENDING';
  recordedAt?: string;
  recordedByName?: string;
  gps?: GpsCoordinates | null;
  durationFromPreviousMs: number | null;
  durationLabel: string | null;
  correctedByAdmin?: boolean;
  correctionJustification?: string;
}

export interface TripTimelineSummary {
  stages: TimelineStageView[];
  currentStageStartedAt: string | null;
  currentStageElapsedMs: number;
  totalElapsedMs: number;
  outboundMs: number | null; // TMV
  waitMs: number | null; // TME
  loadingMs: number | null; // TMA
  returnMs: number | null; // Volta
  cycleMs: number | null; // TMC
  isDelayed: boolean;
}

export function formatChronometer(ms: number): string {
  const safeMs = Math.max(0, Math.floor(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatCompactElapsed(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return '—';
  const totalMinutes = Math.round(ms / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}min`;
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

function diffMsSafe(startIso?: string, endIso?: string): number | null {
  const s = parseDateSafe(startIso);
  const e = parseDateSafe(endIso);
  if (!s || !e) return null;
  const diff = e.getTime() - s.getTime();
  return diff >= 0 ? diff : null;
}

export function computeTripTimeline(
  trip: Trip,
  nowMs = Date.now(),
  delayAlertHours = 12
): TripTimelineSummary {
  const nextStep = getNextAllowedStep(trip);
  const eventMap = new Map<TripStepKey, TripEventRecord>();
  for (const ev of trip.events ?? []) {
    eventMap.set(ev.step, ev);
  }

  let prevRecordedAt: string | undefined;
  const stages: TimelineStageView[] = TRIP_STEP_SEQUENCE.map((def) => {
    const ev = eventMap.get(def.step);
    const recordedAt = ev?.recordedAt || getStepTimestampFromTrip(trip, def.step);
    const durationFromPreviousMs =
      recordedAt && prevRecordedAt ? diffMsSafe(prevRecordedAt, recordedAt) : null;

    if (recordedAt) {
      prevRecordedAt = recordedAt;
    }

    let state: TimelineStageView['state'] = 'PENDING';
    if (recordedAt) {
      state = 'COMPLETED';
    } else if (nextStep && nextStep.step === def.step && isTripActive(trip)) {
      state = 'CURRENT';
    }

    return {
      step: def.step,
      order: def.order,
      label: def.label,
      shortLabel: def.shortLabel,
      state,
      recordedAt,
      recordedByName: ev?.recordedByName,
      gps: ev?.gps ?? null,
      durationFromPreviousMs,
      durationLabel:
        durationFromPreviousMs !== null ? formatCompactElapsed(durationFromPreviousMs) : null,
      correctedByAdmin: ev?.correctedByAdmin,
      correctionJustification: ev?.correctionJustification,
    };
  });

  const t1 = trip.timerStartedAt || getStepTimestampFromTrip(trip, 'SAIDA_REVENDA');
  const t2 = getStepTimestampFromTrip(trip, 'CHEGADA_FABRICA');
  const t3 = getStepTimestampFromTrip(trip, 'ENTRADA_CARREGAMENTO');
  const t4 = getStepTimestampFromTrip(trip, 'SAIDA_CARREGAMENTO');
  const t5 = getStepTimestampFromTrip(trip, 'CHEGADA_REVENDA');

  const outboundMs = diffMsSafe(t1, t2);
  const waitMs = diffMsSafe(t2, t3);
  const loadingMs = diffMsSafe(t3, t4);
  const returnMs = diffMsSafe(t4, t5);
  const cycleMs = diffMsSafe(t1, t5);

  const completedTimestamps = [t5, t4, t3, t2, t1].filter((x): x is string => Boolean(x));
  const isNotStarted = trip.status === 'PROGRAMADA' || trip.status === 'ASSUMIDA' || !t1;
  const currentStageStartedAt = isNotStarted
    ? null
    : completedTimestamps[0] ?? t1 ?? null;
  const currentStartDt = parseDateSafe(currentStageStartedAt);
  const tripStartDt = isNotStarted
    ? null
    : parseDateSafe(t1);

  const endReferenceMs =
    isTripTerminal(trip) && (parseDateSafe(t5 ?? trip.endDate ?? trip.updatedAt)?.getTime() ?? nowMs);

  const currentStageElapsedMs =
    isTripActive(trip) && currentStartDt ? Math.max(0, nowMs - currentStartDt.getTime()) : 0;

  const totalElapsedMs = tripStartDt
    ? Math.max(0, (typeof endReferenceMs === 'number' ? endReferenceMs : nowMs) - tripStartDt.getTime())
    : 0;

  const isDelayed =
    isTripActive(trip) &&
    trip.status !== 'ASSUMIDA' &&
    delayAlertHours > 0 &&
    totalElapsedMs >= delayAlertHours * 3_600_000;

  return {
    stages,
    currentStageStartedAt,
    currentStageElapsedMs,
    totalElapsedMs,
    outboundMs,
    waitMs,
    loadingMs,
    returnMs,
    cycleMs,
    isDelayed,
  };
}

export interface LiveOperationsSummary {
  scheduledTripsCount: number;
  assumedTripsCount: number;
  activeTripsCount: number;
  inTransitToFactoryCount: number;
  waitingAtFactoryCount: number;
  inLoadingCount: number;
  returningToBaseCount: number;
  completedTodayCount: number;
  delayedTripsCount: number;
  openOccurrencesTodayCount: number;
  driversInOperationCount: number;
  vehiclesInOperationCount: number;
  driversOnTimeOffTodayCount: number;
  availableDriversCount: number;
  availableVehiclesCount: number;
  pendingSyncCount: number;
  adjustmentRequestsCount: number;
  statusCounts: Record<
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
    | 'CANCELADA',
    number
  >;
}

function toLocalDateKey(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isDriverOnTimeOffForDate(timeOffs: DriverTimeOff[], driverId: string, dateKey: string): boolean {
  return timeOffs.some((tf) => {
    if (tf.driverId !== driverId || tf.status === 'CANCELADA') return false;
    const end = tf.endDate && tf.endDate >= tf.date ? tf.endDate : tf.date;
    return dateKey >= tf.date && dateKey <= end;
  });
}

export function computeLiveOperationsSummary(
  trips: Trip[],
  drivers: Driver[],
  vehicles: Vehicle[],
  occurrences: Occurrence[],
  now = new Date(),
  delayAlertHours = 12,
  timeOffs: DriverTimeOff[] = []
): LiveOperationsSummary {
  const nowMs = now.getTime();
  const todayKey = toLocalDateKey(now);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime();
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();

  const scheduledTrips = trips.filter((t) => t.status === 'PROGRAMADA');
  const activeTrips = trips.filter(isTripActive);
  const activeDriverIds = new Set(activeTrips.map((t) => t.driverId));
  const activeVehicleIds = new Set(activeTrips.map((t) => t.vehicleId));

  const activeDrivers = drivers.filter((d) => d.status === 'ATIVO');
  const activeVehicles = vehicles.filter((v) => v.status === 'ATIVO');

  const driversOnTimeOffTodayIds = new Set(
    activeDrivers.filter((d) => isDriverOnTimeOffForDate(timeOffs, d.id, todayKey)).map((d) => d.id)
  );

  const availableDriversCount = activeDrivers.filter(
    (d) => !activeDriverIds.has(d.id) && !driversOnTimeOffTodayIds.has(d.id)
  ).length;
  const availableVehiclesCount = activeVehicles.filter((v) => !activeVehicleIds.has(v.id)).length;

  let assumedTripsCount = 0;
  let inTransitToFactoryCount = 0;
  let waitingAtFactoryCount = 0;
  let inLoadingCount = 0;
  let returningToBaseCount = 0;
  let delayedTripsCount = 0;
  let pendingSyncCount = 0;
  let awaitingStartCount = 0;
  let withOccurrenceActiveCount = 0;

  for (const t of activeTrips) {
    if (t.status === 'ASSUMIDA') assumedTripsCount++;
    if (t.status === 'AGUARDANDO_INICIO') awaitingStartCount++;
    if (t.status === 'EM_DESLOCAMENTO_FABRICA' || t.status === 'EM_TRANSITO') inTransitToFactoryCount++;
    if (t.status === 'AGUARDANDO_CARREGAMENTO') waitingAtFactoryCount++;
    if (t.status === 'EM_CARREGAMENTO' || t.status === 'DESCARREGANDO') inLoadingCount++;
    if (t.status === 'EM_RETORNO_REVENDA' || t.status === 'RETORNANDO') returningToBaseCount++;
    if (t.status === 'COM_OCORRENCIA' || t.hasOccurrence) withOccurrenceActiveCount++;
    if (t.status === 'REGISTRO_PENDENTE' || t.pendingSync) pendingSyncCount++;

    const tl = computeTripTimeline(t, nowMs, delayAlertHours);
    if (tl.isDelayed) delayedTripsCount++;
  }

  let completedTodayCount = 0;
  let cancelledCount = 0;
  let adjustmentRequestsCount = 0;
  for (const t of trips) {
    if (t.status === 'CONCLUIDA') {
      const refDt = parseDateSafe(t.endDate || t.returnDate || t.updatedAt || t.departureDate);
      if (refDt && refDt.getTime() >= todayStart && refDt.getTime() <= todayEnd) {
        completedTodayCount++;
      }
    } else if (t.status === 'CANCELADA') {
      cancelledCount++;
    }
    if ((t.status === 'PROGRAMADA' || t.status === 'ASSUMIDA') && t.adjustmentRequestedAt) {
      adjustmentRequestsCount++;
    }
  }

  const openOccurrencesTodayCount = occurrences.filter((o) => {
    const dt = parseDateSafe(o.date || o.createdAt);
    return dt !== null && dt.getTime() >= todayStart && dt.getTime() <= todayEnd;
  }).length;

  return {
    scheduledTripsCount: scheduledTrips.length,
    assumedTripsCount,
    activeTripsCount: activeTrips.length,
    inTransitToFactoryCount,
    waitingAtFactoryCount,
    inLoadingCount,
    returningToBaseCount,
    completedTodayCount,
    delayedTripsCount,
    openOccurrencesTodayCount,
    driversInOperationCount: activeDriverIds.size,
    vehiclesInOperationCount: activeVehicleIds.size,
    driversOnTimeOffTodayCount: driversOnTimeOffTodayIds.size,
    availableDriversCount,
    availableVehiclesCount,
    pendingSyncCount,
    adjustmentRequestsCount,
    statusCounts: {
      DISPONIVEL: availableDriversCount,
      PROGRAMADA: scheduledTrips.length,
      ASSUMIDA: assumedTripsCount,
      AGUARDANDO_INICIO: awaitingStartCount,
      EM_DESLOCAMENTO_FABRICA: inTransitToFactoryCount,
      AGUARDANDO_CARREGAMENTO: waitingAtFactoryCount,
      EM_CARREGAMENTO: inLoadingCount,
      EM_RETORNO_REVENDA: returningToBaseCount,
      CONCLUIDA: completedTodayCount,
      COM_OCORRENCIA: withOccurrenceActiveCount,
      REGISTRO_PENDENTE: pendingSyncCount,
      CANCELADA: cancelledCount,
    },
  };
}

export function getDriverOperationalBadge(
  trips: Trip[],
  driverId: string,
  timeOffs: DriverTimeOff[] = [],
  now = new Date()
): {
  label: string;
  trip: Trip | null;
  tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger';
} {
  const activeTrip = trips.find((t) => t.driverId === driverId && isTripActive(t)) ?? null;
  if (activeTrip) {
    switch (activeTrip.status) {
      case 'ASSUMIDA':
        return { label: 'Viagem assumida', trip: activeTrip, tone: 'info' };
      case 'AGUARDANDO_INICIO':
        return { label: 'Aguardando início', trip: activeTrip, tone: 'neutral' };
      case 'EM_DESLOCAMENTO_FABRICA':
      case 'EM_TRANSITO':
        return { label: 'Em deslocamento para fábrica', trip: activeTrip, tone: 'info' };
      case 'AGUARDANDO_CARREGAMENTO':
        return { label: 'Aguardando carregamento', trip: activeTrip, tone: 'warning' };
      case 'EM_CARREGAMENTO':
      case 'DESCARREGANDO':
        return { label: 'Em carregamento', trip: activeTrip, tone: 'warning' };
      case 'EM_RETORNO_REVENDA':
      case 'RETORNANDO':
        return { label: 'Em retorno para revenda', trip: activeTrip, tone: 'info' };
      case 'COM_OCORRENCIA':
        return { label: 'Com ocorrência', trip: activeTrip, tone: 'danger' };
      case 'REGISTRO_PENDENTE':
        return { label: 'Registro pendente', trip: activeTrip, tone: 'warning' };
      default:
        return { label: 'Em viagem', trip: activeTrip, tone: 'info' };
    }
  }

  const todayKey = toLocalDateKey(now);
  if (isDriverOnTimeOffForDate(timeOffs, driverId, todayKey)) {
    return { label: 'De folga hoje', trip: null, tone: 'warning' };
  }

  const scheduledToday = trips.find(
    (t) =>
      t.driverId === driverId &&
      t.status === 'PROGRAMADA' &&
      (t.scheduledDate || t.departureDate.slice(0, 10)) === todayKey
  );
  if (scheduledToday) {
    return { label: 'Viagem programada', trip: scheduledToday, tone: 'neutral' };
  }

  return { label: 'Disponível', trip: null, tone: 'success' };
}
