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
  TripStatus,
  TripStepKey,
  UserAccount,
  UserRole,
  Vehicle,
  VehicleLastKmSummary,
} from '../types.ts';
import type { ParsedInputsMetadata } from '../utils/importParser.ts';
import type { ImportPreviewReport } from '../utils/logisticsModules.ts';
import type { OfflineQueuedAction } from '../utils/offlineQueue.ts';
import type { ScheduleConflictItem, ScheduleConflictReport } from '../utils/scheduling.ts';
import {
  firebaseAdapter,
  getBootstrapStatus,
  setStandaloneActiveUser,
} from './firebaseClientAdapter.ts';

export interface AuthStatusResponse {
  bootstrapped: boolean;
  envPasscodeConfigured: boolean;
  standaloneFirebase?: boolean;
}

export interface AuthSessionResponse {
  token: string;
  user: UserAccount;
}

export interface OperationalDataResponse {
  factories: Factory[];
  drivers: Driver[];
  vehicles: Vehicle[];
  trips: Trip[];
  timeOffs: DriverTimeOff[];
  occurrences: Occurrence[];
  mileageLogs: MileageRecord[];
  mealExpenses: MealRecord[];
  goals: GoalConfig[];
  importBatches: ImportBatchLog[];
  settings: PlatformSettings;
  auditLogs: AuditLog[];
  users: UserAccount[];
  activeVehicleIds?: string[];
  vehicleLastKmMap?: Record<string, VehicleLastKmSummary>;
}

// Token held strictly in JS memory (never localStorage/sessionStorage)
let memoryToken: string | null = null;

export function isStandaloneFirebaseMode(): boolean {
  return true;
}

export function setAuthToken(token: string | null): void {
  memoryToken = token;
  if (!token) {
    setStandaloneActiveUser(null);
  }
}

export function getAuthToken(): string | null {
  return memoryToken;
}

/**
 * Universal API layer exclusively bound to Firebase Firestore, Authentication, and Storage
 * on the project "gestao-de-puxada-55d7e" (database "ai-studio-puxadapaubrasilg-502b1248-dba7-4e84-89d7-335fe88548f6").
 * All legacy local/mock databases and alternate backend routes are completely disconnected.
 */
export const api = {
  getAuthStatus: async (): Promise<AuthStatusResponse> => {
    const bootstrap = await getBootstrapStatus();
    return {
      bootstrapped: bootstrap.bootstrapped,
      envPasscodeConfigured: false,
      standaloneFirebase: true,
    };
  },

  bootstrapAdmin: (payload: { matricula: string; name: string; password: string; passcode?: string }) =>
    firebaseAdapter.bootstrapAdmin(payload),

  login: (payload: { matricula: string; password: string }) =>
    firebaseAdapter.login(payload),

  getMe: () =>
    firebaseAdapter.getMe(),

  getData: () =>
    firebaseAdapter.getData(),

  // Driver Real-Time Operations (drivers assume assigned trips and execute 5 sequential steps)
  driverAssumeTrip: (
    tripId: string,
    payload?: { startKm?: number; gps?: GpsCoordinates | null; clientEventId?: string }
  ) =>
    firebaseAdapter.driverAssumeTrip(tripId, payload),

  driverRequestAdjustment: (tripId: string, reason: string) =>
    firebaseAdapter.driverRequestAdjustment(tripId, reason),

  driverAdvanceStep: (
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
  ) =>
    firebaseAdapter.driverAdvanceStep(tripId, payload),

  driverSyncBatch: (actions: OfflineQueuedAction[]) =>
    firebaseAdapter.driverSyncBatch(actions),

  updateOwnDriverProfile: (payload: { avatarUrl?: string | null }) =>
    firebaseAdapter.updateOwnDriverProfile(payload),

  // Admin Scheduling & Time-Offs (Folgas)
  checkScheduleConflicts: (payload: {
    tripIdToIgnore?: string;
    driverId: string;
    vehicleId: string;
    scheduledDate: string;
    scheduledTime?: string;
    overrideTimeOff?: boolean;
  }) =>
    firebaseAdapter.checkScheduleConflicts(payload),

  createSchedule: (payload: {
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
  }) =>
    firebaseAdapter.createSchedule(payload),

  updateSchedule: (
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
  ) =>
    firebaseAdapter.updateSchedule(id, payload),

  createTimeOff: (payload: {
    driverId: string;
    date: string;
    endDate?: string;
    status?: TimeOffStatus;
    reason?: string;
    notes?: string;
  }) =>
    firebaseAdapter.createTimeOff(payload),

  updateTimeOff: (
    id: string,
    payload: Partial<{
      driverId: string;
      date: string;
      endDate: string;
      status: TimeOffStatus;
      reason: string;
      notes: string;
    }>
  ) =>
    firebaseAdapter.updateTimeOff(id, payload),

  deleteTimeOff: (id: string) =>
    firebaseAdapter.deleteTimeOff(id),

  // Factories
  createFactory: (payload: { code: string; name: string; uf: string; status: EntityStatus; notes?: string }) =>
    firebaseAdapter.createFactory(payload),

  updateFactory: (id: string, payload: Partial<{ name: string; uf: string; status: EntityStatus; notes: string }>) =>
    firebaseAdapter.updateFactory(id, payload),

  // Drivers
  createDriver: (payload: { code: string; name: string; status: EntityStatus; notes?: string; avatarUrl?: string }) =>
    firebaseAdapter.createDriver(payload),

  updateDriver: (
    id: string,
    payload: Partial<{ code: string; name: string; status: EntityStatus; notes: string; avatarUrl: string | null }>
  ) =>
    firebaseAdapter.updateDriver(id, payload),

  // Vehicles
  createVehicle: (payload: { plate: string; model?: string; status: EntityStatus; notes?: string }) =>
    firebaseAdapter.createVehicle(payload),

  updateVehicle: (
    id: string,
    payload: Partial<{ plate: string; model: string; status: EntityStatus; notes: string }>
  ) =>
    firebaseAdapter.updateVehicle(id, payload),

  // Trips
  createTrip: (payload: {
    tripNumber: string;
    orderNumbers?: string[];
    scheduledDate?: string;
    scheduledTime?: string;
    agendamentoStartTime?: string;
    agendamentoEndTime?: string;
    puxadaDate?: string;
    agendamentoDateTime?: string;
    agendamentoImageUrl?: string;
    agendamentoStoragePath?: string;
    produtosImageUrl?: string;
    produtosStoragePath?: string;
    driverId: string;
    factoryId: string;
    vehicleId: string;
    departureDate?: string;
    arrivalDate?: string;
    status: TripStatus;
    waitStartDate?: string;
    unloadingStartDate?: string;
    unloadingEndDate?: string;
    factoryDepartureDate?: string;
    unloadingDate?: string;
    returnDate?: string;
    endDate?: string;
    startKm?: number;
    endKm?: number;
    kmDriven?: number;
    totalDurationHours?: number;
    notes?: string;
    occurrenceSummary?: string;
  }) =>
    firebaseAdapter.createTrip(payload),

  uploadAttachment: (
    file: File | Blob,
    folder: 'agendamentos' | 'produtos' | 'refeicoes',
    filename?: string
  ) =>
    firebaseAdapter.uploadAttachment(file, folder, filename),

  updateTrip: (id: string, payload: Record<string, unknown>) =>
    firebaseAdapter.updateTrip(id, payload),

  adminCorrectTrip: (id: string, payload: Record<string, unknown> & { justification: string }) =>
    firebaseAdapter.adminCorrectTrip(id, payload),

  deleteTrip: (id: string) =>
    firebaseAdapter.deleteTrip(id),

  // Occurrences
  createOccurrence: (payload: {
    tripId: string;
    date?: string;
    type: OccurrenceType;
    description: string;
    photoDataUrl?: string;
    gps?: GpsCoordinates | null;
    stepAtOccurrence?: TripStepKey;
  }) =>
    firebaseAdapter.createOccurrence(payload),

  deleteOccurrence: (id: string) =>
    firebaseAdapter.deleteOccurrence(id),

  // Users & Settings
  createUser: (payload: {
    matricula: string;
    name: string;
    funcao?: string;
    role: UserRole;
    password: string;
    driverId?: string;
    avatarUrl?: string;
  }) =>
    firebaseAdapter.createUser(payload),

  updateUser: (
    id: string,
    payload: Partial<{
      matricula: string;
      name: string;
      funcao: string;
      role: UserRole;
      active: boolean;
      password: string;
      driverId: string;
      avatarUrl: string | null;
    }>
  ) =>
    firebaseAdapter.updateUser(id, payload),

  deleteUser: (id: string) =>
    firebaseAdapter.deleteUser(id),

  // Mileage (Quilometragem)
  createMileage: (payload: {
    vehicleId: string;
    driverId?: string;
    tripId?: string;
    date: string;
    startKm: number;
    endKm: number;
    originSource?: DataOriginSource;
    notes?: string;
  }) =>
    firebaseAdapter.createMileage(payload),

  validateMileage: (
    id: string,
    payload: {
      validationStatus: MileageValidationStatus;
      divergenceReason?: string;
      notes?: string;
    }
  ) =>
    firebaseAdapter.validateMileage(id, payload),

  deleteMileage: (id: string) =>
    firebaseAdapter.deleteMileage(id),

  // Meals (Despesas de Refeições)
  createMeal: (payload: {
    driverId?: string;
    tripId?: string;
    date: string;
    mealType: MealType;
    amount: number;
    location?: string;
    notes?: string;
    receiptUrl?: string;
    receiptStoragePath?: string;
  }) =>
    firebaseAdapter.createMeal(payload),

  updateMeal: (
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
  ) =>
    firebaseAdapter.updateMeal(id, payload),

  deleteMeal: (id: string) =>
    firebaseAdapter.deleteMeal(id),

  // Goals (Metas por Competência)
  saveGoal: (payload: {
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
  }) =>
    firebaseAdapter.saveGoal(payload),

  deleteGoal: (id: string) =>
    firebaseAdapter.deleteGoal(id),

  // Import Center (Excel / CSV)
  previewImport: (payload: {
    importType: ImportDataType;
    rows: Array<Record<string, unknown>>;
    mapping: Record<string, string>;
    allowOverwriteRealtime?: boolean;
    auxInputs?: ParsedInputsMetadata;
  }) =>
    firebaseAdapter.previewImport(payload),

  commitImport: (payload: {
    importType: ImportDataType;
    fileName: string;
    rows: Array<Record<string, unknown>>;
    mapping: Record<string, string>;
    allowOverwriteRealtime?: boolean;
    auxInputs?: ParsedInputsMetadata;
    sheetsProcessed?: string[];
    resumeBatchId?: string;
  }) =>
    firebaseAdapter.commitImport(payload),

  reconcileImportBatch: (batchId: string) =>
    firebaseAdapter.reconcileImportBatch(batchId),

  updateSettings: (payload: Partial<PlatformSettings>) =>
    firebaseAdapter.updateSettings(payload),

  deleteImportBatch: (batchId: string) =>
    firebaseAdapter.deleteImportBatch(batchId),
};

export function subscribeRealtimeSocket(
  _onEvent: (event: { type: string; payload?: Record<string, unknown> }) => void,
  _onStatusChange?: (connected: boolean) => void
): () => void {
  // Real-time synchronization is handled exclusively via Firestore onSnapshot in firestoreSync.ts
  return () => undefined;
}
