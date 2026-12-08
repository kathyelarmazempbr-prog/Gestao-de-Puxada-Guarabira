import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp as initializeAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  appendAuditLog,
  hashPassword,
  mutateDb,
  readDb,
  sanitizeUser,
  verifyPassword,
} from './server/store.ts';
import type { PersistedDatabase } from './server/store.ts';
import type {
  DataOriginSource,
  Driver,
  DriverTimeOff,
  EntityStatus,
  Factory,
  GoalConfig,
  GoalScope,
  GpsCoordinates,
  ImportBatchLog,
  ImportDataType,
  KpiCalculationMode,
  KpiCode,
  KpiDefinition,
  KpiPeriodicity,
  KpiPolarity,
  MealRecord,
  MealType,
  MileageRecord,
  MileageValidationStatus,
  Occurrence,
  OccurrenceType,
  TimeOffStatus,
  Trip,
  TripCorrectionRecord,
  TripEventKey,
  TripEventRecord,
  TripRequiredFieldKey,
  TripStatus,
  TripStepKey,
  UserAccount,
  UserRole,
  Vehicle,
  VehicleLastKmSummary,
} from './src/types.ts';
import {
  isDriverInActiveTrip,
  isTripActive,
  isVehicleInActiveTrip,
  STEP_METADATA,
  validateStepTransition,
} from './src/utils/liveOperations.ts';
import {
  computeKmDriven,
  detectMileageConflictsAndDuplicates,
  findDriverMatch,
  findFactoryMatch,
  findVehicleMatch,
  normalizeImportDate,
  normalizeMealType,
  parseBrNumber,
  validateAndPreviewImportRows,
} from './src/utils/logisticsModules.ts';
import {
  canDriverAssumeTrip,
  canDriverStartTripStep1,
  validateEndOdometer,
  validateScheduleConflicts,
  validateScheduleTimeWindow,
  validateStartOdometer,
  validateTimeOffConflicts,
} from './src/utils/scheduling.ts';

const VALID_KPI_CODES: KpiCode[] = ['TMA', 'TMV', 'TMC', 'TME', 'KM'];
const VALID_EVENT_KEYS: TripEventKey[] = [
  'departureDate',
  'arrivalDate',
  'waitStartDate',
  'unloadingStartDate',
  'unloadingEndDate',
  'factoryDepartureDate',
  'returnDate',
  'endDate',
];
const VALID_REQUIRED_FIELDS: TripRequiredFieldKey[] = [
  'waitStartDate',
  'unloadingStartDate',
  'unloadingEndDate',
  'factoryDepartureDate',
  'returnDate',
  'kmDriven',
];
const VALID_CALC_MODES: KpiCalculationMode[] = ['EVENT_DIFF_AVG', 'KM_SUM', 'KM_AVG'];
const VALID_POLARITIES: KpiPolarity[] = ['LOWER_IS_BETTER', 'HIGHER_IS_BETTER', 'NEUTRAL'];
const VALID_PERIODICITIES: KpiPeriodicity[] = ['DIARIO', 'SEMANAL', 'MENSAL', 'ANUAL'];

const PORT = Number(process.env.PORT || 3000);
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

const VALID_ROLES: UserRole[] = ['ADMINISTRADOR', 'OPERADOR', 'CONSULTA', 'MOTORISTA'];
const VALID_ENTITY_STATUS: EntityStatus[] = ['ATIVO', 'INATIVO'];
const VALID_TRIP_STATUS: TripStatus[] = [
  'PROGRAMADA',
  'ASSUMIDA',
  'AGUARDANDO_INICIO',
  'EM_DESLOCAMENTO_FABRICA',
  'AGUARDANDO_CARREGAMENTO',
  'EM_CARREGAMENTO',
  'EM_RETORNO_REVENDA',
  'CONCLUIDA',
  'COM_OCORRENCIA',
  'REGISTRO_PENDENTE',
  'CANCELADA',
  'EM_TRANSITO',
  'DESCARREGANDO',
  'RETORNANDO',
];
const VALID_TIME_OFF_STATUS: TimeOffStatus[] = ['PROGRAMADA', 'CONFIRMADA', 'ALTERADA', 'CANCELADA'];
const VALID_STEP_KEYS: TripStepKey[] = [
  'SAIDA_REVENDA',
  'CHEGADA_FABRICA',
  'ENTRADA_CARREGAMENTO',
  'SAIDA_CARREGAMENTO',
  'CHEGADA_REVENDA',
];
const VALID_OCCURRENCE_TYPES: OccurrenceType[] = [
  'ATRASO',
  'PROBLEMA_MECANICO',
  'FILA_FABRICA',
  'PROBLEMA_CARREGAMENTO',
  'PROBLEMA_ESTRADA',
  'ACIDENTE',
  'PROBLEMA_OPERACIONAL',
  'PROBLEMA_DESCARGA',
  'ALTERACAO_DESTINO',
  'OUTROS',
];

const BOOTSTRAPPED_ADMIN_EMAIL = 'kathyelarmazempbr@gmail.com';

function initFirebaseTokenVerifier() {
  try {
    const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(configPath)) return null;
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
    if (!raw.projectId) return null;
    const app = getApps().length > 0 ? getApp() : initializeAdminApp({ projectId: raw.projectId });
    return getAdminAuth(app);
  } catch (err) {
    console.warn('Firebase token verifier unavailable:', err instanceof Error ? err.message : err);
    return null;
  }
}

const firebaseAdminAuth = initFirebaseTokenVerifier();

interface SessionPayload {
  uid: string;
  exp: number;
}

interface AuthenticatedRequest extends Request {
  authUser?: UserAccount;
}

interface RealtimeSocketClient extends WebSocket {
  authUser?: UserAccount;
  isAlive?: boolean;
}

function signToken(uid: string): string {
  const payload: SessionPayload = { uid, exp: Date.now() + SESSION_TTL_MS };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyToken(token: string): SessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.uid || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function cleanStr(value: unknown, maxLen = 200): string {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function cleanOptionalNum(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return undefined;
  return num;
}

function cleanGps(raw: unknown, fallbackTimestamp: string): GpsCoordinates | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const lat = Number(obj.lat);
  const lng = Number(obj.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return null;
  }
  const accuracy = Number(obj.accuracy);
  return {
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    accuracy: Number.isFinite(accuracy) && accuracy >= 0 ? Math.round(accuracy) : undefined,
    capturedAt: fallbackTimestamp,
  };
}

function cleanPhotoDataUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return undefined;
  }
  if (trimmed.length > 650_000) {
    return undefined;
  }
  return trimmed;
}

function generateNextTripNumber(db: PersistedDatabase): string {
  const existing = new Set(db.trips.map((t) => t.tripNumber.toUpperCase()));
  let counter = db.trips.length + 1;
  while (existing.has(`VG-${String(counter).padStart(4, '0')}`)) {
    counter++;
  }
  return `VG-${String(counter).padStart(4, '0')}`;
}

function cleanDateKey(raw: unknown): string {
  const s = cleanStr(raw, 20);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
}

function cleanTimeKey(raw: unknown): string | undefined {
  const s = cleanStr(raw, 10);
  return /^\d{2}:\d{2}$/.test(s) ? s : undefined;
}

function resolveDriverUid(db: PersistedDatabase, driverId: string): string | undefined {
  const linked = db.users.find((u) => u.role === 'MOTORISTA' && u.driverId === driverId && u.active);
  return linked?.id;
}

function computeVehicleLastKmMap(db: PersistedDatabase): Record<string, VehicleLastKmSummary> {
  const candidates = new Map<string, { sortKey: string; summary: VehicleLastKmSummary }>();

  const consider = (vehicleId: string, sortKey: string, summary: VehicleLastKmSummary) => {
    if (!vehicleId || !Number.isFinite(summary.km) || summary.km < 0) return;
    const prev = candidates.get(vehicleId);
    if (!prev || sortKey > prev.sortKey || (sortKey === prev.sortKey && summary.km > prev.summary.km)) {
      candidates.set(vehicleId, { sortKey, summary });
    }
  };

  for (const trip of db.trips) {
    if (trip.status === 'CANCELADA') continue;
    if (typeof trip.endKm === 'number' && Number.isFinite(trip.endKm) && trip.endKm >= 0) {
      const refDate = trip.endKmRecordedAt || trip.endDate || trip.returnDate || trip.updatedAt || trip.departureDate;
      consider(trip.vehicleId, refDate, {
        km: trip.endKm,
        date: refDate,
        tripNumber: trip.tripNumber,
        source: 'TRIP_END',
      });
    } else if (typeof trip.startKm === 'number' && Number.isFinite(trip.startKm) && trip.startKm >= 0) {
      const refDate = trip.startKmRecordedAt || trip.departureDate || trip.updatedAt;
      consider(trip.vehicleId, refDate, {
        km: trip.startKm,
        date: refDate,
        tripNumber: trip.tripNumber,
        source: 'TRIP_START',
      });
    }
  }

  for (const log of db.mileageLogs) {
    if (log.validationStatus === 'DUPLICADO_IGNORADO') continue;
    if (typeof log.endKm === 'number' && Number.isFinite(log.endKm) && log.endKm >= 0) {
      const refDate = log.updatedAt || `${log.date}T23:59:59`;
      consider(log.vehicleId, refDate, {
        km: log.endKm,
        date: refDate,
        tripNumber: log.tripNumber,
        source: 'MILEAGE_LOG',
      });
    }
  }

  const out: Record<string, VehicleLastKmSummary> = {};
  for (const [vehId, item] of candidates.entries()) {
    out[vehId] = item.summary;
  }
  return out;
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sessão não autenticada.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Token inválido ou expirado. Faça login novamente.' });
    return;
  }
  const db = readDb();
  const user = db.users.find((u) => u.id === payload.uid);
  if (!user || !user.active) {
    res.status(401).json({ error: 'Usuário inativo ou não encontrado.' });
    return;
  }
  req.authUser = sanitizeUser(user);
  next();
}

function requireRole(allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Sessão não autenticada.' });
      return;
    }
    if (!allowedRoles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'Seu perfil não possui permissão para executar esta operação.' });
      return;
    }
    next();
  };
}

function applyStepStartTrip(
  db: PersistedDatabase,
  actor: UserAccount,
  params: {
    driverId: string;
    factoryId: string;
    vehicleId: string;
    startKm?: number;
    notes?: string;
    gps?: GpsCoordinates | null;
    clientEventId?: string;
  }
): Trip {
  if (params.clientEventId) {
    const existingByClientEvent = db.trips.find((t) =>
      t.events?.some((ev) => ev.clientEventId === params.clientEventId)
    );
    if (existingByClientEvent) {
      return existingByClientEvent;
    }
  }

  const driver = db.drivers.find((d) => d.id === params.driverId);
  const factory = db.factories.find((f) => f.id === params.factoryId);
  const vehicle = db.vehicles.find((v) => v.id === params.vehicleId);

  if (!driver || driver.status !== 'ATIVO') {
    throw new Error('DRIVER_UNAVAILABLE');
  }
  if (!factory || factory.status !== 'ATIVO') {
    throw new Error('FACTORY_UNAVAILABLE');
  }
  if (!vehicle || vehicle.status !== 'ATIVO') {
    throw new Error('VEHICLE_UNAVAILABLE');
  }

  if (!db.settings.allowSimultaneousDriverTrips && isDriverInActiveTrip(db.trips, driver.id)) {
    throw new Error('DRIVER_BUSY');
  }
  if (isVehicleInActiveTrip(db.trips, vehicle.id)) {
    throw new Error('VEHICLE_BUSY');
  }

  if (db.settings.requireGpsOnDriverEvents && !params.gps) {
    throw new Error('GPS_REQUIRED');
  }

  const now = new Date().toISOString();
  const stepMeta = STEP_METADATA.SAIDA_REVENDA;
  const event: TripEventRecord = {
    id: `ev-${crypto.randomUUID()}`,
    clientEventId: params.clientEventId,
    step: 'SAIDA_REVENDA',
    label: stepMeta.label,
    resultingStatus: stepMeta.resultingStatus,
    recordedAt: now,
    recordedBy: actor.id,
    recordedByName: actor.name,
    gps: params.gps ?? null,
    notes: params.notes,
  };

  const trip: Trip = {
    id: `trip-${crypto.randomUUID()}`,
    tripNumber: generateNextTripNumber(db),
    driverId: driver.id,
    driverCode: driver.code,
    driverName: driver.name,
    factoryId: factory.id,
    factoryCode: factory.code,
    factoryName: factory.name,
    factoryUf: factory.uf,
    vehicleId: vehicle.id,
    vehiclePlate: vehicle.plate,
    departureDate: now,
    status: stepMeta.resultingStatus,
    startKm: params.startKm,
    notes: params.notes,
    events: [event],
    hasOccurrence: false,
    pendingSync: false,
    lastEventAt: now,
    originSource: 'MOTORISTA',
    dataOrigin: 'TEMPO_REAL',
    createdBy: actor.id,
    createdByName: actor.name,
    createdAt: now,
    updatedAt: now,
  };

  db.trips.unshift(trip);
  appendAuditLog(db, {
    action: 'DRIVER_START_TRIP',
    entityType: 'TRIP',
    entityId: trip.id,
    summary: `Viagem #${trip.tripNumber} iniciada pelo motorista ${trip.driverName} (${trip.vehiclePlate} → ${trip.factoryName})`,
    performedBy: actor.id,
    performedByName: actor.name,
  });

  return trip;
}

function applyStepAssumeTrip(
  db: PersistedDatabase,
  actor: UserAccount,
  params: {
    tripId: string;
    startKm?: unknown;
    gps?: GpsCoordinates | null;
    clientEventId?: string;
  }
): Trip {
  const trip = db.trips.find((t) => t.id === params.tripId);
  if (!trip) {
    throw new Error('TRIP_NOT_FOUND');
  }
  if (actor.role === 'MOTORISTA' && trip.driverId !== actor.driverId) {
    throw new Error('FORBIDDEN_DRIVER');
  }
  if (trip.status === 'ASSUMIDA' && params.clientEventId) {
    return trip;
  }
  const guard = canDriverAssumeTrip(trip, db.trips, db.timeOffs);
  if (!guard.allowed) {
    throw new Error(`ASSUME_BLOCKED:${guard.reason || 'Não foi possível assumir a viagem.'}`);
  }

  const hasProvidedStartKm =
    params.startKm !== undefined && params.startKm !== null && String(params.startKm).trim() !== '';
  let resolvedStartKm: number | undefined;
  if (actor.role === 'MOTORISTA' || hasProvidedStartKm) {
    const startCheck = validateStartOdometer(params.startKm);
    if (!startCheck.valid || startCheck.value === undefined) {
      throw new Error(`START_KM_REQUIRED:${startCheck.error || 'Informe o KM inicial válido para iniciar a viagem.'}`);
    }
    resolvedStartKm = startCheck.value;
  }

  const now = new Date().toISOString();
  trip.status = 'ASSUMIDA';
  trip.assumedAt = now;
  trip.assumedBy = actor.id;
  trip.assumedByName = actor.name;
  if (resolvedStartKm !== undefined) {
    trip.startKm = resolvedStartKm;
    trip.startKmRecordedAt = now;
    trip.startKmRecordedBy = actor.id;
    trip.startKmRecordedByName = actor.name;
  }
  trip.adjustmentRequestedAt = undefined;
  trip.adjustmentRequestReason = undefined;
  trip.lastEventAt = now;
  trip.updatedAt = now;

  appendAuditLog(db, {
    action: 'DRIVER_ASSUME_TRIP',
    entityType: 'TRIP',
    entityId: trip.id,
    summary: `Viagem #${trip.tripNumber} assumida/iniciada por ${actor.name} (${trip.vehiclePlate} → ${trip.factoryName})${
      trip.startKm !== undefined ? ` • KM inicial: ${trip.startKm.toLocaleString('pt-BR')} km` : ''
    }`,
    performedBy: actor.id,
    performedByName: actor.name,
  });

  return trip;
}

function applyStepAdvanceTrip(
  db: PersistedDatabase,
  actor: UserAccount,
  params: {
    tripId: string;
    step: TripStepKey;
    startKm?: unknown;
    endKm?: unknown;
    kmDriven?: number;
    notes?: string;
    gps?: GpsCoordinates | null;
    clientEventId?: string;
  }
): Trip {
  const trip = db.trips.find((t) => t.id === params.tripId);
  if (!trip) {
    throw new Error('TRIP_NOT_FOUND');
  }

  if (actor.role === 'MOTORISTA' && trip.driverId !== actor.driverId) {
    throw new Error('FORBIDDEN_DRIVER');
  }

  if (params.clientEventId && trip.events?.some((ev) => ev.clientEventId === params.clientEventId)) {
    return trip;
  }

  const validation = validateStepTransition(trip, params.step);
  if (!validation.valid) {
    throw new Error(`SEQUENCE_ERROR:${validation.errorMessage || 'Sequência inválida.'}`);
  }

  if (params.step === 'SAIDA_REVENDA') {
    const startGuard = canDriverStartTripStep1(trip, db.trips, db.timeOffs);
    if (!startGuard.allowed) {
      throw new Error(`TIMEOFF_BLOCKED:${startGuard.reason || 'Operação bloqueada.'}`);
    }
    const hasProvidedStartKm =
      params.startKm !== undefined && params.startKm !== null && String(params.startKm).trim() !== '';
    if (hasProvidedStartKm) {
      const startCheck = validateStartOdometer(params.startKm);
      if (!startCheck.valid || startCheck.value === undefined) {
        throw new Error(`START_KM_REQUIRED:${startCheck.error || 'KM inicial inválido.'}`);
      }
      const recordedNow = new Date().toISOString();
      trip.startKm = startCheck.value;
      trip.startKmRecordedAt = recordedNow;
      trip.startKmRecordedBy = actor.id;
      trip.startKmRecordedByName = actor.name;
    } else if (actor.role === 'MOTORISTA' && (typeof trip.startKm !== 'number' || !Number.isFinite(trip.startKm))) {
      throw new Error('START_KM_REQUIRED:Informe a quilometragem inicial (KM) antes de registrar a saída.');
    }
  }

  let validatedEndKm: number | undefined;
  let validatedKmDriven: number | undefined;
  if (params.step === 'CHEGADA_REVENDA') {
    const hasProvidedEndKm =
      params.endKm !== undefined && params.endKm !== null && String(params.endKm).trim() !== '';
    if (actor.role === 'MOTORISTA' || hasProvidedEndKm) {
      const endCheck = validateEndOdometer(trip.startKm, params.endKm);
      if (!endCheck.valid || endCheck.value === undefined) {
        throw new Error(`END_KM_INVALID:${endCheck.error || 'Informe a quilometragem final (KM) válida.'}`);
      }
      validatedEndKm = endCheck.value;
      validatedKmDriven = endCheck.kmDriven;
    }
  }

  if (db.settings.requireGpsOnDriverEvents && !params.gps) {
    throw new Error('GPS_REQUIRED');
  }

  const now = new Date().toISOString();
  const stepMeta = STEP_METADATA[params.step];

  if (params.step === 'SAIDA_REVENDA') {
    trip.departureDate = now;
    if (!trip.timerStartedAt) {
      trip.timerStartedAt = now;
    }
  } else if (params.step === 'CHEGADA_FABRICA') {
    trip.arrivalDate = now;
    trip.waitStartDate = now;
  } else if (params.step === 'ENTRADA_CARREGAMENTO') {
    trip.unloadingStartDate = now;
    trip.unloadingDate = now;
  } else if (params.step === 'SAIDA_CARREGAMENTO') {
    trip.unloadingEndDate = now;
    trip.factoryDepartureDate = now;
  } else if (params.step === 'CHEGADA_REVENDA') {
    trip.returnDate = now;
    trip.endDate = now;
    if (validatedEndKm !== undefined) {
      trip.endKm = validatedEndKm;
      trip.endKmRecordedAt = now;
      trip.endKmRecordedBy = actor.id;
      trip.endKmRecordedByName = actor.name;
    }
    if (validatedKmDriven !== undefined) {
      trip.kmDriven = validatedKmDriven;
    } else if (params.kmDriven !== undefined) {
      trip.kmDriven = params.kmDriven;
    } else if (
      trip.startKm !== undefined &&
      trip.endKm !== undefined &&
      trip.endKm >= trip.startKm
    ) {
      trip.kmDriven = Math.round(trip.endKm - trip.startKm);
    }
    const startMs = Date.parse(trip.departureDate);
    const endMs = Date.parse(now);
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs) {
      trip.totalDurationHours = Number(((endMs - startMs) / 3_600_000).toFixed(2));
    }
  }

  if (params.notes) {
    trip.notes = trip.notes ? `${trip.notes} | ${params.notes}` : params.notes;
  }

  trip.status = stepMeta.resultingStatus;
  trip.dataOrigin = 'TEMPO_REAL';
  trip.lastEventAt = now;
  trip.updatedAt = now;
  trip.pendingSync = false;

  if (!Array.isArray(trip.events)) {
    trip.events = [];
  }
  trip.events.push({
    id: `ev-${crypto.randomUUID()}`,
    clientEventId: params.clientEventId,
    step: params.step,
    label: stepMeta.label,
    resultingStatus: stepMeta.resultingStatus,
    recordedAt: now,
    syncedAt: now,
    syncStatus: 'SINCRONIZADO',
    recordedBy: actor.id,
    recordedByName: actor.name,
    gps: params.gps ?? null,
    notes: params.notes,
  });

  // Auto-sync real-time trip KM to Mileage module upon Step 5 completion
  if (
    params.step === 'CHEGADA_REVENDA' &&
    typeof trip.kmDriven === 'number' &&
    trip.kmDriven >= 0 &&
    !db.mileageLogs.some((m) => m.tripId === trip.id && m.validationStatus !== 'DUPLICADO_IGNORADO')
  ) {
    const startKmVal = typeof trip.startKm === 'number' && trip.startKm >= 0 ? trip.startKm : 0;
    const endKmVal =
      typeof trip.endKm === 'number' && trip.endKm >= startKmVal
        ? trip.endKm
        : startKmVal + trip.kmDriven;
    const kmDrivenVal = Math.round(endKmVal - startKmVal);
    const conflict = detectMileageConflictsAndDuplicates(
      {
        vehicleId: trip.vehicleId,
        tripId: trip.id,
        date: now.slice(0, 10),
        startKm: startKmVal,
        endKm: endKmVal,
        kmDriven: kmDrivenVal,
        originSource: 'TEMPO_REAL',
      },
      db.mileageLogs
    );
    const driverRec = db.drivers.find((d) => d.id === trip.driverId);
    db.mileageLogs.unshift({
      id: `km-${crypto.randomUUID()}`,
      driverId: trip.driverId,
      driverCode: trip.driverCode,
      driverName: trip.driverName,
      driverUid: driverRec?.uid,
      vehicleId: trip.vehicleId,
      vehiclePlate: trip.vehiclePlate,
      tripId: trip.id,
      tripNumber: trip.tripNumber,
      date: now.slice(0, 10),
      startKm: startKmVal,
      endKm: endKmVal,
      kmDriven: kmDrivenVal,
      originSource: 'TEMPO_REAL',
      validationStatus: conflict.validationStatus,
      divergenceReason: conflict.reason,
      matchedRecordId: conflict.matchedRecordId,
      createdBy: actor.id,
      createdByName: actor.name,
      createdAt: now,
      updatedAt: now,
    });
  }

  appendAuditLog(db, {
    action: 'DRIVER_TRIP_STEP',
    entityType: 'TRIP',
    entityId: trip.id,
    summary: `Viagem #${trip.tripNumber}: ${stepMeta.label} (${trip.driverName})`,
    performedBy: actor.id,
    performedByName: actor.name,
  });

  return trip;
}

async function startServer(): Promise<void> {
  const app = express();
  const server = http.createServer(app);
  app.use(express.json({ limit: '25mb' }));

  // Desconectar qualquer outro banco de dados: a plataforma vincula-se exclusivamente ao Firebase gestao-de-puxada-55d7e
  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(410).json({
      error: 'Banco de dados local desconectado. A plataforma opera exclusivamente integrada ao Firebase gestao-de-puxada-55d7e.',
      database: 'ai-studio-puxadapaubrasilg-502b1248-dba7-4e84-89d7-335fe88548f6',
      projectId: 'gestao-de-puxada-55d7e',
    });
  });

  const uploadsDir = path.resolve(process.cwd(), 'data', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(path.join(uploadsDir, 'agendamentos'), { recursive: true });
  fs.mkdirSync(path.join(uploadsDir, 'produtos'), { recursive: true });
  fs.mkdirSync(path.join(uploadsDir, 'refeicoes'), { recursive: true });

  app.use('/api/storage/file', express.static(uploadsDir));

  app.post(
    '/api/storage/upload',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const folder =
          req.body?.folder === 'produtos'
            ? 'produtos'
            : req.body?.folder === 'refeicoes'
            ? 'refeicoes'
            : 'agendamentos';
        const rawData = req.body?.fileDataUrl || req.body?.fileBase64;
        if (typeof rawData !== 'string' || !rawData.includes('base64,')) {
          res.status(400).json({ error: 'Arquivo inválido. Envie imagem em formato base64.' });
          return;
        }
        const matches = rawData.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
        if (!matches || matches.length !== 3) {
          res.status(400).json({ error: 'Formato de imagem não suportado.' });
          return;
        }
        const ext = matches[1].includes('jpeg') || matches[1].includes('jpg') ? 'jpg' : matches[1].includes('webp') ? 'webp' : 'png';
        const buffer = Buffer.from(matches[2], 'base64');
        const filename = `${folder}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
        const filePath = path.join(uploadsDir, folder, filename);
        await fs.promises.writeFile(filePath, buffer);

        const storagePath = `trips/${folder}/${filename}`;
        const url = `/api/storage/file/${folder}/${filename}`;
        res.json({ url, storagePath });
      } catch {
        res.status(500).json({ error: 'Erro ao salvar arquivo de anexo.' });
      }
    }
  );

  // WebSocket Server for Real-Time Operational Sync
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws: RealtimeSocketClient, req) => {
    try {
      const reqUrl = new URL(req.url || '/ws', 'http://localhost');
      const token = reqUrl.searchParams.get('token') || '';
      const payload = verifyToken(token);
      if (!payload) {
        ws.close(1008, 'Unauthorized');
        return;
      }
      const db = readDb();
      const user = db.users.find((u) => u.id === payload.uid);
      if (!user || !user.active) {
        ws.close(1008, 'Unauthorized');
        return;
      }
      ws.authUser = sanitizeUser(user);
      ws.isAlive = true;
      ws.on('pong', () => {
        ws.isAlive = true;
      });
      ws.send(JSON.stringify({ type: 'CONNECTED', timestamp: new Date().toISOString() }));
    } catch {
      ws.close(1008, 'Unauthorized');
    }
  });

  const wsHeartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const sock = client as RealtimeSocketClient;
      if (sock.isAlive === false) {
        sock.terminate();
        continue;
      }
      sock.isAlive = false;
      sock.ping();
    }
  }, 30_000);

  wss.on('close', () => {
    clearInterval(wsHeartbeat);
  });

  function broadcastRealtimeEvent(
    type: string,
    payload: { driverId?: string; [key: string]: unknown } = {}
  ): void {
    const message = JSON.stringify({ type, payload, serverTime: new Date().toISOString() });
    for (const client of wss.clients) {
      const sock = client as RealtimeSocketClient;
      if (sock.readyState !== WebSocket.OPEN || !sock.authUser) continue;
      if (sock.authUser.role === 'MOTORISTA') {
        // Only send driver-scoped or fleet/settings updates to drivers
        if (payload.driverId && payload.driverId !== sock.authUser.driverId) {
          // Still notify fleet-level availability changes without exposing private trip payloads
          sock.send(
            JSON.stringify({
              type: 'FLEET_AVAILABILITY_CHANGED',
              payload: {},
              serverTime: new Date().toISOString(),
            })
          );
          continue;
        }
      }
      sock.send(message);
    }
  }

  // Ensure initial DB exists on startup
  readDb();

  // Public auth status check
  app.get('/api/auth/status', (_req: Request, res: Response) => {
    const db = readDb();
    const hasAdmin = db.users.some((u) => u.role === 'ADMINISTRADOR' && u.active);
    const envPasscodeConfigured = Boolean(
      process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0
    );
    res.json({
      bootstrapped: hasAdmin,
      envPasscodeConfigured,
    });
  });

  // One-time atomic first-run administrator bootstrap
  app.post('/api/auth/bootstrap', async (req: Request, res: Response) => {
    const matricula = cleanStr(req.body?.matricula, 40).toUpperCase() || 'ADM01';
    const name = cleanStr(req.body?.name, 120);
    const funcao = cleanStr(req.body?.funcao, 100) || undefined;
    const email = cleanStr(req.body?.email, 160).toLowerCase() || undefined;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';

    if (!matricula || !name) {
      res.status(400).json({ error: 'Informe a matrícula e o nome completo do administrador.' });
      return;
    }
    if (password.length < 6 || password.length > 128) {
      res.status(400).json({ error: 'A senha deve possuir entre 6 e 128 caracteres.' });
      return;
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode && passcode !== envPasscode) {
      res.status(403).json({ error: 'Código de autorização administrativo inválido.' });
      return;
    }

    try {
      const created = await mutateDb((db) => {
        const hasAdmin = db.users.some((u) => u.role === 'ADMINISTRADOR' && u.active);
        if (hasAdmin) {
          throw new Error('ALREADY_BOOTSTRAPPED');
        }
        if (db.users.some((u) => u.matricula.toUpperCase() === matricula)) {
          throw new Error('DUPLICATE_MATRICULA');
        }
        const now = new Date().toISOString();
        const adminId = `usr-${crypto.randomUUID()}`;
        const newUser = {
          id: adminId,
          matricula,
          name,
          funcao,
          email,
          role: 'ADMINISTRADOR' as UserRole,
          authProvider: 'local' as const,
          active: true,
          passwordHash: hashPassword(password),
          createdAt: now,
          lastLoginAt: now,
        };
        db.users.push(newUser);
        appendAuditLog(db, {
          action: 'BOOTSTRAP_ADMIN',
          entityType: 'AUTH',
          entityId: adminId,
          summary: `Administrador inicial configurado: ${name} (Matrícula: ${matricula})`,
          performedBy: adminId,
          performedByName: name,
        });
        return sanitizeUser(newUser);
      });

      const token = signToken(created.id);
      res.status(201).json({ token, user: created });
    } catch (err) {
      if (err instanceof Error && err.message === 'ALREADY_BOOTSTRAPPED') {
        res.status(409).json({ error: 'O administrador inicial já foi configurado. Faça login.' });
        return;
      }
      if (err instanceof Error && err.message === 'DUPLICATE_MATRICULA') {
        res.status(409).json({ error: 'Já existe um usuário cadastrado com esta matrícula.' });
        return;
      }
      res.status(500).json({ error: 'Erro interno ao configurar administrador.' });
    }
  });

  // Login endpoint with Matrícula (or fallback email)
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const identifier = cleanStr(req.body?.matricula || req.body?.email, 160).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!identifier || !password) {
      res.status(400).json({ error: 'Informe a matrícula e a senha.' });
      return;
    }

    const db = readDb();
    const found = db.users.find(
      (u) =>
        u.matricula.toLowerCase() === identifier ||
        (u.email && u.email.toLowerCase() === identifier)
    );
    if (!found || !found.passwordHash || !verifyPassword(password, found.passwordHash)) {
      res.status(401).json({ error: 'Matrícula ou senha incorretos.' });
      return;
    }
    if (!found.active || found.blocked) {
      res.status(403).json({ error: 'Usuário desativado ou bloqueado. Contate o administrador.' });
      return;
    }

    const updatedUser = await mutateDb((draft) => {
      const target = draft.users.find((u) => u.id === found.id);
      if (target) {
        target.lastLoginAt = new Date().toISOString();
        appendAuditLog(draft, {
          action: 'LOGIN',
          entityType: 'AUTH',
          entityId: target.id,
          summary: `Acesso realizado por ${target.name} (${target.role} - Matrícula: ${target.matricula})`,
          performedBy: target.id,
          performedByName: target.name,
        });
        return sanitizeUser(target);
      }
      return sanitizeUser(found);
    });

    const token = signToken(updatedUser.id);
    res.json({ token, user: updatedUser });
  });

  // Firebase Google Login bridge (verifies ID token only — zero IAM Admin SDK calls)
  app.post('/api/auth/firebase-login', async (req: Request, res: Response) => {
    const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken.trim() : '';
    if (!idToken) {
      res.status(400).json({ error: 'Token Google/Firebase não fornecido.' });
      return;
    }
    if (!firebaseAdminAuth) {
      res.status(503).json({ error: 'Autenticação Firebase indisponível neste servidor.' });
      return;
    }

    try {
      const decoded = await firebaseAdminAuth.verifyIdToken(idToken);
      const email = cleanStr(decoded.email, 160).toLowerCase();
      if (!email || !decoded.email_verified) {
        res.status(403).json({ error: 'A conta Google precisa possuir e-mail verificado.' });
        return;
      }
      const displayName = cleanStr(decoded.name, 120) || email.split('@')[0];

      const sessionUser = await mutateDb((db) => {
        const existing = db.users.find((u) => u.email && u.email.toLowerCase() === email);
        if (existing) {
          if (!existing.active) {
            throw new Error('USER_INACTIVE');
          }
          existing.lastLoginAt = new Date().toISOString();
          existing.authProvider = 'firebase';
          appendAuditLog(db, {
            action: 'LOGIN_GOOGLE',
            entityType: 'AUTH',
            entityId: existing.id,
            summary: `Acesso Google realizado por ${existing.name}`,
            performedBy: existing.id,
            performedByName: existing.name,
          });
          return sanitizeUser(existing);
        }

        const hasActiveAdmin = db.users.some((u) => u.role === 'ADMINISTRADOR' && u.active);
        if (email === BOOTSTRAPPED_ADMIN_EMAIL || !hasActiveAdmin) {
          const now = new Date().toISOString();
          const created = {
            id: `usr-${crypto.randomUUID()}`,
            matricula: `ADM${Math.floor(1000 + Math.random() * 9000)}`,
            name: displayName,
            funcao: 'Administrador',
            email,
            role: 'ADMINISTRADOR' as UserRole,
            authProvider: 'firebase' as const,
            active: true,
            passwordHash: '',
            createdAt: now,
            lastLoginAt: now,
          };
          db.users.push(created);
          appendAuditLog(db, {
            action: 'BOOTSTRAP_GOOGLE_ADMIN',
            entityType: 'AUTH',
            entityId: created.id,
            summary: `Administrador autorizado via Google: ${displayName} (${email})`,
            performedBy: created.id,
            performedByName: displayName,
          });
          return sanitizeUser(created);
        }

        throw new Error('EMAIL_NOT_PROVISIONED');
      });

      const token = signToken(sessionUser.id);
      res.json({ token, user: sessionUser });
    } catch (err) {
      if (err instanceof Error && err.message === 'USER_INACTIVE') {
        res.status(403).json({ error: 'Usuário desativado. Contate o administrador.' });
        return;
      }
      if (err instanceof Error && err.message === 'EMAIL_NOT_PROVISIONED') {
        res.status(403).json({
          error:
            'Este e-mail Google ainda não foi cadastrado na plataforma. Peça ao administrador para adicionar seu usuário em Configurações.',
        });
        return;
      }
      res.status(401).json({ error: 'Falha ao validar token Google/Firebase.' });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.json({ user: req.authUser });
  });

  // Full operational dataset snapshot (strictly driver-scoped for MOTORISTA vs full fleet for admin/staff)
  app.get('/api/data', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const db = readDb();
    const user = req.authUser!;
    const activeTrips = db.trips.filter(isTripActive);
    const activeVehicleIds = Array.from(new Set(activeTrips.map((t) => t.vehicleId)));

    const allVehicleLastKmMap = computeVehicleLastKmMap(db);

    if (user.role === 'MOTORISTA') {
      const driverTrips = user.driverId
        ? db.trips.filter((t) => t.driverId === user.driverId)
        : [];
      const driverTimeOffs = user.driverId
        ? db.timeOffs.filter((tf) => tf.driverId === user.driverId)
        : [];
      const driverOccurrences = user.driverId
        ? db.occurrences.filter((o) => o.driverId === user.driverId)
        : [];
      const myDriver = user.driverId
        ? db.drivers.filter((d) => d.id === user.driverId)
        : [];
      const assignedVehicleIds = new Set(driverTrips.map((t) => t.vehicleId));
      const driverVehicles = db.vehicles.filter((v) => assignedVehicleIds.has(v.id));
      const scopedVehicleLastKmMap: Record<string, VehicleLastKmSummary> = {};
      for (const vehId of assignedVehicleIds) {
        if (allVehicleLastKmMap[vehId]) {
          scopedVehicleLastKmMap[vehId] = allVehicleLastKmMap[vehId];
        }
      }
      const driverMileageLogs = user.driverId
        ? db.mileageLogs.filter((m) => m.driverId === user.driverId)
        : [];
      const driverMealExpenses = user.driverId
        ? db.mealExpenses.filter((m) => m.driverId === user.driverId)
        : [];
      const driverGoals = db.goals.filter(
        (g) =>
          g.scope === 'MOTORISTA' &&
          (g.targetEntityId === user.driverId || g.targetEntityId === 'ALL')
      );

      res.json({
        factories: db.factories,
        drivers: myDriver,
        vehicles: driverVehicles,
        trips: driverTrips,
        timeOffs: driverTimeOffs,
        occurrences: driverOccurrences,
        mileageLogs: driverMileageLogs,
        mealExpenses: driverMealExpenses,
        goals: driverGoals,
        importBatches: [],
        settings: db.settings,
        auditLogs: [],
        users: [],
        activeVehicleIds: [],
        vehicleLastKmMap: scopedVehicleLastKmMap,
      });
      return;
    }

    const isAdmin = user.role === 'ADMINISTRADOR' || user.role === 'SUPERVISOR';
    res.json({
      factories: db.factories,
      drivers: db.drivers,
      vehicles: db.vehicles,
      trips: db.trips,
      timeOffs: db.timeOffs,
      occurrences: db.occurrences,
      mileageLogs: db.mileageLogs,
      mealExpenses: db.mealExpenses,
      goals: db.goals,
      importBatches: db.importBatches,
      settings: db.settings,
      auditLogs: isAdmin ? db.auditLogs : db.auditLogs.slice(0, 40),
      users: user.role === 'ADMINISTRADOR' ? db.users.map(sanitizeUser) : [],
      activeVehicleIds,
      vehicleLastKmMap: allVehicleLastKmMap,
    });
  });

  // === DRIVER REAL-TIME OPERATION ENDPOINTS ===
  // Drivers CANNOT create or schedule trips by themselves; only admins/operators can dispatch directly.
  app.post(
    '/api/driver/trips/start',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const factoryId = cleanStr(req.body?.factoryId, 80);
      const vehicleId = cleanStr(req.body?.vehicleId, 80);
      const targetDriverId = cleanStr(req.body?.driverId, 80);
      const startKm = cleanOptionalNum(req.body?.startKm);
      const notes = cleanStr(req.body?.notes, 500) || undefined;
      const clientEventId = cleanStr(req.body?.clientEventId, 100) || undefined;
      const nowIso = new Date().toISOString();
      const gps = cleanGps(req.body?.gps, nowIso);

      if (!targetDriverId || !factoryId || !vehicleId) {
        res.status(400).json({ error: 'Selecione motorista, fábrica de destino e veículo para iniciar a viagem.' });
        return;
      }

      try {
        const trip = await mutateDb((db) =>
          applyStepStartTrip(db, actor, {
            driverId: targetDriverId,
            factoryId,
            vehicleId,
            startKm,
            notes,
            gps,
            clientEventId,
          })
        );
        broadcastRealtimeEvent('TRIP_STARTED', { tripId: trip.id, driverId: trip.driverId });
        res.status(201).json(trip);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'DRIVER_UNAVAILABLE') {
          res.status(400).json({ error: 'Motorista não encontrado ou inativo.' });
          return;
        }
        if (msg === 'FACTORY_UNAVAILABLE') {
          res.status(400).json({ error: 'Fábrica selecionada não encontrada ou inativa.' });
          return;
        }
        if (msg === 'VEHICLE_UNAVAILABLE') {
          res.status(400).json({ error: 'Veículo selecionado não encontrado ou inativo.' });
          return;
        }
        if (msg === 'DRIVER_BUSY') {
          res.status(409).json({
            error: 'Motorista já possui uma viagem ativa em andamento.',
          });
          return;
        }
        if (msg === 'VEHICLE_BUSY') {
          res.status(409).json({
            error: 'Este veículo já está em outra viagem ativa no momento.',
          });
          return;
        }
        if (msg === 'GPS_REQUIRED') {
          res.status(400).json({
            error: 'A captura de localização GPS é obrigatória nesta operação.',
          });
          return;
        }
        res.status(500).json({ error: 'Erro ao iniciar viagem em tempo real.' });
      }
    }
  );

  // Driver assumes/starts an admin-scheduled trip (requires initial odometer startKm)
  app.post(
    '/api/driver/trips/:id/assume',
    requireAuth,
    requireRole(['MOTORISTA', 'ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const tripId = cleanStr(req.params.id, 80);
      const clientEventId = cleanStr(req.body?.clientEventId, 100) || undefined;
      const nowIso = new Date().toISOString();
      const gps = cleanGps(req.body?.gps, nowIso);
      const startKm = req.body?.startKm;

      try {
        const updatedTrip = await mutateDb((db) =>
          applyStepAssumeTrip(db, actor, { tripId, startKm, gps, clientEventId })
        );
        broadcastRealtimeEvent('TRIP_ASSUMED', {
          tripId: updatedTrip.id,
          driverId: updatedTrip.driverId,
          status: updatedTrip.status,
        });
        res.json(updatedTrip);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'TRIP_NOT_FOUND') {
          res.status(404).json({ error: 'Viagem programada não encontrada.' });
          return;
        }
        if (msg === 'FORBIDDEN_DRIVER') {
          res.status(403).json({ error: 'Você só pode iniciar viagens programadas para você.' });
          return;
        }
        if (msg.startsWith('START_KM_REQUIRED:')) {
          res.status(400).json({ error: msg.slice('START_KM_REQUIRED:'.length) });
          return;
        }
        if (msg.startsWith('ASSUME_BLOCKED:')) {
          res.status(409).json({ error: msg.slice('ASSUME_BLOCKED:'.length) });
          return;
        }
        res.status(500).json({ error: 'Erro ao iniciar viagem programada.' });
      }
    }
  );

  // Driver requests schedule adjustment from admin
  app.post(
    '/api/driver/trips/:id/request-adjustment',
    requireAuth,
    requireRole(['MOTORISTA']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const tripId = cleanStr(req.params.id, 80);
      const reason = cleanStr(req.body?.reason, 500);
      if (reason.length < 3) {
        res.status(400).json({ error: 'Descreva brevemente o motivo da solicitação de ajuste.' });
        return;
      }

      try {
        const updatedTrip = await mutateDb((db) => {
          const trip = db.trips.find((t) => t.id === tripId);
          if (!trip) throw new Error('TRIP_NOT_FOUND');
          if (trip.driverId !== actor.driverId) throw new Error('FORBIDDEN_DRIVER');
          if (trip.status !== 'PROGRAMADA' && trip.status !== 'ASSUMIDA') {
            throw new Error('INVALID_STATUS');
          }
          const now = new Date().toISOString();
          trip.adjustmentRequestedAt = now;
          trip.adjustmentRequestReason = reason;
          trip.updatedAt = now;
          appendAuditLog(db, {
            action: 'DRIVER_REQUEST_ADJUSTMENT',
            entityType: 'SCHEDULE',
            entityId: trip.id,
            summary: `Solicitação de ajuste na viagem #${trip.tripNumber} por ${actor.name}: ${reason}`,
            performedBy: actor.id,
            performedByName: actor.name,
          });
          return trip;
        });

        broadcastRealtimeEvent('ADJUSTMENT_REQUESTED', {
          tripId: updatedTrip.id,
          driverId: updatedTrip.driverId,
        });
        res.json(updatedTrip);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'TRIP_NOT_FOUND') {
          res.status(404).json({ error: 'Viagem não encontrada.' });
          return;
        }
        if (msg === 'FORBIDDEN_DRIVER') {
          res.status(403).json({ error: 'Você só pode solicitar ajustes nas suas próprias viagens.' });
          return;
        }
        if (msg === 'INVALID_STATUS') {
          res.status(409).json({ error: 'Só é possível solicitar ajuste antes de iniciar a saída.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao enviar solicitação de ajuste.' });
      }
    }
  );

  // Driver updates own avatar photo
  app.patch(
    '/api/driver/profile',
    requireAuth,
    requireRole(['MOTORISTA']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const rawAvatar = req.body?.avatarUrl;
      const clearAvatar = rawAvatar === null || rawAvatar === '';
      const validAvatar = clearAvatar ? undefined : cleanPhotoDataUrl(rawAvatar);
      if (!clearAvatar && rawAvatar !== undefined && !validAvatar) {
        res.status(400).json({ error: 'Formato de imagem inválido (use JPG, PNG ou WebP até 500 KB).' });
        return;
      }

      const result = await mutateDb((db) => {
        const usr = db.users.find((u) => u.id === actor.id);
        const drv = actor.driverId ? db.drivers.find((d) => d.id === actor.driverId) : undefined;
        if (usr && rawAvatar !== undefined) {
          usr.avatarUrl = clearAvatar ? undefined : validAvatar;
        }
        if (drv && rawAvatar !== undefined) {
          drv.avatarUrl = clearAvatar ? undefined : validAvatar;
          drv.updatedAt = new Date().toISOString();
        }
        return {
          user: usr ? sanitizeUser(usr) : actor,
          driver: drv ?? null,
        };
      });

      broadcastRealtimeEvent('ENTITY_UPDATED', { entityType: 'DRIVER' });
      res.json(result);
    }
  );

  app.post(
    '/api/driver/trips/:id/advance',
    requireAuth,
    requireRole(['MOTORISTA', 'ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const tripId = cleanStr(req.params.id, 80);
      const step = cleanStr(req.body?.step, 40) as TripStepKey;
      const startKm = req.body?.startKm;
      const endKm = req.body?.endKm;
      const kmDriven = cleanOptionalNum(req.body?.kmDriven);
      const notes = cleanStr(req.body?.notes, 500) || undefined;
      const clientEventId = cleanStr(req.body?.clientEventId, 100) || undefined;
      const nowIso = new Date().toISOString();
      const gps = cleanGps(req.body?.gps, nowIso);

      if (!VALID_STEP_KEYS.includes(step)) {
        res.status(400).json({ error: 'Etapa operacional inválida.' });
        return;
      }

      try {
        const updatedTrip = await mutateDb((db) =>
          applyStepAdvanceTrip(db, actor, {
            tripId,
            step,
            startKm,
            endKm,
            kmDriven,
            notes,
            gps,
            clientEventId,
          })
        );
        broadcastRealtimeEvent('TRIP_UPDATED', {
          tripId: updatedTrip.id,
          driverId: updatedTrip.driverId,
          status: updatedTrip.status,
          step,
        });
        res.json(updatedTrip);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'TRIP_NOT_FOUND') {
          res.status(404).json({ error: 'Viagem não encontrada.' });
          return;
        }
        if (msg === 'FORBIDDEN_DRIVER') {
          res.status(403).json({ error: 'Você só pode registrar etapas nas suas próprias viagens.' });
          return;
        }
        if (msg === 'GPS_REQUIRED') {
          res.status(400).json({
            error: 'A localização GPS é obrigatória para registrar esta etapa. Habilite o GPS e tente novamente.',
          });
          return;
        }
        if (msg.startsWith('START_KM_REQUIRED:')) {
          res.status(400).json({ error: msg.slice('START_KM_REQUIRED:'.length) });
          return;
        }
        if (msg.startsWith('END_KM_INVALID:')) {
          res.status(400).json({ error: msg.slice('END_KM_INVALID:'.length) });
          return;
        }
        if (msg.startsWith('TIMEOFF_BLOCKED:')) {
          res.status(409).json({ error: msg.slice('TIMEOFF_BLOCKED:'.length) });
          return;
        }
        if (msg.startsWith('SEQUENCE_ERROR:')) {
          res.status(409).json({ error: msg.slice('SEQUENCE_ERROR:'.length) });
          return;
        }
        res.status(500).json({ error: 'Erro ao registrar etapa da viagem.' });
      }
    }
  );

  app.post(
    '/api/driver/trips/sync-batch',
    requireAuth,
    requireRole(['MOTORISTA', 'ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const actions = Array.isArray(req.body?.actions) ? req.body.actions : [];
      if (actions.length === 0) {
        res.json({ syncedIds: [], failed: [] });
        return;
      }

      const result = await mutateDb((db) => {
        const syncedIds: string[] = [];
        const failed: Array<{ clientEventId: string; error: string }> = [];
        const resolvedTripIds = new Map<string, string>();

        for (const raw of actions.slice(0, 50)) {
          if (!raw || typeof raw !== 'object') continue;
          const act = raw as Record<string, unknown>;
          const clientEventId = cleanStr(act.clientEventId, 100);
          const kind = cleanStr(act.kind, 40);
          if (!clientEventId || !kind) continue;

          try {
            const nowIso = new Date().toISOString();
            const gps = cleanGps(act.gps, nowIso);

            if (kind === 'START_TRIP') {
              if (actor.role === 'MOTORISTA') {
                throw new Error('Motoristas não podem criar viagens por conta própria.');
              }
              const targetDriverId = cleanStr(act.driverId, 80);
              if (!targetDriverId) throw new Error('Motorista não informado.');
              const trip = applyStepStartTrip(db, actor, {
                driverId: targetDriverId,
                factoryId: cleanStr(act.factoryId, 80),
                vehicleId: cleanStr(act.vehicleId, 80),
                startKm: cleanOptionalNum(act.startKm),
                notes: cleanStr(act.notes, 500) || undefined,
                gps,
                clientEventId,
              });
              if (typeof act.localTripId === 'string') {
                resolvedTripIds.set(act.localTripId, trip.id);
              }
              syncedIds.push(clientEventId);
            } else if (kind === 'ASSUME_TRIP') {
              const rawTripId = cleanStr(act.tripId, 80);
              const tripId = resolvedTripIds.get(rawTripId) || rawTripId;
              applyStepAssumeTrip(db, actor, {
                tripId,
                startKm: act.startKm,
                gps,
                clientEventId,
              });
              syncedIds.push(clientEventId);
            } else if (kind === 'ADVANCE_STEP') {
              const rawTripId = cleanStr(act.tripId, 80);
              const tripId = resolvedTripIds.get(rawTripId) || rawTripId;
              const step = cleanStr(act.step, 40) as TripStepKey;
              if (!VALID_STEP_KEYS.includes(step)) throw new Error('Etapa inválida.');
              applyStepAdvanceTrip(db, actor, {
                tripId,
                step,
                startKm: act.startKm,
                endKm: act.endKm,
                kmDriven: cleanOptionalNum(act.kmDriven),
                notes: cleanStr(act.notes, 500) || undefined,
                gps,
                clientEventId,
              });
              syncedIds.push(clientEventId);
            } else if (kind === 'CREATE_OCCURRENCE') {
              const rawTripId = cleanStr(act.tripId, 80);
              const tripId = resolvedTripIds.get(rawTripId) || rawTripId;
              const trip = db.trips.find((t) => t.id === tripId);
              if (!trip) throw new Error('Viagem não encontrada.');
              if (actor.role === 'MOTORISTA' && trip.driverId !== actor.driverId) {
                throw new Error('Sem permissão para esta viagem.');
              }
              if (db.occurrences.some((o) => o.id === `occ-${clientEventId}`)) {
                syncedIds.push(clientEventId);
                continue;
              }
              const occType: OccurrenceType = VALID_OCCURRENCE_TYPES.includes(act.type as OccurrenceType)
                ? (act.type as OccurrenceType)
                : 'OUTROS';
              const description = cleanStr(act.description, 1000);
              if (!description) throw new Error('Descrição obrigatória.');
              const occ: Occurrence = {
                id: `occ-${clientEventId}`,
                tripId: trip.id,
                tripNumber: trip.tripNumber,
                driverId: trip.driverId,
                driverCode: trip.driverCode,
                driverName: trip.driverName,
                vehicleId: trip.vehicleId,
                vehiclePlate: trip.vehiclePlate,
                factoryId: trip.factoryId,
                factoryCode: trip.factoryCode,
                factoryName: trip.factoryName,
                date: nowIso,
                type: occType,
                description,
                photoDataUrl: cleanPhotoDataUrl(act.photoDataUrl),
                gps,
                stepAtOccurrence: VALID_STEP_KEYS.includes(act.stepAtOccurrence as TripStepKey)
                  ? (act.stepAtOccurrence as TripStepKey)
                  : undefined,
                registeredBy: actor.id,
                registeredByName: actor.name,
                createdAt: nowIso,
              };
              db.occurrences.unshift(occ);
              trip.hasOccurrence = true;
              trip.occurrenceSummary = description.slice(0, 120);
              trip.updatedAt = nowIso;
              syncedIds.push(clientEventId);
            }
          } catch (err) {
            const rawMsg = err instanceof Error ? err.message : 'Erro ao sincronizar evento.';
            const cleanMsg = rawMsg.startsWith('SEQUENCE_ERROR:')
              ? rawMsg.slice('SEQUENCE_ERROR:'.length)
              : rawMsg.startsWith('ASSUME_BLOCKED:')
              ? rawMsg.slice('ASSUME_BLOCKED:'.length)
              : rawMsg.startsWith('START_KM_REQUIRED:')
              ? rawMsg.slice('START_KM_REQUIRED:'.length)
              : rawMsg.startsWith('END_KM_INVALID:')
              ? rawMsg.slice('END_KM_INVALID:'.length)
              : rawMsg.startsWith('TIMEOFF_BLOCKED:')
              ? rawMsg.slice('TIMEOFF_BLOCKED:'.length)
              : rawMsg;
            failed.push({ clientEventId, error: cleanMsg });
          }
        }

        return { syncedIds, failed };
      });

      if (result.syncedIds.length > 0) {
        broadcastRealtimeEvent('BATCH_SYNCED', { driverId: actor.driverId });
      }
      res.json(result);
    }
  );

  // === ADMIN SCHEDULING & TIME-OFF (FOLGAS) ===
  app.post(
    '/api/schedules/check-conflicts',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR']),
    (req: AuthenticatedRequest, res: Response) => {
      const db = readDb();
      const report = validateScheduleConflicts({
        tripIdToIgnore: cleanStr(req.body?.tripIdToIgnore, 80) || undefined,
        driverId: cleanStr(req.body?.driverId, 80),
        vehicleId: cleanStr(req.body?.vehicleId, 80),
        scheduledDate: cleanDateKey(req.body?.scheduledDate),
        scheduledTime: cleanTimeKey(req.body?.scheduledTime),
        overrideTimeOff: Boolean(req.body?.overrideTimeOff),
        trips: db.trips,
        timeOffs: db.timeOffs,
        allowSimultaneousDriverTrips: db.settings.allowSimultaneousDriverTrips,
      });
      res.json(report);
    }
  );

  app.post(
    '/api/schedules',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const driverId = cleanStr(req.body?.driverId, 80);
      const factoryId = cleanStr(req.body?.factoryId, 80);
      const vehicleId = cleanStr(req.body?.vehicleId, 80);
      const scheduledDate = cleanDateKey(req.body?.scheduledDate);
      const agendamentoStartTime = cleanTimeKey(req.body?.agendamentoStartTime ?? req.body?.scheduledTime);
      const agendamentoEndTime = cleanTimeKey(req.body?.agendamentoEndTime);
      const scheduledTime = agendamentoStartTime;
      const overrideTimeOff = Boolean(req.body?.overrideTimeOff);
      const startKm = cleanOptionalNum(req.body?.startKm);
      const notes = cleanStr(req.body?.notes, 1000) || undefined;
      const customNumber = cleanStr(req.body?.tripNumber, 40).toUpperCase();

      if (!driverId || !factoryId || !vehicleId || !scheduledDate) {
        res.status(400).json({
          error: 'Selecione motorista, fábrica de destino, veículo e data do agendamento (YYYY-MM-DD).',
        });
        return;
      }

      const windowCheck = validateScheduleTimeWindow(agendamentoStartTime, agendamentoEndTime);
      if (!windowCheck.valid) {
        res.status(400).json({ error: windowCheck.error || 'Janela de agendamento inválida.' });
        return;
      }

      try {
        const created = await mutateDb((db) => {
          const driver = db.drivers.find((d) => d.id === driverId);
          const factory = db.factories.find((f) => f.id === factoryId);
          const vehicle = db.vehicles.find((v) => v.id === vehicleId);

          if (!driver || driver.status !== 'ATIVO') throw new Error('DRIVER_UNAVAILABLE');
          if (!factory || factory.status !== 'ATIVO') throw new Error('FACTORY_UNAVAILABLE');
          if (!vehicle || vehicle.status !== 'ATIVO') throw new Error('VEHICLE_UNAVAILABLE');

          const report = validateScheduleConflicts({
            driverId,
            vehicleId,
            scheduledDate,
            scheduledTime,
            overrideTimeOff,
            trips: db.trips,
            timeOffs: db.timeOffs,
            allowSimultaneousDriverTrips: db.settings.allowSimultaneousDriverTrips,
          });
          if (report.hasBlockingConflict) {
            const firstBlocking = report.conflicts.find((c) => c.severity === 'blocking');
            throw new Error(`CONFLICT:${firstBlocking?.message || 'Conflito operacional detectado.'}`);
          }

          const tripNumber = customNumber || generateNextTripNumber(db);
          if (db.trips.some((t) => t.tripNumber.toUpperCase() === tripNumber)) {
            throw new Error('DUPLICATE_TRIP');
          }

          const now = new Date().toISOString();
          const agendamentoDateTime = agendamentoStartTime
            ? `${scheduledDate}T${agendamentoStartTime}`
            : undefined;
          const trip: Trip = {
            id: `trip-${crypto.randomUUID()}`,
            tripNumber,
            driverId: driver.id,
            driverCode: driver.code,
            driverName: driver.name,
            driverUid: resolveDriverUid(db, driver.id),
            factoryId: factory.id,
            factoryCode: factory.code,
            factoryName: factory.name,
            factoryUf: factory.uf,
            vehicleId: vehicle.id,
            vehiclePlate: vehicle.plate,
            scheduledDate,
            scheduledTime,
            agendamentoStartTime,
            agendamentoEndTime,
            agendamentoDateTime,
            departureDate: `${scheduledDate}T${scheduledTime || '08:00'}`,
            status: 'PROGRAMADA',
            startKm,
            notes,
            overrideTimeOff: overrideTimeOff || undefined,
            originSource: 'ADMIN',
            lastEventAt: now,
            createdBy: req.authUser!.id,
            createdByName: req.authUser!.name,
            createdAt: now,
            updatedAt: now,
          };

          db.trips.unshift(trip);
          appendAuditLog(db, {
            action: 'CREATE_SCHEDULE',
            entityType: 'SCHEDULE',
            entityId: trip.id,
            summary: `Viagem #${trip.tripNumber} programada para ${trip.driverName} em ${scheduledDate}${
              agendamentoStartTime
                ? ` (${agendamentoStartTime}${agendamentoEndTime ? ` às ${agendamentoEndTime}` : ''})`
                : ''
            } (${trip.vehiclePlate} → ${trip.factoryName})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return trip;
        });

        broadcastRealtimeEvent('SCHEDULE_CREATED', { tripId: created.id, driverId: created.driverId });
        res.status(201).json(created);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.startsWith('CONFLICT:')) {
          res.status(409).json({ error: msg.slice('CONFLICT:'.length) });
          return;
        }
        if (msg === 'DUPLICATE_TRIP') {
          res.status(409).json({ error: 'Já existe uma viagem com este número.' });
          return;
        }
        if (msg === 'DRIVER_UNAVAILABLE' || msg === 'FACTORY_UNAVAILABLE' || msg === 'VEHICLE_UNAVAILABLE') {
          res.status(400).json({ error: 'Motorista, fábrica ou veículo inativo/não encontrado.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao programar viagem.' });
      }
    }
  );

  app.patch(
    '/api/schedules/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = cleanStr(req.params.id, 80);

      try {
        const updated = await mutateDb((db) => {
          const trip = db.trips.find((t) => t.id === id);
          if (!trip) return null;
          if (trip.status === 'CONCLUIDA') {
            throw new Error('CANNOT_RESCHEDULE_COMPLETED');
          }

          const nextStatus: TripStatus =
            req.body?.status && VALID_TRIP_STATUS.includes(req.body.status) ? req.body.status : trip.status;

          if (nextStatus === 'CANCELADA') {
            trip.status = 'CANCELADA';
            if (req.body?.notes !== undefined) {
              trip.notes = cleanStr(req.body.notes, 1000) || undefined;
            }
            trip.adjustmentRequestedAt = undefined;
            trip.adjustmentRequestReason = undefined;
            trip.updatedAt = new Date().toISOString();
            appendAuditLog(db, {
              action: 'CANCEL_SCHEDULE',
              entityType: 'SCHEDULE',
              entityId: trip.id,
              summary: `Programação da viagem #${trip.tripNumber} cancelada por ${req.authUser!.name}`,
              performedBy: req.authUser!.id,
              performedByName: req.authUser!.name,
            });
            return trip;
          }

          const nextDriverId = req.body?.driverId !== undefined ? cleanStr(req.body.driverId, 80) : trip.driverId;
          const nextFactoryId = req.body?.factoryId !== undefined ? cleanStr(req.body.factoryId, 80) : trip.factoryId;
          const nextVehicleId = req.body?.vehicleId !== undefined ? cleanStr(req.body.vehicleId, 80) : trip.vehicleId;
          const nextDate =
            req.body?.scheduledDate !== undefined
              ? cleanDateKey(req.body.scheduledDate)
              : trip.scheduledDate || trip.departureDate.slice(0, 10);
          const nextStartTime =
            req.body?.agendamentoStartTime !== undefined
              ? cleanTimeKey(req.body.agendamentoStartTime)
              : req.body?.scheduledTime !== undefined
              ? cleanTimeKey(req.body.scheduledTime)
              : trip.agendamentoStartTime || trip.scheduledTime;
          const nextEndTime =
            req.body?.agendamentoEndTime !== undefined
              ? cleanTimeKey(req.body.agendamentoEndTime)
              : trip.agendamentoEndTime;
          const nextTime = nextStartTime;
          const nextOverride =
            req.body?.overrideTimeOff !== undefined ? Boolean(req.body.overrideTimeOff) : Boolean(trip.overrideTimeOff);

          if (!nextDate) throw new Error('INVALID_DATE');
          const windowCheck = validateScheduleTimeWindow(nextStartTime, nextEndTime);
          if (!windowCheck.valid) {
            throw new Error(`WINDOW_ERROR:${windowCheck.error || 'Horário inválido.'}`);
          }

          const driver = db.drivers.find((d) => d.id === nextDriverId);
          const factory = db.factories.find((f) => f.id === nextFactoryId);
          const vehicle = db.vehicles.find((v) => v.id === nextVehicleId);
          if (!driver || !factory || !vehicle) throw new Error('INVALID_REFERENCE');

          const report = validateScheduleConflicts({
            tripIdToIgnore: trip.id,
            driverId: nextDriverId,
            vehicleId: nextVehicleId,
            scheduledDate: nextDate,
            scheduledTime: nextTime,
            overrideTimeOff: nextOverride,
            trips: db.trips,
            timeOffs: db.timeOffs,
            allowSimultaneousDriverTrips: db.settings.allowSimultaneousDriverTrips,
          });
          if (report.hasBlockingConflict) {
            const firstBlocking = report.conflicts.find((c) => c.severity === 'blocking');
            throw new Error(`CONFLICT:${firstBlocking?.message || 'Conflito operacional detectado.'}`);
          }

          trip.driverId = driver.id;
          trip.driverCode = driver.code;
          trip.driverName = driver.name;
          trip.driverUid = resolveDriverUid(db, driver.id);
          trip.factoryId = factory.id;
          trip.factoryCode = factory.code;
          trip.factoryName = factory.name;
          trip.factoryUf = factory.uf;
          trip.vehicleId = vehicle.id;
          trip.vehiclePlate = vehicle.plate;
          trip.scheduledDate = nextDate;
          trip.scheduledTime = nextTime;
          trip.agendamentoStartTime = nextStartTime;
          trip.agendamentoEndTime = nextEndTime;
          trip.agendamentoDateTime = nextStartTime ? `${nextDate}T${nextStartTime}` : undefined;
          if (trip.status === 'PROGRAMADA' || trip.status === 'ASSUMIDA') {
            trip.departureDate = `${nextDate}T${nextTime || '08:00'}`;
          }
          trip.overrideTimeOff = nextOverride || undefined;
          if (req.body?.startKm !== undefined) {
            trip.startKm = cleanOptionalNum(req.body.startKm);
          }
          if (req.body?.notes !== undefined) {
            trip.notes = cleanStr(req.body.notes, 1000) || undefined;
          }
          if (req.body?.status && VALID_TRIP_STATUS.includes(req.body.status)) {
            trip.status = req.body.status;
          }
          if (req.body?.clearAdjustmentRequest || req.body?.scheduledDate || req.body?.driverId || req.body?.vehicleId) {
            trip.adjustmentRequestedAt = undefined;
            trip.adjustmentRequestReason = undefined;
          }
          trip.updatedAt = new Date().toISOString();

          appendAuditLog(db, {
            action: 'UPDATE_SCHEDULE',
            entityType: 'SCHEDULE',
            entityId: trip.id,
            summary: `Programação da viagem #${trip.tripNumber} atualizada (${trip.driverName}, ${nextDate}${
              nextStartTime ? ` ${nextStartTime}${nextEndTime ? ` às ${nextEndTime}` : ''}` : ''
            }, ${trip.vehiclePlate})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return trip;
        });

        if (!updated) {
          res.status(404).json({ error: 'Programação não encontrada.' });
          return;
        }
        broadcastRealtimeEvent('SCHEDULE_UPDATED', { tripId: updated.id, driverId: updated.driverId });
        res.json(updated);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.startsWith('WINDOW_ERROR:')) {
          res.status(400).json({ error: msg.slice('WINDOW_ERROR:'.length) });
          return;
        }
        if (msg.startsWith('CONFLICT:')) {
          res.status(409).json({ error: msg.slice('CONFLICT:'.length) });
          return;
        }
        if (msg === 'CANNOT_RESCHEDULE_COMPLETED') {
          res.status(409).json({ error: 'Viagens concluídas não podem ser reprogramadas.' });
          return;
        }
        res.status(400).json({ error: 'Erro ao atualizar programação da viagem.' });
      }
    }
  );

  app.post(
    '/api/time-offs',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const driverId = cleanStr(req.body?.driverId, 80);
      const date = cleanDateKey(req.body?.date);
      const endDateRaw = cleanDateKey(req.body?.endDate);
      const endDate = endDateRaw && endDateRaw >= date ? endDateRaw : undefined;
      const status: TimeOffStatus = VALID_TIME_OFF_STATUS.includes(req.body?.status)
        ? req.body.status
        : 'PROGRAMADA';
      const reason = cleanStr(req.body?.reason, 300) || undefined;
      const notes = cleanStr(req.body?.notes, 500) || undefined;

      if (!driverId || !date) {
        res.status(400).json({ error: 'Selecione o motorista e a data da folga (YYYY-MM-DD).' });
        return;
      }

      try {
        const created = await mutateDb((db) => {
          const driver = db.drivers.find((d) => d.id === driverId);
          if (!driver) throw new Error('DRIVER_NOT_FOUND');

          const conflicts = validateTimeOffConflicts({
            driverId,
            date,
            endDate,
            status,
            trips: db.trips,
          });
          const blocking = conflicts.find((c) => c.severity === 'blocking');
          if (blocking) {
            throw new Error(`CONFLICT:${blocking.message}`);
          }

          const now = new Date().toISOString();
          const tf: DriverTimeOff = {
            id: `folga-${crypto.randomUUID()}`,
            driverId: driver.id,
            driverCode: driver.code,
            driverName: driver.name,
            driverUid: resolveDriverUid(db, driver.id),
            date,
            endDate,
            status,
            reason,
            notes,
            createdBy: req.authUser!.id,
            createdByName: req.authUser!.name,
            createdAt: now,
            updatedAt: now,
          };

          db.timeOffs.unshift(tf);
          appendAuditLog(db, {
            action: 'CREATE_TIMEOFF',
            entityType: 'TIMEOFF',
            entityId: tf.id,
            summary: `Folga (${tf.status}) programada para ${tf.driverName} em ${tf.date}${tf.endDate ? ` até ${tf.endDate}` : ''}`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return { timeOff: tf, conflicts };
        });

        broadcastRealtimeEvent('TIMEOFF_UPDATED', { driverId: created.timeOff.driverId });
        res.status(201).json(created);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'DRIVER_NOT_FOUND') {
          res.status(400).json({ error: 'Motorista não encontrado.' });
          return;
        }
        if (msg.startsWith('CONFLICT:')) {
          res.status(409).json({ error: msg.slice('CONFLICT:'.length) });
          return;
        }
        res.status(500).json({ error: 'Erro ao programar folga.' });
      }
    }
  );

  app.patch(
    '/api/time-offs/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = cleanStr(req.params.id, 80);

      try {
        const updated = await mutateDb((db) => {
          const tf = db.timeOffs.find((item) => item.id === id);
          if (!tf) return null;

          const nextDate = req.body?.date !== undefined ? cleanDateKey(req.body.date) : tf.date;
          if (!nextDate) throw new Error('INVALID_DATE');
          const nextEndRaw = req.body?.endDate !== undefined ? cleanDateKey(req.body.endDate) : tf.endDate;
          const nextEnd = nextEndRaw && nextEndRaw >= nextDate ? nextEndRaw : undefined;
          const nextStatus: TimeOffStatus =
            req.body?.status && VALID_TIME_OFF_STATUS.includes(req.body.status)
              ? req.body.status
              : tf.status;
          const nextDriverId = req.body?.driverId !== undefined ? cleanStr(req.body.driverId, 80) : tf.driverId;
          const driver = db.drivers.find((d) => d.id === nextDriverId);
          if (!driver) throw new Error('DRIVER_NOT_FOUND');

          const conflicts = validateTimeOffConflicts({
            driverId: driver.id,
            date: nextDate,
            endDate: nextEnd,
            status: nextStatus,
            trips: db.trips,
          });
          const blocking = conflicts.find((c) => c.severity === 'blocking');
          if (blocking) {
            throw new Error(`CONFLICT:${blocking.message}`);
          }

          tf.driverId = driver.id;
          tf.driverCode = driver.code;
          tf.driverName = driver.name;
          tf.driverUid = resolveDriverUid(db, driver.id);
          tf.date = nextDate;
          tf.endDate = nextEnd;
          tf.status = nextStatus;
          if (req.body?.reason !== undefined) tf.reason = cleanStr(req.body.reason, 300) || undefined;
          if (req.body?.notes !== undefined) tf.notes = cleanStr(req.body.notes, 500) || undefined;
          tf.updatedAt = new Date().toISOString();

          appendAuditLog(db, {
            action: 'UPDATE_TIMEOFF',
            entityType: 'TIMEOFF',
            entityId: tf.id,
            summary: `Folga de ${tf.driverName} (${tf.date}) atualizada para ${tf.status}`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return { timeOff: tf, conflicts };
        });

        if (!updated) {
          res.status(404).json({ error: 'Registro de folga não encontrado.' });
          return;
        }
        broadcastRealtimeEvent('TIMEOFF_UPDATED', { driverId: updated.timeOff.driverId });
        res.json(updated);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.startsWith('CONFLICT:')) {
          res.status(409).json({ error: msg.slice('CONFLICT:'.length) });
          return;
        }
        res.status(400).json({ error: 'Erro ao atualizar folga.' });
      }
    }
  );

  app.delete(
    '/api/time-offs/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = cleanStr(req.params.id, 80);
      const removed = await mutateDb((db) => {
        const idx = db.timeOffs.findIndex((item) => item.id === id);
        if (idx === -1) return null;
        const [item] = db.timeOffs.splice(idx, 1);
        appendAuditLog(db, {
          action: 'DELETE_TIMEOFF',
          entityType: 'TIMEOFF',
          entityId: item.id,
          summary: `Folga de ${item.driverName} (${item.date}) removida`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return item;
      });
      if (!removed) {
        res.status(404).json({ error: 'Folga não encontrada.' });
        return;
      }
      broadcastRealtimeEvent('TIMEOFF_UPDATED', { driverId: removed.driverId });
      res.json({ ok: true });
    }
  );

  // === FACTORIES ===
  app.post(
    '/api/factories',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const code = cleanStr(req.body?.code, 30).toUpperCase();
      const name = cleanStr(req.body?.name, 120).toUpperCase();
      const uf = cleanStr(req.body?.uf, 2).toUpperCase();
      const notes = cleanStr(req.body?.notes, 500);
      const status: EntityStatus = VALID_ENTITY_STATUS.includes(req.body?.status)
        ? req.body.status
        : 'ATIVO';

      if (!code || !name || uf.length !== 2) {
        res.status(400).json({ error: 'Código, nome e UF (2 letras) são obrigatórios.' });
        return;
      }

      try {
        const created = await mutateDb((db) => {
          if (db.factories.some((f) => f.code.toUpperCase() === code || f.id.toUpperCase() === code)) {
            throw new Error('DUPLICATE_CODE');
          }
          const now = new Date().toISOString();
          const factory: Factory = {
            id: code,
            code,
            name,
            uf,
            status,
            notes,
            createdAt: now,
            updatedAt: now,
          };
          db.factories.push(factory);
          appendAuditLog(db, {
            action: 'CREATE_FACTORY',
            entityType: 'FACTORY',
            entityId: factory.id,
            summary: `Fábrica cadastrada: ${factory.code} - ${factory.name}/${factory.uf}`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return factory;
        });
        broadcastRealtimeEvent('ENTITY_UPDATED', { entityType: 'FACTORY' });
        res.status(201).json(created);
      } catch (err) {
        if (err instanceof Error && err.message === 'DUPLICATE_CODE') {
          res.status(409).json({ error: 'Já existe uma fábrica cadastrada com este código.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao cadastrar fábrica.' });
      }
    }
  );

  app.patch(
    '/api/factories/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;
      const name = req.body?.name !== undefined ? cleanStr(req.body.name, 120).toUpperCase() : undefined;
      const uf = req.body?.uf !== undefined ? cleanStr(req.body.uf, 2).toUpperCase() : undefined;
      const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 500) : undefined;
      const status = req.body?.status;

      if (uf !== undefined && uf.length !== 2) {
        res.status(400).json({ error: 'UF deve conter exatamente 2 caracteres.' });
        return;
      }
      if (status !== undefined && !VALID_ENTITY_STATUS.includes(status)) {
        res.status(400).json({ error: 'Status inválido.' });
        return;
      }

      const updated = await mutateDb((db) => {
        const target = db.factories.find((f) => f.id === id);
        if (!target) return null;
        if (name) target.name = name;
        if (uf) target.uf = uf;
        if (notes !== undefined) target.notes = notes;
        if (status) target.status = status;
        target.updatedAt = new Date().toISOString();

        for (const t of db.trips) {
          if (t.factoryId === target.id) {
            t.factoryName = target.name;
            t.factoryUf = target.uf;
          }
        }
        for (const o of db.occurrences) {
          if (o.factoryId === target.id) {
            o.factoryName = target.name;
          }
        }

        appendAuditLog(db, {
          action: 'UPDATE_FACTORY',
          entityType: 'FACTORY',
          entityId: target.id,
          summary: `Fábrica atualizada: ${target.code} - ${target.name} (${target.status})`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return target;
      });

      if (!updated) {
        res.status(404).json({ error: 'Fábrica não encontrada.' });
        return;
      }
      broadcastRealtimeEvent('ENTITY_UPDATED', { entityType: 'FACTORY' });
      res.json(updated);
    }
  );

  // === DRIVERS ===
  app.post(
    '/api/drivers',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const code = cleanStr(req.body?.code, 30).toUpperCase();
      const name = cleanStr(req.body?.name, 140).toUpperCase();
      const notes = cleanStr(req.body?.notes, 500);
      const avatarUrl = cleanPhotoDataUrl(req.body?.avatarUrl);
      const status: EntityStatus = VALID_ENTITY_STATUS.includes(req.body?.status)
        ? req.body.status
        : 'ATIVO';

      if (!code || !name) {
        res.status(400).json({ error: 'Código e nome do motorista são obrigatórios.' });
        return;
      }

      try {
        const created = await mutateDb((db) => {
          if (db.drivers.some((d) => d.code.toUpperCase() === code)) {
            throw new Error('DUPLICATE_CODE');
          }
          const now = new Date().toISOString();
          const driver: Driver = {
            id: `drv-${code}`,
            code,
            name,
            status,
            avatarUrl,
            notes,
            createdAt: now,
            updatedAt: now,
          };
          db.drivers.push(driver);
          appendAuditLog(db, {
            action: 'CREATE_DRIVER',
            entityType: 'DRIVER',
            entityId: driver.id,
            summary: `Motorista cadastrado: ${driver.code} - ${driver.name}`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return driver;
        });
        broadcastRealtimeEvent('ENTITY_UPDATED', { entityType: 'DRIVER' });
        res.status(201).json(created);
      } catch (err) {
        if (err instanceof Error && err.message === 'DUPLICATE_CODE') {
          res.status(409).json({ error: 'Já existe um motorista cadastrado com este código.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao cadastrar motorista.' });
      }
    }
  );

  app.patch(
    '/api/drivers/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;
      const name = req.body?.name !== undefined ? cleanStr(req.body.name, 140).toUpperCase() : undefined;
      const code = req.body?.code !== undefined ? cleanStr(req.body.code, 30).toUpperCase() : undefined;
      const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 500) : undefined;
      const status = req.body?.status;
      const rawAvatar = req.body?.avatarUrl;
      const clearAvatar = rawAvatar === null || rawAvatar === '';
      const validAvatar = clearAvatar ? undefined : cleanPhotoDataUrl(rawAvatar);

      if (status !== undefined && !VALID_ENTITY_STATUS.includes(status)) {
        res.status(400).json({ error: 'Status inválido.' });
        return;
      }

      try {
        const updated = await mutateDb((db) => {
          const target = db.drivers.find((d) => d.id === id);
          if (!target) return null;
          if (code && code !== target.code) {
            if (db.drivers.some((d) => d.id !== id && d.code.toUpperCase() === code)) {
              throw new Error('DUPLICATE_CODE');
            }
            target.code = code;
          }
          if (name) target.name = name;
          if (notes !== undefined) target.notes = notes;
          if (status) target.status = status;
          if (rawAvatar !== undefined) {
            target.avatarUrl = clearAvatar ? undefined : validAvatar;
          }
          target.updatedAt = new Date().toISOString();

          for (const t of db.trips) {
            if (t.driverId === target.id) {
              t.driverCode = target.code;
              t.driverName = target.name;
            }
          }
          for (const tf of db.timeOffs) {
            if (tf.driverId === target.id) {
              tf.driverCode = target.code;
              tf.driverName = target.name;
            }
          }
          for (const o of db.occurrences) {
            if (o.driverId === target.id) {
              o.driverCode = target.code;
              o.driverName = target.name;
            }
          }
          for (const u of db.users) {
            if (u.driverId === target.id) {
              u.driverCode = target.code;
              if (rawAvatar !== undefined) {
                u.avatarUrl = clearAvatar ? undefined : validAvatar;
              }
            }
          }

          appendAuditLog(db, {
            action: 'UPDATE_DRIVER',
            entityType: 'DRIVER',
            entityId: target.id,
            summary: `Motorista atualizado: ${target.code} - ${target.name} (${target.status})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return target;
        });

        if (!updated) {
          res.status(404).json({ error: 'Motorista não encontrado.' });
          return;
        }
        broadcastRealtimeEvent('ENTITY_UPDATED', { entityType: 'DRIVER' });
        res.json(updated);
      } catch (err) {
        if (err instanceof Error && err.message === 'DUPLICATE_CODE') {
          res.status(409).json({ error: 'Código já utilizado por outro motorista.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao atualizar motorista.' });
      }
    }
  );

  // === VEHICLES ===
  app.post(
    '/api/vehicles',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const plate = cleanStr(req.body?.plate, 16).toUpperCase().replace(/[^A-Z0-9-]/g, '');
      const model = cleanStr(req.body?.model, 100);
      const notes = cleanStr(req.body?.notes, 500);
      const status: EntityStatus = VALID_ENTITY_STATUS.includes(req.body?.status)
        ? req.body.status
        : 'ATIVO';

      if (plate.length < 7) {
        res.status(400).json({ error: 'Placa válida é obrigatória (mínimo 7 caracteres).' });
        return;
      }

      try {
        const created = await mutateDb((db) => {
          if (db.vehicles.some((v) => v.plate.toUpperCase() === plate)) {
            throw new Error('DUPLICATE_PLATE');
          }
          const now = new Date().toISOString();
          const vehicle: Vehicle = {
            id: `veh-${plate}`,
            plate,
            model: model || 'Carreta Rodoviária',
            status,
            notes,
            createdAt: now,
            updatedAt: now,
          };
          db.vehicles.push(vehicle);
          appendAuditLog(db, {
            action: 'CREATE_VEHICLE',
            entityType: 'VEHICLE',
            entityId: vehicle.id,
            summary: `Veículo cadastrado: ${vehicle.plate}`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return vehicle;
        });
        broadcastRealtimeEvent('ENTITY_UPDATED', { entityType: 'VEHICLE' });
        res.status(201).json(created);
      } catch (err) {
        if (err instanceof Error && err.message === 'DUPLICATE_PLATE') {
          res.status(409).json({ error: 'Já existe um veículo cadastrado com esta placa.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao cadastrar veículo.' });
      }
    }
  );

  app.patch(
    '/api/vehicles/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;
      const plate =
        req.body?.plate !== undefined
          ? cleanStr(req.body.plate, 16).toUpperCase().replace(/[^A-Z0-9-]/g, '')
          : undefined;
      const model = req.body?.model !== undefined ? cleanStr(req.body.model, 100) : undefined;
      const notes = req.body?.notes !== undefined ? cleanStr(req.body.notes, 500) : undefined;
      const status = req.body?.status;

      if (plate !== undefined && plate.length < 7) {
        res.status(400).json({ error: 'Placa inválida.' });
        return;
      }
      if (status !== undefined && !VALID_ENTITY_STATUS.includes(status)) {
        res.status(400).json({ error: 'Status inválido.' });
        return;
      }

      try {
        const updated = await mutateDb((db) => {
          const target = db.vehicles.find((v) => v.id === id);
          if (!target) return null;
          if (plate && plate !== target.plate) {
            if (db.vehicles.some((v) => v.id !== id && v.plate.toUpperCase() === plate)) {
              throw new Error('DUPLICATE_PLATE');
            }
            target.plate = plate;
          }
          if (model !== undefined) target.model = model;
          if (notes !== undefined) target.notes = notes;
          if (status) target.status = status;
          target.updatedAt = new Date().toISOString();

          for (const t of db.trips) {
            if (t.vehicleId === target.id) t.vehiclePlate = target.plate;
          }
          for (const o of db.occurrences) {
            if (o.vehicleId === target.id) o.vehiclePlate = target.plate;
          }

          appendAuditLog(db, {
            action: 'UPDATE_VEHICLE',
            entityType: 'VEHICLE',
            entityId: target.id,
            summary: `Veículo atualizado: ${target.plate} (${target.status})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return target;
        });

        if (!updated) {
          res.status(404).json({ error: 'Veículo não encontrado.' });
          return;
        }
        broadcastRealtimeEvent('ENTITY_UPDATED', { entityType: 'VEHICLE' });
        res.json(updated);
      } catch (err) {
        if (err instanceof Error && err.message === 'DUPLICATE_PLATE') {
          res.status(409).json({ error: 'Placa já utilizada por outro veículo.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao atualizar veículo.' });
      }
    }
  );

  // === TRIPS (ADMIN / OPERATOR) ===
  app.post(
    '/api/trips',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const rawOrderNumbers = Array.isArray(req.body?.orderNumbers)
        ? req.body.orderNumbers.map((s: unknown) => cleanStr(s, 80)).filter(Boolean)
        : [];
      const orderNumbers: string[] = Array.from(new Set(rawOrderNumbers));
      let tripNumber = cleanStr(req.body?.tripNumber, 80).toUpperCase();
      if (!tripNumber && orderNumbers.length > 0) {
        tripNumber = orderNumbers.join(', ').slice(0, 80).toUpperCase();
      }
      const driverId = cleanStr(req.body?.driverId, 80);
      const factoryId = cleanStr(req.body?.factoryId, 80);
      const vehicleId = cleanStr(req.body?.vehicleId, 80);
      const rawScheduledDate =
        cleanDateKey(req.body?.scheduledDate) ||
        cleanDateKey(cleanStr(req.body?.agendamentoDateTime, 40).slice(0, 10)) ||
        cleanDateKey(req.body?.puxadaDate);
      const agendamentoStartTime = cleanTimeKey(req.body?.agendamentoStartTime ?? req.body?.scheduledTime) ||
        (cleanStr(req.body?.agendamentoDateTime, 40).match(/T(\d{2}:\d{2})/)?.[1] || undefined);
      const agendamentoEndTime = cleanTimeKey(req.body?.agendamentoEndTime);

      const windowCheck = validateScheduleTimeWindow(agendamentoStartTime, agendamentoEndTime);
      if (!windowCheck.valid) {
        res.status(400).json({ error: windowCheck.error || 'Horário de agendamento inválido.' });
        return;
      }

      const scheduledDate = rawScheduledDate || undefined;
      const scheduledTime = agendamentoStartTime;
      const agendamentoDateTime =
        cleanStr(req.body?.agendamentoDateTime, 40) ||
        (scheduledDate && agendamentoStartTime ? `${scheduledDate}T${agendamentoStartTime}` : undefined);

      const explicitDepartureDate = cleanStr(req.body?.departureDate, 40);
      const departureDate =
        explicitDepartureDate ||
        (scheduledDate ? `${scheduledDate}T${agendamentoStartTime || '08:00'}` : '');
      const arrivalDate = cleanStr(req.body?.arrivalDate, 40) || undefined;
      const status: TripStatus = VALID_TRIP_STATUS.includes(req.body?.status)
        ? req.body.status
        : 'CONCLUIDA';

      const puxadaDate = cleanStr(req.body?.puxadaDate, 30) || undefined;
      const agendamentoImageUrl = cleanStr(req.body?.agendamentoImageUrl, 1000) || undefined;
      const agendamentoStoragePath = cleanStr(req.body?.agendamentoStoragePath, 500) || undefined;
      const produtosImageUrl = cleanStr(req.body?.produtosImageUrl, 1000) || undefined;
      const produtosStoragePath = cleanStr(req.body?.produtosStoragePath, 500) || undefined;

      if (!tripNumber && orderNumbers.length === 0) {
        res.status(400).json({ error: 'Informe ao menos um Número de Pedido para a viagem.' });
        return;
      }
      if (!driverId || !factoryId || !vehicleId || (!scheduledDate && !departureDate)) {
        res.status(400).json({
          error:
            'Preencha os campos obrigatórios: Pedido, Motorista, Fábrica, Veículo e Data do agendamento.',
        });
        return;
      }
      if (status === 'CONCLUIDA' && !arrivalDate) {
        res.status(400).json({
          error: 'Para viagens concluídas, informe a data de chegada à fábrica.',
        });
        return;
      }

      const startKm = cleanOptionalNum(req.body?.startKm);
      const endKm = cleanOptionalNum(req.body?.endKm);
      if (startKm !== undefined && endKm !== undefined && endKm < startKm) {
        res.status(400).json({
          error: `KM final (${endKm}) não pode ser menor que o KM inicial (${startKm}).`,
        });
        return;
      }
      let kmDriven = cleanOptionalNum(req.body?.kmDriven);
      if (kmDriven === undefined && startKm !== undefined && endKm !== undefined && endKm >= startKm) {
        kmDriven = Math.round(endKm - startKm);
      }

      const waitStartDate = cleanStr(req.body?.waitStartDate, 40) || undefined;
      const unloadingStartDate = cleanStr(req.body?.unloadingStartDate, 40) || undefined;
      const unloadingEndDate = cleanStr(req.body?.unloadingEndDate, 40) || undefined;
      const factoryDepartureDate = cleanStr(req.body?.factoryDepartureDate, 40) || undefined;
      const unloadingDate = cleanStr(req.body?.unloadingDate, 40) || unloadingStartDate || undefined;
      const returnDate = cleanStr(req.body?.returnDate, 40) || undefined;
      const endDate = cleanStr(req.body?.endDate, 40) || undefined;

      try {
        const created = await mutateDb((db) => {
          if (db.trips.some((t) => t.tripNumber.toUpperCase() === tripNumber)) {
            throw new Error('DUPLICATE_TRIP');
          }
          const reqFields = db.settings.requiredTripFields ?? [];
          for (const field of reqFields) {
            if (field === 'waitStartDate' && !waitStartDate)
              throw new Error('MISSING_CONFIGURED_FIELD:Início da espera');
            if (field === 'unloadingStartDate' && !unloadingStartDate)
              throw new Error('MISSING_CONFIGURED_FIELD:Início da descarga');
            if (field === 'unloadingEndDate' && !unloadingEndDate)
              throw new Error('MISSING_CONFIGURED_FIELD:Fim da descarga');
            if (field === 'factoryDepartureDate' && !factoryDepartureDate)
              throw new Error('MISSING_CONFIGURED_FIELD:Saída da fábrica');
            if (field === 'returnDate' && !returnDate)
              throw new Error('MISSING_CONFIGURED_FIELD:Data de retorno');
            if (field === 'kmDriven' && kmDriven === undefined)
              throw new Error('MISSING_CONFIGURED_FIELD:Quilometragem percorrida');
          }

          const driver = db.drivers.find((d) => d.id === driverId);
          const factory = db.factories.find((f) => f.id === factoryId);
          const vehicle = db.vehicles.find((v) => v.id === vehicleId);
          if (!driver || !factory || !vehicle) {
            throw new Error('INVALID_REFERENCE');
          }

          const now = new Date().toISOString();
          const trip: Trip = {
            id: `trip-${crypto.randomUUID()}`,
            tripNumber,
            orderNumbers: orderNumbers.length > 0 ? orderNumbers : undefined,
            puxadaDate,
            scheduledDate,
            scheduledTime,
            agendamentoStartTime,
            agendamentoEndTime,
            agendamentoDateTime,
            agendamentoImageUrl,
            agendamentoStoragePath,
            produtosImageUrl,
            produtosStoragePath,
            driverId: driver.id,
            driverCode: driver.code,
            driverName: driver.name,
            driverUid: resolveDriverUid(db, driver.id),
            factoryId: factory.id,
            factoryCode: factory.code,
            factoryName: factory.name,
            factoryUf: factory.uf,
            vehicleId: vehicle.id,
            vehiclePlate: vehicle.plate,
            departureDate: status === 'PROGRAMADA' || status === 'ASSUMIDA' ? (explicitDepartureDate || '') : (departureDate || `${scheduledDate}T08:00`),
            arrivalDate,
            status,
            waitStartDate,
            unloadingStartDate,
            unloadingEndDate,
            factoryDepartureDate,
            unloadingDate,
            returnDate,
            endDate,
            startKm,
            startKmRecordedAt: startKm !== undefined ? now : undefined,
            startKmRecordedBy: startKm !== undefined ? req.authUser!.id : undefined,
            startKmRecordedByName: startKm !== undefined ? req.authUser!.name : undefined,
            endKm,
            endKmRecordedAt: endKm !== undefined ? now : undefined,
            endKmRecordedBy: endKm !== undefined ? req.authUser!.id : undefined,
            endKmRecordedByName: endKm !== undefined ? req.authUser!.name : undefined,
            kmDriven,
            totalDurationHours: cleanOptionalNum(req.body?.totalDurationHours),
            notes: cleanStr(req.body?.notes, 1000) || undefined,
            occurrenceSummary: cleanStr(req.body?.occurrenceSummary, 500) || undefined,
            originSource: 'ADMIN',
            dataOrigin: 'MANUAL',
            lastEventAt: now,
            createdBy: req.authUser!.id,
            createdByName: req.authUser!.name,
            createdAt: now,
            updatedAt: now,
          };

          db.trips.unshift(trip);
          appendAuditLog(db, {
            action: 'CREATE_TRIP',
            entityType: 'TRIP',
            entityId: trip.id,
            summary: `Viagem #${trip.tripNumber} registrada (${trip.driverName} → ${trip.factoryName}, ${trip.vehiclePlate})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return trip;
        });

        broadcastRealtimeEvent('TRIP_CREATED', { tripId: created.id, driverId: created.driverId });
        res.status(201).json(created);
      } catch (err) {
        if (err instanceof Error && err.message === 'DUPLICATE_TRIP') {
          res.status(409).json({ error: 'Já existe uma viagem registrada com este número/ID.' });
          return;
        }
        if (err instanceof Error && err.message.startsWith('MISSING_CONFIGURED_FIELD:')) {
          const label = err.message.split(':')[1] || 'campo obrigatório';
          res
            .status(400)
            .json({ error: `Campo obrigatório nas configurações de KPI não preenchido: ${label}.` });
          return;
        }
        if (err instanceof Error && err.message === 'INVALID_REFERENCE') {
          res.status(400).json({ error: 'Motorista, fábrica ou veículo selecionado não encontrado.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao registrar viagem.' });
      }
    }
  );

  app.patch(
    '/api/trips/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;

      try {
        const updated = await mutateDb((db) => {
          const trip = db.trips.find((t) => t.id === id);
          if (!trip) return null;

          if (req.body?.tripNumber !== undefined) {
            const nextNum = cleanStr(req.body.tripNumber, 80).toUpperCase();
            if (!nextNum) throw new Error('MISSING_FIELDS');
            if (db.trips.some((t) => t.id !== id && t.tripNumber.toUpperCase() === nextNum)) {
              throw new Error('DUPLICATE_TRIP');
            }
            trip.tripNumber = nextNum;
          }

          if (req.body?.orderNumbers !== undefined) {
            const raw = Array.isArray(req.body.orderNumbers)
              ? req.body.orderNumbers.map((s: unknown) => cleanStr(s, 80)).filter(Boolean)
              : [];
            trip.orderNumbers = Array.from(new Set(raw));
            if (!req.body?.tripNumber && trip.orderNumbers.length > 0) {
              trip.tripNumber = trip.orderNumbers.join(', ').slice(0, 80).toUpperCase();
            }
          }
          if (req.body?.scheduledDate !== undefined) {
            trip.scheduledDate = cleanDateKey(req.body.scheduledDate) || undefined;
          }
          if (req.body?.agendamentoStartTime !== undefined) {
            trip.agendamentoStartTime = cleanTimeKey(req.body.agendamentoStartTime);
            trip.scheduledTime = trip.agendamentoStartTime;
          } else if (req.body?.scheduledTime !== undefined) {
            trip.scheduledTime = cleanTimeKey(req.body.scheduledTime);
            trip.agendamentoStartTime = trip.scheduledTime;
          }
          if (req.body?.agendamentoEndTime !== undefined) {
            trip.agendamentoEndTime = cleanTimeKey(req.body.agendamentoEndTime);
          }
          const winCheck = validateScheduleTimeWindow(trip.agendamentoStartTime, trip.agendamentoEndTime);
          if (!winCheck.valid) {
            throw new Error(`WINDOW_ERROR:${winCheck.error || 'Janela de horário inválida.'}`);
          }
          if (req.body?.puxadaDate !== undefined) {
            trip.puxadaDate = cleanStr(req.body.puxadaDate, 30) || undefined;
          }
          if (req.body?.agendamentoDateTime !== undefined) {
            trip.agendamentoDateTime = cleanStr(req.body.agendamentoDateTime, 40) || undefined;
          } else if (trip.scheduledDate && trip.agendamentoStartTime) {
            trip.agendamentoDateTime = `${trip.scheduledDate}T${trip.agendamentoStartTime}`;
          } else if (req.body?.scheduledDate !== undefined || req.body?.agendamentoStartTime !== undefined) {
            trip.agendamentoDateTime = undefined;
          }
          if (req.body?.agendamentoImageUrl !== undefined) {
            trip.agendamentoImageUrl = cleanStr(req.body.agendamentoImageUrl, 1000) || undefined;
          }
          if (req.body?.agendamentoStoragePath !== undefined) {
            trip.agendamentoStoragePath = cleanStr(req.body.agendamentoStoragePath, 500) || undefined;
          }
          if (req.body?.produtosImageUrl !== undefined) {
            trip.produtosImageUrl = cleanStr(req.body.produtosImageUrl, 1000) || undefined;
          }
          if (req.body?.produtosStoragePath !== undefined) {
            trip.produtosStoragePath = cleanStr(req.body.produtosStoragePath, 500) || undefined;
          }

          if (req.body?.driverId !== undefined) {
            const drv = db.drivers.find((d) => d.id === req.body.driverId);
            if (!drv) throw new Error('INVALID_REFERENCE');
            trip.driverId = drv.id;
            trip.driverCode = drv.code;
            trip.driverName = drv.name;
            trip.driverUid = resolveDriverUid(db, drv.id);
          }

          if (req.body?.factoryId !== undefined) {
            const fac = db.factories.find((f) => f.id === req.body.factoryId);
            if (!fac) throw new Error('INVALID_REFERENCE');
            trip.factoryId = fac.id;
            trip.factoryCode = fac.code;
            trip.factoryName = fac.name;
            trip.factoryUf = fac.uf;
          }

          if (req.body?.vehicleId !== undefined) {
            const veh = db.vehicles.find((v) => v.id === req.body.vehicleId);
            if (!veh) throw new Error('INVALID_REFERENCE');
            trip.vehicleId = veh.id;
            trip.vehiclePlate = veh.plate;
          }

          if (req.body?.departureDate !== undefined) {
            const d = cleanStr(req.body.departureDate, 40);
            if (d) {
              trip.departureDate = d;
            } else if (trip.scheduledDate) {
              trip.departureDate = `${trip.scheduledDate}T${trip.agendamentoStartTime || '08:00'}`;
            }
          } else if ((trip.status === 'PROGRAMADA' || trip.status === 'ASSUMIDA') && trip.scheduledDate) {
            trip.departureDate = `${trip.scheduledDate}T${trip.agendamentoStartTime || '08:00'}`;
          }
          if (req.body?.arrivalDate !== undefined) {
            trip.arrivalDate = cleanStr(req.body.arrivalDate, 40) || undefined;
          }
          if (req.body?.status !== undefined) {
            if (!VALID_TRIP_STATUS.includes(req.body.status)) throw new Error('INVALID_STATUS');
            trip.status = req.body.status;
          }
          if (req.body?.waitStartDate !== undefined) {
            trip.waitStartDate = cleanStr(req.body.waitStartDate, 40) || undefined;
          }
          if (req.body?.unloadingStartDate !== undefined) {
            trip.unloadingStartDate = cleanStr(req.body.unloadingStartDate, 40) || undefined;
          }
          if (req.body?.unloadingEndDate !== undefined) {
            trip.unloadingEndDate = cleanStr(req.body.unloadingEndDate, 40) || undefined;
          }
          if (req.body?.factoryDepartureDate !== undefined) {
            trip.factoryDepartureDate = cleanStr(req.body.factoryDepartureDate, 40) || undefined;
          }
          if (req.body?.unloadingDate !== undefined) {
            trip.unloadingDate = cleanStr(req.body.unloadingDate, 40) || undefined;
          }
          if (req.body?.returnDate !== undefined) {
            trip.returnDate = cleanStr(req.body.returnDate, 40) || undefined;
          }
          if (req.body?.endDate !== undefined) {
            trip.endDate = cleanStr(req.body.endDate, 40) || undefined;
          }
          if (req.body?.startKm !== undefined) {
            trip.startKm = cleanOptionalNum(req.body.startKm);
          }
          if (req.body?.endKm !== undefined) {
            trip.endKm = cleanOptionalNum(req.body.endKm);
          }
          if (trip.startKm !== undefined && trip.endKm !== undefined && trip.endKm < trip.startKm) {
            throw new Error(`END_KM_INVALID:KM final (${trip.endKm}) não pode ser menor que o KM inicial (${trip.startKm}).`);
          }
          if (req.body?.kmDriven !== undefined) {
            trip.kmDriven = cleanOptionalNum(req.body.kmDriven);
          } else if (trip.startKm !== undefined && trip.endKm !== undefined && trip.endKm >= trip.startKm) {
            trip.kmDriven = Math.round(trip.endKm - trip.startKm);
          }
          if (req.body?.totalDurationHours !== undefined) {
            trip.totalDurationHours = cleanOptionalNum(req.body.totalDurationHours);
          }
          if (req.body?.notes !== undefined) {
            trip.notes = cleanStr(req.body.notes, 1000) || undefined;
          }
          if (req.body?.occurrenceSummary !== undefined) {
            trip.occurrenceSummary = cleanStr(req.body.occurrenceSummary, 500) || undefined;
          }

          trip.updatedAt = new Date().toISOString();
          appendAuditLog(db, {
            action: 'UPDATE_TRIP',
            entityType: 'TRIP',
            entityId: trip.id,
            summary: `Viagem #${trip.tripNumber} atualizada (${trip.status})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return trip;
        });

        if (!updated) {
          res.status(404).json({ error: 'Viagem não encontrada.' });
          return;
        }
        broadcastRealtimeEvent('TRIP_UPDATED', { tripId: updated.id, driverId: updated.driverId });
        res.json(updated);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'DUPLICATE_TRIP') {
          res.status(409).json({ error: 'Já existe outra viagem com este número.' });
          return;
        }
        if (msg.startsWith('WINDOW_ERROR:')) {
          res.status(400).json({ error: msg.slice('WINDOW_ERROR:'.length) });
          return;
        }
        if (msg.startsWith('END_KM_INVALID:')) {
          res.status(400).json({ error: msg.slice('END_KM_INVALID:'.length) });
          return;
        }
        res.status(400).json({ error: 'Dados inválidos ao atualizar viagem.' });
      }
    }
  );

  // Admin-only justified operational correction (writes full audit log + marks events)
  app.post(
    '/api/trips/:id/admin-correct',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = cleanStr(req.params.id, 80);
      const justification = cleanStr(req.body?.justification, 500);
      if (justification.length < 5) {
        res.status(400).json({
          error: 'Informe uma justificativa obrigatória (mínimo 5 caracteres) para corrigir a viagem.',
        });
        return;
      }

      const updated = await mutateDb((db) => {
        const trip = db.trips.find((t) => t.id === id);
        if (!trip) return null;

        const now = new Date().toISOString();
        if (!Array.isArray(trip.correctionHistory)) {
          trip.correctionHistory = [];
        }
        const pushCorrection = (field: string, originalValue: unknown, newValue: unknown) => {
          const origStr = originalValue !== undefined && originalValue !== null ? String(originalValue) : '';
          const nextStr = newValue !== undefined && newValue !== null ? String(newValue) : '';
          if (origStr !== nextStr) {
            const record: TripCorrectionRecord = {
              id: `cor-${crypto.randomUUID()}`,
              field,
              originalValue: origStr || '—',
              newValue: nextStr || '—',
              justification,
              correctedBy: req.authUser!.id,
              correctedByName: req.authUser!.name,
              correctedAt: now,
            };
            trip.correctionHistory!.push(record);
          }
        };

        const fields: Array<{ key: TripEventKey; step: TripStepKey }> = [
          { key: 'departureDate', step: 'SAIDA_REVENDA' },
          { key: 'arrivalDate', step: 'CHEGADA_FABRICA' },
          { key: 'unloadingStartDate', step: 'ENTRADA_CARREGAMENTO' },
          { key: 'factoryDepartureDate', step: 'SAIDA_CARREGAMENTO' },
          { key: 'returnDate', step: 'CHEGADA_REVENDA' },
        ];

        for (const f of fields) {
          if (req.body?.[f.key] !== undefined) {
            const nextVal = cleanStr(req.body[f.key], 40) || undefined;
            const prevVal = trip[f.key];
            pushCorrection(f.key, prevVal, nextVal);

            if (f.key === 'departureDate' && nextVal) {
              trip.departureDate = nextVal;
            } else if (f.key === 'arrivalDate') {
              trip.arrivalDate = nextVal;
              trip.waitStartDate = nextVal;
            } else if (f.key === 'unloadingStartDate') {
              trip.unloadingStartDate = nextVal;
              trip.unloadingDate = nextVal;
            } else if (f.key === 'factoryDepartureDate') {
              trip.factoryDepartureDate = nextVal;
              trip.unloadingEndDate = nextVal;
            } else if (f.key === 'returnDate') {
              trip.returnDate = nextVal;
              trip.endDate = nextVal;
            }

            if (nextVal) {
              if (!Array.isArray(trip.events)) trip.events = [];
              const existingEv = trip.events.find((ev) => ev.step === f.step);
              const stepMeta = STEP_METADATA[f.step];
              if (existingEv) {
                existingEv.recordedAt = nextVal;
                existingEv.correctedByAdmin = true;
                existingEv.correctionJustification = justification;
              } else {
                trip.events.push({
                  id: `ev-${crypto.randomUUID()}`,
                  step: f.step,
                  label: stepMeta.label,
                  resultingStatus: stepMeta.resultingStatus,
                  recordedAt: nextVal,
                  recordedBy: req.authUser!.id,
                  recordedByName: req.authUser!.name,
                  correctedByAdmin: true,
                  correctionJustification: justification,
                });
              }
            }
          }
        }

        if (req.body?.status && VALID_TRIP_STATUS.includes(req.body.status)) {
          pushCorrection('status', trip.status, req.body.status);
          trip.status = req.body.status;
        }
        if (req.body?.kmDriven !== undefined) {
          const nextKm = cleanOptionalNum(req.body.kmDriven);
          pushCorrection('kmDriven', trip.kmDriven, nextKm);
          trip.kmDriven = nextKm;
        }
        if (req.body?.notes !== undefined) {
          const nextNotes = cleanStr(req.body.notes, 1000) || undefined;
          pushCorrection('notes', trip.notes, nextNotes);
          trip.notes = nextNotes;
        }

        trip.updatedAt = now;
        trip.lastEventAt = now;

        appendAuditLog(db, {
          action: 'ADMIN_CORRECT_TRIP',
          entityType: 'TRIP',
          entityId: trip.id,
          summary: `Correção administrativa na viagem #${trip.tripNumber}: ${justification}`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return trip;
      });

      if (!updated) {
        res.status(404).json({ error: 'Viagem não encontrada.' });
        return;
      }
      broadcastRealtimeEvent('TRIP_UPDATED', { tripId: updated.id, driverId: updated.driverId });
      res.json(updated);
    }
  );

  app.delete(
    '/api/trips/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const dbSnapshot = readDb();
      if (req.authUser!.role === 'OPERADOR' && !dbSnapshot.settings.allowOperatorDelete) {
        res.status(403).json({ error: 'Apenas administradores podem excluir viagens.' });
        return;
      }

      const id = req.params.id;
      const deleted = await mutateDb((db) => {
        const idx = db.trips.findIndex((t) => t.id === id);
        if (idx === -1) return null;
        const [removed] = db.trips.splice(idx, 1);
        db.occurrences = db.occurrences.filter((o) => o.tripId !== id);
        appendAuditLog(db, {
          action: 'DELETE_TRIP',
          entityType: 'TRIP',
          entityId: removed.id,
          summary: `Viagem #${removed.tripNumber} excluída (${removed.driverName} → ${removed.factoryName})`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return removed;
      });

      if (!deleted) {
        res.status(404).json({ error: 'Viagem não encontrada.' });
        return;
      }
      broadcastRealtimeEvent('TRIP_DELETED', { tripId: deleted.id, driverId: deleted.driverId });
      res.json({ ok: true, id: deleted.id });
    }
  );

  // === OCCURRENCES ===
  app.post(
    '/api/occurrences',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'OPERADOR', 'MOTORISTA']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const tripId = cleanStr(req.body?.tripId, 80);
      const nowIso = new Date().toISOString();
      const date = actor.role === 'MOTORISTA' ? nowIso : cleanStr(req.body?.date, 40) || nowIso;
      const type: OccurrenceType = VALID_OCCURRENCE_TYPES.includes(req.body?.type)
        ? req.body.type
        : 'OUTROS';
      const description = cleanStr(req.body?.description, 1000);
      const photoDataUrl = cleanPhotoDataUrl(req.body?.photoDataUrl);
      const gps = cleanGps(req.body?.gps, nowIso);
      const stepAtOccurrence = VALID_STEP_KEYS.includes(req.body?.stepAtOccurrence)
        ? (req.body.stepAtOccurrence as TripStepKey)
        : undefined;

      if (!tripId || !description) {
        res.status(400).json({ error: 'Viagem e descrição são obrigatórios para registrar ocorrência.' });
        return;
      }

      try {
        const created = await mutateDb((db) => {
          const trip = db.trips.find((t) => t.id === tripId);
          if (!trip) return null;
          if (actor.role === 'MOTORISTA' && trip.driverId !== actor.driverId) {
            throw new Error('FORBIDDEN_DRIVER');
          }

          const occ: Occurrence = {
            id: `occ-${crypto.randomUUID()}`,
            tripId: trip.id,
            tripNumber: trip.tripNumber,
            driverId: trip.driverId,
            driverCode: trip.driverCode,
            driverName: trip.driverName,
            vehicleId: trip.vehicleId,
            vehiclePlate: trip.vehiclePlate,
            factoryId: trip.factoryId,
            factoryCode: trip.factoryCode,
            factoryName: trip.factoryName,
            date,
            type,
            description,
            photoDataUrl,
            gps,
            stepAtOccurrence,
            registeredBy: actor.id,
            registeredByName: actor.name,
            createdAt: nowIso,
          };
          db.occurrences.unshift(occ);
          trip.hasOccurrence = true;
          trip.occurrenceSummary = description.slice(0, 120);
          trip.updatedAt = nowIso;
          appendAuditLog(db, {
            action: 'CREATE_OCCURRENCE',
            entityType: 'OCCURRENCE',
            entityId: occ.id,
            summary: `Ocorrência (${occ.type}) na viagem #${trip.tripNumber} por ${actor.name}`,
            performedBy: actor.id,
            performedByName: actor.name,
          });
          return occ;
        });

        if (!created) {
          res.status(404).json({ error: 'Viagem vinculada não encontrada.' });
          return;
        }
        broadcastRealtimeEvent('OCCURRENCE_CREATED', {
          occurrenceId: created.id,
          tripId: created.tripId,
          driverId: created.driverId,
        });
        res.status(201).json(created);
      } catch (err) {
        if (err instanceof Error && err.message === 'FORBIDDEN_DRIVER') {
          res.status(403).json({ error: 'Você só pode registrar ocorrências nas suas próprias viagens.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao registrar ocorrência.' });
      }
    }
  );

  app.delete(
    '/api/occurrences/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;
      const deleted = await mutateDb((db) => {
        const idx = db.occurrences.findIndex((o) => o.id === id);
        if (idx === -1) return null;
        const [removed] = db.occurrences.splice(idx, 1);
        const trip = db.trips.find((t) => t.id === removed.tripId);
        if (trip) {
          const remaining = db.occurrences.filter((o) => o.tripId === trip.id);
          trip.hasOccurrence = remaining.length > 0;
          trip.occurrenceSummary = remaining[0]?.description.slice(0, 120);
        }
        appendAuditLog(db, {
          action: 'DELETE_OCCURRENCE',
          entityType: 'OCCURRENCE',
          entityId: removed.id,
          summary: `Ocorrência removida da viagem #${removed.tripNumber}`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return removed;
      });
      if (!deleted) {
        res.status(404).json({ error: 'Ocorrência não encontrada.' });
        return;
      }
      broadcastRealtimeEvent('OCCURRENCE_DELETED', { tripId: deleted.tripId });
      res.json({ ok: true });
    }
  );

  // === USERS & SETTINGS (ADMIN ONLY) ===
  app.post(
    '/api/users',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const matricula = cleanStr(req.body?.matricula, 40).toUpperCase();
      const name = cleanStr(req.body?.name, 120);
      const funcao = cleanStr(req.body?.funcao, 100) || undefined;
      const email = cleanStr(req.body?.email, 160).toLowerCase() || undefined;
      const role: UserRole = VALID_ROLES.includes(req.body?.role) ? req.body.role : 'OPERADOR';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const driverId = cleanStr(req.body?.driverId, 80) || undefined;
      const avatarUrl = cleanPhotoDataUrl(req.body?.avatarUrl);

      if (!matricula || !name || password.length < 6) {
        res.status(400).json({ error: 'Informe a matrícula, o nome e a senha (mín. 6 caracteres).' });
        return;
      }
      if (role === 'MOTORISTA' && !driverId) {
        res.status(400).json({ error: 'Selecione o motorista vinculado para contas com perfil MOTORISTA.' });
        return;
      }

      try {
        const created = await mutateDb((db) => {
          if (db.users.some((u) => u.matricula.toUpperCase() === matricula)) {
            throw new Error('DUPLICATE_MATRICULA');
          }
          if (email && db.users.some((u) => u.email && u.email.toLowerCase() === email)) {
            throw new Error('DUPLICATE_EMAIL');
          }
          let resolvedDriverCode: string | undefined;
          let resolvedAvatar: string | undefined = avatarUrl;
          if (role === 'MOTORISTA' && driverId) {
            const drv = db.drivers.find((d) => d.id === driverId);
            if (!drv) throw new Error('DRIVER_NOT_FOUND');
            if (db.users.some((u) => u.role === 'MOTORISTA' && u.driverId === driverId && u.active)) {
              throw new Error('DUPLICATE_DRIVER_USER');
            }
            resolvedDriverCode = drv.code;
            if (!resolvedAvatar && drv.avatarUrl) resolvedAvatar = drv.avatarUrl;
            if (resolvedAvatar && !drv.avatarUrl) drv.avatarUrl = resolvedAvatar;
          }

          const user = {
            id: `usr-${crypto.randomUUID()}`,
            matricula,
            name,
            funcao,
            email,
            role,
            driverId: role === 'MOTORISTA' ? driverId : undefined,
            driverCode: role === 'MOTORISTA' ? resolvedDriverCode : undefined,
            avatarUrl: resolvedAvatar,
            authProvider: 'local' as const,
            active: true,
            passwordHash: hashPassword(password),
            createdAt: new Date().toISOString(),
          };
          db.users.push(user);
          if (role === 'MOTORISTA' && driverId) {
            for (const t of db.trips) {
              if (t.driverId === driverId) t.driverUid = user.id;
            }
            for (const tf of db.timeOffs) {
              if (tf.driverId === driverId) tf.driverUid = user.id;
            }
          }
          appendAuditLog(db, {
            action: 'CREATE_USER',
            entityType: 'USER',
            entityId: user.id,
            summary: `Usuário criado: ${user.name} (Matrícula: ${user.matricula}, ${user.role}${user.driverCode ? ` · Mot. ${user.driverCode}` : ''})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return sanitizeUser(user);
        });
        res.status(201).json(created);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'DUPLICATE_MATRICULA') {
          res.status(409).json({ error: 'Já existe um usuário cadastrado com esta matrícula.' });
          return;
        }
        if (msg === 'DUPLICATE_EMAIL') {
          res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });
          return;
        }
        if (msg === 'DRIVER_NOT_FOUND') {
          res.status(400).json({ error: 'Motorista selecionado não encontrado.' });
          return;
        }
        if (msg === 'DUPLICATE_DRIVER_USER') {
          res.status(409).json({ error: 'Já existe um usuário ativo vinculado a este motorista.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao criar usuário.' });
      }
    }
  );

  app.patch(
    '/api/users/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;
      const role = req.body?.role;
      const active = req.body?.active;
      const matricula = req.body?.matricula !== undefined ? cleanStr(req.body.matricula, 40).toUpperCase() : undefined;
      const name = req.body?.name !== undefined ? cleanStr(req.body.name, 120) : undefined;
      const funcao = req.body?.funcao !== undefined ? cleanStr(req.body.funcao, 100) || undefined : undefined;
      const email = req.body?.email !== undefined ? cleanStr(req.body.email, 160).toLowerCase() || undefined : undefined;
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      const driverId =
        req.body?.driverId !== undefined ? cleanStr(req.body.driverId, 80) || undefined : undefined;
      const rawAvatar = req.body?.avatarUrl;
      const clearAvatar = rawAvatar === null || rawAvatar === '';
      const validAvatar = clearAvatar ? undefined : cleanPhotoDataUrl(rawAvatar);

      if (role !== undefined && !VALID_ROLES.includes(role)) {
        res.status(400).json({ error: 'Perfil inválido.' });
        return;
      }

      try {
        const updated = await mutateDb((db) => {
          const target = db.users.find((u) => u.id === id);
          if (!target) return null;
          const activeAdmins = db.users.filter((u) => u.role === 'ADMINISTRADOR' && u.active);
          const willDemoteOrDisable =
            target.role === 'ADMINISTRADOR' &&
            target.active &&
            ((role && role !== 'ADMINISTRADOR') || active === false);
          if (willDemoteOrDisable && activeAdmins.length <= 1) {
            throw new Error('LAST_ADMIN');
          }

          if (matricula && matricula !== target.matricula) {
            if (db.users.some((u) => u.id !== id && u.matricula.toUpperCase() === matricula)) {
              throw new Error('DUPLICATE_MATRICULA');
            }
            target.matricula = matricula;
          }
          if (email !== undefined && email !== target.email) {
            if (email && db.users.some((u) => u.id !== id && u.email && u.email.toLowerCase() === email)) {
              throw new Error('DUPLICATE_EMAIL');
            }
            target.email = email;
          }

          if (rawAvatar !== undefined) {
            target.avatarUrl = clearAvatar ? undefined : validAvatar;
          }

          const nextRole = role ?? target.role;
          if (nextRole === 'MOTORISTA') {
            const nextDriverId = driverId ?? target.driverId;
            if (!nextDriverId) throw new Error('DRIVER_REQUIRED');
            const drv = db.drivers.find((d) => d.id === nextDriverId);
            if (!drv) throw new Error('DRIVER_NOT_FOUND');
            target.driverId = drv.id;
            target.driverCode = drv.code;
            if (rawAvatar !== undefined) {
              drv.avatarUrl = clearAvatar ? undefined : validAvatar;
            }
          } else {
            target.driverId = undefined;
            target.driverCode = undefined;
          }

          if (name) target.name = name;
          if (funcao !== undefined) target.funcao = funcao;
          if (role) target.role = role;
          if (typeof active === 'boolean') target.active = active;
          if (password.length >= 6) {
            target.passwordHash = hashPassword(password);
          }
          appendAuditLog(db, {
            action: 'UPDATE_USER',
            entityType: 'USER',
            entityId: target.id,
            summary: `Usuário atualizado: ${target.name} (Matrícula: ${target.matricula}, ${target.role}, ${target.active ? 'Ativo' : 'Inativo'})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return sanitizeUser(target);
        });
        if (!updated) {
          res.status(404).json({ error: 'Usuário não encontrado.' });
          return;
        }
        res.json(updated);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'LAST_ADMIN') {
          res.status(400).json({ error: 'Não é possível desativar ou rebaixar o único administrador ativo.' });
          return;
        }
        if (msg === 'DUPLICATE_MATRICULA') {
          res.status(409).json({ error: 'Já existe um usuário com esta matrícula.' });
          return;
        }
        if (msg === 'DUPLICATE_EMAIL') {
          res.status(409).json({ error: 'Já existe um usuário com este e-mail.' });
          return;
        }
        if (msg === 'DRIVER_REQUIRED' || msg === 'DRIVER_NOT_FOUND') {
          res.status(400).json({ error: 'Vincule um motorista válido para o perfil MOTORISTA.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao atualizar usuário.' });
      }
    }
  );

  app.delete(
    '/api/users/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = req.params.id;
      if (req.authUser!.id === id) {
        res.status(400).json({ error: 'Você não pode excluir seu próprio usuário conectado.' });
        return;
      }

      try {
        const deleted = await mutateDb((db) => {
          const index = db.users.findIndex((u) => u.id === id);
          if (index === -1) return null;
          const target = db.users[index];

          const activeAdmins = db.users.filter((u) => u.role === 'ADMINISTRADOR' && u.active);
          if (target.role === 'ADMINISTRADOR' && target.active && activeAdmins.length <= 1) {
            throw new Error('LAST_ADMIN');
          }

          db.users.splice(index, 1);
          appendAuditLog(db, {
            action: 'DELETE_USER',
            entityType: 'USER',
            entityId: target.id,
            summary: `Usuário excluído: ${target.name} (Matrícula: ${target.matricula}, ${target.role})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return { ok: true, id: target.id };
        });

        if (!deleted) {
          res.status(404).json({ error: 'Usuário não encontrado.' });
          return;
        }
        res.json(deleted);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg === 'LAST_ADMIN') {
          res.status(400).json({ error: 'Não é possível excluir o único administrador ativo do sistema.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao excluir usuário.' });
      }
    }
  );

  // ============================================================================
  // QUILOMETRAGEM (DRIVER REAL-TIME, MANUAL E IMPORTAÇÃO + CONFERÊNCIA)
  // ============================================================================
  app.post(
    '/api/mileage',
    requireAuth,
    requireRole(['MOTORISTA', 'ADMINISTRADOR', 'SUPERVISOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const vehicleId = cleanStr(req.body?.vehicleId, 80);
      const date = cleanStr(req.body?.date, 20) || new Date().toISOString().slice(0, 10);
      const startKm = Number(req.body?.startKm);
      const endKm = Number(req.body?.endKm);
      const tripId = cleanStr(req.body?.tripId, 80) || undefined;
      const notes = cleanStr(req.body?.notes, 500) || undefined;

      if (!vehicleId) {
        res.status(400).json({ error: 'Selecione o veículo para o registro de quilometragem.' });
        return;
      }
      const kmDriven = computeKmDriven(startKm, endKm);
      if (kmDriven === null) {
        res.status(400).json({ error: 'KM inicial e KM final devem ser válidos (KM final ≥ KM inicial).' });
        return;
      }

      const driverId =
        actor.role === 'MOTORISTA'
          ? actor.driverId || ''
          : cleanStr(req.body?.driverId, 80) || undefined;
      if (actor.role === 'MOTORISTA' && !driverId) {
        res.status(400).json({ error: 'Perfil do motorista não vinculado para lançar quilometragem.' });
        return;
      }

      const originSource: DataOriginSource =
        actor.role === 'MOTORISTA'
          ? 'TEMPO_REAL'
          : req.body?.originSource === 'IMPORTACAO'
          ? 'IMPORTACAO'
          : 'MANUAL';

      try {
        const created = await mutateDb((db) => {
          const vehicle = db.vehicles.find((v) => v.id === vehicleId);
          if (!vehicle) throw new Error('VEHICLE_NOT_FOUND');

          const driver = driverId ? db.drivers.find((d) => d.id === driverId) : undefined;
          const linkedTrip = tripId ? db.trips.find((t) => t.id === tripId) : undefined;

          const conflict = detectMileageConflictsAndDuplicates(
            {
              vehicleId: vehicle.id,
              tripId: linkedTrip?.id,
              date,
              startKm,
              endKm,
              kmDriven,
              originSource,
            },
            db.mileageLogs
          );

          const now = new Date().toISOString();
          const record: MileageRecord = {
            id: `km-${crypto.randomUUID()}`,
            driverId: driver?.id,
            driverCode: driver?.code,
            driverName: driver?.name,
            driverUid: driver?.uid,
            vehicleId: vehicle.id,
            vehiclePlate: vehicle.plate,
            tripId: linkedTrip?.id,
            tripNumber: linkedTrip?.tripNumber,
            date,
            startKm,
            endKm,
            kmDriven,
            originSource,
            validationStatus: conflict.validationStatus,
            divergenceReason: conflict.reason,
            matchedRecordId: conflict.matchedRecordId,
            notes,
            createdBy: actor.id,
            createdByName: actor.name,
            createdAt: now,
            updatedAt: now,
          };

          db.mileageLogs.unshift(record);
          appendAuditLog(db, {
            action: 'CREATE_MILEAGE',
            entityType: 'MILEAGE',
            entityId: record.id,
            summary: `KM registrado (${vehicle.plate} • ${kmDriven} km em ${date} • ${conflict.validationStatus})`,
            performedBy: actor.id,
            performedByName: actor.name,
          });
          return record;
        });

        broadcastRealtimeEvent('MILEAGE_UPDATED', { mileageId: created.id, driverId: created.driverId });
        res.status(201).json(created);
      } catch (err) {
        if (err instanceof Error && err.message === 'VEHICLE_NOT_FOUND') {
          res.status(400).json({ error: 'Veículo selecionado não encontrado.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao registrar quilometragem.' });
      }
    }
  );

  app.post(
    '/api/mileage/:id/validate',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'SUPERVISOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = cleanStr(req.params.id, 80);
      const status = cleanStr(req.body?.validationStatus, 40) as MileageValidationStatus;
      const validStatuses: MileageValidationStatus[] = [
        'PENDENTE_CONFERENCIA',
        'VALIDADO',
        'DIVERGENTE',
        'DUPLICADO_IGNORADO',
      ];
      if (!validStatuses.includes(status)) {
        res.status(400).json({ error: 'Status de validação de KM inválido.' });
        return;
      }

      const updated = await mutateDb((db) => {
        const rec = db.mileageLogs.find((m) => m.id === id);
        if (!rec) return null;
        const now = new Date().toISOString();
        rec.validationStatus = status;
        if (req.body?.divergenceReason !== undefined) {
          rec.divergenceReason = cleanStr(req.body.divergenceReason, 500) || undefined;
        }
        if (req.body?.notes !== undefined) {
          rec.notes = cleanStr(req.body.notes, 500) || undefined;
        }
        rec.validatedBy = req.authUser!.id;
        rec.validatedByName = req.authUser!.name;
        rec.validatedAt = now;
        rec.updatedAt = now;

        appendAuditLog(db, {
          action: 'VALIDATE_MILEAGE',
          entityType: 'MILEAGE',
          entityId: rec.id,
          summary: `Conferência de KM (${rec.vehiclePlate} • ${rec.kmDriven} km): ${status}`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return rec;
      });

      if (!updated) {
        res.status(404).json({ error: 'Registro de quilometragem não encontrado.' });
        return;
      }
      broadcastRealtimeEvent('MILEAGE_UPDATED', { mileageId: updated.id });
      res.json(updated);
    }
  );

  app.delete(
    '/api/mileage/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'SUPERVISOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = cleanStr(req.params.id, 80);
      const removed = await mutateDb((db) => {
        const idx = db.mileageLogs.findIndex((m) => m.id === id);
        if (idx < 0) return null;
        const [rec] = db.mileageLogs.splice(idx, 1);
        appendAuditLog(db, {
          action: 'DELETE_MILEAGE',
          entityType: 'MILEAGE',
          entityId: rec.id,
          summary: `Registro de KM removido (${rec.vehiclePlate} • ${rec.kmDriven} km em ${rec.date})`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return rec;
      });
      if (!removed) {
        res.status(404).json({ error: 'Registro de quilometragem não encontrado.' });
        return;
      }
      broadcastRealtimeEvent('MILEAGE_UPDATED', { mileageId: id });
      res.json({ ok: true, id });
    }
  );

  // ============================================================================
  // REFEIÇÕES (DRIVER & ADMIN + COMPROVANTES)
  // ============================================================================
  const VALID_MEAL_TYPES: MealType[] = ['CAFE', 'ALMOCO', 'JANTAR', 'LANCHE', 'PERNOITE', 'OUTROS'];

  app.post(
    '/api/meals',
    requireAuth,
    requireRole(['MOTORISTA', 'ADMINISTRADOR', 'SUPERVISOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const driverId =
        actor.role === 'MOTORISTA' ? actor.driverId || '' : cleanStr(req.body?.driverId, 80);
      const date = cleanStr(req.body?.date, 20) || new Date().toISOString().slice(0, 10);
      const mealType = cleanStr(req.body?.mealType, 30) as MealType;
      const amount = Number(req.body?.amount);
      const tripId = cleanStr(req.body?.tripId, 80) || undefined;
      const location = cleanStr(req.body?.location, 160) || undefined;
      const notes = cleanStr(req.body?.notes, 500) || undefined;
      const receiptUrl = cleanStr(req.body?.receiptUrl, 1000) || undefined;
      const receiptStoragePath = cleanStr(req.body?.receiptStoragePath, 500) || undefined;

      if (!driverId) {
        res.status(400).json({ error: 'Selecione o motorista para lançar a refeição.' });
        return;
      }
      if (!VALID_MEAL_TYPES.includes(mealType)) {
        res.status(400).json({ error: 'Tipo de refeição inválido.' });
        return;
      }
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000) {
        res.status(400).json({ error: 'Informe um valor válido em R$ para a despesa.' });
        return;
      }

      const originSource: DataOriginSource = actor.role === 'MOTORISTA' ? 'TEMPO_REAL' : 'MANUAL';

      try {
        const created = await mutateDb((db) => {
          const driver = db.drivers.find((d) => d.id === driverId);
          if (!driver) throw new Error('DRIVER_NOT_FOUND');
          const trip = tripId ? db.trips.find((t) => t.id === tripId) : undefined;
          const now = new Date().toISOString();

          const meal: MealRecord = {
            id: `meal-${crypto.randomUUID()}`,
            driverId: driver.id,
            driverCode: driver.code,
            driverName: driver.name,
            driverUid: driver.uid,
            tripId: trip?.id,
            tripNumber: trip?.tripNumber,
            date,
            mealType,
            amount: Number(amount.toFixed(2)),
            location,
            notes,
            receiptUrl,
            receiptStoragePath,
            originSource,
            createdBy: actor.id,
            createdByName: actor.name,
            createdAt: now,
            updatedAt: now,
          };

          db.mealExpenses.unshift(meal);
          appendAuditLog(db, {
            action: 'CREATE_MEAL',
            entityType: 'MEAL',
            entityId: meal.id,
            summary: `Refeição ${meal.mealType} de R$ ${meal.amount.toFixed(2)} registrada para ${driver.name} (${date})`,
            performedBy: actor.id,
            performedByName: actor.name,
          });
          return meal;
        });

        broadcastRealtimeEvent('MEAL_UPDATED', { mealId: created.id, driverId: created.driverId });
        res.status(201).json(created);
      } catch (err) {
        if (err instanceof Error && err.message === 'DRIVER_NOT_FOUND') {
          res.status(400).json({ error: 'Motorista não encontrado.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao registrar despesa de refeição.' });
      }
    }
  );

  app.patch(
    '/api/meals/:id',
    requireAuth,
    requireRole(['MOTORISTA', 'ADMINISTRADOR', 'SUPERVISOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const id = cleanStr(req.params.id, 80);

      try {
        const updated = await mutateDb((db) => {
          const meal = db.mealExpenses.find((m) => m.id === id);
          if (!meal) return null;
          if (actor.role === 'MOTORISTA' && meal.driverId !== actor.driverId) {
            throw new Error('FORBIDDEN');
          }
          if (req.body?.mealType && VALID_MEAL_TYPES.includes(req.body.mealType)) {
            meal.mealType = req.body.mealType;
          }
          if (req.body?.amount !== undefined) {
            const val = Number(req.body.amount);
            if (!Number.isFinite(val) || val < 0) throw new Error('INVALID_AMOUNT');
            meal.amount = Number(val.toFixed(2));
          }
          if (req.body?.date) meal.date = cleanStr(req.body.date, 20) || meal.date;
          if (req.body?.location !== undefined) meal.location = cleanStr(req.body.location, 160) || undefined;
          if (req.body?.notes !== undefined) meal.notes = cleanStr(req.body.notes, 500) || undefined;
          if (req.body?.receiptUrl !== undefined) meal.receiptUrl = cleanStr(req.body.receiptUrl, 1000) || undefined;
          if (req.body?.receiptStoragePath !== undefined) meal.receiptStoragePath = cleanStr(req.body.receiptStoragePath, 500) || undefined;
          if (req.body?.tripId !== undefined) {
            const tId = cleanStr(req.body.tripId, 80);
            const t = tId ? db.trips.find((tr) => tr.id === tId) : undefined;
            meal.tripId = t?.id;
            meal.tripNumber = t?.tripNumber;
          }
          meal.updatedAt = new Date().toISOString();

          appendAuditLog(db, {
            action: 'UPDATE_MEAL',
            entityType: 'MEAL',
            entityId: meal.id,
            summary: `Refeição #${meal.id} atualizada (${meal.driverName} • R$ ${meal.amount.toFixed(2)})`,
            performedBy: actor.id,
            performedByName: actor.name,
          });
          return meal;
        });

        if (!updated) {
          res.status(404).json({ error: 'Despesa de refeição não encontrada.' });
          return;
        }
        broadcastRealtimeEvent('MEAL_UPDATED', { mealId: updated.id });
        res.json(updated);
      } catch (err) {
        if (err instanceof Error && err.message === 'FORBIDDEN') {
          res.status(403).json({ error: 'Você só pode editar seus próprios lançamentos de refeição.' });
          return;
        }
        res.status(400).json({ error: 'Dados inválidos ao atualizar refeição.' });
      }
    }
  );

  app.delete(
    '/api/meals/:id',
    requireAuth,
    requireRole(['MOTORISTA', 'ADMINISTRADOR', 'SUPERVISOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const actor = req.authUser!;
      const id = cleanStr(req.params.id, 80);
      try {
        const removed = await mutateDb((db) => {
          const idx = db.mealExpenses.findIndex((m) => m.id === id);
          if (idx < 0) return null;
          if (actor.role === 'MOTORISTA' && db.mealExpenses[idx].driverId !== actor.driverId) {
            throw new Error('FORBIDDEN');
          }
          const [meal] = db.mealExpenses.splice(idx, 1);
          appendAuditLog(db, {
            action: 'DELETE_MEAL',
            entityType: 'MEAL',
            entityId: meal.id,
            summary: `Despesa de refeição excluída (${meal.driverName} • R$ ${meal.amount.toFixed(2)} em ${meal.date})`,
            performedBy: actor.id,
            performedByName: actor.name,
          });
          return meal;
        });
        if (!removed) {
          res.status(404).json({ error: 'Despesa de refeição não encontrada.' });
          return;
        }
        broadcastRealtimeEvent('MEAL_UPDATED', { mealId: id });
        res.json({ ok: true, id });
      } catch (err) {
        if (err instanceof Error && err.message === 'FORBIDDEN') {
          res.status(403).json({ error: 'Sem permissão para excluir esta despesa.' });
          return;
        }
        res.status(500).json({ error: 'Erro ao excluir despesa.' });
      }
    }
  );

  // ============================================================================
  // METAS POR COMPETÊNCIA (MOTORISTA & FÁBRICA)
  // ============================================================================
  app.post(
    '/api/goals',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'SUPERVISOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const scope = cleanStr(req.body?.scope, 20) as GoalScope;
      const targetEntityId = cleanStr(req.body?.targetEntityId, 128);
      const periodKey = cleanStr(req.body?.periodKey, 20) || 'DEFAULT';

      if (scope !== 'MOTORISTA' && scope !== 'FABRICA') {
        res.status(400).json({ error: 'Escopo de meta inválido (use MOTORISTA ou FABRICA).' });
        return;
      }
      if (!targetEntityId) {
        res.status(400).json({ error: 'Selecione o motorista, fábrica ou opção Geral.' });
        return;
      }

      const saved = await mutateDb((db) => {
        let code = 'GERAL';
        let name = scope === 'MOTORISTA' ? 'Todos os Motoristas' : 'Todas as Fábricas';
        if (targetEntityId !== 'ALL') {
          if (scope === 'MOTORISTA') {
            const drv = db.drivers.find((d) => d.id === targetEntityId);
            if (!drv) throw new Error('ENTITY_NOT_FOUND');
            code = drv.code;
            name = drv.name;
          } else {
            const fac = db.factories.find((f) => f.id === targetEntityId);
            if (!fac) throw new Error('ENTITY_NOT_FOUND');
            code = fac.code;
            name = fac.name;
          }
        }

        const now = new Date().toISOString();
        const existing = db.goals.find(
          (g) => g.scope === scope && g.targetEntityId === targetEntityId && g.periodKey === periodKey
        );

        const targetFields = {
          targetTrips: cleanOptionalNum(req.body?.targetTrips),
          targetKm: cleanOptionalNum(req.body?.targetKm),
          targetTmvHours: cleanOptionalNum(req.body?.targetTmvHours),
          targetTmaHours: cleanOptionalNum(req.body?.targetTmaHours),
          targetTmcHours: cleanOptionalNum(req.body?.targetTmcHours),
          targetTmeHours: cleanOptionalNum(req.body?.targetTmeHours),
          maxMealExpense: cleanOptionalNum(req.body?.maxMealExpense),
          targetScheduleCompliancePct: cleanOptionalNum(req.body?.targetScheduleCompliancePct),
          notes: cleanStr(req.body?.notes, 500) || undefined,
        };

        if (existing) {
          Object.assign(existing, targetFields, {
            targetEntityCode: code,
            targetEntityName: name,
            updatedAt: now,
          });
          appendAuditLog(db, {
            action: 'UPDATE_GOAL',
            entityType: 'GOAL',
            entityId: existing.id,
            summary: `Meta atualizada (${scope}: ${name} • ${periodKey})`,
            performedBy: req.authUser!.id,
            performedByName: req.authUser!.name,
          });
          return existing;
        }

        const created: GoalConfig = {
          id: `goal-${crypto.randomUUID()}`,
          scope,
          targetEntityId,
          targetEntityCode: code,
          targetEntityName: name,
          periodKey,
          ...targetFields,
          createdBy: req.authUser!.id,
          createdByName: req.authUser!.name,
          createdAt: now,
          updatedAt: now,
        };
        db.goals.unshift(created);
        appendAuditLog(db, {
          action: 'CREATE_GOAL',
          entityType: 'GOAL',
          entityId: created.id,
          summary: `Nova meta criada (${scope}: ${name} • ${periodKey})`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return created;
      }).catch((err) => {
        if (err instanceof Error && err.message === 'ENTITY_NOT_FOUND') return 'ENTITY_NOT_FOUND' as const;
        throw err;
      });

      if (saved === 'ENTITY_NOT_FOUND') {
        res.status(400).json({ error: 'Motorista ou fábrica selecionada não encontrada.' });
        return;
      }

      broadcastRealtimeEvent('GOAL_UPDATED', { goalId: saved.id });
      res.status(201).json(saved);
    }
  );

  app.delete(
    '/api/goals/:id',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'SUPERVISOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const id = cleanStr(req.params.id, 80);
      const removed = await mutateDb((db) => {
        const idx = db.goals.findIndex((g) => g.id === id);
        if (idx < 0) return null;
        const [goal] = db.goals.splice(idx, 1);
        appendAuditLog(db, {
          action: 'DELETE_GOAL',
          entityType: 'GOAL',
          entityId: goal.id,
          summary: `Meta removida (${goal.scope}: ${goal.targetEntityName} • ${goal.periodKey})`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return goal;
      });
      if (!removed) {
        res.status(404).json({ error: 'Meta não encontrada.' });
        return;
      }
      broadcastRealtimeEvent('GOAL_UPDATED', { goalId: id });
      res.json({ ok: true, id });
    }
  );

  // ============================================================================
  // CENTRAL DE IMPORTAÇÃO (EXCEL / CSV: PRÉ-VISUALIZAÇÃO + COMMIT SEGURO)
  // ============================================================================
  const VALID_IMPORT_TYPES: ImportDataType[] = [
    'TRIPS',
    'MOVEMENTS',
    'MILEAGE',
    'MEALS',
    'PRODUCTIVITY',
  ];

  app.post(
    '/api/imports/preview',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'SUPERVISOR', 'OPERADOR']),
    (req: AuthenticatedRequest, res: Response) => {
      const importType = cleanStr(req.body?.importType, 30) as ImportDataType;
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      const mapping =
        req.body?.mapping && typeof req.body.mapping === 'object'
          ? (req.body.mapping as Record<string, string>)
          : {};
      const allowOverwriteRealtime = Boolean(req.body?.allowOverwriteRealtime);

      if (!VALID_IMPORT_TYPES.includes(importType)) {
        res.status(400).json({ error: 'Tipo de importação inválido.' });
        return;
      }

      const db = readDb();
      const report = validateAndPreviewImportRows({
        importType,
        rawRows: rows,
        mapping,
        drivers: db.drivers,
        factories: db.factories,
        vehicles: db.vehicles,
        trips: db.trips,
        mileageLogs: db.mileageLogs,
        mealExpenses: db.mealExpenses,
        allowOverwriteRealtime,
      });
      res.json(report);
    }
  );

  app.post(
    '/api/imports/commit',
    requireAuth,
    requireRole(['ADMINISTRADOR', 'SUPERVISOR', 'OPERADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const importType = cleanStr(req.body?.importType, 30) as ImportDataType;
      const fileName = cleanStr(req.body?.fileName, 255) || 'planilha.xlsx';
      const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
      const mapping =
        req.body?.mapping && typeof req.body.mapping === 'object'
          ? (req.body.mapping as Record<string, string>)
          : {};
      const allowOverwriteRealtime =
        req.authUser!.role === 'ADMINISTRADOR' && Boolean(req.body?.allowOverwriteRealtime);

      if (!VALID_IMPORT_TYPES.includes(importType)) {
        res.status(400).json({ error: 'Tipo de importação inválido.' });
        return;
      }
      if (rows.length === 0) {
        res.status(400).json({ error: 'Nenhuma linha encontrada para importar.' });
        return;
      }

      const batchId = `imp-${crypto.randomUUID()}`;
      const batchLog = await mutateDb((db) => {
        const preview = validateAndPreviewImportRows({
          importType,
          rawRows: rows,
          mapping,
          drivers: db.drivers,
          factories: db.factories,
          vehicles: db.vehicles,
          trips: db.trips,
          mileageLogs: db.mileageLogs,
          mealExpenses: db.mealExpenses,
          allowOverwriteRealtime,
        });

        const now = new Date().toISOString();
        let insertedCount = 0;
        let updatedCount = 0;
        let skippedDuplicateCount = 0;
        let errorCount = 0;
        const warnings: string[] = [];

        for (const row of preview.rows) {
          if (row.status === 'ERROR') {
            errorCount += 1;
            if (warnings.length < 40) warnings.push(`Linha ${row.rowIndex}: ${row.message}`);
            continue;
          }
          if (row.status === 'SKIP_DUPLICATE' || row.status === 'PROTECTED_REALTIME') {
            skippedDuplicateCount += 1;
            if (row.status === 'PROTECTED_REALTIME' && warnings.length < 40) {
              warnings.push(`Linha ${row.rowIndex}: ${row.message}`);
            }
            continue;
          }

          const mv = row.mappedValues;
          if (importType === 'TRIPS') {
            const drv = findDriverMatch(mv.driverRef, db.drivers)!;
            const fac = findFactoryMatch(mv.factoryRef, db.factories)!;
            const veh = findVehicleMatch(mv.vehicleRef, db.vehicles)!;
            const depDate = normalizeImportDate(mv.departureDate) || now;
            const arrDate = normalizeImportDate(mv.arrivalDate) || undefined;
            const facDepDate = normalizeImportDate(mv.factoryDepartureDate) || undefined;
            const retDate = normalizeImportDate(mv.returnDate) || undefined;
            const startKm = parseBrNumber(mv.startKm) ?? undefined;
            const endKm = parseBrNumber(mv.endKm) ?? undefined;
            const kmDriven =
              parseBrNumber(mv.kmDriven) ??
              (startKm !== undefined && endKm !== undefined && endKm >= startKm
                ? Math.round(endKm - startKm)
                : undefined);
            const rawStatus = mv.status?.toUpperCase() as TripStatus;
            const status: TripStatus = VALID_TRIP_STATUS.includes(rawStatus)
              ? rawStatus
              : retDate
              ? 'CONCLUIDA'
              : 'PROGRAMADA';

            if (row.status === 'READY_UPDATE') {
              const existing = db.trips.find(
                (t) =>
                  t.tripNumber.toUpperCase() === mv.orderNumber.toUpperCase() ||
                  (t.orderNumbers ?? []).some((o) => o.toUpperCase() === mv.orderNumber.toUpperCase())
              );
              if (existing) {
                existing.departureDate = depDate;
                if (arrDate) existing.arrivalDate = arrDate;
                if (facDepDate) existing.factoryDepartureDate = facDepDate;
                if (retDate) {
                  existing.returnDate = retDate;
                  existing.endDate = retDate;
                }
                if (kmDriven !== undefined) existing.kmDriven = kmDriven;
                existing.importBatchId = batchId;
                existing.updatedAt = now;
                updatedCount += 1;
              }
            } else {
              const resolvedOrderNum = mv.orderNumber ? mv.orderNumber.toUpperCase() : `PB-${Math.floor(1000 + Math.random() * 9000)}`;
              const sourceFileName = typeof (mv as Record<string, unknown>).__sourceFileName === 'string' ? String((mv as Record<string, unknown>).__sourceFileName) : fileName;
              const originalRowIndex = typeof (mv as Record<string, unknown>).__originalRowIndex === 'number' ? Number((mv as Record<string, unknown>).__originalRowIndex) : undefined;

              const newTrip: Trip = {
                id: `trip-${crypto.randomUUID()}`,
                tripNumber: resolvedOrderNum,
                orderNumbers: [resolvedOrderNum],
                scheduledDate: depDate.slice(0, 10),
                puxadaDate: depDate.slice(0, 10),
                driverId: drv.id,
                driverCode: drv.code,
                driverName: drv.name,
                driverUid: drv.uid,
                factoryId: fac.id,
                factoryCode: fac.code,
                factoryName: fac.name,
                factoryUf: fac.uf,
                vehicleId: veh.id,
                vehiclePlate: veh.plate,
                departureDate: depDate,
                arrivalDate: arrDate,
                waitStartDate: arrDate,
                factoryDepartureDate: facDepDate,
                unloadingEndDate: facDepDate,
                returnDate: retDate,
                endDate: retDate || depDate,
                startKm,
                endKm,
                kmDriven,
                status: 'CONCLUIDA',
                notes: mv.notes || (mv.orderNumber ? undefined : 'Importado com dados parciais - necessita revisão'),
                originSource: 'ADMIN',
                dataOrigin: 'IMPORTACAO',
                importBatchId: batchId,
                sourceFileName,
                originalRowIndex,
                createdBy: req.authUser!.id,
                createdByName: req.authUser!.name,
                createdAt: now,
                updatedAt: now,
              };
              db.trips.unshift(newTrip);
              insertedCount += 1;
            }
          } else if (importType === 'MOVEMENTS') {
            const existing = db.trips.find(
              (t) =>
                t.tripNumber.toUpperCase() === mv.orderNumber.toUpperCase() ||
                (t.orderNumbers ?? []).some((o) => o.toUpperCase() === mv.orderNumber.toUpperCase())
            );
            if (existing) {
              const dep = normalizeImportDate(mv.departureDate);
              const arr = normalizeImportDate(mv.arrivalDate);
              const ent = normalizeImportDate(mv.unloadingStartDate);
              const sai = normalizeImportDate(mv.factoryDepartureDate);
              const ret = normalizeImportDate(mv.returnDate);
              if (dep) existing.departureDate = dep;
              if (arr) {
                existing.arrivalDate = arr;
                existing.waitStartDate = arr;
              }
              if (ent) {
                existing.unloadingStartDate = ent;
                existing.unloadingDate = ent;
              }
              if (sai) {
                existing.factoryDepartureDate = sai;
                existing.unloadingEndDate = sai;
              }
              if (ret) {
                existing.returnDate = ret;
                existing.endDate = ret;
                existing.status = 'CONCLUIDA';
              }
              existing.importBatchId = batchId;
              existing.updatedAt = now;
              updatedCount += 1;
            }
          } else if (importType === 'MILEAGE') {
            const veh = findVehicleMatch(mv.vehicleRef, db.vehicles)!;
            const drv = mv.driverRef ? findDriverMatch(mv.driverRef, db.drivers) : undefined;
            const dt = normalizeImportDate(mv.date)!.slice(0, 10);
            const startKm = parseBrNumber(mv.startKm)!;
            const endKm = parseBrNumber(mv.endKm)!;
            const kmDriven = Math.round(endKm - startKm);
            const linkedTrip = mv.tripNumber
              ? db.trips.find((t) => t.tripNumber.toUpperCase() === mv.tripNumber.toUpperCase())
              : undefined;
            const conflict = detectMileageConflictsAndDuplicates(
              {
                vehicleId: veh.id,
                tripId: linkedTrip?.id,
                date: dt,
                startKm,
                endKm,
                kmDriven,
                originSource: 'IMPORTACAO',
              },
              db.mileageLogs
            );
            db.mileageLogs.unshift({
              id: `km-${crypto.randomUUID()}`,
              driverId: drv?.id,
              driverCode: drv?.code,
              driverName: drv?.name,
              driverUid: drv?.uid,
              vehicleId: veh.id,
              vehiclePlate: veh.plate,
              tripId: linkedTrip?.id,
              tripNumber: linkedTrip?.tripNumber || mv.tripNumber || undefined,
              date: dt,
              startKm,
              endKm,
              kmDriven,
              originSource: 'IMPORTACAO',
              validationStatus: conflict.validationStatus,
              divergenceReason: conflict.reason,
              matchedRecordId: conflict.matchedRecordId,
              importBatchId: batchId,
              notes: mv.notes || undefined,
              createdBy: req.authUser!.id,
              createdByName: req.authUser!.name,
              createdAt: now,
              updatedAt: now,
            });
            insertedCount += 1;
          } else if (importType === 'MEALS') {
            const drv = findDriverMatch(mv.driverRef, db.drivers)!;
            const dt = normalizeImportDate(mv.date)!.slice(0, 10);
            const amount = Number((parseBrNumber(mv.amount) ?? 0).toFixed(2));
            const mealType = normalizeMealType(mv.mealType);
            const linkedTrip = mv.tripNumber
              ? db.trips.find((t) => t.tripNumber.toUpperCase() === mv.tripNumber.toUpperCase())
              : undefined;
            db.mealExpenses.unshift({
              id: `meal-${crypto.randomUUID()}`,
              driverId: drv.id,
              driverCode: drv.code,
              driverName: drv.name,
              driverUid: drv.uid,
              tripId: linkedTrip?.id,
              tripNumber: linkedTrip?.tripNumber || mv.tripNumber || undefined,
              date: dt,
              mealType,
              amount,
              location: mv.location || undefined,
              notes: mv.notes || undefined,
              originSource: 'IMPORTACAO',
              importBatchId: batchId,
              createdBy: req.authUser!.id,
              createdByName: req.authUser!.name,
              createdAt: now,
              updatedAt: now,
            });
            insertedCount += 1;
          } else if (importType === 'PRODUCTIVITY') {
            const drv = findDriverMatch(mv.driverRef, db.drivers)!;
            const periodKey = mv.periodKey.trim();
            const existingGoal = db.goals.find(
              (g) => g.scope === 'MOTORISTA' && g.targetEntityId === drv.id && g.periodKey === periodKey
            );
            const targetTrips = parseBrNumber(mv.targetTrips) ?? undefined;
            const targetKm = parseBrNumber(mv.targetKm) ?? undefined;
            const maxMealExpense = parseBrNumber(mv.maxMealExpense) ?? undefined;
            if (existingGoal) {
              if (targetTrips !== undefined) existingGoal.targetTrips = targetTrips;
              if (targetKm !== undefined) existingGoal.targetKm = targetKm;
              if (maxMealExpense !== undefined) existingGoal.maxMealExpense = maxMealExpense;
              existingGoal.updatedAt = now;
              updatedCount += 1;
            } else {
              db.goals.unshift({
                id: `goal-${crypto.randomUUID()}`,
                scope: 'MOTORISTA',
                targetEntityId: drv.id,
                targetEntityCode: drv.code,
                targetEntityName: drv.name,
                periodKey,
                targetTrips,
                targetKm,
                maxMealExpense,
                notes: mv.notes || undefined,
                createdBy: req.authUser!.id,
                createdByName: req.authUser!.name,
                createdAt: now,
                updatedAt: now,
              });
              insertedCount += 1;
            }
          }
        }

        const log: ImportBatchLog = {
          id: batchId,
          importType,
          fileName,
          totalRows: preview.totalRows,
          insertedCount,
          skippedDuplicateCount,
          updatedCount,
          errorCount,
          summary: `${importType}: ${insertedCount} inserido(s), ${updatedCount} atualizado(s), ${skippedDuplicateCount} duplicado(s)/protegido(s), ${errorCount} erro(s).`,
          warnings,
          importedBy: req.authUser!.id,
          importedByName: req.authUser!.name,
          createdAt: now,
        };
        db.importBatches.unshift(log);
        appendAuditLog(db, {
          action: 'IMPORT_DATA',
          entityType: 'IMPORT',
          entityId: batchId,
          summary: `Importação ${fileName} (${log.summary})`,
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return log;
      });

      broadcastRealtimeEvent('IMPORT_COMPLETED', { batchId: batchLog.id, importType });
      res.status(201).json(batchLog);
    }
  );

  app.patch(
    '/api/settings',
    requireAuth,
    requireRole(['ADMINISTRADOR']),
    async (req: AuthenticatedRequest, res: Response) => {
      const updated = await mutateDb((db) => {
        if (req.body?.companyName !== undefined) {
          const name = cleanStr(req.body.companyName, 120);
          if (name) db.settings.companyName = name;
        }
        if (req.body?.baseCity !== undefined) {
          const city = cleanStr(req.body.baseCity, 80);
          if (city) db.settings.baseCity = city;
        }
        if (req.body?.defaultTargetTripsPerDriverMonth !== undefined) {
          const n = Number(req.body.defaultTargetTripsPerDriverMonth);
          if (Number.isFinite(n) && n >= 1 && n <= 200) {
            db.settings.defaultTargetTripsPerDriverMonth = Math.round(n);
          }
        }
        if (typeof req.body?.allowOperatorDelete === 'boolean') {
          db.settings.allowOperatorDelete = req.body.allowOperatorDelete;
        }
        if (typeof req.body?.requireGpsOnDriverEvents === 'boolean') {
          db.settings.requireGpsOnDriverEvents = req.body.requireGpsOnDriverEvents;
        }
        if (typeof req.body?.allowSimultaneousDriverTrips === 'boolean') {
          db.settings.allowSimultaneousDriverTrips = req.body.allowSimultaneousDriverTrips;
        }
        if (req.body?.tripDelayAlertHours !== undefined) {
          const h = Number(req.body.tripDelayAlertHours);
          if (Number.isFinite(h) && h >= 1 && h <= 168) {
            db.settings.tripDelayAlertHours = Math.round(h);
          }
        }
        if (Array.isArray(req.body?.requiredTripFields)) {
          db.settings.requiredTripFields = req.body.requiredTripFields.filter(
            (f: unknown): f is TripRequiredFieldKey =>
              typeof f === 'string' && VALID_REQUIRED_FIELDS.includes(f as TripRequiredFieldKey)
          );
        }
        if (Array.isArray(req.body?.kpiDefinitions)) {
          const nextDefs: KpiDefinition[] = [];
          const nowIso = new Date().toISOString();
          for (const raw of req.body.kpiDefinitions) {
            if (!raw || typeof raw !== 'object') continue;
            const item = raw as Partial<KpiDefinition>;
            if (!item.code || !VALID_KPI_CODES.includes(item.code)) continue;
            const existing = db.settings.kpiDefinitions.find((k) => k.code === item.code);
            const startEvent =
              item.startEvent && VALID_EVENT_KEYS.includes(item.startEvent)
                ? item.startEvent
                : existing?.startEvent;
            const endEvent =
              item.endEvent && VALID_EVENT_KEYS.includes(item.endEvent)
                ? item.endEvent
                : existing?.endEvent;
            const calculationMode =
              item.calculationMode && VALID_CALC_MODES.includes(item.calculationMode)
                ? item.calculationMode
                : existing?.calculationMode ?? 'EVENT_DIFF_AVG';
            const polarity =
              item.polarity && VALID_POLARITIES.includes(item.polarity)
                ? item.polarity
                : existing?.polarity ?? 'LOWER_IS_BETTER';
            const periodicity =
              item.periodicity && VALID_PERIODICITIES.includes(item.periodicity)
                ? item.periodicity
                : existing?.periodicity ?? 'MENSAL';
            const targetVal = cleanOptionalNum(item.targetValue) ?? null;

            nextDefs.push({
              code: item.code,
              acronym: item.code,
              name: cleanStr(item.name, 100) || existing?.name || item.code,
              description: cleanStr(item.description, 500) || existing?.description || '',
              formulaLabel: cleanStr(item.formulaLabel, 200) || existing?.formulaLabel || '',
              startEvent: calculationMode === 'EVENT_DIFF_AVG' ? startEvent : undefined,
              endEvent: calculationMode === 'EVENT_DIFF_AVG' ? endEvent : undefined,
              calculationMode,
              unit: calculationMode === 'EVENT_DIFF_AVG' ? 'hours' : 'km',
              targetValue: targetVal,
              polarity,
              active: typeof item.active === 'boolean' ? item.active : existing?.active ?? true,
              periodicity,
              confirmed: typeof item.confirmed === 'boolean' ? item.confirmed : existing?.confirmed ?? true,
              updatedAt: nowIso,
            });
          }
          if (nextDefs.length > 0) {
            db.settings.kpiDefinitions = nextDefs;
          }
        }
        db.settings.updatedAt = new Date().toISOString();
        appendAuditLog(db, {
          action: 'UPDATE_SETTINGS',
          entityType: 'SETTINGS',
          entityId: 'global',
          summary: Array.isArray(req.body?.kpiDefinitions)
            ? 'Configurações e fórmulas dos KPIs operacionais atualizadas'
            : 'Configurações operacionais da plataforma atualizadas',
          performedBy: req.authUser!.id,
          performedByName: req.authUser!.name,
        });
        return db.settings;
      });
      broadcastRealtimeEvent('SETTINGS_UPDATED', {});
      res.json(updated);
    }
  );

  // Vite dev middleware or production static assets
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Puxada Pau Brasil Guarabira server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
