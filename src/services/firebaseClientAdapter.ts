import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { getDownloadURL, ref as storageRef, uploadBytes } from 'firebase/storage';
import { INITIAL_KPI_DEFINITIONS, INITIAL_SETTINGS } from '../constants/defaultSettings.ts';
import { db, storage } from '../lib/firebase.ts';
import { parseDateSafe, parseNumericKm } from '../utils/analytics.ts';
import type {
  AuditLog,
  DataOriginSource,
  Driver,
  DriverTimeOff,
  EntityStatus,
  Factory,
  GoalConfig,
  GoalScope,
  GpsCoordinates,
  ImportBatchLog,
  ImportBatchStatus,
  ImportDataType,
  MealRecord,
  MealType,
  MileageRecord,
  MileageValidationStatus,
  Occurrence,
  OccurrenceType,
  PlatformSettings,
  TimeOffStatus,
  Trip,
  TripEventRecord,
  TripStatus,
  TripStepKey,
  UserAccount,
  UserRole,
  Vehicle,
  VehicleLastKmSummary,
} from '../types.ts';
import type { ParsedInputsMetadata } from '../utils/importParser.ts';
import type { ImportPreviewReport } from '../utils/logisticsModules.ts';
import {
  computeKmDriven,
  detectMileageConflictsAndDuplicates,
  validateAndPreviewImportRows,
} from '../utils/logisticsModules.ts';
import {
  executeAutoLinkForDriver,
  executeAutoLinkForFactory,
  executeAutoLinkForVehicle,
  executeCommitImportLifecycle,
} from '../utils/importPersistence.ts';
import type {
  AutoLinkPersistenceAdapter,
  PendingTripRecord,
  PersistTripsResult,
  TripPersistenceFailure,
  TripPersistenceOp,
} from '../utils/importPersistence.ts';
import {
  isTripActive,
  STEP_METADATA,
  validateStepTransition,
} from '../utils/liveOperations.ts';
import type { OfflineQueuedAction } from '../utils/offlineQueue.ts';
import {
  canDriverAssumeTrip,
  canDriverStartTripStep1,
  validateEndOdometer,
  validateScheduleConflicts,
  validateScheduleTimeWindow,
  validateStartOdometer,
  validateTimeOffConflicts,
} from '../utils/scheduling.ts';
import type { ScheduleConflictItem, ScheduleConflictReport } from '../utils/scheduling.ts';
import { normalizeMatricula, resolveMatriculaLoginEmail } from '../utils/matriculaAuth.ts';
import type { AuthSessionResponse, OperationalDataResponse } from './api.ts';

const BOOTSTRAPPED_ADMIN_EMAIL = 'kathyelarmazempbr@gmail.com';
const EXTENDED_SETTINGS_KEY = 'puxada_extended_settings_v1';

let activeStandaloneUser: UserAccount | null = null;
let cachedStandaloneData: OperationalDataResponse | null = null;

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

function formatFirestoreError(err: unknown): { code: string; message: string } {
  const code =
    typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : 'firestore-error';
  const message = err instanceof Error ? err.message : String(err || 'Erro desconhecido no Firestore.');
  return { code, message };
}

function makeId(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return sanitizeId(`${prefix}-${rand}`);
}

function toIso(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (
    typeof value === 'object' &&
    value !== null &&
    'toDate' in value &&
    typeof (value as { toDate?: unknown }).toDate === 'function'
  ) {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function loadExtendedSettings(): Partial<PlatformSettings> {
  try {
    const raw = localStorage.getItem(EXTENDED_SETTINGS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<PlatformSettings>;
  } catch {
    return {};
  }
}

function saveExtendedSettings(patch: Partial<PlatformSettings>): void {
  try {
    const current = loadExtendedSettings();
    localStorage.setItem(EXTENDED_SETTINGS_KEY, JSON.stringify({ ...current, ...patch }));
  } catch {
    // Ignore storage quota errors
  }
}

async function safeGetDocs(
  q: ReturnType<typeof collection> | ReturnType<typeof query>,
  label = 'collection'
): Promise<Array<Record<string, unknown>>> {
  try {
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }));
  } catch (err) {
    console.warn(`Firestore query (${label}) fallback:`, err instanceof Error ? err.message : err);
    return [];
  }
}

function computeVehicleLastKmMapFromSnapshot(
  trips: Trip[],
  mileageLogs: MileageRecord[]
): Record<string, VehicleLastKmSummary> {
  const map: Record<string, VehicleLastKmSummary> = {};

  const consider = (
    vehicleId: string,
    km: number | undefined,
    date: string | undefined,
    source: VehicleLastKmSummary['source'],
    tripNumber?: string
  ) => {
    if (!vehicleId || typeof km !== 'number' || !Number.isFinite(km) || km < 0) return;
    const d = date || '';
    const existing = map[vehicleId];
    if (!existing || d > existing.date || (d === existing.date && km > existing.km)) {
      map[vehicleId] = { km, date: d, source, tripNumber };
    }
  };

  for (const trip of trips) {
    if (trip.status === 'CANCELADA') continue;
    consider(
      trip.vehicleId,
      trip.endKm,
      trip.endKmRecordedAt || trip.returnDate || trip.endDate || trip.updatedAt,
      'TRIP_END',
      trip.tripNumber
    );
    consider(
      trip.vehicleId,
      trip.startKm,
      trip.startKmRecordedAt || trip.departureDate || trip.assumedAt || trip.createdAt,
      'TRIP_START',
      trip.tripNumber
    );
  }

  for (const log of mileageLogs) {
    if (log.validationStatus === 'DUPLICADO_IGNORADO') continue;
    consider(log.vehicleId, log.endKm, log.date || log.createdAt, 'MILEAGE_LOG', log.tripNumber);
  }

  return map;
}

const SESSION_STORAGE_KEY = 'puxada_active_user_session';

async function hashPassword(plain: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const encoder = new TextEncoder();
      const data = encoder.encode(plain);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fallback below
    }
  }
  let h = 0;
  for (let i = 0; i < plain.length; i++) {
    h = (Math.imul(31, h) + plain.charCodeAt(i)) | 0;
  }
  return `h_${Math.abs(h).toString(16)}`;
}

function saveStoredSession(user: UserAccount | null): void {
  try {
    if (user) {
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user));
    } else {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota
  }
}

function loadStoredSession(): UserAccount | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as UserAccount;
  } catch {
    return null;
  }
}

export function setStandaloneActiveUser(user: UserAccount | null): void {
  activeStandaloneUser = user;
  saveStoredSession(user);
  if (!user) {
    cachedStandaloneData = null;
  }
}

export function getStandaloneActiveUser(): UserAccount | null {
  if (!activeStandaloneUser) {
    activeStandaloneUser = loadStoredSession();
  }
  return activeStandaloneUser;
}

function toPublicEmail(rawEmail: unknown): string | undefined {
  if (typeof rawEmail !== 'string') return undefined;
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed || trimmed.endsWith('@acesso.paubrasil.local')) return undefined;
  return trimmed;
}

function extractMatriculaFromRecord(raw: Record<string, unknown>, fallbackEmail?: string, role?: UserRole, uid?: string): string {
  if (typeof raw.matricula === 'string' && raw.matricula.trim()) {
    return raw.matricula.trim().toUpperCase();
  }
  if (typeof raw.driverCode === 'string' && raw.driverCode.trim()) {
    return raw.driverCode.trim().toUpperCase();
  }
  if (fallbackEmail && fallbackEmail.endsWith('@acesso.paubrasil.local')) {
    return fallbackEmail.split('@')[0].toUpperCase();
  }
  if (role === 'ADMINISTRADOR') return 'ADM01';
  return (uid || String(raw.uid || raw.id || '')).slice(0, 8).toUpperCase();
}

export async function getBootstrapStatus(): Promise<{ bootstrapped: boolean }> {
  try {
    const snap = await getDoc(doc(db, 'system', 'bootstrap'));
    if (snap.exists() && snap.data()?.bootstrapped === true) {
      return { bootstrapped: true };
    }
    // Also check if any admin user exists in users collection
    const qAdmin = query(collection(db, 'users'), where('role', '==', 'ADMINISTRADOR'));
    const adminDocs = await getDocs(qAdmin).catch(() => null);
    if (adminDocs && !adminDocs.empty) {
      return { bootstrapped: true };
    }
    return { bootstrapped: false };
  } catch {
    return { bootstrapped: true };
  }
}

export async function resolveStandaloneFirebaseSession(): Promise<AuthSessionResponse> {
  const current = getStandaloneActiveUser();
  if (!current) {
    throw new Error('Sessão não encontrada. Faça login com sua Matrícula e Senha.');
  }

  try {
    const userSnap = await getDoc(doc(db, 'users', current.id)).catch(() => null);
    if (userSnap && userSnap.exists()) {
      const raw = userSnap.data() as Record<string, unknown>;
      if (raw.active === false || raw.blocked === true) {
        setStandaloneActiveUser(null);
        throw new Error('Usuário desativado ou bloqueado. Contate o administrador.');
      }
      const role = (raw.role as UserRole) || current.role;
      const matricula = extractMatriculaFromRecord(raw, typeof raw.email === 'string' ? raw.email : undefined, role, current.id);
      const updated: UserAccount = {
        ...current,
        name: String(raw.name || current.name),
        funcao: typeof raw.funcao === 'string' ? raw.funcao : current.funcao,
        email: toPublicEmail(raw.email) ?? current.email,
        role,
        matricula,
        driverId: typeof raw.driverId === 'string' ? raw.driverId : current.driverId,
        driverCode: typeof raw.driverCode === 'string' ? raw.driverCode : current.driverCode,
        avatarUrl: typeof raw.avatarUrl === 'string' ? raw.avatarUrl : current.avatarUrl,
        active: true,
        blocked: false,
      };
      setStandaloneActiveUser(updated);
      return { token: `session-${updated.id}`, user: updated };
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('desativado')) {
      throw err;
    }
  }

  return { token: `session-${current.id}`, user: current };
}

function requireStandaloneUser(): { user: UserAccount; uid: string } {
  const user = getStandaloneActiveUser();
  if (!user) {
    throw new Error('Sessão expirada. Faça login novamente.');
  }
  return { user, uid: user.id };
}

function requireStaffWriter(): { user: UserAccount; uid: string } {
  const ctx = requireStandaloneUser();
  if (
    ctx.user.role !== 'ADMINISTRADOR' &&
    ctx.user.role !== 'SUPERVISOR' &&
    ctx.user.role !== 'OPERADOR'
  ) {
    throw new Error('Permissão insuficiente para alterar registros operacionais.');
  }
  return ctx;
}

function requireAdmin(): { user: UserAccount; uid: string } {
  const ctx = requireStandaloneUser();
  if (ctx.user.role !== 'ADMINISTRADOR') {
    throw new Error('Acesso restrito a administradores.');
  }
  return ctx;
}

async function appendStandaloneAuditLog(params: {
  action: AuditLog['action'];
  entityType: AuditLog['entityType'];
  entityId: string;
  summary: string;
}): Promise<void> {
  const user = getStandaloneActiveUser();
  const logId = makeId('log');
  await setDoc(doc(db, 'auditLogs', logId), {
    id: logId,
    action: params.action.slice(0, 80),
    entityType: params.entityType.slice(0, 40),
    entityId: params.entityId.slice(0, 128),
    summary: params.summary.slice(0, 600),
    performedBy: user?.id || 'sistema',
    createdAt: serverTimestamp(),
  }).catch(() => undefined);
}

function mapFactory(raw: Record<string, unknown>): Factory {
  return {
    id: String(raw.id),
    code: String(raw.code || raw.id),
    name: String(raw.name || ''),
    uf: String(raw.uf || 'PB'),
    status: (raw.status === 'INATIVO' ? 'INATIVO' : 'ATIVO') as EntityStatus,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    createdAt: toIso(raw.createdAt),
    updatedAt: toIso(raw.updatedAt),
  };
}

function mapDriver(raw: Record<string, unknown>): Driver {
  return {
    id: String(raw.id),
    code: String(raw.code || ''),
    name: String(raw.name || ''),
    status: (raw.status === 'INATIVO' ? 'INATIVO' : 'ATIVO') as EntityStatus,
    uid: typeof raw.uid === 'string' ? raw.uid : undefined,
    email: typeof raw.email === 'string' ? raw.email : undefined,
    blocked: typeof raw.blocked === 'boolean' ? raw.blocked : undefined,
    avatarUrl: typeof raw.avatarUrl === 'string' ? raw.avatarUrl : undefined,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    createdAt: toIso(raw.createdAt),
    updatedAt: toIso(raw.updatedAt),
  };
}

function mapVehicle(raw: Record<string, unknown>): Vehicle {
  return {
    id: String(raw.id),
    plate: String(raw.plate || ''),
    model: typeof raw.model === 'string' ? raw.model : undefined,
    status: (raw.status === 'INATIVO' ? 'INATIVO' : 'ATIVO') as EntityStatus,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    createdAt: toIso(raw.createdAt),
    updatedAt: toIso(raw.updatedAt),
  };
}

function formatLocalDateTime(dt: Date): string {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  const ss = String(dt.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}`;
}

function normalizeTripDateField(rawValue: unknown): string | undefined {
  if (rawValue === null || rawValue === undefined) return undefined;
  if (typeof rawValue === 'string') {
    const trimmed = rawValue.trim();
    if (!trimmed) return undefined;
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed;
    const parsed = parseDateSafe(trimmed);
    return parsed ? formatLocalDateTime(parsed) : trimmed;
  }
  if (typeof rawValue === 'number') {
    const parsed = parseDateSafe(rawValue);
    return parsed ? formatLocalDateTime(parsed) : undefined;
  }
  const parsed = parseDateSafe(rawValue);
  return parsed ? parsed.toISOString() : undefined;
}

function mapTrip(raw: Record<string, unknown>): Trip {
  return {
    id: String(raw.id),
    tripNumber: String(raw.tripNumber || raw.id),
    orderNumbers: Array.isArray(raw.orderNumbers) ? raw.orderNumbers.map(String) : undefined,
    puxadaDate: normalizeTripDateField(raw.puxadaDate),
    agendamentoDateTime: normalizeTripDateField(raw.agendamentoDateTime),
    agendamentoStartTime: typeof raw.agendamentoStartTime === 'string' ? raw.agendamentoStartTime : undefined,
    agendamentoEndTime: typeof raw.agendamentoEndTime === 'string' ? raw.agendamentoEndTime : undefined,
    agendamentoImageUrl: typeof raw.agendamentoImageUrl === 'string' ? raw.agendamentoImageUrl : undefined,
    agendamentoStoragePath: typeof raw.agendamentoStoragePath === 'string' ? raw.agendamentoStoragePath : undefined,
    produtosImageUrl: typeof raw.produtosImageUrl === 'string' ? raw.produtosImageUrl : undefined,
    produtosStoragePath: typeof raw.produtosStoragePath === 'string' ? raw.produtosStoragePath : undefined,
    driverId: String(raw.driverId || ''),
    driverCode: String(raw.driverCode || ''),
    driverName: String(raw.driverName || ''),
    driverUid: typeof raw.driverUid === 'string' ? raw.driverUid : undefined,
    factoryId: String(raw.factoryId || ''),
    factoryCode: String(raw.factoryCode || ''),
    factoryName: String(raw.factoryName || ''),
    factoryUf: String(raw.factoryUf || ''),
    vehicleId: String(raw.vehicleId || ''),
    vehiclePlate: String(raw.vehiclePlate || ''),
    status: (raw.status as TripStatus) || 'PROGRAMADA',
    scheduledDate: normalizeTripDateField(raw.scheduledDate),
    scheduledTime: typeof raw.scheduledTime === 'string' ? raw.scheduledTime : undefined,
    assumedAt: normalizeTripDateField(raw.assumedAt),
    assumedBy: typeof raw.assumedBy === 'string' ? raw.assumedBy : undefined,
    assumedByName: typeof raw.assumedByName === 'string' ? raw.assumedByName : undefined,
    overrideTimeOff: typeof raw.overrideTimeOff === 'boolean' ? raw.overrideTimeOff : undefined,
    adjustmentRequestedAt: normalizeTripDateField(raw.adjustmentRequestedAt),
    adjustmentRequestReason: typeof raw.adjustmentRequestReason === 'string' ? raw.adjustmentRequestReason : undefined,
    departureDate: normalizeTripDateField(raw.departureDate) || '',
    arrivalDate: normalizeTripDateField(raw.arrivalDate),
    waitStartDate: normalizeTripDateField(raw.waitStartDate),
    unloadingStartDate: normalizeTripDateField(raw.unloadingStartDate),
    unloadingDate: normalizeTripDateField(raw.unloadingDate),
    unloadingEndDate: normalizeTripDateField(raw.unloadingEndDate),
    factoryDepartureDate: normalizeTripDateField(raw.factoryDepartureDate),
    returnDate: normalizeTripDateField(raw.returnDate),
    endDate: normalizeTripDateField(raw.endDate),
    startKm: parseNumericKm(raw.startKm) ?? undefined,
    startKmRecordedAt: normalizeTripDateField(raw.startKmRecordedAt),
    startKmRecordedBy: typeof raw.startKmRecordedBy === 'string' ? raw.startKmRecordedBy : undefined,
    startKmRecordedByName: typeof raw.startKmRecordedByName === 'string' ? raw.startKmRecordedByName : undefined,
    endKm: parseNumericKm(raw.endKm) ?? undefined,
    endKmRecordedAt: normalizeTripDateField(raw.endKmRecordedAt),
    endKmRecordedBy: typeof raw.endKmRecordedBy === 'string' ? raw.endKmRecordedBy : undefined,
    endKmRecordedByName: typeof raw.endKmRecordedByName === 'string' ? raw.endKmRecordedByName : undefined,
    kmDriven: parseNumericKm(raw.kmDriven) ?? undefined,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    dataOrigin: raw.dataOrigin as DataOriginSource | undefined,
    importBatchId: typeof raw.importBatchId === 'string' ? raw.importBatchId : undefined,
    sourceFileName: typeof raw.sourceFileName === 'string' ? raw.sourceFileName : undefined,
    sourceSheetName: typeof raw.sourceSheetName === 'string' ? raw.sourceSheetName : undefined,
    originalRowIndex: typeof raw.originalRowIndex === 'number' ? raw.originalRowIndex : undefined,
    nfSaida: typeof raw.nfSaida === 'string' ? raw.nfSaida : undefined,
    nfChegada: typeof raw.nfChegada === 'string' ? raw.nfChegada : undefined,
    isIncomplete: typeof raw.isIncomplete === 'boolean' ? raw.isIncomplete : undefined,
    importPendingFields: Array.isArray(raw.importPendingFields)
      ? raw.importPendingFields.map(String)
      : undefined,
    importWarnings: Array.isArray(raw.importWarnings)
      ? raw.importWarnings.map(String)
      : undefined,
    correctionHistory: Array.isArray(raw.correctionHistory)
      ? (raw.correctionHistory as Trip['correctionHistory'])
      : undefined,
    createdBy: String(raw.ownerUid || raw.createdBy || ''),
    createdByName: String(raw.createdByName || 'Plataforma'),
    driverVinculado: typeof raw.driverVinculado === 'boolean' ? raw.driverVinculado : Boolean(raw.driverId),
    vehicleVinculado: typeof raw.vehicleVinculado === 'boolean' ? raw.vehicleVinculado : Boolean(raw.vehicleId),
    factoryVinculado: typeof raw.factoryVinculado === 'boolean' ? raw.factoryVinculado : Boolean(raw.factoryId),
    createdAt: toIso(raw.createdAt),
    updatedAt: toIso(raw.updatedAt),
  };
}

function buildAllowedTripDoc(trip: Trip, ownerUid: string, isCreate: boolean): Record<string, unknown> {
  const safeFactoryUf = (trip.factoryUf || 'ND').trim().toUpperCase().padEnd(2, 'D').slice(0, 2);
  const payload: Record<string, unknown> = {
    id: sanitizeId(trip.id),
    tripNumber: (trip.tripNumber || trip.id).slice(0, 80),
    ownerUid: sanitizeId(ownerUid),
    driverId: trip.driverId ? sanitizeId(trip.driverId) : '',
    driverCode: (trip.driverCode || 'PENDENTE').slice(0, 40),
    driverName: (trip.driverName || 'Motorista Não Cadastrado').slice(0, 120),
    driverVinculado: typeof trip.driverVinculado === 'boolean' ? trip.driverVinculado : Boolean(trip.driverId),
    factoryId: trip.factoryId ? sanitizeId(trip.factoryId) : '',
    factoryCode: (trip.factoryCode || 'PENDENTE').slice(0, 40),
    factoryName: (trip.factoryName || 'Fábrica Não Cadastrada').slice(0, 120),
    factoryUf: safeFactoryUf,
    factoryVinculado: typeof trip.factoryVinculado === 'boolean' ? trip.factoryVinculado : Boolean(trip.factoryId),
    vehicleId: trip.vehicleId ? sanitizeId(trip.vehicleId) : '',
    vehiclePlate: (trip.vehiclePlate || '').slice(0, 16),
    vehicleVinculado: typeof trip.vehicleVinculado === 'boolean' ? trip.vehicleVinculado : Boolean(trip.vehicleId),
    status: trip.status,
    departureDate: (trip.departureDate || '').slice(0, 40),
    updatedAt: serverTimestamp(),
  };
  if (isCreate) {
    payload.createdAt = serverTimestamp();
  }
  if (trip.driverUid) payload.driverUid = sanitizeId(trip.driverUid);
  if (Array.isArray(trip.orderNumbers) && trip.orderNumbers.length > 0) {
    payload.orderNumbers = trip.orderNumbers.slice(0, 50).map((s) => String(s).slice(0, 80));
  }
  if (trip.puxadaDate) payload.puxadaDate = trip.puxadaDate.slice(0, 30);
  if (trip.agendamentoDateTime) payload.agendamentoDateTime = trip.agendamentoDateTime.slice(0, 40);
  if (trip.agendamentoStartTime) payload.agendamentoStartTime = trip.agendamentoStartTime.slice(0, 10);
  if (trip.agendamentoEndTime) payload.agendamentoEndTime = trip.agendamentoEndTime.slice(0, 10);
  if (trip.agendamentoImageUrl) payload.agendamentoImageUrl = trip.agendamentoImageUrl.slice(0, 1000);
  if (trip.agendamentoStoragePath) payload.agendamentoStoragePath = trip.agendamentoStoragePath.slice(0, 500);
  if (trip.produtosImageUrl) payload.produtosImageUrl = trip.produtosImageUrl.slice(0, 1000);
  if (trip.produtosStoragePath) payload.produtosStoragePath = trip.produtosStoragePath.slice(0, 500);
  if (trip.scheduledDate) payload.scheduledDate = trip.scheduledDate.slice(0, 20);
  if (trip.scheduledTime) payload.scheduledTime = trip.scheduledTime.slice(0, 10);
  if (trip.assumedAt) payload.assumedAt = trip.assumedAt.slice(0, 40);
  if (trip.assumedBy) payload.assumedBy = sanitizeId(trip.assumedBy);
  if (trip.assumedByName) payload.assumedByName = trip.assumedByName.slice(0, 120);
  if (typeof trip.overrideTimeOff === 'boolean') payload.overrideTimeOff = trip.overrideTimeOff;
  if (trip.adjustmentRequestedAt) payload.adjustmentRequestedAt = trip.adjustmentRequestedAt.slice(0, 40);
  if (trip.adjustmentRequestReason) payload.adjustmentRequestReason = trip.adjustmentRequestReason.slice(0, 500);
  if (trip.arrivalDate) payload.arrivalDate = trip.arrivalDate.slice(0, 40);
  if (trip.waitStartDate) payload.waitStartDate = trip.waitStartDate.slice(0, 40);
  if (trip.unloadingStartDate) payload.unloadingStartDate = trip.unloadingStartDate.slice(0, 40);
  if (trip.unloadingEndDate) payload.unloadingEndDate = trip.unloadingEndDate.slice(0, 40);
  if (trip.factoryDepartureDate) payload.factoryDepartureDate = trip.factoryDepartureDate.slice(0, 40);
  if (trip.returnDate) payload.returnDate = trip.returnDate.slice(0, 40);
  if (trip.endDate) payload.endDate = trip.endDate.slice(0, 40);
  if (typeof trip.startKm === 'number' && Number.isFinite(trip.startKm) && trip.startKm >= 0) {
    payload.startKm = trip.startKm;
  }
  if (trip.startKmRecordedAt) payload.startKmRecordedAt = trip.startKmRecordedAt.slice(0, 40);
  if (trip.startKmRecordedBy) payload.startKmRecordedBy = sanitizeId(trip.startKmRecordedBy);
  if (trip.startKmRecordedByName) payload.startKmRecordedByName = trip.startKmRecordedByName.slice(0, 120);
  if (typeof trip.endKm === 'number' && Number.isFinite(trip.endKm) && trip.endKm >= 0) {
    payload.endKm = trip.endKm;
  }
  if (trip.endKmRecordedAt) payload.endKmRecordedAt = trip.endKmRecordedAt.slice(0, 40);
  if (trip.endKmRecordedBy) payload.endKmRecordedBy = sanitizeId(trip.endKmRecordedBy);
  if (trip.endKmRecordedByName) payload.endKmRecordedByName = trip.endKmRecordedByName.slice(0, 120);
  if (typeof trip.kmDriven === 'number' && Number.isFinite(trip.kmDriven) && trip.kmDriven >= 0) {
    payload.kmDriven = trip.kmDriven;
  }
  if (trip.notes) payload.notes = trip.notes.slice(0, 1000);
  if (trip.dataOrigin) payload.dataOrigin = trip.dataOrigin;
  if (trip.importBatchId) payload.importBatchId = trip.importBatchId.slice(0, 128);
  if (trip.sourceFileName) payload.sourceFileName = trip.sourceFileName.slice(0, 255);
  if (trip.sourceSheetName) payload.sourceSheetName = trip.sourceSheetName.slice(0, 80);
  if (typeof trip.originalRowIndex === 'number' && Number.isFinite(trip.originalRowIndex)) {
    payload.originalRowIndex = Math.max(1, Math.round(trip.originalRowIndex));
  }
  if (trip.nfSaida) payload.nfSaida = trip.nfSaida.slice(0, 80);
  if (trip.nfChegada) payload.nfChegada = trip.nfChegada.slice(0, 80);
  if (typeof trip.isIncomplete === 'boolean') payload.isIncomplete = trip.isIncomplete;
  if (Array.isArray(trip.importPendingFields) && trip.importPendingFields.length > 0) {
    payload.importPendingFields = trip.importPendingFields.slice(0, 20).map((s) => String(s).slice(0, 40));
  }
  if (Array.isArray(trip.importWarnings) && trip.importWarnings.length > 0) {
    payload.importWarnings = trip.importWarnings.slice(0, 20).map((s) => String(s).slice(0, 200));
  }
  if (Array.isArray(trip.correctionHistory) && trip.correctionHistory.length > 0) {
    payload.correctionHistory = trip.correctionHistory.slice(-100);
  }
  if (typeof trip.driverVinculado === 'boolean') payload.driverVinculado = trip.driverVinculado;
  if (typeof trip.vehicleVinculado === 'boolean') payload.vehicleVinculado = trip.vehicleVinculado;
  if (typeof trip.factoryVinculado === 'boolean') payload.factoryVinculado = trip.factoryVinculado;
  return payload;
}

const firestoreAutoLinkAdapter: AutoLinkPersistenceAdapter = {
  async queryPendingTrips(flagField) {
    const q = query(collection(db, 'trips'), where(flagField, '==', false));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const raw = d.data() as Record<string, unknown>;
      return {
        id: d.id,
        driverId: typeof raw.driverId === 'string' ? raw.driverId : undefined,
        driverCode: typeof raw.driverCode === 'string' ? raw.driverCode : undefined,
        driverName: typeof raw.driverName === 'string' ? raw.driverName : undefined,
        driverVinculado: typeof raw.driverVinculado === 'boolean' ? raw.driverVinculado : undefined,
        factoryId: typeof raw.factoryId === 'string' ? raw.factoryId : undefined,
        factoryCode: typeof raw.factoryCode === 'string' ? raw.factoryCode : undefined,
        factoryName: typeof raw.factoryName === 'string' ? raw.factoryName : undefined,
        factoryUf: typeof raw.factoryUf === 'string' ? raw.factoryUf : undefined,
        factoryVinculado: typeof raw.factoryVinculado === 'boolean' ? raw.factoryVinculado : undefined,
        vehicleId: typeof raw.vehicleId === 'string' ? raw.vehicleId : undefined,
        vehiclePlate: typeof raw.vehiclePlate === 'string' ? raw.vehiclePlate : undefined,
        vehicleVinculado: typeof raw.vehicleVinculado === 'boolean' ? raw.vehicleVinculado : undefined,
        importPendingFields: Array.isArray(raw.importPendingFields)
          ? raw.importPendingFields.map(String)
          : undefined,
        importWarnings: Array.isArray(raw.importWarnings) ? raw.importWarnings.map(String) : undefined,
        isIncomplete: typeof raw.isIncomplete === 'boolean' ? raw.isIncomplete : undefined,
      } satisfies PendingTripRecord;
    });
  },
  async updatePendingTrips(updates) {
    const CHUNK = 400;
    for (let i = 0; i < updates.length; i += CHUNK) {
      const slice = updates.slice(i, i + CHUNK);
      const batch = writeBatch(db);
      for (const item of slice) {
        batch.update(doc(db, 'trips', sanitizeId(item.id)), {
          ...item.patch,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
    cachedStandaloneData = null;
  },
};

async function autoLinkPendingTripsForDriver(
  driverId: string,
  driverCode: string,
  driverName: string,
  driverUid?: string
) {
  try {
    await executeAutoLinkForDriver(firestoreAutoLinkAdapter, {
      id: driverId,
      code: driverCode,
      name: driverName,
      uid: driverUid,
    });
  } catch (err) {
    console.warn('Auto-link pending trips for driver error:', err);
  }
}

async function autoLinkPendingTripsForVehicle(vehicleId: string, vehiclePlate: string) {
  try {
    await executeAutoLinkForVehicle(firestoreAutoLinkAdapter, {
      id: vehicleId,
      plate: vehiclePlate,
    });
  } catch (err) {
    console.warn('Auto-link pending trips for vehicle error:', err);
  }
}

async function autoLinkPendingTripsForFactory(
  factoryId: string,
  factoryCode: string,
  factoryName: string,
  factoryUf: string
) {
  try {
    await executeAutoLinkForFactory(firestoreAutoLinkAdapter, {
      id: factoryId,
      code: factoryCode,
      name: factoryName,
      uf: factoryUf,
    });
  } catch (err) {
    console.warn('Auto-link pending trips for factory error:', err);
  }
}

async function getSnapshot(): Promise<OperationalDataResponse> {
  if (cachedStandaloneData) return cachedStandaloneData;
  return await firebaseAdapter.getData();
}

export const firebaseAdapter = {
  async bootstrapAdmin(payload: {
    matricula: string;
    name: string;
    password: string;
  }): Promise<AuthSessionResponse> {
    const name = payload.name.trim();
    if (name.length < 2) {
      throw new Error('Informe o nome completo do administrador.');
    }
    if (payload.password.length < 6) {
      throw new Error('A senha deve possuir no mínimo 6 caracteres.');
    }
    const normalizedMatricula = normalizeMatricula(payload.matricula);
    if (!normalizedMatricula) {
      throw new Error('Informe a matrícula do administrador.');
    }

    const bootstrapRef = doc(db, 'system', 'bootstrap');
    const existingBootstrap = await getDoc(bootstrapRef).catch(() => null);
    if (existingBootstrap?.exists() && existingBootstrap.data()?.bootstrapped === true) {
      throw new Error('A plataforma já foi inicializada. Faça login com sua Matrícula e Senha.');
    }

    const uid = sanitizeId(`usr_${normalizedMatricula.toLowerCase()}`);
    const pHash = await hashPassword(payload.password);
    const nowIso = new Date().toISOString();

    const batch = writeBatch(db);
    batch.set(bootstrapRef, {
      bootstrapped: true,
      adminUid: uid,
      createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'admins', uid), {
      uid,
      createdAt: serverTimestamp(),
    });
    batch.set(doc(db, 'users', uid), {
      uid,
      ownerUid: uid,
      matricula: normalizedMatricula,
      driverCode: normalizedMatricula,
      name: name.slice(0, 120),
      funcao: 'Administrador',
      role: 'ADMINISTRADOR',
      password: payload.password,
      passwordHash: pHash,
      active: true,
      blocked: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    const account: UserAccount = {
      id: uid,
      firebaseUid: uid,
      matricula: normalizedMatricula,
      name,
      funcao: 'Administrador',
      role: 'ADMINISTRADOR',
      driverCode: normalizedMatricula,
      authProvider: 'firebase',
      active: true,
      blocked: false,
      createdAt: nowIso,
      lastLoginAt: nowIso,
    };
    setStandaloneActiveUser(account);
    return { token: `session-${uid}`, user: account };
  },

  async login(payload: { matricula: string; password: string }): Promise<AuthSessionResponse> {
    const normalizedMatricula = normalizeMatricula(payload.matricula);
    if (!normalizedMatricula) {
      throw new Error('Informe sua Matrícula.');
    }
    if (!payload.password) {
      throw new Error('Informe sua Senha.');
    }

    // Direct Firestore lookup by matricula, driverCode, or doc ID
    let foundDoc: { id: string; data: Record<string, unknown> } | null = null;

    // 1. Try query where matricula == normalizedMatricula
    const qMatricula = query(collection(db, 'users'), where('matricula', '==', normalizedMatricula));
    const snapMatricula = await getDocs(qMatricula).catch(() => null);
    if (snapMatricula && !snapMatricula.empty) {
      const d = snapMatricula.docs[0];
      foundDoc = { id: d.id, data: d.data() as Record<string, unknown> };
    }

    // 2. Try query where driverCode == normalizedMatricula
    if (!foundDoc) {
      const qCode = query(collection(db, 'users'), where('driverCode', '==', normalizedMatricula));
      const snapCode = await getDocs(qCode).catch(() => null);
      if (snapCode && !snapCode.empty) {
        const d = snapCode.docs[0];
        foundDoc = { id: d.id, data: d.data() as Record<string, unknown> };
      }
    }

    // 3. Try direct doc by ID or usr_<matricula>
    if (!foundDoc) {
      const directId = sanitizeId(`usr_${normalizedMatricula.toLowerCase()}`);
      const directSnap = await getDoc(doc(db, 'users', directId)).catch(() => null);
      if (directSnap && directSnap.exists()) {
        foundDoc = { id: directSnap.id, data: directSnap.data() as Record<string, unknown> };
      }
    }

    // 4. Try scanning all users in case of case-insensitive match or custom ID
    if (!foundDoc) {
      const allUsersSnap = await getDocs(collection(db, 'users')).catch(() => null);
      if (allUsersSnap && !allUsersSnap.empty) {
        const match = allUsersSnap.docs.find((d) => {
          const raw = d.data();
          const m = String(raw.matricula || raw.driverCode || d.id).toUpperCase();
          return m === normalizedMatricula;
        });
        if (match) {
          foundDoc = { id: match.id, data: match.data() as Record<string, unknown> };
        }
      }
    }

    if (!foundDoc) {
      throw new Error('Matrícula ou senha incorreta.');
    }

    const raw = foundDoc.data;
    const pHash = await hashPassword(payload.password);
    const passwordMatches =
      (typeof raw.password === 'string' && raw.password === payload.password) ||
      (typeof raw.passwordHash === 'string' && raw.passwordHash === pHash);

    if (!passwordMatches) {
      throw new Error('Matrícula ou senha incorreta.');
    }

    if (raw.active === false || raw.blocked === true) {
      throw new Error('Usuário desativado ou bloqueado. Contate o administrador.');
    }

    const nowIso = new Date().toISOString();
    const role = (raw.role as UserRole) || 'CONSULTA';
    const account: UserAccount = {
      id: foundDoc.id,
      firebaseUid: foundDoc.id,
      matricula: String(raw.matricula || raw.driverCode || normalizedMatricula),
      name: String(raw.name || 'Usuário'),
      funcao: typeof raw.funcao === 'string' ? raw.funcao : undefined,
      email: typeof raw.email === 'string' ? raw.email : undefined,
      role,
      driverId: typeof raw.driverId === 'string' ? raw.driverId : undefined,
      driverCode: typeof raw.driverCode === 'string' ? raw.driverCode : normalizedMatricula,
      avatarUrl: typeof raw.avatarUrl === 'string' ? raw.avatarUrl : undefined,
      authProvider: 'firebase',
      active: true,
      blocked: false,
      createdAt: toIso(raw.createdAt, nowIso),
      lastLoginAt: nowIso,
    };

    setStandaloneActiveUser(account);
    return { token: `session-${foundDoc.id}`, user: account };
  },

  async getMe(): Promise<{ user: UserAccount }> {
    const res = await resolveStandaloneFirebaseSession();
    return { user: res.user };
  },

  async getData(): Promise<OperationalDataResponse> {
    const { user, uid } = requireStandaloneUser();
    const isFullAdmin = user.role === 'ADMINISTRADOR';
    const isDriver = user.role === 'MOTORISTA';

    const factoriesQ = collection(db, 'factories');
    const vehiclesQ = collection(db, 'vehicles');
    const driversQ = collection(db, 'drivers');
    const tripsQ = isDriver
      ? query(collection(db, 'trips'), where('driverUid', '==', uid))
      : collection(db, 'trips');
    const timeOffsQ = isDriver
      ? query(collection(db, 'timeOffs'), where('driverUid', '==', uid))
      : collection(db, 'timeOffs');
    const occurrencesQ = collection(db, 'occurrences');
    const mileageQ = isDriver
      ? query(collection(db, 'mileageLogs'), where('driverUid', '==', uid))
      : collection(db, 'mileageLogs');
    const mealsQ = isDriver
      ? query(collection(db, 'mealExpenses'), where('driverUid', '==', uid))
      : collection(db, 'mealExpenses');
    const goalsQ = collection(db, 'goals');
    const importsQ = collection(db, 'importBatches');
    const auditLogsQ = collection(db, 'auditLogs');
    const usersQ = collection(db, 'users');

    const [
      rawFactories,
      rawDrivers,
      rawVehicles,
      rawTrips,
      rawTimeOffs,
      rawOccurrences,
      rawMileage,
      rawMeals,
      rawGoals,
      rawImports,
      rawAuditLogs,
      rawUsers,
      settingsSnap,
    ] = await Promise.all([
      safeGetDocs(factoriesQ, 'factories'),
      safeGetDocs(driversQ, 'drivers'),
      safeGetDocs(vehiclesQ, 'vehicles'),
      safeGetDocs(tripsQ, 'trips'),
      safeGetDocs(timeOffsQ, 'timeOffs'),
      safeGetDocs(occurrencesQ, 'occurrences'),
      safeGetDocs(mileageQ, 'mileageLogs'),
      safeGetDocs(mealsQ, 'mealExpenses'),
      safeGetDocs(goalsQ, 'goals'),
      isDriver ? Promise.resolve([]) : safeGetDocs(importsQ, 'importBatches'),
      isFullAdmin ? safeGetDocs(auditLogsQ, 'auditLogs') : Promise.resolve([]),
      isFullAdmin ? safeGetDocs(usersQ, 'users') : Promise.resolve([]),
      getDoc(doc(db, 'settings', 'global')).catch(() => null),
    ]);

    const factories = rawFactories.map(mapFactory);
    const drivers = rawDrivers.map(mapDriver);
    const vehicles = rawVehicles.map(mapVehicle);
    const trips = rawTrips
      .map(mapTrip)
      .sort((a, b) => (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt));

    const tripById = new Map(trips.map((t) => [t.id, t]));

    const timeOffs: DriverTimeOff[] = rawTimeOffs.map((raw) => ({
      id: String(raw.id),
      driverId: String(raw.driverId || ''),
      driverCode: String(raw.driverCode || ''),
      driverName: String(raw.driverName || ''),
      driverUid: typeof raw.driverUid === 'string' ? raw.driverUid : undefined,
      date: String(raw.date || ''),
      endDate: typeof raw.endDate === 'string' ? raw.endDate : undefined,
      status: (raw.status as TimeOffStatus) || 'PROGRAMADA',
      reason: typeof raw.reason === 'string' ? raw.reason : undefined,
      notes: typeof raw.notes === 'string' ? raw.notes : undefined,
      createdBy: String(raw.createdBy || ''),
      createdByName: String(raw.createdByName || ''),
      createdAt: toIso(raw.createdAt),
      updatedAt: toIso(raw.updatedAt),
    }));

    const occurrences: Occurrence[] = rawOccurrences
      .map((raw) => {
        const linked = tripById.get(String(raw.tripId || ''));
        const createdIso = toIso(raw.createdAt);
        return {
          id: String(raw.id),
          tripId: String(raw.tripId || ''),
          tripNumber: linked?.tripNumber || String(raw.tripId || ''),
          driverId: linked?.driverId || '',
          driverCode: linked?.driverCode || '',
          driverName: linked?.driverName || 'Não informado',
          vehicleId: linked?.vehicleId || '',
          vehiclePlate: linked?.vehiclePlate || '',
          factoryId: linked?.factoryId || '',
          factoryCode: linked?.factoryCode || '',
          factoryName: linked?.factoryName || 'Não informada',
          date: createdIso,
          type: (raw.type as OccurrenceType) || 'OUTROS',
          description: String(raw.description || ''),
          registeredBy: String(raw.ownerUid || ''),
          registeredByName: 'Operação',
          createdAt: createdIso,
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const mileageLogs: MileageRecord[] = rawMileage
      .map((raw) => ({
        id: String(raw.id),
        driverId: typeof raw.driverId === 'string' ? raw.driverId : undefined,
        driverCode: typeof raw.driverCode === 'string' ? raw.driverCode : undefined,
        driverName: typeof raw.driverName === 'string' ? raw.driverName : undefined,
        driverUid: typeof raw.driverUid === 'string' ? raw.driverUid : undefined,
        vehicleId: String(raw.vehicleId || ''),
        vehiclePlate: String(raw.vehiclePlate || ''),
        tripId: typeof raw.tripId === 'string' ? raw.tripId : undefined,
        tripNumber: typeof raw.tripNumber === 'string' ? raw.tripNumber : undefined,
        date: String(raw.date || ''),
        startKm: Number(raw.startKm || 0),
        endKm: Number(raw.endKm || 0),
        kmDriven: Number(raw.kmDriven || 0),
        originSource: (raw.originSource as DataOriginSource) || 'MANUAL',
        validationStatus: (raw.validationStatus as MileageValidationStatus) || 'VALIDADO',
        divergenceReason: typeof raw.divergenceReason === 'string' ? raw.divergenceReason : undefined,
        matchedRecordId: typeof raw.matchedRecordId === 'string' ? raw.matchedRecordId : undefined,
        validatedBy: typeof raw.validatedBy === 'string' ? raw.validatedBy : undefined,
        validatedByName: typeof raw.validatedByName === 'string' ? raw.validatedByName : undefined,
        validatedAt: typeof raw.validatedAt === 'string' ? raw.validatedAt : undefined,
        importBatchId: typeof raw.importBatchId === 'string' ? raw.importBatchId : undefined,
        notes: typeof raw.notes === 'string' ? raw.notes : undefined,
        createdBy: String(raw.createdBy || ''),
        createdByName: String(raw.createdByName || ''),
        createdAt: toIso(raw.createdAt),
        updatedAt: toIso(raw.updatedAt),
      }))
      .sort((a, b) => b.date.localeCompare(a.date));

    const mealExpenses: MealRecord[] = rawMeals
      .map((raw) => ({
        id: String(raw.id),
        driverId: String(raw.driverId || ''),
        driverCode: String(raw.driverCode || ''),
        driverName: String(raw.driverName || ''),
        driverUid: typeof raw.driverUid === 'string' ? raw.driverUid : undefined,
        tripId: typeof raw.tripId === 'string' ? raw.tripId : undefined,
        tripNumber: typeof raw.tripNumber === 'string' ? raw.tripNumber : undefined,
        date: String(raw.date || ''),
        mealType: (raw.mealType as MealType) || 'ALMOCO',
        amount: Number(raw.amount || 0),
        location: typeof raw.location === 'string' ? raw.location : undefined,
        notes: typeof raw.notes === 'string' ? raw.notes : undefined,
        receiptUrl: typeof raw.receiptUrl === 'string' ? raw.receiptUrl : undefined,
        receiptStoragePath: typeof raw.receiptStoragePath === 'string' ? raw.receiptStoragePath : undefined,
        originSource: (raw.originSource as DataOriginSource) || 'MANUAL',
        importBatchId: typeof raw.importBatchId === 'string' ? raw.importBatchId : undefined,
        createdBy: String(raw.createdBy || ''),
        createdByName: String(raw.createdByName || ''),
        createdAt: toIso(raw.createdAt),
        updatedAt: toIso(raw.updatedAt),
      }))
      .sort((a, b) => b.date.localeCompare(a.date));

    const goals: GoalConfig[] = rawGoals.map((raw) => ({
      id: String(raw.id),
      scope: (raw.scope as GoalScope) || 'MOTORISTA',
      targetEntityId: String(raw.targetEntityId || ''),
      targetEntityCode: String(raw.targetEntityCode || ''),
      targetEntityName: String(raw.targetEntityName || ''),
      periodKey: String(raw.periodKey || ''),
      targetTrips: typeof raw.targetTrips === 'number' ? raw.targetTrips : undefined,
      targetKm: typeof raw.targetKm === 'number' ? raw.targetKm : undefined,
      targetTmvHours: typeof raw.targetTmvHours === 'number' ? raw.targetTmvHours : undefined,
      targetTmaHours: typeof raw.targetTmaHours === 'number' ? raw.targetTmaHours : undefined,
      targetTmcHours: typeof raw.targetTmcHours === 'number' ? raw.targetTmcHours : undefined,
      targetTmeHours: typeof raw.targetTmeHours === 'number' ? raw.targetTmeHours : undefined,
      maxMealExpense: typeof raw.maxMealExpense === 'number' ? raw.maxMealExpense : undefined,
      targetScheduleCompliancePct:
        typeof raw.targetScheduleCompliancePct === 'number' ? raw.targetScheduleCompliancePct : undefined,
      notes: typeof raw.notes === 'string' ? raw.notes : undefined,
      createdBy: String(raw.createdBy || ''),
      createdByName: String(raw.createdByName || ''),
      createdAt: toIso(raw.createdAt),
      updatedAt: toIso(raw.updatedAt),
    }));

    const importBatches: ImportBatchLog[] = rawImports
      .map((raw) => ({
        id: String(raw.id),
        importType: (raw.importType as ImportDataType) || 'TRIPS',
        status: typeof raw.status === 'string' ? (raw.status as ImportBatchStatus) : undefined,
        fileName: String(raw.fileName || ''),
        totalRows: Number(raw.totalRows || 0),
        insertedCount: Number(raw.insertedCount || 0),
        skippedDuplicateCount: Number(raw.skippedDuplicateCount || 0),
        updatedCount: Number(raw.updatedCount || 0),
        errorCount: Number(raw.errorCount || 0),
        pendingCount: typeof raw.pendingCount === 'number' ? raw.pendingCount : undefined,
        warningCount: typeof raw.warningCount === 'number' ? raw.warningCount : undefined,
        persistedTripsCount:
          typeof raw.persistedTripsCount === 'number' ? raw.persistedTripsCount : undefined,
        periodLabels: Array.isArray(raw.periodLabels) ? raw.periodLabels.map(String) : undefined,
        sheetsProcessed: Array.isArray(raw.sheetsProcessed)
          ? raw.sheetsProcessed.map(String)
          : undefined,
        summary: String(raw.summary || ''),
        warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
        importedBy: String(raw.importedBy || ''),
        importedByName: String(raw.importedByName || ''),
        createdAt: toIso(raw.createdAt),
        updatedAt: raw.updatedAt ? toIso(raw.updatedAt) : undefined,
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const auditLogs: AuditLog[] = rawAuditLogs
      .map((raw) => ({
        id: String(raw.id),
        action: String(raw.action || ''),
        entityType: (raw.entityType as AuditLog['entityType']) || 'TRIP',
        entityId: String(raw.entityId || ''),
        summary: String(raw.summary || ''),
        performedBy: String(raw.performedBy || ''),
        performedByName: String(raw.performedByName || 'Operação'),
        createdAt: toIso(raw.createdAt),
      }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

    const users: UserAccount[] = rawUsers.map((raw) => {
      const role = (raw.role as UserRole) || 'CONSULTA';
      const rawId = String(raw.uid || raw.id);
      const rawEmail = typeof raw.email === 'string' ? raw.email : undefined;
      return {
        id: rawId,
        firebaseUid: rawId,
        matricula: extractMatriculaFromRecord(raw, rawEmail, role, rawId),
        name: String(raw.name || ''),
        email: toPublicEmail(rawEmail),
        role,
        driverId: typeof raw.driverId === 'string' ? raw.driverId : undefined,
        driverCode: typeof raw.driverCode === 'string' ? raw.driverCode : undefined,
        avatarUrl: typeof raw.avatarUrl === 'string' ? raw.avatarUrl : undefined,
        authProvider: 'firebase',
        active: raw.active !== false,
        blocked: Boolean(raw.blocked),
        createdAt: toIso(raw.createdAt),
      };
    });

    const remoteSettings = settingsSnap?.exists() ? (settingsSnap.data() as Record<string, unknown>) : {};
    const extSettings = loadExtendedSettings();
    const rawKpiDefs =
      Array.isArray(extSettings.kpiDefinitions) && extSettings.kpiDefinitions.length > 0
        ? extSettings.kpiDefinitions
        : INITIAL_KPI_DEFINITIONS;
    const normalizedKpiDefs = INITIAL_KPI_DEFINITIONS.map((defDefault) => {
      const existing = rawKpiDefs.find((d) => d.code === defDefault.code);
      if (!existing) return defDefault;
      if (
        existing.code === 'TMC' &&
        (existing.name === 'Tempo Médio de Ciclo' || existing.formulaLabel?.includes('Chegada à Revenda'))
      ) {
        return defDefault;
      }
      return {
        ...defDefault,
        ...existing,
        startEvent: existing.startEvent || defDefault.startEvent,
        endEvent: existing.endEvent || defDefault.endEvent,
        formulaLabel: existing.formulaLabel || defDefault.formulaLabel,
      };
    });
    const settings: PlatformSettings = {
      ...INITIAL_SETTINGS,
      ...extSettings,
      kpiDefinitions: normalizedKpiDefs,
      companyName:
        typeof remoteSettings.companyName === 'string' && remoteSettings.companyName
          ? remoteSettings.companyName
          : extSettings.companyName || INITIAL_SETTINGS.companyName,
      baseCity:
        typeof remoteSettings.baseCity === 'string' && remoteSettings.baseCity
          ? remoteSettings.baseCity
          : extSettings.baseCity || INITIAL_SETTINGS.baseCity,
      updatedAt: toIso(remoteSettings.updatedAt, INITIAL_SETTINGS.updatedAt),
    };

    const activeVehicleIds = Array.from(
      new Set(trips.filter(isTripActive).map((t) => t.vehicleId).filter(Boolean))
    );
    const vehicleLastKmMap = computeVehicleLastKmMapFromSnapshot(trips, mileageLogs);

    const response: OperationalDataResponse = {
      factories,
      drivers,
      vehicles,
      trips,
      timeOffs,
      occurrences,
      mileageLogs,
      mealExpenses,
      goals,
      importBatches,
      settings,
      auditLogs,
      users,
      activeVehicleIds,
      vehicleLastKmMap,
    };

    cachedStandaloneData = response;
    return response;
  },

  async createFactory(payload: {
    code: string;
    name: string;
    uf: string;
    status: EntityStatus;
    notes?: string;
  }): Promise<Factory> {
    requireAdmin();
    const code = payload.code.trim().toUpperCase().slice(0, 30);
    const id = sanitizeId(code);
    const now = new Date().toISOString();
    const factory: Factory = {
      id,
      code,
      name: payload.name.trim().toUpperCase().slice(0, 120),
      uf: payload.uf.trim().toUpperCase().slice(0, 2),
      status: payload.status,
      notes: payload.notes?.trim().slice(0, 500) || undefined,
      createdAt: now,
      updatedAt: now,
    };
    const fsDoc: Record<string, unknown> = {
      id,
      code: factory.code,
      name: factory.name,
      uf: factory.uf,
      status: factory.status,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (factory.notes) fsDoc.notes = factory.notes;
    await setDoc(doc(db, 'factories', id), fsDoc);
    cachedStandaloneData = null;
    await autoLinkPendingTripsForFactory(id, factory.code, factory.name, factory.uf);
    await appendStandaloneAuditLog({
      action: 'CREATE_FACTORY',
      entityType: 'FACTORY',
      entityId: id,
      summary: `Fábrica ${factory.code} - ${factory.name} (${factory.uf}) cadastrada.`,
    });
    return factory;
  },

  async updateFactory(
    id: string,
    payload: Partial<{ name: string; uf: string; status: EntityStatus; notes: string }>
  ): Promise<Factory> {
    requireAdmin();
    const docId = sanitizeId(id);
    const snap = await getDoc(doc(db, 'factories', docId));
    if (!snap.exists()) throw new Error('Fábrica não encontrada.');
    const existing = mapFactory({ id: docId, ...(snap.data() as Record<string, unknown>) });
    const updated: Factory = {
      ...existing,
      name: payload.name !== undefined ? payload.name.trim().toUpperCase().slice(0, 120) : existing.name,
      uf: payload.uf !== undefined ? payload.uf.trim().toUpperCase().slice(0, 2) : existing.uf,
      status: payload.status ?? existing.status,
      notes: payload.notes !== undefined ? payload.notes.trim().slice(0, 500) : existing.notes,
      updatedAt: new Date().toISOString(),
    };
    const patch: Record<string, unknown> = {
      code: updated.code,
      name: updated.name,
      uf: updated.uf,
      status: updated.status,
      updatedAt: serverTimestamp(),
    };
    if (updated.notes !== undefined) patch.notes = updated.notes;
    await updateDoc(doc(db, 'factories', docId), patch);
    cachedStandaloneData = null;
    await autoLinkPendingTripsForFactory(docId, updated.code, updated.name, updated.uf);
    return updated;
  },

  async createDriver(payload: {
    code: string;
    name: string;
    status: EntityStatus;
    notes?: string;
    avatarUrl?: string;
  }): Promise<Driver> {
    const { uid: adminUid } = requireAdmin();
    const code = payload.code.trim().toUpperCase().slice(0, 30);
    const id = sanitizeId(`drv-${code}`);
    const now = new Date().toISOString();
    const driver: Driver = {
      id,
      code,
      name: payload.name.trim().toUpperCase().slice(0, 120),
      status: payload.status,
      notes: payload.notes?.trim().slice(0, 500) || undefined,
      avatarUrl: payload.avatarUrl?.slice(0, 700000) || undefined,
      blocked: false,
      createdAt: now,
      updatedAt: now,
    };
    const fsDoc: Record<string, unknown> = {
      id,
      ownerUid: adminUid,
      code: driver.code,
      name: driver.name,
      status: driver.status,
      blocked: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (driver.notes) fsDoc.notes = driver.notes;
    if (driver.avatarUrl) fsDoc.avatarUrl = driver.avatarUrl;
    await setDoc(doc(db, 'drivers', id), fsDoc);
    cachedStandaloneData = null;
    await autoLinkPendingTripsForDriver(id, driver.code, driver.name, driver.uid);
    await appendStandaloneAuditLog({
      action: 'CREATE_DRIVER',
      entityType: 'DRIVER',
      entityId: id,
      summary: `Motorista ${driver.code} - ${driver.name} cadastrado.`,
    });
    return driver;
  },

  async updateDriver(
    id: string,
    payload: Partial<{ code: string; name: string; status: EntityStatus; notes: string; avatarUrl: string | null }>
  ): Promise<Driver> {
    requireAdmin();
    const docId = sanitizeId(id);
    const snap = await getDoc(doc(db, 'drivers', docId));
    if (!snap.exists()) throw new Error('Motorista não encontrado.');
    const existing = mapDriver({ id: docId, ...(snap.data() as Record<string, unknown>) });
    const updated: Driver = {
      ...existing,
      code: payload.code !== undefined ? payload.code.trim().toUpperCase().slice(0, 30) : existing.code,
      name: payload.name !== undefined ? payload.name.trim().toUpperCase().slice(0, 120) : existing.name,
      status: payload.status ?? existing.status,
      notes: payload.notes !== undefined ? payload.notes.trim().slice(0, 500) : existing.notes,
      avatarUrl:
        payload.avatarUrl === null
          ? undefined
          : payload.avatarUrl !== undefined
          ? payload.avatarUrl.slice(0, 700000)
          : existing.avatarUrl,
      updatedAt: new Date().toISOString(),
    };
    const patch: Record<string, unknown> = {
      code: updated.code,
      name: updated.name,
      status: updated.status,
      updatedAt: serverTimestamp(),
    };
    if (updated.notes !== undefined) patch.notes = updated.notes;
    if (payload.avatarUrl === null) {
      patch.avatarUrl = '';
    } else if (updated.avatarUrl !== undefined) {
      patch.avatarUrl = updated.avatarUrl;
    }
    await updateDoc(doc(db, 'drivers', docId), patch);
    cachedStandaloneData = null;
    await autoLinkPendingTripsForDriver(docId, updated.code, updated.name, updated.uid);
    return updated;
  },

  async createVehicle(payload: {
    plate: string;
    model?: string;
    status: EntityStatus;
    notes?: string;
  }): Promise<Vehicle> {
    requireAdmin();
    const plate = payload.plate.trim().toUpperCase().slice(0, 16);
    const id = sanitizeId(`veh-${plate}`);
    const now = new Date().toISOString();
    const vehicle: Vehicle = {
      id,
      plate,
      model: payload.model?.trim().slice(0, 80) || undefined,
      status: payload.status,
      notes: payload.notes?.trim().slice(0, 500) || undefined,
      createdAt: now,
      updatedAt: now,
    };
    const fsDoc: Record<string, unknown> = {
      id,
      plate: vehicle.plate,
      status: vehicle.status,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (vehicle.model) fsDoc.model = vehicle.model;
    if (vehicle.notes) fsDoc.notes = vehicle.notes;
    await setDoc(doc(db, 'vehicles', id), fsDoc);
    cachedStandaloneData = null;
    await autoLinkPendingTripsForVehicle(id, vehicle.plate);
    return vehicle;
  },

  async updateVehicle(
    id: string,
    payload: Partial<{ plate: string; model: string; status: EntityStatus; notes: string }>
  ): Promise<Vehicle> {
    requireAdmin();
    const docId = sanitizeId(id);
    const snap = await getDoc(doc(db, 'vehicles', docId));
    if (!snap.exists()) throw new Error('Veículo não encontrado.');
    const existing = mapVehicle({ id: docId, ...(snap.data() as Record<string, unknown>) });
    const updated: Vehicle = {
      ...existing,
      plate: payload.plate !== undefined ? payload.plate.trim().toUpperCase().slice(0, 16) : existing.plate,
      model: payload.model !== undefined ? payload.model.trim().slice(0, 80) : existing.model,
      status: payload.status ?? existing.status,
      notes: payload.notes !== undefined ? payload.notes.trim().slice(0, 500) : existing.notes,
      updatedAt: new Date().toISOString(),
    };
    const patch: Record<string, unknown> = {
      plate: updated.plate,
      status: updated.status,
      updatedAt: serverTimestamp(),
    };
    if (updated.model !== undefined) patch.model = updated.model;
    if (updated.notes !== undefined) patch.notes = updated.notes;
    await updateDoc(doc(db, 'vehicles', docId), patch);
    cachedStandaloneData = null;
    await autoLinkPendingTripsForVehicle(docId, updated.plate);
    return updated;
  },

  async checkScheduleConflicts(payload: {
    tripIdToIgnore?: string;
    driverId: string;
    vehicleId: string;
    scheduledDate: string;
    scheduledTime?: string;
    overrideTimeOff?: boolean;
  }): Promise<ScheduleConflictReport> {
    const data = await getSnapshot();
    return validateScheduleConflicts({
      tripIdToIgnore: payload.tripIdToIgnore,
      driverId: payload.driverId,
      vehicleId: payload.vehicleId,
      scheduledDate: payload.scheduledDate,
      scheduledTime: payload.scheduledTime,
      overrideTimeOff: payload.overrideTimeOff,
      trips: data.trips,
      timeOffs: data.timeOffs,
      allowSimultaneousDriverTrips: Boolean(data.settings.allowSimultaneousDriverTrips),
    });
  },

  async createSchedule(payload: {
    tripNumber?: string;
    driverId: string;
    factoryId: string;
    vehicleId: string;
    scheduledDate: string;
    scheduledTime?: string;
    agendamentoStartTime?: string;
    agendamentoEndTime?: string;
    startKm?: number;
    notes?: string;
    overrideTimeOff?: boolean;
  }): Promise<Trip> {
    const { user, uid } = requireStaffWriter();
    const data = await getSnapshot();

    const startTime = payload.agendamentoStartTime || payload.scheduledTime || '';
    const windowCheck = validateScheduleTimeWindow(startTime, payload.agendamentoEndTime);
    if (!windowCheck.valid) throw new Error(windowCheck.error || 'Horário inválido.');

    const driver = data.drivers.find((d) => d.id === payload.driverId);
    const factory = data.factories.find((f) => f.id === payload.factoryId);
    const vehicle = data.vehicles.find((v) => v.id === payload.vehicleId);
    if (!driver || !factory || !vehicle) {
      throw new Error('Motorista, fábrica ou veículo inválido.');
    }

    const report = validateScheduleConflicts({
      driverId: driver.id,
      vehicleId: vehicle.id,
      scheduledDate: payload.scheduledDate,
      scheduledTime: startTime,
      overrideTimeOff: payload.overrideTimeOff,
      trips: data.trips,
      timeOffs: data.timeOffs,
      allowSimultaneousDriverTrips: Boolean(data.settings.allowSimultaneousDriverTrips),
    });
    if (report.hasBlockingConflict) {
      throw new Error(report.conflicts.find((c) => c.severity === 'blocking')?.message || 'Conflito de agenda.');
    }

    const id = makeId('trip');
    const now = new Date().toISOString();
    const tripNumber =
      payload.tripNumber?.trim() ||
      `PRG-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${String(data.trips.length + 1).padStart(3, '0')}`;

    const trip: Trip = {
      id,
      tripNumber,
      driverId: driver.id,
      driverCode: driver.code,
      driverName: driver.name,
      driverUid: driver.uid,
      factoryId: factory.id,
      factoryCode: factory.code,
      factoryName: factory.name,
      factoryUf: factory.uf,
      vehicleId: vehicle.id,
      vehiclePlate: vehicle.plate,
      status: 'PROGRAMADA',
      scheduledDate: payload.scheduledDate,
      scheduledTime: startTime || undefined,
      agendamentoStartTime: startTime || undefined,
      agendamentoEndTime: payload.agendamentoEndTime || undefined,
      agendamentoDateTime: startTime ? `${payload.scheduledDate}T${startTime}` : payload.scheduledDate,
      overrideTimeOff: payload.overrideTimeOff,
      startKm: payload.startKm,
      notes: payload.notes,
      departureDate: '',
      dataOrigin: 'TEMPO_REAL',
      createdBy: uid,
      createdByName: user.name,
      createdAt: now,
      updatedAt: now,
    };

    await setDoc(doc(db, 'trips', id), buildAllowedTripDoc(trip, uid, true));
    cachedStandaloneData = null;
    await appendStandaloneAuditLog({
      action: 'CREATE_SCHEDULE',
      entityType: 'SCHEDULE',
      entityId: id,
      summary: `Programação #${trip.tripNumber} criada para ${driver.name} (${factory.name}).`,
    });
    return trip;
  },

  async updateSchedule(
    id: string,
    payload: Partial<{
      driverId: string;
      factoryId: string;
      vehicleId: string;
      scheduledDate: string;
      scheduledTime: string;
      agendamentoStartTime: string;
      agendamentoEndTime: string;
      startKm: number;
      notes: string;
      status: TripStatus;
      overrideTimeOff: boolean;
      clearAdjustmentRequest: boolean;
    }>
  ): Promise<Trip> {
    const { uid } = requireStaffWriter();
    const data = await getSnapshot();
    const docId = sanitizeId(id);
    const existing = data.trips.find((t) => t.id === docId);
    if (!existing) throw new Error('Viagem programada não encontrada.');

    const driver = payload.driverId
      ? data.drivers.find((d) => d.id === payload.driverId) || existing
      : existing;
    const factory = payload.factoryId
      ? data.factories.find((f) => f.id === payload.factoryId) || existing
      : existing;
    const vehicle = payload.vehicleId
      ? data.vehicles.find((v) => v.id === payload.vehicleId) || existing
      : existing;

    const updated: Trip = {
      ...existing,
      driverId: 'code' in driver ? driver.id : existing.driverId,
      driverCode: 'code' in driver ? driver.code : existing.driverCode,
      driverName: 'code' in driver ? driver.name : existing.driverName,
      driverUid: 'uid' in driver ? driver.uid : existing.driverUid,
      factoryId: 'uf' in factory ? factory.id : existing.factoryId,
      factoryCode: 'uf' in factory ? factory.code : existing.factoryCode,
      factoryName: 'uf' in factory ? factory.name : existing.factoryName,
      factoryUf: 'uf' in factory ? factory.uf : existing.factoryUf,
      vehicleId: 'plate' in vehicle ? vehicle.id : existing.vehicleId,
      vehiclePlate: 'plate' in vehicle ? vehicle.plate : existing.vehiclePlate,
      scheduledDate: payload.scheduledDate ?? existing.scheduledDate,
      scheduledTime: payload.scheduledTime ?? existing.scheduledTime,
      agendamentoStartTime: payload.agendamentoStartTime ?? existing.agendamentoStartTime,
      agendamentoEndTime: payload.agendamentoEndTime ?? existing.agendamentoEndTime,
      startKm: payload.startKm ?? existing.startKm,
      notes: payload.notes ?? existing.notes,
      status: payload.status ?? existing.status,
      overrideTimeOff: payload.overrideTimeOff ?? existing.overrideTimeOff,
      adjustmentRequestedAt: payload.clearAdjustmentRequest ? undefined : existing.adjustmentRequestedAt,
      adjustmentRequestReason: payload.clearAdjustmentRequest ? undefined : existing.adjustmentRequestReason,
      updatedAt: new Date().toISOString(),
    };

    const fsSnap = await getDoc(doc(db, 'trips', docId));
    const existingOwner = fsSnap.exists()
      ? String((fsSnap.data() as Record<string, unknown>).ownerUid || uid)
      : uid;
    await updateDoc(doc(db, 'trips', docId), buildAllowedTripDoc(updated, existingOwner, false));
    cachedStandaloneData = null;
    return updated;
  },

  async createTrip(payload: Record<string, unknown>): Promise<Trip> {
    const { user, uid } = requireStaffWriter();
    const data = await getSnapshot();
    const driver = data.drivers.find((d) => d.id === String(payload.driverId || ''));
    const factory = data.factories.find((f) => f.id === String(payload.factoryId || ''));
    const vehicle = data.vehicles.find((v) => v.id === String(payload.vehicleId || ''));
    if (!driver || !factory || !vehicle) {
      throw new Error('Selecione motorista, fábrica e veículo válidos.');
    }

    const id = makeId('trip');
    const now = new Date().toISOString();
    const trip: Trip = {
      id,
      tripNumber: String(payload.tripNumber || id).trim(),
      orderNumbers: Array.isArray(payload.orderNumbers) ? payload.orderNumbers.map(String) : undefined,
      scheduledDate: typeof payload.scheduledDate === 'string' ? payload.scheduledDate : undefined,
      scheduledTime: typeof payload.scheduledTime === 'string' ? payload.scheduledTime : undefined,
      agendamentoStartTime:
        typeof payload.agendamentoStartTime === 'string' ? payload.agendamentoStartTime : undefined,
      agendamentoEndTime:
        typeof payload.agendamentoEndTime === 'string' ? payload.agendamentoEndTime : undefined,
      puxadaDate: typeof payload.puxadaDate === 'string' ? payload.puxadaDate : undefined,
      agendamentoDateTime:
        typeof payload.agendamentoDateTime === 'string' ? payload.agendamentoDateTime : undefined,
      agendamentoImageUrl:
        typeof payload.agendamentoImageUrl === 'string' ? payload.agendamentoImageUrl : undefined,
      agendamentoStoragePath:
        typeof payload.agendamentoStoragePath === 'string' ? payload.agendamentoStoragePath : undefined,
      produtosImageUrl:
        typeof payload.produtosImageUrl === 'string' ? payload.produtosImageUrl : undefined,
      produtosStoragePath:
        typeof payload.produtosStoragePath === 'string' ? payload.produtosStoragePath : undefined,
      driverId: driver.id,
      driverCode: driver.code,
      driverName: driver.name,
      driverUid: driver.uid,
      factoryId: factory.id,
      factoryCode: factory.code,
      factoryName: factory.name,
      factoryUf: factory.uf,
      vehicleId: vehicle.id,
      vehiclePlate: vehicle.plate,
      departureDate: typeof payload.departureDate === 'string' ? payload.departureDate : '',
      arrivalDate: typeof payload.arrivalDate === 'string' ? payload.arrivalDate : undefined,
      status: (payload.status as TripStatus) || 'PROGRAMADA',
      waitStartDate: typeof payload.waitStartDate === 'string' ? payload.waitStartDate : undefined,
      unloadingStartDate:
        typeof payload.unloadingStartDate === 'string' ? payload.unloadingStartDate : undefined,
      unloadingEndDate:
        typeof payload.unloadingEndDate === 'string' ? payload.unloadingEndDate : undefined,
      factoryDepartureDate:
        typeof payload.factoryDepartureDate === 'string' ? payload.factoryDepartureDate : undefined,
      returnDate: typeof payload.returnDate === 'string' ? payload.returnDate : undefined,
      endDate: typeof payload.endDate === 'string' ? payload.endDate : undefined,
      startKm: typeof payload.startKm === 'number' ? payload.startKm : undefined,
      endKm: typeof payload.endKm === 'number' ? payload.endKm : undefined,
      kmDriven: typeof payload.kmDriven === 'number' ? payload.kmDriven : undefined,
      notes: typeof payload.notes === 'string' ? payload.notes : undefined,
      dataOrigin: 'MANUAL',
      createdBy: uid,
      createdByName: user.name,
      createdAt: now,
      updatedAt: now,
    };

    await setDoc(doc(db, 'trips', id), buildAllowedTripDoc(trip, uid, true));
    cachedStandaloneData = null;
    await appendStandaloneAuditLog({
      action: 'CREATE_TRIP',
      entityType: 'TRIP',
      entityId: id,
      summary: `Viagem #${trip.tripNumber} registrada para ${driver.name} (${factory.name}).`,
    });
    return trip;
  },

  async updateTrip(id: string, payload: Record<string, unknown>): Promise<Trip> {
    const { uid } = requireStaffWriter();
    const data = await getSnapshot();
    const docId = sanitizeId(id);
    const existing = data.trips.find((t) => t.id === docId);
    if (!existing) throw new Error('Viagem não encontrada.');

    const driver =
      typeof payload.driverId === 'string'
        ? data.drivers.find((d) => d.id === payload.driverId)
        : undefined;
    const factory =
      typeof payload.factoryId === 'string'
        ? data.factories.find((f) => f.id === payload.factoryId)
        : undefined;
    const vehicle =
      typeof payload.vehicleId === 'string' && payload.vehicleId.trim() !== ''
        ? data.vehicles.find((v) => v.id === payload.vehicleId)
        : undefined;

    const merged: Trip = {
      ...existing,
      ...(payload as Partial<Trip>),
      driverId: driver?.id ?? existing.driverId,
      driverCode: driver?.code ?? existing.driverCode,
      driverName: driver?.name ?? existing.driverName,
      driverUid: driver?.uid ?? existing.driverUid,
      factoryId: factory?.id ?? existing.factoryId,
      factoryCode: factory?.code ?? existing.factoryCode,
      factoryName: factory?.name ?? existing.factoryName,
      factoryUf: factory?.uf ?? existing.factoryUf,
      vehicleId: vehicle?.id ?? existing.vehicleId,
      vehiclePlate: vehicle?.plate ?? existing.vehiclePlate,
      updatedAt: new Date().toISOString(),
    };

    if (merged.dataOrigin === 'IMPORTACAO') {
      const remainingPending: string[] = [];
      if (!merged.vehicleId || !merged.vehiclePlate || merged.vehiclePlate === 'PENDENTE') {
        remainingPending.push('vehiclePlate');
      }
      if (!merged.departureDate) remainingPending.push('departureDate');
      if (merged.startKm === undefined) remainingPending.push('startKm');
      if (merged.endKm === undefined) remainingPending.push('endKm');
      merged.importPendingFields = remainingPending;
      merged.isIncomplete = remainingPending.length > 0;
      if (remainingPending.length === 0) {
        merged.importWarnings = [];
      }
    }

    const fsSnap = await getDoc(doc(db, 'trips', docId));
    const existingOwner = fsSnap.exists()
      ? String((fsSnap.data() as Record<string, unknown>).ownerUid || uid)
      : uid;
    await updateDoc(doc(db, 'trips', docId), buildAllowedTripDoc(merged, existingOwner, false));
    cachedStandaloneData = null;
    return merged;
  },

  async adminCorrectTrip(
    id: string,
    payload: Record<string, unknown> & { justification: string }
  ): Promise<Trip> {
    const { user } = requireAdmin();
    const data = await getSnapshot();
    const docId = sanitizeId(id);
    const existing = data.trips.find((t) => t.id === docId);
    if (!existing) throw new Error('Viagem não encontrada.');

    const updated = await firebaseAdapter.updateTrip(docId, {
      ...payload,
      correctionHistory: [
        ...(existing.correctionHistory ?? []),
        {
          id: makeId('cor'),
          field: 'trip',
          justification: payload.justification,
          correctedBy: user.id,
          correctedByName: user.name,
          correctedAt: new Date().toISOString(),
        },
      ],
    });
    await appendStandaloneAuditLog({
      action: 'ADMIN_CORRECT_TRIP',
      entityType: 'TRIP',
      entityId: docId,
      summary: `Correção administrativa na viagem #${updated.tripNumber}: ${payload.justification}`,
    });
    return updated;
  },

  async deleteTrip(id: string): Promise<{ ok: boolean; id: string }> {
    requireAdmin();
    const docId = sanitizeId(id);
    await deleteDoc(doc(db, 'trips', docId));
    cachedStandaloneData = null;
    await appendStandaloneAuditLog({
      action: 'DELETE_TRIP',
      entityType: 'TRIP',
      entityId: docId,
      summary: `Viagem ${docId} excluída pelo administrador.`,
    });
    return { ok: true, id: docId };
  },

  async driverAssumeTrip(
    tripId: string,
    payload?: { startKm?: number; gps?: GpsCoordinates | null; clientEventId?: string }
  ): Promise<Trip> {
    const { user, uid } = requireStandaloneUser();
    const data = await getSnapshot();
    const docId = sanitizeId(tripId);
    const existing = data.trips.find((t) => t.id === docId);
    if (!existing) throw new Error('Viagem não encontrada.');

    if (user.role === 'MOTORISTA' && user.driverId && existing.driverId !== user.driverId) {
      throw new Error('Esta viagem pertence a outro motorista.');
    }
    const check = canDriverAssumeTrip(existing, data.trips, data.timeOffs);
    if (!check.allowed) throw new Error(check.reason || 'Não foi possível assumir a viagem.');

    const odoCheck = validateStartOdometer(payload?.startKm ?? existing.startKm);
    if (!odoCheck.valid || odoCheck.value === undefined) {
      throw new Error(odoCheck.error || 'Informe a quilometragem inicial.');
    }

    const now = new Date().toISOString();
    await updateDoc(doc(db, 'trips', docId), {
      status: 'ASSUMIDA',
      assumedAt: now,
      assumedBy: uid,
      assumedByName: user.name.slice(0, 120),
      startKm: odoCheck.value,
      startKmRecordedAt: now,
      startKmRecordedBy: uid,
      startKmRecordedByName: user.name.slice(0, 120),
      updatedAt: serverTimestamp(),
    });
    cachedStandaloneData = null;
    return {
      ...existing,
      status: 'ASSUMIDA',
      assumedAt: now,
      assumedBy: uid,
      assumedByName: user.name,
      startKm: odoCheck.value,
      updatedAt: now,
    };
  },

  async driverRequestAdjustment(tripId: string, reason: string): Promise<Trip> {
    requireStandaloneUser();
    const docId = sanitizeId(tripId);
    const data = await getSnapshot();
    const existing = data.trips.find((t) => t.id === docId);
    if (!existing) throw new Error('Viagem não encontrada.');
    const now = new Date().toISOString();
    await updateDoc(doc(db, 'trips', docId), {
      adjustmentRequestedAt: now,
      adjustmentRequestReason: reason.trim().slice(0, 500),
      updatedAt: serverTimestamp(),
    });
    cachedStandaloneData = null;
    return {
      ...existing,
      adjustmentRequestedAt: now,
      adjustmentRequestReason: reason.trim(),
      updatedAt: now,
    };
  },

  async driverAdvanceStep(
    tripId: string,
    payload: {
      step: TripStepKey;
      startKm?: number;
      endKm?: number;
      kmDriven?: number;
      notes?: string;
      gps?: GpsCoordinates | null;
      clientEventId?: string;
    }
  ): Promise<Trip> {
    const { user, uid } = requireStandaloneUser();
    const data = await getSnapshot();
    const docId = sanitizeId(tripId);
    const existing = data.trips.find((t) => t.id === docId);
    if (!existing) throw new Error('Viagem não encontrada.');

    const validation = validateStepTransition(existing, payload.step);
    if (!validation.valid) {
      throw new Error(validation.errorMessage || 'Etapa inválida para o status atual.');
    }

    const now = new Date().toISOString();
    const meta = STEP_METADATA[payload.step];
    const updatePatch: Record<string, unknown> = {
      status: meta.resultingStatus,
      updatedAt: serverTimestamp(),
    };
    const updatedTrip: Trip = { ...existing, status: meta.resultingStatus, updatedAt: now };

    if (payload.step === 'SAIDA_REVENDA') {
      const startCheck = canDriverStartTripStep1(existing, data.trips, data.timeOffs);
      if (!startCheck.allowed) throw new Error(startCheck.reason || 'Aguarde o dia programado.');
      const odo = validateStartOdometer(payload.startKm ?? existing.startKm);
      if (!odo.valid || odo.value === undefined) {
        throw new Error(odo.error || 'Informe o KM inicial.');
      }
      updatePatch.departureDate = now;
      updatePatch.startKm = odo.value;
      updatePatch.startKmRecordedAt = now;
      updatePatch.startKmRecordedBy = uid;
      updatePatch.startKmRecordedByName = user.name.slice(0, 120);
      updatedTrip.departureDate = now;
      updatedTrip.startKm = odo.value;
    } else if (payload.step === 'CHEGADA_FABRICA') {
      updatePatch.arrivalDate = now;
      updatePatch.waitStartDate = now;
      updatedTrip.arrivalDate = now;
      updatedTrip.waitStartDate = now;
    } else if (payload.step === 'ENTRADA_CARREGAMENTO') {
      updatePatch.unloadingStartDate = now;
      updatedTrip.unloadingStartDate = now;
    } else if (payload.step === 'SAIDA_CARREGAMENTO') {
      updatePatch.unloadingEndDate = now;
      updatePatch.factoryDepartureDate = now;
      updatedTrip.unloadingEndDate = now;
      updatedTrip.factoryDepartureDate = now;
    } else if (payload.step === 'CHEGADA_REVENDA') {
      const odo = validateEndOdometer(existing.startKm, payload.endKm);
      if (!odo.valid || odo.value === undefined) {
        throw new Error(odo.error || 'Informe o KM final válido.');
      }
      updatePatch.returnDate = now;
      updatePatch.endDate = now;
      updatePatch.endKm = odo.value;
      updatePatch.endKmRecordedAt = now;
      updatePatch.endKmRecordedBy = uid;
      updatePatch.endKmRecordedByName = user.name.slice(0, 120);
      if (odo.kmDriven !== undefined) updatePatch.kmDriven = odo.kmDriven;
      if (payload.notes) updatePatch.notes = payload.notes.slice(0, 1000);
      updatedTrip.returnDate = now;
      updatedTrip.endDate = now;
      updatedTrip.endKm = odo.value;
      updatedTrip.kmDriven = odo.kmDriven;
    }

    await updateDoc(doc(db, 'trips', docId), updatePatch);

    const eventId = makeId('evt');
    const eventDoc: Record<string, unknown> = {
      id: eventId,
      tripId: docId,
      step: payload.step,
      ownerUid: uid,
      driverId: sanitizeId(existing.driverId),
      vehicleId: sanitizeId(existing.vehicleId),
      factoryId: sanitizeId(existing.factoryId),
      resultingStatus: meta.resultingStatus,
      recordedAt: serverTimestamp(),
    };
    if (payload.gps && typeof payload.gps.lat === 'number' && typeof payload.gps.lng === 'number') {
      eventDoc.lat = payload.gps.lat;
      eventDoc.lng = payload.gps.lng;
    }
    if (payload.notes) eventDoc.notes = payload.notes.slice(0, 500);
    await setDoc(doc(db, 'trips', docId, 'events', eventId), eventDoc).catch(() => undefined);

    cachedStandaloneData = null;
    return updatedTrip;
  },

  async driverSyncBatch(
    actions: OfflineQueuedAction[]
  ): Promise<{ syncedIds: string[]; failed: Array<{ clientEventId: string; error: string }> }> {
    const syncedIds: string[] = [];
    const failed: Array<{ clientEventId: string; error: string }> = [];
    for (const act of actions) {
      try {
        if (act.kind === 'ASSUME_TRIP') {
          await firebaseAdapter.driverAssumeTrip(act.tripId, {
            startKm: act.startKm,
            gps: act.gps,
            clientEventId: act.clientEventId,
          });
        } else if (act.kind === 'ADVANCE_STEP') {
          await firebaseAdapter.driverAdvanceStep(act.tripId, {
            step: act.step,
            startKm: act.startKm,
            endKm: act.endKm,
            kmDriven: act.kmDriven,
            notes: act.notes,
            gps: act.gps,
            clientEventId: act.clientEventId,
          });
        } else if (act.kind === 'CREATE_OCCURRENCE') {
          await firebaseAdapter.createOccurrence({
            tripId: act.tripId,
            type: act.type,
            description: act.description,
            photoDataUrl: act.photoDataUrl,
            gps: act.gps,
            stepAtOccurrence: act.stepAtOccurrence,
          });
        }
        syncedIds.push(act.clientEventId);
      } catch (err) {
        failed.push({
          clientEventId: act.clientEventId,
          error: err instanceof Error ? err.message : 'Erro ao sincronizar evento.',
        });
      }
    }
    return { syncedIds, failed };
  },

  async updateOwnDriverProfile(payload: {
    avatarUrl?: string | null;
  }): Promise<{ user: UserAccount; driver?: Driver | null }> {
    const { user, uid } = requireStandaloneUser();
    const avatar = payload.avatarUrl ? payload.avatarUrl.slice(0, 700000) : '';
    await updateDoc(doc(db, 'users', uid), {
      avatarUrl: avatar,
      updatedAt: serverTimestamp(),
    }).catch(() => undefined);
    activeStandaloneUser = { ...user, avatarUrl: avatar || undefined };
    cachedStandaloneData = null;
    return { user: activeStandaloneUser, driver: null };
  },

  async createTimeOff(payload: {
    driverId: string;
    date: string;
    endDate?: string;
    status?: TimeOffStatus;
    reason?: string;
    notes?: string;
  }): Promise<{ timeOff: DriverTimeOff; conflicts: ScheduleConflictItem[] }> {
    const { user, uid } = requireAdmin();
    const data = await getSnapshot();
    const driver = data.drivers.find((d) => d.id === payload.driverId);
    if (!driver) throw new Error('Motorista não encontrado.');
    const id = makeId('tf');
    const now = new Date().toISOString();
    const status: TimeOffStatus = payload.status || 'PROGRAMADA';
    const tf: DriverTimeOff = {
      id,
      driverId: driver.id,
      driverCode: driver.code,
      driverName: driver.name,
      driverUid: driver.uid,
      date: payload.date,
      endDate: payload.endDate,
      status,
      reason: payload.reason,
      notes: payload.notes,
      createdBy: uid,
      createdByName: user.name,
      createdAt: now,
      updatedAt: now,
    };
    const fsDoc: Record<string, unknown> = {
      id,
      driverId: sanitizeId(tf.driverId),
      driverCode: tf.driverCode.slice(0, 40),
      driverName: tf.driverName.slice(0, 120),
      date: tf.date.slice(0, 20),
      status: tf.status,
      createdBy: uid,
      createdByName: user.name.slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (tf.driverUid) fsDoc.driverUid = sanitizeId(tf.driverUid);
    if (tf.endDate) fsDoc.endDate = tf.endDate.slice(0, 20);
    if (tf.reason) fsDoc.reason = tf.reason.slice(0, 300);
    if (tf.notes) fsDoc.notes = tf.notes.slice(0, 500);
    await setDoc(doc(db, 'timeOffs', id), fsDoc);
    cachedStandaloneData = null;
    const conflicts = validateTimeOffConflicts({
      driverId: driver.id,
      date: tf.date,
      endDate: tf.endDate,
      status,
      trips: data.trips,
    });
    return { timeOff: tf, conflicts };
  },

  async updateTimeOff(
    id: string,
    payload: Partial<{
      driverId: string;
      date: string;
      endDate: string;
      status: TimeOffStatus;
      reason: string;
      notes: string;
    }>
  ): Promise<{ timeOff: DriverTimeOff; conflicts: ScheduleConflictItem[] }> {
    const { user, uid } = requireAdmin();
    const data = await getSnapshot();
    const docId = sanitizeId(id);
    const existing = data.timeOffs.find((t) => t.id === docId);
    if (!existing) throw new Error('Folga não encontrada.');
    const updated: DriverTimeOff = {
      ...existing,
      ...payload,
      updatedAt: new Date().toISOString(),
    };
    const fsDoc: Record<string, unknown> = {
      id: docId,
      driverId: sanitizeId(updated.driverId),
      driverCode: updated.driverCode.slice(0, 40),
      driverName: updated.driverName.slice(0, 120),
      date: updated.date.slice(0, 20),
      status: updated.status,
      createdBy: sanitizeId(existing.createdBy || uid),
      createdByName: (existing.createdByName || user.name).slice(0, 120),
      updatedAt: serverTimestamp(),
    };
    if (updated.driverUid) fsDoc.driverUid = sanitizeId(updated.driverUid);
    if (updated.endDate) fsDoc.endDate = updated.endDate.slice(0, 20);
    if (updated.reason) fsDoc.reason = updated.reason.slice(0, 300);
    if (updated.notes) fsDoc.notes = updated.notes.slice(0, 500);
    await updateDoc(doc(db, 'timeOffs', docId), fsDoc);
    cachedStandaloneData = null;
    const conflicts = validateTimeOffConflicts({
      driverId: updated.driverId,
      date: updated.date,
      endDate: updated.endDate,
      status: updated.status,
      trips: data.trips,
    });
    return { timeOff: updated, conflicts };
  },

  async deleteTimeOff(id: string): Promise<{ ok: boolean }> {
    requireAdmin();
    await deleteDoc(doc(db, 'timeOffs', sanitizeId(id)));
    cachedStandaloneData = null;
    return { ok: true };
  },

  async createOccurrence(payload: {
    tripId: string;
    date?: string;
    type: OccurrenceType;
    description: string;
    photoDataUrl?: string;
    gps?: GpsCoordinates | null;
    stepAtOccurrence?: TripStepKey;
  }): Promise<Occurrence> {
    const { user, uid } = requireStandaloneUser();
    const data = await getSnapshot();
    const trip = data.trips.find((t) => t.id === sanitizeId(payload.tripId));
    if (!trip) throw new Error('Viagem vinculada não encontrada.');
    const id = makeId('occ');
    const now = new Date().toISOString();
    await setDoc(doc(db, 'occurrences', id), {
      id,
      tripId: sanitizeId(trip.id),
      ownerUid: uid,
      type: payload.type,
      description: payload.description.trim().slice(0, 1000),
      createdAt: serverTimestamp(),
    });
    cachedStandaloneData = null;
    return {
      id,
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
      date: payload.date || now,
      type: payload.type,
      description: payload.description.trim(),
      registeredBy: uid,
      registeredByName: user.name,
      createdAt: now,
    };
  },

  async deleteOccurrence(id: string): Promise<{ ok: boolean }> {
    requireAdmin();
    await deleteDoc(doc(db, 'occurrences', sanitizeId(id)));
    cachedStandaloneData = null;
    return { ok: true };
  },

  async createUser(payload: {
    matricula: string;
    name: string;
    funcao?: string;
    email?: string;
    role: UserRole;
    password: string;
    driverId?: string;
    avatarUrl?: string;
  }): Promise<UserAccount> {
    const { uid: adminUid } = requireAdmin();
    const normalizedMatricula = normalizeMatricula(payload.matricula);
    if (!normalizedMatricula) {
      throw new Error('A matrícula é obrigatória para criar o acesso.');
    }
    if (!payload.password || payload.password.length < 6) {
      throw new Error('A senha deve possuir no mínimo 6 caracteres.');
    }

    // Check duplicate matrícula in Firestore
    const qMatricula = query(collection(db, 'users'), where('matricula', '==', normalizedMatricula));
    const existing = await getDocs(qMatricula).catch(() => null);
    if (existing && !existing.empty) {
      throw new Error('Esta matrícula já está cadastrada no sistema.');
    }

    const uid = sanitizeId(`usr_${normalizedMatricula.toLowerCase()}_${Date.now().toString(36)}`);
    const pHash = await hashPassword(payload.password);
    const now = new Date().toISOString();

    const fsUser: Record<string, unknown> = {
      uid,
      ownerUid: adminUid,
      matricula: normalizedMatricula,
      driverCode: normalizedMatricula,
      name: payload.name.trim().slice(0, 120),
      role: payload.role,
      password: payload.password,
      passwordHash: pHash,
      active: true,
      blocked: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (payload.funcao) fsUser.funcao = payload.funcao.trim().slice(0, 120);
    if (payload.email) fsUser.email = payload.email.trim().slice(0, 160);
    if (payload.driverId) fsUser.driverId = sanitizeId(payload.driverId);
    if (payload.avatarUrl) fsUser.avatarUrl = payload.avatarUrl.slice(0, 700000);

    await setDoc(doc(db, 'users', uid), fsUser);

    if (payload.role === 'ADMINISTRADOR') {
      await setDoc(doc(db, 'admins', uid), {
        uid,
        createdAt: serverTimestamp(),
      }).catch(() => undefined);
    }

    if (payload.driverId) {
      await updateDoc(doc(db, 'drivers', sanitizeId(payload.driverId)), {
        uid,
        ownerUid: adminUid,
        driverCode: normalizedMatricula,
        updatedAt: serverTimestamp(),
      }).catch(() => undefined);
    }

    cachedStandaloneData = null;
    return {
      id: uid,
      firebaseUid: uid,
      matricula: normalizedMatricula,
      name: payload.name.trim(),
      funcao: payload.funcao,
      role: payload.role,
      driverId: payload.driverId,
      driverCode: normalizedMatricula,
      authProvider: 'firebase',
      active: true,
      createdAt: now,
    };
  },

  async updateUser(
    id: string,
    payload: Partial<{
      matricula: string;
      name: string;
      funcao: string;
      email: string;
      role: UserRole;
      active: boolean;
      password: string;
      driverId: string;
      avatarUrl: string | null;
    }>
  ): Promise<UserAccount> {
    requireAdmin();
    const uid = sanitizeId(id);
    const userRef = doc(db, 'users', uid);
    const snap = await getDoc(userRef);
    if (!snap.exists()) throw new Error('Usuário não encontrado no Firestore.');
    const raw = snap.data() as Record<string, unknown>;
    const patch: Record<string, unknown> = {
      name: (payload.name ?? String(raw.name || 'Usuário')).slice(0, 120),
      role: payload.role ?? (raw.role as UserRole),
      active: payload.active ?? raw.active !== false,
      updatedAt: serverTimestamp(),
    };
    if (payload.funcao !== undefined) patch.funcao = payload.funcao.trim().slice(0, 120);
    if (payload.email !== undefined) patch.email = payload.email.trim().slice(0, 160);
    if (payload.driverId !== undefined) patch.driverId = sanitizeId(payload.driverId);
    if (payload.matricula) {
      const norm = payload.matricula.trim().toUpperCase().slice(0, 40);
      patch.matricula = norm;
      patch.driverCode = norm;
    }
    if (payload.password && payload.password.length >= 6) {
      patch.password = payload.password;
      patch.passwordHash = await hashPassword(payload.password);
    }
    if (payload.avatarUrl !== undefined) {
      patch.avatarUrl = payload.avatarUrl ? payload.avatarUrl.slice(0, 700000) : null;
    }
    await updateDoc(userRef, patch);
    cachedStandaloneData = null;
    return {
      id: uid,
      firebaseUid: uid,
      matricula: String(patch.matricula || raw.matricula || raw.driverCode || uid.slice(0, 8)),
      name: String(patch.name),
      funcao: typeof patch.funcao === 'string' ? patch.funcao : (raw.funcao as string | undefined),
      email: typeof patch.email === 'string' ? patch.email : (raw.email as string | undefined),
      role: patch.role as UserRole,
      driverId: typeof patch.driverId === 'string' ? patch.driverId : (raw.driverId as string | undefined),
      active: Boolean(patch.active),
      authProvider: 'firebase',
      createdAt: toIso(raw.createdAt),
    };
  },

  async deleteUser(id: string): Promise<{ ok: boolean; id: string }> {
    requireAdmin();
    const uid = sanitizeId(id);
    await deleteDoc(doc(db, 'users', uid)).catch(async () => {
      await updateDoc(doc(db, 'users', uid), {
        active: false,
        blocked: true,
        updatedAt: serverTimestamp(),
      });
    });
    cachedStandaloneData = null;
    return { ok: true, id: uid };
  },

  async createMileage(payload: {
    vehicleId: string;
    driverId?: string;
    tripId?: string;
    date: string;
    startKm: number;
    endKm: number;
    originSource?: DataOriginSource;
    importBatchId?: string;
    notes?: string;
  }): Promise<MileageRecord> {
    const { user, uid } = requireStandaloneUser();
    const data = await getSnapshot();
    const vehicle = data.vehicles.find((v) => v.id === payload.vehicleId);
    if (!vehicle) throw new Error('Veículo não encontrado.');
    const driver = payload.driverId ? data.drivers.find((d) => d.id === payload.driverId) : undefined;
    const trip = payload.tripId ? data.trips.find((t) => t.id === payload.tripId) : undefined;
    const kmDriven = computeKmDriven(payload.startKm, payload.endKm);
    if (kmDriven === null) throw new Error('Leitura de hodômetro inválida.');

    const originSource: DataOriginSource =
      payload.originSource || (user.role === 'MOTORISTA' ? 'TEMPO_REAL' : 'MANUAL');
    const conflict = detectMileageConflictsAndDuplicates(
      {
        vehicleId: vehicle.id,
        tripId: trip?.id,
        date: payload.date,
        startKm: payload.startKm,
        endKm: payload.endKm,
        kmDriven,
        originSource,
      },
      data.mileageLogs
    );

    const id = makeId('km');
    const now = new Date().toISOString();
    const record: MileageRecord = {
      id,
      driverId: driver?.id,
      driverCode: driver?.code,
      driverName: driver?.name,
      driverUid: driver?.uid,
      vehicleId: vehicle.id,
      vehiclePlate: vehicle.plate,
      tripId: trip?.id,
      tripNumber: trip?.tripNumber,
      date: payload.date,
      startKm: payload.startKm,
      endKm: payload.endKm,
      kmDriven,
      originSource,
      validationStatus: conflict.validationStatus,
      divergenceReason: conflict.reason,
      matchedRecordId: conflict.matchedRecordId,
      importBatchId: payload.importBatchId,
      notes: payload.notes,
      createdBy: uid,
      createdByName: user.name,
      createdAt: now,
      updatedAt: now,
    };

    const fsDoc: Record<string, unknown> = {
      id,
      ownerUid: uid,
      vehicleId: sanitizeId(vehicle.id),
      vehiclePlate: vehicle.plate.slice(0, 16),
      date: payload.date.slice(0, 20),
      startKm: payload.startKm,
      endKm: payload.endKm,
      kmDriven,
      originSource,
      validationStatus: conflict.validationStatus,
      createdBy: uid,
      createdByName: user.name.slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (driver) {
      fsDoc.driverId = sanitizeId(driver.id);
      fsDoc.driverCode = driver.code.slice(0, 40);
      fsDoc.driverName = driver.name.slice(0, 120);
      if (driver.uid) fsDoc.driverUid = sanitizeId(driver.uid);
    }
    if (trip) {
      fsDoc.tripId = sanitizeId(trip.id);
      fsDoc.tripNumber = trip.tripNumber.slice(0, 80);
    }
    if (conflict.reason) fsDoc.divergenceReason = conflict.reason.slice(0, 500);
    if (conflict.matchedRecordId) fsDoc.matchedRecordId = conflict.matchedRecordId.slice(0, 128);
    if (payload.importBatchId) fsDoc.importBatchId = payload.importBatchId.slice(0, 128);
    if (payload.notes) fsDoc.notes = payload.notes.slice(0, 500);

    await setDoc(doc(db, 'mileageLogs', id), fsDoc);
    cachedStandaloneData = null;
    return record;
  },

  async validateMileage(
    id: string,
    payload: {
      validationStatus: MileageValidationStatus;
      divergenceReason?: string;
      notes?: string;
    }
  ): Promise<MileageRecord> {
    const { user, uid } = requireStaffWriter();
    const docId = sanitizeId(id);
    const data = await getSnapshot();
    const existing = data.mileageLogs.find((m) => m.id === docId);
    if (!existing) throw new Error('Registro de quilometragem não encontrado.');
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {
      validationStatus: payload.validationStatus,
      validatedBy: uid,
      validatedByName: user.name.slice(0, 120),
      validatedAt: now,
      updatedAt: serverTimestamp(),
    };
    if (payload.divergenceReason !== undefined) patch.divergenceReason = payload.divergenceReason.slice(0, 500);
    if (payload.notes !== undefined) patch.notes = payload.notes.slice(0, 500);
    await updateDoc(doc(db, 'mileageLogs', docId), patch);
    cachedStandaloneData = null;
    return {
      ...existing,
      validationStatus: payload.validationStatus,
      divergenceReason: payload.divergenceReason ?? existing.divergenceReason,
      notes: payload.notes ?? existing.notes,
      validatedBy: uid,
      validatedByName: user.name,
      validatedAt: now,
      updatedAt: now,
    };
  },

  async deleteMileage(id: string): Promise<{ ok: boolean; id: string }> {
    requireAdmin();
    const docId = sanitizeId(id);
    await deleteDoc(doc(db, 'mileageLogs', docId));
    cachedStandaloneData = null;
    return { ok: true, id: docId };
  },

  async createMeal(payload: {
    driverId?: string;
    tripId?: string;
    date: string;
    mealType: MealType;
    amount: number;
    location?: string;
    notes?: string;
    receiptUrl?: string;
    receiptStoragePath?: string;
    originSource?: DataOriginSource;
    importBatchId?: string;
  }): Promise<MealRecord> {
    const { user, uid } = requireStandaloneUser();
    const data = await getSnapshot();
    const targetDriverId = payload.driverId || user.driverId || '';
    const driver = data.drivers.find((d) => d.id === targetDriverId);
    if (!driver) throw new Error('Motorista não encontrado.');
    const trip = payload.tripId ? data.trips.find((t) => t.id === payload.tripId) : undefined;
    const originSource: DataOriginSource =
      payload.originSource || (user.role === 'MOTORISTA' ? 'TEMPO_REAL' : 'MANUAL');
    const id = makeId('meal');
    const now = new Date().toISOString();

    const meal: MealRecord = {
      id,
      driverId: driver.id,
      driverCode: driver.code,
      driverName: driver.name,
      driverUid: driver.uid,
      tripId: trip?.id,
      tripNumber: trip?.tripNumber,
      date: payload.date,
      mealType: payload.mealType,
      amount: payload.amount,
      location: payload.location,
      notes: payload.notes,
      receiptUrl: payload.receiptUrl,
      receiptStoragePath: payload.receiptStoragePath,
      originSource,
      importBatchId: payload.importBatchId,
      createdBy: uid,
      createdByName: user.name,
      createdAt: now,
      updatedAt: now,
    };

    const fsDoc: Record<string, unknown> = {
      id,
      ownerUid: uid,
      driverId: sanitizeId(driver.id),
      driverCode: driver.code.slice(0, 40),
      driverName: driver.name.slice(0, 120),
      date: payload.date.slice(0, 20),
      mealType: payload.mealType,
      amount: payload.amount,
      originSource,
      createdBy: uid,
      createdByName: user.name.slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (driver.uid) fsDoc.driverUid = sanitizeId(driver.uid);
    if (trip) {
      fsDoc.tripId = sanitizeId(trip.id);
      fsDoc.tripNumber = trip.tripNumber.slice(0, 80);
    }
    if (payload.location) fsDoc.location = payload.location.slice(0, 160);
    if (payload.notes) fsDoc.notes = payload.notes.slice(0, 500);
    if (payload.receiptUrl) fsDoc.receiptUrl = payload.receiptUrl.slice(0, 1000);
    if (payload.receiptStoragePath) fsDoc.receiptStoragePath = payload.receiptStoragePath.slice(0, 500);
    if (payload.importBatchId) fsDoc.importBatchId = payload.importBatchId.slice(0, 128);

    await setDoc(doc(db, 'mealExpenses', id), fsDoc);
    cachedStandaloneData = null;
    return meal;
  },

  async updateMeal(
    id: string,
    payload: Partial<{
      tripId: string;
      date: string;
      mealType: MealType;
      amount: number;
      location: string;
      notes: string;
      receiptUrl: string;
      receiptStoragePath: string;
    }>
  ): Promise<MealRecord> {
    requireStandaloneUser();
    const docId = sanitizeId(id);
    const data = await getSnapshot();
    const existing = data.mealExpenses.find((m) => m.id === docId);
    if (!existing) throw new Error('Despesa de refeição não encontrada.');
    const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (payload.mealType) patch.mealType = payload.mealType;
    if (typeof payload.amount === 'number') patch.amount = payload.amount;
    if (payload.location !== undefined) patch.location = payload.location.slice(0, 160);
    if (payload.notes !== undefined) patch.notes = payload.notes.slice(0, 500);
    if (payload.receiptUrl !== undefined) patch.receiptUrl = payload.receiptUrl.slice(0, 1000);
    if (payload.receiptStoragePath !== undefined) patch.receiptStoragePath = payload.receiptStoragePath.slice(0, 500);
    await updateDoc(doc(db, 'mealExpenses', docId), patch);
    cachedStandaloneData = null;
    return { ...existing, ...payload, updatedAt: new Date().toISOString() };
  },

  async deleteMeal(id: string): Promise<{ ok: boolean; id: string }> {
    requireAdmin();
    const docId = sanitizeId(id);
    await deleteDoc(doc(db, 'mealExpenses', docId));
    cachedStandaloneData = null;
    return { ok: true, id: docId };
  },

  async saveGoal(payload: {
    scope: GoalScope;
    targetEntityId: string;
    periodKey: string;
    targetTrips?: number;
    targetKm?: number;
    targetTmvHours?: number;
    targetTmaHours?: number;
    targetTmcHours?: number;
    targetTmeHours?: number;
    maxMealExpense?: number;
    targetScheduleCompliancePct?: number;
    notes?: string;
  }): Promise<GoalConfig> {
    const { user, uid } = requireAdmin();
    const data = await getSnapshot();
    const entity =
      payload.scope === 'MOTORISTA'
        ? data.drivers.find((d) => d.id === payload.targetEntityId)
        : data.factories.find((f) => f.id === payload.targetEntityId);

    const targetEntityCode =
      payload.targetEntityId === 'ALL' ? 'GERAL' : entity?.code || payload.targetEntityId;
    const targetEntityName =
      payload.targetEntityId === 'ALL'
        ? payload.scope === 'MOTORISTA'
          ? 'Todos os Motoristas'
          : 'Todas as Fábricas'
        : entity?.name || payload.targetEntityId;

    const id = sanitizeId(`goal-${payload.scope}-${payload.targetEntityId}-${payload.periodKey}`);
    const now = new Date().toISOString();
    const goal: GoalConfig = {
      id,
      scope: payload.scope,
      targetEntityId: payload.targetEntityId,
      targetEntityCode,
      targetEntityName,
      periodKey: payload.periodKey,
      targetTrips: payload.targetTrips,
      targetKm: payload.targetKm,
      targetTmvHours: payload.targetTmvHours,
      targetTmaHours: payload.targetTmaHours,
      targetTmcHours: payload.targetTmcHours,
      targetTmeHours: payload.targetTmeHours,
      maxMealExpense: payload.maxMealExpense,
      targetScheduleCompliancePct: payload.targetScheduleCompliancePct,
      notes: payload.notes,
      createdBy: uid,
      createdByName: user.name,
      createdAt: now,
      updatedAt: now,
    };

    const fsDoc: Record<string, unknown> = {
      id,
      scope: goal.scope,
      targetEntityId: goal.targetEntityId.slice(0, 128),
      targetEntityCode: goal.targetEntityCode.slice(0, 40),
      targetEntityName: goal.targetEntityName.slice(0, 120),
      periodKey: goal.periodKey.slice(0, 20),
      createdBy: uid,
      createdByName: user.name.slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (typeof goal.targetTrips === 'number') fsDoc.targetTrips = goal.targetTrips;
    if (typeof goal.targetKm === 'number') fsDoc.targetKm = goal.targetKm;
    if (typeof goal.targetTmvHours === 'number') fsDoc.targetTmvHours = goal.targetTmvHours;
    if (typeof goal.targetTmaHours === 'number') fsDoc.targetTmaHours = goal.targetTmaHours;
    if (typeof goal.targetTmcHours === 'number') fsDoc.targetTmcHours = goal.targetTmcHours;
    if (typeof goal.targetTmeHours === 'number') fsDoc.targetTmeHours = goal.targetTmeHours;
    if (typeof goal.maxMealExpense === 'number') fsDoc.maxMealExpense = goal.maxMealExpense;
    if (typeof goal.targetScheduleCompliancePct === 'number') {
      fsDoc.targetScheduleCompliancePct = goal.targetScheduleCompliancePct;
    }
    if (goal.notes) fsDoc.notes = goal.notes.slice(0, 500);

    await setDoc(doc(db, 'goals', id), fsDoc, { merge: true });
    cachedStandaloneData = null;
    return goal;
  },

  async deleteGoal(id: string): Promise<{ ok: boolean; id: string }> {
    requireAdmin();
    const docId = sanitizeId(id);
    await deleteDoc(doc(db, 'goals', docId));
    cachedStandaloneData = null;
    return { ok: true, id: docId };
  },

  async previewImport(payload: {
    importType: ImportDataType;
    rows: Array<Record<string, unknown>>;
    mapping: Record<string, string>;
    allowOverwriteRealtime?: boolean;
    auxInputs?: ParsedInputsMetadata;
  }): Promise<ImportPreviewReport> {
    requireAdmin();
    const data = await getSnapshot();
    return validateAndPreviewImportRows({
      importType: payload.importType,
      rawRows: payload.rows,
      mapping: payload.mapping,
      drivers: data.drivers,
      factories: data.factories,
      vehicles: data.vehicles,
      users: data.users,
      trips: data.trips,
      mileageLogs: data.mileageLogs,
      mealExpenses: data.mealExpenses,
      allowOverwriteRealtime: payload.allowOverwriteRealtime,
      auxInputs: payload.auxInputs,
    });
  },

  async commitImport(payload: {
    importType: ImportDataType;
    fileName: string;
    rows: Array<Record<string, unknown>>;
    mapping: Record<string, string>;
    allowOverwriteRealtime?: boolean;
    auxInputs?: ParsedInputsMetadata;
    sheetsProcessed?: string[];
    resumeBatchId?: string;
  }): Promise<ImportBatchLog> {
    const { user, uid } = requireAdmin();
    const data = await getSnapshot();

    const result = await executeCommitImportLifecycle({
      payload,
      snapshot: {
        drivers: data.drivers,
        factories: data.factories,
        vehicles: data.vehicles,
        users: data.users,
        trips: data.trips,
        mileageLogs: data.mileageLogs,
        mealExpenses: data.mealExpenses,
      },
      actor: { uid, name: user.name },
      adapter: {
        createBatchId: () => makeId('imp'),
        createTripId: () => makeId('trip'),
        async createProcessingBatch(batchDoc) {
          const cleanBatchId = sanitizeId(batchDoc.id);
          try {
            await setDoc(doc(db, 'importBatches', cleanBatchId), {
              ...batchDoc,
              id: cleanBatchId,
              importedBy: sanitizeId(batchDoc.importedBy),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            const { code, message } = formatFirestoreError(err);
            throw new Error(`Falha ao gravar em "importBatches" (setDoc / ${code}): ${message}`);
          }
        },
        async resumeProcessingBatch(batchId, patch) {
          const cleanBatchId = sanitizeId(batchId);
          try {
            await updateDoc(doc(db, 'importBatches', cleanBatchId), {
              ...patch,
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            const { code, message } = formatFirestoreError(err);
            throw new Error(`Falha ao retomar lote em "importBatches" (updateDoc / ${code}): ${message}`);
          }
        },
        async persistTrips(ops: TripPersistenceOp[]): Promise<PersistTripsResult> {
          const CHUNK_SIZE = 200;
          let persistedCount = 0;
          const failedOps: TripPersistenceFailure[] = [];

          for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
            const chunk = ops.slice(i, i + CHUNK_SIZE);
            try {
              const batch = writeBatch(db);
              for (const op of chunk) {
                const ref = doc(db, 'trips', sanitizeId(op.docId));
                const owner = op.trip.createdBy || uid;
                const docData = buildAllowedTripDoc(op.trip, owner, op.isCreate);
                if (op.isCreate) {
                  batch.set(ref, docData);
                } else {
                  batch.set(ref, docData, { merge: true });
                }
              }
              await batch.commit();
              persistedCount += chunk.length;
            } catch (chunkErr) {
              const { code: chunkCode, message: chunkMsg } = formatFirestoreError(chunkErr);
              console.warn(
                `WriteBatch em "trips" falhou (${chunkCode}: ${chunkMsg}). Executando gravação individual sem excluir registros...`
              );
              // Fault-tolerant fallback: try each document individually and record exact failure reason per row
              for (const op of chunk) {
                const cleanDocId = sanitizeId(op.docId);
                const ref = doc(db, 'trips', cleanDocId);
                const owner = op.trip.createdBy || uid;
                const docData = buildAllowedTripDoc(op.trip, owner, op.isCreate);
                try {
                  if (op.isCreate) {
                    await setDoc(ref, docData);
                  } else {
                    await setDoc(ref, docData, { merge: true });
                  }
                  persistedCount += 1;
                } catch (docErr) {
                  const { code, message } = formatFirestoreError(docErr);
                  failedOps.push({
                    docId: cleanDocId,
                    tripNumber: op.trip.tripNumber,
                    rowNumber: op.trip.originalRowIndex ?? 0,
                    collection: 'trips',
                    operation: 'setDoc',
                    errorCode: code,
                    errorMessage: message,
                  });
                }
              }
            }
          }

          return { persistedCount, failedOps };
        },
        async countPersistedTripsForBatch(batchId: string) {
          const cleanBatchId = sanitizeId(batchId);
          try {
            const verifyQ = query(collection(db, 'trips'), where('importBatchId', '==', cleanBatchId));
            const verifySnap = await getDocs(verifyQ);
            return verifySnap.size;
          } catch (err) {
            const { code, message } = formatFirestoreError(err);
            throw new Error(`Falha ao verificar viagens em "trips" (getDocs / ${code}): ${message}`);
          }
        },
        async finalizeBatch(batchId, patch) {
          const cleanBatchId = sanitizeId(batchId);
          try {
            await updateDoc(doc(db, 'importBatches', cleanBatchId), {
              ...patch,
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            const { code, message } = formatFirestoreError(err);
            throw new Error(`Falha ao finalizar lote em "importBatches" (updateDoc / ${code}): ${message}`);
          }
        },
        async appendAuditLog(entry) {
          await appendStandaloneAuditLog(entry);
        },
        async createMileageImport(mPayload) {
          await firebaseAdapter.createMileage({
            vehicleId: mPayload.vehicleId,
            date: mPayload.date,
            startKm: mPayload.startKm,
            endKm: mPayload.endKm,
            originSource: mPayload.originSource,
            importBatchId: mPayload.importBatchId,
          });
        },
        async createMealImport(mePayload) {
          await firebaseAdapter.createMeal({
            driverId: mePayload.driverId,
            date: mePayload.date,
            mealType: mePayload.mealType,
            amount: mePayload.amount,
            location: mePayload.location,
            originSource: 'IMPORTACAO',
            importBatchId: mePayload.importBatchId,
          });
        },
        async saveGoalImport(gPayload) {
          await firebaseAdapter.saveGoal(gPayload);
        },
      },
    });

    cachedStandaloneData = null;
    return result;
  },

  async reconcileImportBatch(batchId: string): Promise<{
    recovered: boolean;
    persistedTripsCount: number;
    batchStatus: ImportBatchStatus;
    message: string;
  }> {
    requireAdmin();
    const cleanBatchId = sanitizeId(batchId);
    if (!cleanBatchId) {
      throw new Error('Identificador de lote inválido para reconciliação.');
    }

    const batchRef = doc(db, 'importBatches', cleanBatchId);
    const batchSnap = await getDoc(batchRef);
    if (!batchSnap.exists()) {
      throw new Error(`Lote "${cleanBatchId}" não encontrado no Firestore.`);
    }
    const batchData = batchSnap.data() as Record<string, unknown>;
    const importType = String(batchData.importType || 'TRIPS') as ImportDataType;

    const tripsSnap = await getDocs(query(collection(db, 'trips'), where('importBatchId', '==', cleanBatchId)));
    const persistedTripsCount = tripsSnap.size;

    if (persistedTripsCount > 0) {
      let pendingCount = 0;
      for (const d of tripsSnap.docs) {
        const t = d.data() as Record<string, unknown>;
        if (
          t.driverVinculado === false ||
          t.factoryVinculado === false ||
          t.vehicleVinculado === false ||
          t.isIncomplete === true
        ) {
          pendingCount += 1;
        }
      }
      const prevInserted = Number(batchData.insertedCount || 0);
      const prevErrorCount = Number(batchData.errorCount || 0);
      const isPartial =
        (prevInserted > 0 && persistedTripsCount < prevInserted) ||
        (prevErrorCount > 0 && persistedTripsCount < Number(batchData.totalRows || persistedTripsCount));
      const nextStatus: ImportBatchStatus = isPartial
        ? 'CONCLUIDO_PARCIALMENTE'
        : pendingCount > 0
        ? 'CONCLUIDO_COM_PENDENCIAS'
        : 'CONCLUIDO';
      const summary = `Lote reconciliado no Firestore: ${persistedTripsCount} viagem(ns) confirmada(s), ${pendingCount} com pendência(s).`;

      await updateDoc(batchRef, {
        status: nextStatus,
        persistedTripsCount,
        insertedCount: Math.max(prevInserted, persistedTripsCount),
        pendingCount,
        summary,
        updatedAt: serverTimestamp(),
      });

      cachedStandaloneData = null;
      return {
        recovered: true,
        persistedTripsCount,
        batchStatus: nextStatus,
        message: summary,
      };
    }

    if (importType === 'MILEAGE' || importType === 'MEALS') {
      const targetCol = importType === 'MILEAGE' ? 'mileageLogs' : 'mealExpenses';
      const auxSnap = await getDocs(query(collection(db, targetCol), where('importBatchId', '==', cleanBatchId)));
      if (auxSnap.size > 0) {
        const summary = `Lote reconciliado no Firestore: ${auxSnap.size} registro(s) confirmado(s) em ${targetCol}.`;
        await updateDoc(batchRef, {
          status: 'CONCLUIDO',
          persistedTripsCount: auxSnap.size,
          insertedCount: Math.max(Number(batchData.insertedCount || 0), auxSnap.size),
          summary,
          updatedAt: serverTimestamp(),
        });
        cachedStandaloneData = null;
        return {
          recovered: true,
          persistedTripsCount: auxSnap.size,
          batchStatus: 'CONCLUIDO',
          message: summary,
        };
      }
    }

    const currentStatus = (String(batchData.status || 'ERRO') as ImportBatchStatus) || 'ERRO';
    await updateDoc(batchRef, {
      persistedTripsCount: 0,
      updatedAt: serverTimestamp(),
    });
    cachedStandaloneData = null;
    return {
      recovered: false,
      persistedTripsCount: 0,
      batchStatus: currentStatus,
      message: `Consulta ao Firestore confirmou 0 registros salvos para o lote ${cleanBatchId}. Selecione a planilha original para retomar e gravar neste mesmo lote.`,
    };
  },

  async updateSettings(payload: Partial<PlatformSettings>): Promise<PlatformSettings> {
    requireAdmin();
    const data = await getSnapshot();
    const merged: PlatformSettings = {
      ...data.settings,
      ...payload,
      updatedAt: new Date().toISOString(),
    };
    saveExtendedSettings(merged);
    await setDoc(doc(db, 'settings', 'global'), {
      companyName: merged.companyName.slice(0, 120),
      baseCity: merged.baseCity.slice(0, 80),
      updatedAt: serverTimestamp(),
    });
    cachedStandaloneData = null;
    return merged;
  },

  async deleteImportBatch(batchId: string): Promise<{ success: boolean; deletedTrips: number; batchId: string }> {
    requireAdmin();
    const cleanBatchId = sanitizeId(batchId);
    if (!cleanBatchId) {
      throw new Error('Identificador de lote inválido para exclusão.');
    }

    const tripDocIds = new Set<string>();

    // 1. Query Firestore for trips linked to this importBatchId with a timeout safety
    try {
      const tripsQ = query(collection(db, 'trips'), where('importBatchId', '==', cleanBatchId));
      const tripsSnap = await Promise.race([
        getDocs(tripsQ),
        new Promise<null>((_, reject) =>
          setTimeout(() => reject(new Error('Tempo limite ao consultar viagens vinculadas no banco.')), 8000)
        ),
      ]);
      if (tripsSnap && !tripsSnap.empty) {
        for (const d of tripsSnap.docs) {
          tripDocIds.add(d.id);
        }
      }
    } catch (queryErr) {
      console.warn('Consulta de viagens vinculadas por query importBatchId fallback:', queryErr);
    }

    // 2. Also check cached in-memory standalone trips as fallback / safety net
    if (cachedStandaloneData?.trips) {
      for (const t of cachedStandaloneData.trips) {
        if (t.importBatchId === cleanBatchId) {
          tripDocIds.add(t.id);
        }
      }
    }

    // 3. Check for any mileageLogs or mealExpenses linked to this importBatchId
    const mileageDocIds = new Set<string>();
    try {
      const mq = query(collection(db, 'mileageLogs'), where('importBatchId', '==', cleanBatchId));
      const mSnap = await getDocs(mq).catch(() => null);
      if (mSnap && !mSnap.empty) {
        for (const d of mSnap.docs) mileageDocIds.add(d.id);
      }
    } catch {
      // ignore
    }

    const mealDocIds = new Set<string>();
    try {
      const meQ = query(collection(db, 'mealExpenses'), where('importBatchId', '==', cleanBatchId));
      const meSnap = await getDocs(meQ).catch(() => null);
      if (meSnap && !meSnap.empty) {
        for (const d of meSnap.docs) mealDocIds.add(d.id);
      }
    } catch {
      // ignore
    }

    // 4. Assemble all document references to remove
    const refs: Array<ReturnType<typeof doc>> = [];
    for (const tId of tripDocIds) {
      refs.push(doc(db, 'trips', tId));
    }
    for (const mId of mileageDocIds) {
      refs.push(doc(db, 'mileageLogs', mId));
    }
    for (const meId of mealDocIds) {
      refs.push(doc(db, 'mealExpenses', meId));
    }
    // Always include the importBatch document itself
    refs.push(doc(db, 'importBatches', cleanBatchId));

    // 5. Execute deletions in Firestore writeBatch chunks (max 400 per commit)
    const CHUNK_SIZE = 400;
    try {
      for (let i = 0; i < refs.length; i += CHUNK_SIZE) {
        const chunk = refs.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const ref of chunk) {
          batch.delete(ref);
        }
        await batch.commit();
      }
    } catch (writeErr) {
      console.error('Falha ao remover documentos do lote no Firestore:', writeErr);
      throw new Error(
        `Erro ao excluir registros do lote no banco de dados: ${
          writeErr instanceof Error ? writeErr.message : 'Falha desconhecida'
        }`
      );
    }

    // 6. Invalidate and update local cache so dashboard and tables refresh immediately
    if (cachedStandaloneData) {
      cachedStandaloneData = {
        ...cachedStandaloneData,
        importBatches: (cachedStandaloneData.importBatches ?? []).filter((b) => b.id !== cleanBatchId),
        trips: (cachedStandaloneData.trips ?? []).filter((t) => t.importBatchId !== cleanBatchId),
        mileageLogs: (cachedStandaloneData.mileageLogs ?? []).filter((m) => m.importBatchId !== cleanBatchId),
        mealExpenses: (cachedStandaloneData.mealExpenses ?? []).filter((m) => m.importBatchId !== cleanBatchId),
      };
    }
    cachedStandaloneData = null;

    // 7. Audit trail
    try {
      await appendStandaloneAuditLog({
        action: 'DELETE_IMPORT_BATCH',
        entityType: 'IMPORT',
        entityId: cleanBatchId,
        summary: `Lote de importação ${cleanBatchId} (${tripDocIds.size} viagens) excluído com sucesso da base de dados.`,
      });
    } catch (logErr) {
      console.warn('Falha ao registrar log de auditoria de exclusão do lote:', logErr);
    }

    return {
      success: true,
      deletedTrips: tripDocIds.size,
      batchId: cleanBatchId,
    };
  },

  async uploadAttachment(
    file: File | Blob,
    folder: 'agendamentos' | 'produtos' | 'refeicoes',
    filename?: string
  ): Promise<{ url: string; storagePath: string }> {
    const safeName = sanitizeId((filename || `anexo-${Date.now()}`).replace(/\.[^.]+$/, ''));
    const ext =
      file.type.includes('jpeg') || file.type.includes('jpg')
        ? 'jpg'
        : file.type.includes('webp')
        ? 'webp'
        : 'png';
    const path = `uploads/${folder}/${safeName}-${Date.now()}.${ext}`;
    const fileRef = storageRef(storage, path);
    await uploadBytes(fileRef, file, {
      contentType: file.type || 'image/jpeg',
    });
    const url = await getDownloadURL(fileRef);
    return {
      url,
      storagePath: path,
    };
  },
};
