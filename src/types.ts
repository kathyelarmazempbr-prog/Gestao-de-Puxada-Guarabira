export type UserRole = 'ADMINISTRADOR' | 'SUPERVISOR' | 'OPERADOR' | 'CONSULTA' | 'MOTORISTA';

export type EntityStatus = 'ATIVO' | 'INATIVO';

export type TripStatus =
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
  | 'CANCELADA'
  // Legacy aliases retained for full compatibility with historical records
  | 'EM_TRANSITO'
  | 'DESCARREGANDO'
  | 'RETORNANDO';

export type TimeOffStatus = 'PROGRAMADA' | 'CONFIRMADA' | 'ALTERADA' | 'CANCELADA';

export type TripStepKey =
  | 'SAIDA_REVENDA'
  | 'CHEGADA_FABRICA'
  | 'ENTRADA_CARREGAMENTO'
  | 'SAIDA_CARREGAMENTO'
  | 'CHEGADA_REVENDA';

export interface GpsCoordinates {
  lat: number;
  lng: number;
  accuracy?: number;
  capturedAt: string;
}

export interface TripEventRecord {
  id: string;
  clientEventId?: string;
  step: TripStepKey;
  label: string;
  resultingStatus: TripStatus;
  recordedAt: string; // Authoritative server timestamp ISO
  syncedAt?: string;
  syncStatus?: 'SINCRONIZADO' | 'PENDENTE';
  recordedBy: string;
  recordedByName: string;
  gps?: GpsCoordinates | null;
  notes?: string;
  correctedByAdmin?: boolean;
  correctionJustification?: string;
}

export type OccurrenceType =
  | 'ATRASO'
  | 'PROBLEMA_MECANICO'
  | 'FILA_FABRICA'
  | 'PROBLEMA_CARREGAMENTO'
  | 'PROBLEMA_ESTRADA'
  | 'ACIDENTE'
  | 'PROBLEMA_OPERACIONAL'
  | 'PROBLEMA_DESCARGA'
  | 'ALTERACAO_DESTINO'
  | 'OUTROS';

export interface UserAccount {
  id: string;
  matricula: string;
  name: string;
  funcao?: string;
  email?: string;
  role: UserRole;
  driverId?: string;
  driverCode?: string;
  firebaseUid?: string;
  avatarUrl?: string;
  authProvider?: 'local' | 'firebase';
  active: boolean;
  blocked?: boolean;
  passwordResetByAdmin?: boolean;
  passwordUpdatedAt?: string;
  createdAt: string;
  lastLoginAt?: string;
}

export interface Factory {
  id: string; // Equals code (e.g., "950", "426", "3006", "436", "421")
  code: string;
  name: string;
  uf: string;
  status: EntityStatus;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Driver {
  id: string;
  code: string;
  name: string;
  status: EntityStatus;
  uid?: string;
  email?: string;
  blocked?: boolean;
  avatarUrl?: string;
  createdAt: string;
  updatedAt: string;
  notes?: string;
}

export interface DriverTimeOff {
  id: string;
  driverId: string;
  driverCode: string;
  driverName: string;
  driverUid?: string;
  date: string; // YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD (inclusive)
  status: TimeOffStatus;
  reason?: string;
  notes?: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface Vehicle {
  id: string;
  plate: string;
  model?: string;
  status: EntityStatus;
  createdAt: string;
  updatedAt: string;
  notes?: string;
}

export type TripEventKey =
  | 'departureDate'
  | 'arrivalDate'
  | 'waitStartDate'
  | 'unloadingStartDate'
  | 'unloadingEndDate'
  | 'factoryDepartureDate'
  | 'returnDate'
  | 'endDate';

export type TripRequiredFieldKey =
  | 'waitStartDate'
  | 'unloadingStartDate'
  | 'unloadingEndDate'
  | 'factoryDepartureDate'
  | 'returnDate'
  | 'kmDriven';

export type KpiCode = 'TMA' | 'TMV' | 'TMC' | 'TME' | 'KM';

export type KpiPolarity = 'LOWER_IS_BETTER' | 'HIGHER_IS_BETTER' | 'NEUTRAL';

export type KpiCalculationMode = 'EVENT_DIFF_AVG' | 'KM_SUM' | 'KM_AVG';

export type KpiPeriodicity = 'DIARIO' | 'SEMANAL' | 'MENSAL' | 'ANUAL';

export interface KpiDefinition {
  code: KpiCode;
  name: string;
  acronym: KpiCode;
  description: string;
  formulaLabel: string;
  startEvent?: TripEventKey;
  endEvent?: TripEventKey;
  calculationMode: KpiCalculationMode;
  unit: 'hours' | 'km';
  targetValue?: number | null;
  polarity: KpiPolarity;
  active: boolean;
  periodicity: KpiPeriodicity;
  confirmed: boolean;
  updatedAt: string;
}

export type DataOriginSource = 'TEMPO_REAL' | 'MANUAL' | 'IMPORTACAO';

export interface TripCorrectionRecord {
  id: string;
  field: string;
  originalValue?: string;
  newValue?: string;
  justification: string;
  correctedBy: string;
  correctedByName: string;
  correctedAt: string;
}

export interface VehicleLastKmSummary {
  km: number;
  date: string;
  tripNumber?: string;
  source: 'TRIP_END' | 'TRIP_START' | 'MILEAGE_LOG';
}

export interface Trip {
  id: string;
  tripNumber: string; // Número ou identificador de exibição da viagem (ex: PED-1029 ou lista de pedidos)
  orderNumbers?: string[]; // Lista de números de pedidos vinculados à viagem
  puxadaDate?: string; // Campo legado de data da puxada (substituído pelo agendamento unificado)
  agendamentoDateTime?: string; // Data e horário de agendamento na fábrica (YYYY-MM-DDTHH:mm ou ISO)
  agendamentoStartTime?: string; // Horário inicial da janela de agendamento (HH:mm)
  agendamentoEndTime?: string; // Horário final da janela de agendamento (HH:mm)
  agendamentoImageUrl?: string; // URL da imagem do agendamento
  agendamentoStoragePath?: string; // Caminho/referência no Firebase Storage
  produtosImageUrl?: string; // URL da imagem dos produtos / carga
  produtosStoragePath?: string; // Caminho/referência no Firebase Storage
  driverId: string;
  driverCode: string;
  driverName: string;
  factoryId: string;
  factoryCode: string;
  factoryName: string;
  factoryUf: string;
  vehicleId: string;
  vehiclePlate: string;
  departureDate: string; // ISO datetime or YYYY-MM-DDTHH:mm
  arrivalDate?: string; // Data de chegada à fábrica (opcional enquanto em deslocamento)
  status: TripStatus;
  waitStartDate?: string; // Início da espera na fábrica
  unloadingStartDate?: string; // Entrada no carregamento / descarga
  unloadingEndDate?: string; // Fim do carregamento / descarga
  factoryDepartureDate?: string; // Saída da fábrica
  unloadingDate?: string; // Legado: data de descarregamento
  returnDate?: string; // Chegada à revenda / retorno à base
  endDate?: string; // Data de encerramento da viagem
  startKm?: number;
  startKmRecordedAt?: string;
  startKmRecordedBy?: string;
  startKmRecordedByName?: string;
  endKm?: number;
  endKmRecordedAt?: string;
  endKmRecordedBy?: string;
  endKmRecordedByName?: string;
  kmDriven?: number;
  totalDurationHours?: number;
  notes?: string;
  occurrenceSummary?: string;
  events?: TripEventRecord[];
  correctionHistory?: TripCorrectionRecord[];
  hasOccurrence?: boolean;
  pendingSync?: boolean;
  lastEventAt?: string;
  originSource?: 'ADMIN' | 'MOTORISTA';
  dataOrigin?: DataOriginSource;
  importBatchId?: string;
  sourceFileName?: string;
  sourceSheetName?: string;
  originalRowIndex?: number;
  nfSaida?: string;
  nfChegada?: string;
  isIncomplete?: boolean;
  importPendingFields?: string[];
  importWarnings?: string[];
  scheduledDate?: string; // YYYY-MM-DD
  scheduledTime?: string; // HH:mm
  assumedAt?: string;
  assumedBy?: string;
  assumedByName?: string;
  timerStartedAt?: string;
  overrideTimeOff?: boolean;
  adjustmentRequestedAt?: string;
  adjustmentRequestReason?: string;
  driverUid?: string;
  driverVinculado?: boolean;
  vehicleVinculado?: boolean;
  factoryVinculado?: boolean;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export type MileageValidationStatus =
  | 'PENDENTE_CONFERENCIA'
  | 'VALIDADO'
  | 'DIVERGENTE'
  | 'DUPLICADO_IGNORADO';

export interface MileageRecord {
  id: string;
  driverId?: string;
  driverCode?: string;
  driverName?: string;
  driverUid?: string;
  vehicleId: string;
  vehiclePlate: string;
  tripId?: string;
  tripNumber?: string;
  date: string; // YYYY-MM-DD
  startKm: number;
  endKm: number;
  kmDriven: number;
  originSource: DataOriginSource;
  validationStatus: MileageValidationStatus;
  divergenceReason?: string;
  matchedRecordId?: string;
  validatedBy?: string;
  validatedByName?: string;
  validatedAt?: string;
  importBatchId?: string;
  notes?: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export type MealType = 'CAFE' | 'ALMOCO' | 'JANTAR' | 'LANCHE' | 'PERNOITE' | 'OUTROS';

export interface MealRecord {
  id: string;
  driverId: string;
  driverCode: string;
  driverName: string;
  driverUid?: string;
  tripId?: string;
  tripNumber?: string;
  date: string; // YYYY-MM-DD
  mealType: MealType;
  amount: number;
  location?: string;
  notes?: string;
  receiptUrl?: string;
  receiptStoragePath?: string;
  originSource: DataOriginSource;
  importBatchId?: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export type GoalScope = 'MOTORISTA' | 'FABRICA';

export interface GoalConfig {
  id: string;
  scope: GoalScope;
  targetEntityId: string; // 'ALL' or driverId/factoryId
  targetEntityCode: string;
  targetEntityName: string;
  periodKey: string; // 'YYYY-MM' or 'DEFAULT'
  targetTrips?: number;
  targetKm?: number;
  targetTmvHours?: number;
  targetTmaHours?: number;
  targetTmcHours?: number;
  targetTmeHours?: number;
  maxMealExpense?: number;
  targetScheduleCompliancePct?: number;
  notes?: string;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}

export type ImportDataType = 'TRIPS' | 'MOVEMENTS' | 'MILEAGE' | 'MEALS' | 'PRODUCTIVITY';

export type ImportBatchStatus =
  | 'PROCESSANDO'
  | 'CONCLUIDO'
  | 'CONCLUIDO_COM_PENDENCIAS'
  | 'CONCLUIDO_PARCIALMENTE'
  | 'ERRO';

export interface ImportBatchLog {
  id: string;
  importType: ImportDataType;
  status?: ImportBatchStatus;
  fileName: string;
  totalRows: number;
  insertedCount: number;
  skippedDuplicateCount: number;
  updatedCount: number;
  errorCount: number;
  pendingCount?: number;
  warningCount?: number;
  persistedTripsCount?: number;
  periodLabels?: string[];
  sheetsProcessed?: string[];
  summary: string;
  warnings: string[];
  importedBy: string;
  importedByName: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Occurrence {
  id: string;
  tripId: string;
  tripNumber: string;
  driverId: string;
  driverCode: string;
  driverName: string;
  vehicleId: string;
  vehiclePlate: string;
  factoryId: string;
  factoryCode: string;
  factoryName: string;
  date: string;
  type: OccurrenceType;
  description: string;
  photoDataUrl?: string;
  gps?: GpsCoordinates | null;
  stepAtOccurrence?: TripStepKey;
  registeredBy: string;
  registeredByName: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  action: string;
  entityType:
    | 'USER'
    | 'DRIVER'
    | 'FACTORY'
    | 'VEHICLE'
    | 'TRIP'
    | 'SCHEDULE'
    | 'TIMEOFF'
    | 'OCCURRENCE'
    | 'MILEAGE'
    | 'MEAL'
    | 'GOAL'
    | 'IMPORT'
    | 'SETTINGS'
    | 'AUTH';
  entityId: string;
  summary: string;
  performedBy: string;
  performedByName: string;
  createdAt: string;
}

export interface PlatformSettings {
  companyName: string;
  baseCity: string;
  defaultTargetTripsPerDriverMonth: number;
  allowOperatorDelete: boolean;
  requireGpsOnDriverEvents: boolean;
  allowSimultaneousDriverTrips: boolean;
  tripDelayAlertHours: number;
  kpiDefinitions: KpiDefinition[];
  requiredTripFields: TripRequiredFieldKey[];
  updatedAt: string;
}

export interface DatabaseSnapshot {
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
  auditLogs: AuditLog[];
  settings: PlatformSettings;
}

export type PeriodPreset =
  | 'today'
  | 'last7'
  | 'last15'
  | 'thisMonth'
  | 'lastMonth'
  | 'last3Months'
  | 'last6Months'
  | 'thisYear'
  | 'lastYear'
  | 'all'
  | 'custom';

export interface PeriodFilter {
  preset: PeriodPreset;
  startDate?: string; // YYYY-MM-DD
  endDate?: string;   // YYYY-MM-DD
}

export type NavPageId =
  | 'live-operations'
  | 'scheduling'
  | 'dashboard'
  | 'performance-center'
  | 'trips'
  | 'mileage'
  | 'meals'
  | 'goals'
  | 'import-center'
  | 'driver-performance'
  | 'factory-analysis'
  | 'vehicle-analysis'
  | 'drivers'
  | 'factories'
  | 'vehicles'
  | 'occurrences'
  | 'reports'
  | 'settings';
