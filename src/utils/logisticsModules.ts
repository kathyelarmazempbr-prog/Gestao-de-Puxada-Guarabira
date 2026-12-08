import type {
  DataOriginSource,
  Driver,
  Factory,
  GoalConfig,
  GoalScope,
  ImportDataType,
  KpiDefinition,
  MealRecord,
  MealType,
  MileageRecord,
  MileageValidationStatus,
  PeriodFilter,
  Trip,
  TripStatus,
  UserAccount,
  Vehicle,
} from '../types.ts';
import {
  computeTripMetrics,
  filterTripsByPeriod,
  formatMonthLabel,
  getMonthKey,
  getPeriodRange,
  isDateInRange,
  isTripRealized,
  parseDateSafe,
} from './analytics.ts';
import { aggregateKpi, getDefinitionByCode } from './kpiEngine.ts';
import {
  formatImportedPeriodsList,
  parseImportDateTime,
} from './importParser.ts';
import type { ParsedInputsMetadata } from './importParser.ts';
import { resolveTripSchedule } from './scheduling.ts';

export const DATA_ORIGIN_META: Record<
  DataOriginSource,
  { label: string; shortLabel: string; tone: 'emerald' | 'blue' | 'amber' }
> = {
  TEMPO_REAL: { label: 'Tempo Real (Motorista)', shortLabel: 'Tempo Real', tone: 'emerald' },
  MANUAL: { label: 'Lançamento Manual', shortLabel: 'Manual', tone: 'blue' },
  IMPORTACAO: { label: 'Importação Planilha', shortLabel: 'Importação', tone: 'amber' },
};

export const MILEAGE_STATUS_META: Record<
  MileageValidationStatus,
  { label: string; tone: 'warning' | 'success' | 'danger' | 'neutral' }
> = {
  PENDENTE_CONFERENCIA: { label: 'Pendente conferência', tone: 'warning' },
  VALIDADO: { label: 'Validado', tone: 'success' },
  DIVERGENTE: { label: 'Divergente', tone: 'danger' },
  DUPLICADO_IGNORADO: { label: 'Duplicidade ignorada', tone: 'neutral' },
};

export const MEAL_TYPE_LABELS: Record<MealType, string> = {
  CAFE: 'Café da Manhã',
  ALMOCO: 'Almoço',
  JANTAR: 'Jantar',
  LANCHE: 'Lanche',
  PERNOITE: 'Pernoite / Diária',
  OUTROS: 'Outros',
};

export const IMPORT_TYPE_LABELS: Record<ImportDataType, string> = {
  TRIPS: 'Viagens',
  MOVEMENTS: 'Movimentações / Etapas',
  MILEAGE: 'Quilometragem / Relatório Frota',
  MEALS: 'Despesas de Refeições',
  PRODUCTIVITY: 'Histórico de Produtividade',
};

// ============================================================================
// 1. QUILOMETRAGEM: CÁLCULO, DETECÇÃO DE DUPLICIDADE/DIVERGÊNCIA E RESUMO
// ============================================================================

export function computeKmDriven(startKm: number, endKm: number): number | null {
  if (!Number.isFinite(startKm) || !Number.isFinite(endKm)) return null;
  if (startKm < 0 || endKm < startKm) return null;
  return Math.round(endKm - startKm);
}

export interface MileageConflictCheckResult {
  validationStatus: MileageValidationStatus;
  isExactDuplicate: boolean;
  isDivergent: boolean;
  matchedRecordId?: string;
  reason?: string;
}

export function detectMileageConflictsAndDuplicates(
  candidate: {
    id?: string;
    vehicleId: string;
    tripId?: string;
    date: string;
    startKm: number;
    endKm: number;
    kmDriven: number;
    originSource: DataOriginSource;
  },
  existingLogs: MileageRecord[]
): MileageConflictCheckResult {
  const activeLogs = existingLogs.filter(
    (log) => log.id !== candidate.id && log.validationStatus !== 'DUPLICADO_IGNORADO'
  );

  // 1. Exact duplicate on same vehicle + date + odometer reading
  const exactOdometerMatch = activeLogs.find(
    (log) =>
      log.vehicleId === candidate.vehicleId &&
      log.date === candidate.date &&
      Math.round(log.startKm) === Math.round(candidate.startKm) &&
      Math.round(log.endKm) === Math.round(candidate.endKm)
  );
  if (exactOdometerMatch) {
    return {
      validationStatus: 'DUPLICADO_IGNORADO',
      isExactDuplicate: true,
      isDivergent: false,
      matchedRecordId: exactOdometerMatch.id,
      reason: `Duplicidade exata detectada com o registro ${exactOdometerMatch.id} (${exactOdometerMatch.startKm} → ${exactOdometerMatch.endKm} km em ${exactOdometerMatch.date}).`,
    };
  }

  // 2. Duplicate or divergence linked to the same tripId
  if (candidate.tripId) {
    const tripMatch = activeLogs.find((log) => log.tripId === candidate.tripId);
    if (tripMatch) {
      const diff = Math.abs(tripMatch.kmDriven - candidate.kmDriven);
      if (diff <= 2) {
        return {
          validationStatus: 'DUPLICADO_IGNORADO',
          isExactDuplicate: true,
          isDivergent: false,
          matchedRecordId: tripMatch.id,
          reason: `Viagem já possui KM equivalente (${tripMatch.kmDriven} km em ${DATA_ORIGIN_META[tripMatch.originSource].shortLabel}).`,
        };
      }
      return {
        validationStatus: 'DIVERGENTE',
        isExactDuplicate: false,
        isDivergent: true,
        matchedRecordId: tripMatch.id,
        reason: `Divergência na viagem: ${candidate.kmDriven} km vs ${tripMatch.kmDriven} km já registrado (${DATA_ORIGIN_META[tripMatch.originSource].shortLabel}).`,
      };
    }
  }

  // 3. Cross-source comparison (e.g. IMPORTACAO vs TEMPO_REAL/MANUAL on same vehicle + date)
  const sameDayVehicle = activeLogs.filter(
    (log) => log.vehicleId === candidate.vehicleId && log.date === candidate.date
  );
  for (const other of sameDayVehicle) {
    // Same source manual/driver multiple segments on same day? Only flag overlapping odometer ranges or exact equal KM across different origins
    const overlapsOdometer =
      candidate.startKm < other.endKm && candidate.endKm > other.startKm;

    if (other.originSource !== candidate.originSource) {
      const diff = Math.abs(other.kmDriven - candidate.kmDriven);
      if (diff <= 2) {
        return {
          validationStatus: 'DUPLICADO_IGNORADO',
          isExactDuplicate: true,
          isDivergent: false,
          matchedRecordId: other.id,
          reason: `KM coincidente com lançamento ${DATA_ORIGIN_META[other.originSource].shortLabel} na mesma placa/data (${other.kmDriven} km).`,
        };
      }
      return {
        validationStatus: 'DIVERGENTE',
        isExactDuplicate: false,
        isDivergent: true,
        matchedRecordId: other.id,
        reason: `Divergência entre ${DATA_ORIGIN_META[candidate.originSource].shortLabel} (${candidate.kmDriven} km) e ${DATA_ORIGIN_META[other.originSource].shortLabel} (${other.kmDriven} km) na placa/data.`,
      };
    }

    if (overlapsOdometer) {
      return {
        validationStatus: 'DIVERGENTE',
        isExactDuplicate: false,
        isDivergent: true,
        matchedRecordId: other.id,
        reason: `Faixa de hodômetro (${candidate.startKm}–${candidate.endKm}) sobrepõe lançamento existente (${other.startKm}–${other.endKm}) no mesmo veículo/data.`,
      };
    }
  }

  // Default: driver/manual validated or pending review; imports await review
  return {
    validationStatus: candidate.originSource === 'TEMPO_REAL' ? 'VALIDADO' : 'PENDENTE_CONFERENCIA',
    isExactDuplicate: false,
    isDivergent: false,
  };
}

export interface MileageSummary {
  effectiveTotalKm: number;
  validatedKm: number;
  pendingKm: number;
  divergentCount: number;
  ignoredDuplicateCount: number;
  totalActiveCount: number;
  byOrigin: Record<DataOriginSource, { count: number; km: number }>;
  byVehicle: Array<{ vehicleId: string; vehiclePlate: string; km: number; count: number; divergentCount: number }>;
  byDriver: Array<{ driverId: string; driverCode: string; driverName: string; km: number; count: number }>;
  byMonth: Array<{ monthKey: string; label: string; km: number; count: number }>;
}

export function summarizeMileage(logs: MileageRecord[]): MileageSummary {
  const byOrigin: MileageSummary['byOrigin'] = {
    TEMPO_REAL: { count: 0, km: 0 },
    MANUAL: { count: 0, km: 0 },
    IMPORTACAO: { count: 0, km: 0 },
  };

  let effectiveTotalKm = 0;
  let validatedKm = 0;
  let pendingKm = 0;
  let divergentCount = 0;
  let ignoredDuplicateCount = 0;
  let totalActiveCount = 0;

  const vehicleMap = new Map<string, { vehicleId: string; vehiclePlate: string; km: number; count: number; divergentCount: number }>();
  const driverMap = new Map<string, { driverId: string; driverCode: string; driverName: string; km: number; count: number }>();
  const monthMap = new Map<string, { monthKey: string; km: number; count: number }>();

  for (const log of logs) {
    if (log.validationStatus === 'DUPLICADO_IGNORADO') {
      ignoredDuplicateCount += 1;
      continue;
    }
    totalActiveCount += 1;
    const km = Math.max(0, Math.round(log.kmDriven));
    effectiveTotalKm += km;
    if (log.validationStatus === 'VALIDADO') validatedKm += km;
    if (log.validationStatus === 'PENDENTE_CONFERENCIA') pendingKm += km;
    if (log.validationStatus === 'DIVERGENTE') divergentCount += 1;

    const originKey =
      log.originSource && byOrigin[log.originSource] ? log.originSource : 'MANUAL';
    byOrigin[originKey].count += 1;
    byOrigin[originKey].km += km;

    const vRow = vehicleMap.get(log.vehicleId) ?? {
      vehicleId: log.vehicleId,
      vehiclePlate: log.vehiclePlate,
      km: 0,
      count: 0,
      divergentCount: 0,
    };
    vRow.km += km;
    vRow.count += 1;
    if (log.validationStatus === 'DIVERGENTE') vRow.divergentCount += 1;
    vehicleMap.set(log.vehicleId, vRow);

    if (log.driverId) {
      const dRow = driverMap.get(log.driverId) ?? {
        driverId: log.driverId,
        driverCode: log.driverCode || log.driverId,
        driverName: log.driverName || 'Motorista',
        km: 0,
        count: 0,
      };
      dRow.km += km;
      dRow.count += 1;
      driverMap.set(log.driverId, dRow);
    }

    const mKey = getMonthKey(log.date);
    if (mKey) {
      const mRow = monthMap.get(mKey) ?? { monthKey: mKey, km: 0, count: 0 };
      mRow.km += km;
      mRow.count += 1;
      monthMap.set(mKey, mRow);
    }
  }

  return {
    effectiveTotalKm,
    validatedKm,
    pendingKm,
    divergentCount,
    ignoredDuplicateCount,
    totalActiveCount,
    byOrigin,
    byVehicle: Array.from(vehicleMap.values()).sort((a, b) => b.km - a.km),
    byDriver: Array.from(driverMap.values()).sort((a, b) => b.km - a.km),
    byMonth: Array.from(monthMap.values())
      .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
      .map((m) => ({ ...m, label: formatMonthLabel(m.monthKey) })),
  };
}

// ============================================================================
// 2. DESPESAS DE REFEIÇÃO: CONSOLIDAÇÃO E ANALYTICS
// ============================================================================

export interface MealAnalytics {
  totalSpent: number;
  mealCount: number;
  linkedTripsCount: number;
  avgPerMeal: number | null;
  avgPerLinkedTrip: number | null;
  avgPerDriverTrip: number | null;
  byDriver: Array<{
    driverId: string;
    driverCode: string;
    driverName: string;
    totalSpent: number;
    mealCount: number;
    avgPerMeal: number;
    linkedTripsCount: number;
  }>;
  byTrip: Array<{
    tripId: string;
    tripNumber: string;
    driverName: string;
    date: string;
    totalSpent: number;
    mealCount: number;
  }>;
  byMonth: Array<{
    monthKey: string;
    label: string;
    totalSpent: number;
    mealCount: number;
  }>;
  byType: Array<{
    mealType: MealType;
    label: string;
    totalSpent: number;
    mealCount: number;
  }>;
}

export function computeMealAnalytics(meals: MealRecord[], trips: Trip[] = []): MealAnalytics {
  let totalSpent = 0;
  const linkedTripIds = new Set<string>();

  const driverMap = new Map<
    string,
    {
      driverId: string;
      driverCode: string;
      driverName: string;
      totalSpent: number;
      mealCount: number;
      tripIds: Set<string>;
    }
  >();
  const tripMap = new Map<
    string,
    { tripId: string; tripNumber: string; driverName: string; date: string; totalSpent: number; mealCount: number }
  >();
  const monthMap = new Map<string, { monthKey: string; totalSpent: number; mealCount: number }>();
  const typeMap = new Map<MealType, { mealType: MealType; totalSpent: number; mealCount: number }>();

  for (const meal of meals) {
    const amount = Number.isFinite(meal.amount) ? Math.max(0, meal.amount) : 0;
    totalSpent += amount;
    if (meal.tripId) linkedTripIds.add(meal.tripId);

    const dRow = driverMap.get(meal.driverId) ?? {
      driverId: meal.driverId,
      driverCode: meal.driverCode,
      driverName: meal.driverName,
      totalSpent: 0,
      mealCount: 0,
      tripIds: new Set<string>(),
    };
    dRow.totalSpent += amount;
    dRow.mealCount += 1;
    if (meal.tripId) dRow.tripIds.add(meal.tripId);
    driverMap.set(meal.driverId, dRow);

    if (meal.tripId) {
      const tInfo = trips.find((t) => t.id === meal.tripId);
      const tRow = tripMap.get(meal.tripId) ?? {
        tripId: meal.tripId,
        tripNumber: meal.tripNumber || tInfo?.tripNumber || meal.tripId,
        driverName: meal.driverName,
        date: meal.date,
        totalSpent: 0,
        mealCount: 0,
      };
      tRow.totalSpent += amount;
      tRow.mealCount += 1;
      tripMap.set(meal.tripId, tRow);
    }

    const mKey = getMonthKey(meal.date);
    if (mKey) {
      const mRow = monthMap.get(mKey) ?? { monthKey: mKey, totalSpent: 0, mealCount: 0 };
      mRow.totalSpent += amount;
      mRow.mealCount += 1;
      monthMap.set(mKey, mRow);
    }

    const tpRow = typeMap.get(meal.mealType) ?? { mealType: meal.mealType, totalSpent: 0, mealCount: 0 };
    tpRow.totalSpent += amount;
    tpRow.mealCount += 1;
    typeMap.set(meal.mealType, tpRow);
  }

  const completedTripsCount = trips.filter(isTripRealized).length;

  return {
    totalSpent: Number(totalSpent.toFixed(2)),
    mealCount: meals.length,
    linkedTripsCount: linkedTripIds.size,
    avgPerMeal: meals.length > 0 ? Number((totalSpent / meals.length).toFixed(2)) : null,
    avgPerLinkedTrip:
      linkedTripIds.size > 0 ? Number((totalSpent / linkedTripIds.size).toFixed(2)) : null,
    avgPerDriverTrip:
      completedTripsCount > 0 ? Number((totalSpent / completedTripsCount).toFixed(2)) : null,
    byDriver: Array.from(driverMap.values())
      .map((d) => ({
        driverId: d.driverId,
        driverCode: d.driverCode,
        driverName: d.driverName,
        totalSpent: Number(d.totalSpent.toFixed(2)),
        mealCount: d.mealCount,
        avgPerMeal: d.mealCount > 0 ? Number((d.totalSpent / d.mealCount).toFixed(2)) : 0,
        linkedTripsCount: d.tripIds.size,
      }))
      .sort((a, b) => b.totalSpent - a.totalSpent),
    byTrip: Array.from(tripMap.values())
      .map((t) => ({ ...t, totalSpent: Number(t.totalSpent.toFixed(2)) }))
      .sort((a, b) => b.totalSpent - a.totalSpent),
    byMonth: Array.from(monthMap.values())
      .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
      .map((m) => ({
        monthKey: m.monthKey,
        label: formatMonthLabel(m.monthKey),
        totalSpent: Number(m.totalSpent.toFixed(2)),
        mealCount: m.mealCount,
      })),
    byType: Array.from(typeMap.values())
      .map((tp) => ({
        mealType: tp.mealType,
        label: MEAL_TYPE_LABELS[tp.mealType],
        totalSpent: Number(tp.totalSpent.toFixed(2)),
        mealCount: tp.mealCount,
      }))
      .sort((a, b) => b.totalSpent - a.totalSpent),
  };
}

// ============================================================================
// 3. SISTEMA DE METAS (MOTORISTA & FÁBRICA): META X REALIZADO
// ============================================================================

export type GoalMetricStatus = 'ATINGIDA' | 'EM_ANDAMENTO' | 'ABAIXO_META' | 'SEM_META';

export interface GoalMetricEvaluation {
  key: string;
  label: string;
  unit: 'count' | 'km' | 'hours' | 'currency' | 'pct';
  polarity: 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER';
  target: number | null;
  actual: number | null;
  attainmentPct: number | null;
  status: GoalMetricStatus;
}

export interface EntityGoalProgress {
  scope: GoalScope;
  entityId: string;
  entityCode: string;
  entityName: string;
  periodKey: string;
  goalConfig: GoalConfig | null;
  tripsCount: number;
  kmTotal: number;
  tmvHours: number | null;
  tmaHours: number | null;
  tmcHours: number | null;
  tmeHours: number | null;
  mealExpenseTotal: number;
  scheduleCompliancePct: number | null;
  metrics: GoalMetricEvaluation[];
  overallAttainmentPct: number | null;
  overallStatus: GoalMetricStatus;
}

export function resolveApplicableGoal(
  goals: GoalConfig[],
  scope: GoalScope,
  entityId: string,
  periodKey: string
): GoalConfig | null {
  const candidates = goals.filter((g) => g.scope === scope);
  return (
    candidates.find((g) => g.targetEntityId === entityId && g.periodKey === periodKey) ??
    candidates.find((g) => g.targetEntityId === entityId && g.periodKey === 'DEFAULT') ??
    candidates.find((g) => g.targetEntityId === 'ALL' && g.periodKey === periodKey) ??
    candidates.find((g) => g.targetEntityId === 'ALL' && g.periodKey === 'DEFAULT') ??
    null
  );
}

export function evaluateGoalMetric(
  key: string,
  label: string,
  unit: GoalMetricEvaluation['unit'],
  polarity: GoalMetricEvaluation['polarity'],
  target: number | null | undefined,
  actual: number | null | undefined
): GoalMetricEvaluation {
  const hasTarget = typeof target === 'number' && Number.isFinite(target) && target > 0;
  if (!hasTarget) {
    return {
      key,
      label,
      unit,
      polarity,
      target: null,
      actual: typeof actual === 'number' && Number.isFinite(actual) ? actual : null,
      attainmentPct: null,
      status: 'SEM_META',
    };
  }

  const safeActual = typeof actual === 'number' && Number.isFinite(actual) ? actual : null;
  if (safeActual === null) {
    return {
      key,
      label,
      unit,
      polarity,
      target,
      actual: null,
      attainmentPct: null,
      status: 'EM_ANDAMENTO',
    };
  }

  if (polarity === 'HIGHER_IS_BETTER') {
    const pct = Number(((safeActual / target) * 100).toFixed(1));
    const status: GoalMetricStatus =
      pct >= 100 ? 'ATINGIDA' : pct >= 70 ? 'EM_ANDAMENTO' : 'ABAIXO_META';
    return { key, label, unit, polarity, target, actual: safeActual, attainmentPct: pct, status };
  }

  // LOWER_IS_BETTER (e.g. hours or maxMealExpense)
  const pct =
    safeActual === 0
      ? 100
      : Number(Math.min(150, (target / safeActual) * 100).toFixed(1));
  const status: GoalMetricStatus =
    safeActual <= target ? 'ATINGIDA' : safeActual <= target * 1.15 ? 'EM_ANDAMENTO' : 'ABAIXO_META';
  return { key, label, unit, polarity, target, actual: safeActual, attainmentPct: pct, status };
}

function computeScheduleCompliancePct(trips: Trip[]): number | null {
  const scheduled = trips.filter((t) => {
    if (!isTripRealized(t) || !t.arrivalDate) return false;
    const sched = resolveTripSchedule(t);
    return Boolean(sched.dateKey && (sched.endTime || sched.startTime || t.agendamentoDateTime));
  });
  if (scheduled.length === 0) return null;
  let onTime = 0;
  for (const t of scheduled) {
    const sched = resolveTripSchedule(t);
    const targetTime = sched.endTime || sched.startTime || '23:59';
    const schedStr = sched.dateKey ? `${sched.dateKey}T${targetTime}` : t.agendamentoDateTime;
    const schedDt = parseDateSafe(schedStr);
    const arrDt = parseDateSafe(t.arrivalDate);
    if (schedDt && arrDt && arrDt.getTime() <= schedDt.getTime() + 30 * 60_000) {
      onTime += 1;
    }
  }
  return Number(((onTime / scheduled.length) * 100).toFixed(1));
}

function filterPeriodTripsByMonthKey(trips: Trip[], periodKey: string): Trip[] {
  const realized = trips.filter(isTripRealized);
  if (!periodKey || periodKey === 'ALL' || periodKey === 'DEFAULT') return realized;
  return realized.filter((t) => getMonthKey(t.departureDate) === periodKey);
}

export function computeDriverGoalProgressRows(
  drivers: Driver[],
  trips: Trip[],
  mileageLogs: MileageRecord[],
  mealExpenses: MealRecord[],
  goals: GoalConfig[],
  definitions: KpiDefinition[],
  periodKey: string
): EntityGoalProgress[] {
  const periodTrips = filterPeriodTripsByMonthKey(trips, periodKey);
  const tmvDef = getDefinitionByCode(definitions, 'TMV');
  const tmaDef = getDefinitionByCode(definitions, 'TMA');
  const tmcDef = getDefinitionByCode(definitions, 'TMC');
  const tmeDef = getDefinitionByCode(definitions, 'TME');

  return drivers.map((driver) => {
    const dTrips = periodTrips.filter((t) => t.driverId === driver.id);
    const goal = resolveApplicableGoal(goals, 'MOTORISTA', driver.id, periodKey);

    // KM: prefer validated/active mileage logs for driver in period, fallback to trip KM
    const driverMileage = mileageLogs.filter(
      (m) =>
        m.driverId === driver.id &&
        m.validationStatus !== 'DUPLICADO_IGNORADO' &&
        (periodKey === 'ALL' || periodKey === 'DEFAULT' || getMonthKey(m.date) === periodKey)
    );
    const kmFromLogs = driverMileage.reduce((acc, m) => acc + m.kmDriven, 0);
    const kmFromTrips = dTrips.reduce((acc, t) => acc + (computeTripMetrics(t).kmDriven ?? 0), 0);
    const kmTotal = driverMileage.length > 0 ? kmFromLogs : kmFromTrips;

    const mealExpenseTotal = Number(
      mealExpenses
        .filter(
          (m) =>
            m.driverId === driver.id &&
            (periodKey === 'ALL' || periodKey === 'DEFAULT' || getMonthKey(m.date) === periodKey)
        )
        .reduce((acc, m) => acc + m.amount, 0)
        .toFixed(2)
    );

    const tmvHours = aggregateKpi(dTrips, tmvDef).value;
    const tmaHours = aggregateKpi(dTrips, tmaDef).value;
    const tmcHours = aggregateKpi(dTrips, tmcDef).value;
    const tmeHours = aggregateKpi(dTrips, tmeDef).value;
    const scheduleCompliancePct = computeScheduleCompliancePct(dTrips);

    const metrics: GoalMetricEvaluation[] = [
      evaluateGoalMetric('trips', 'Viagens no Mês', 'count', 'HIGHER_IS_BETTER', goal?.targetTrips, dTrips.length),
      evaluateGoalMetric('km', 'KM Rodado', 'km', 'HIGHER_IS_BETTER', goal?.targetKm, kmTotal),
      evaluateGoalMetric('tmv', 'TMV (Viagem)', 'hours', 'LOWER_IS_BETTER', goal?.targetTmvHours, tmvHours),
      evaluateGoalMetric('tma', 'TMA (Atendimento)', 'hours', 'LOWER_IS_BETTER', goal?.targetTmaHours, tmaHours),
      evaluateGoalMetric('tmc', 'TMC (Carregamento)', 'hours', 'LOWER_IS_BETTER', goal?.targetTmcHours, tmcHours),
      evaluateGoalMetric('tme', 'TME (Espera)', 'hours', 'LOWER_IS_BETTER', goal?.targetTmeHours, tmeHours),
      evaluateGoalMetric('meals', 'Limite Refeições (R$)', 'currency', 'LOWER_IS_BETTER', goal?.maxMealExpense, mealExpenseTotal),
    ];

    const configured = metrics.filter((m) => m.status !== 'SEM_META' && m.attainmentPct !== null);
    const overallAttainmentPct =
      configured.length > 0
        ? Number(
            (
              configured.reduce((acc, m) => acc + Math.min(100, m.attainmentPct ?? 0), 0) /
              configured.length
            ).toFixed(1)
          )
        : null;

    const overallStatus: GoalMetricStatus =
      overallAttainmentPct === null
        ? goal
          ? 'EM_ANDAMENTO'
          : 'SEM_META'
        : overallAttainmentPct >= 95
        ? 'ATINGIDA'
        : overallAttainmentPct >= 70
        ? 'EM_ANDAMENTO'
        : 'ABAIXO_META';

    return {
      scope: 'MOTORISTA',
      entityId: driver.id,
      entityCode: driver.code,
      entityName: driver.name,
      periodKey,
      goalConfig: goal,
      tripsCount: dTrips.length,
      kmTotal,
      tmvHours,
      tmaHours,
      tmcHours,
      tmeHours,
      mealExpenseTotal,
      scheduleCompliancePct,
      metrics,
      overallAttainmentPct,
      overallStatus,
    };
  });
}

export function computeFactoryGoalProgressRows(
  factories: Factory[],
  trips: Trip[],
  goals: GoalConfig[],
  definitions: KpiDefinition[],
  periodKey: string
): EntityGoalProgress[] {
  const periodTrips = filterPeriodTripsByMonthKey(trips, periodKey);
  const tmaDef = getDefinitionByCode(definitions, 'TMA');
  const tmcDef = getDefinitionByCode(definitions, 'TMC');
  const tmeDef = getDefinitionByCode(definitions, 'TME');

  return factories.map((factory) => {
    const fTrips = periodTrips.filter((t) => t.factoryId === factory.id);
    const goal = resolveApplicableGoal(goals, 'FABRICA', factory.id, periodKey);

    const kmTotal = fTrips.reduce((acc, t) => acc + (computeTripMetrics(t).kmDriven ?? 0), 0);
    const tmaHours = aggregateKpi(fTrips, tmaDef).value;
    const tmcHours = aggregateKpi(fTrips, tmcDef).value;
    const tmeHours = aggregateKpi(fTrips, tmeDef).value;
    const scheduleCompliancePct = computeScheduleCompliancePct(fTrips);

    const metrics: GoalMetricEvaluation[] = [
      evaluateGoalMetric('trips', 'Volume de Viagens', 'count', 'HIGHER_IS_BETTER', goal?.targetTrips, fTrips.length),
      evaluateGoalMetric('tma', 'TMA (Atendimento)', 'hours', 'LOWER_IS_BETTER', goal?.targetTmaHours, tmaHours),
      evaluateGoalMetric('tmc', 'TMC (Carregamento)', 'hours', 'LOWER_IS_BETTER', goal?.targetTmcHours, tmcHours),
      evaluateGoalMetric('tme', 'TME (Espera)', 'hours', 'LOWER_IS_BETTER', goal?.targetTmeHours, tmeHours),
      evaluateGoalMetric(
        'compliance',
        'Cumprimento Agendamento (%)',
        'pct',
        'HIGHER_IS_BETTER',
        goal?.targetScheduleCompliancePct,
        scheduleCompliancePct
      ),
    ];

    const configured = metrics.filter((m) => m.status !== 'SEM_META' && m.attainmentPct !== null);
    const overallAttainmentPct =
      configured.length > 0
        ? Number(
            (
              configured.reduce((acc, m) => acc + Math.min(100, m.attainmentPct ?? 0), 0) /
              configured.length
            ).toFixed(1)
          )
        : null;

    const overallStatus: GoalMetricStatus =
      overallAttainmentPct === null
        ? goal
          ? 'EM_ANDAMENTO'
          : 'SEM_META'
        : overallAttainmentPct >= 95
        ? 'ATINGIDA'
        : overallAttainmentPct >= 70
        ? 'EM_ANDAMENTO'
        : 'ABAIXO_META';

    return {
      scope: 'FABRICA',
      entityId: factory.id,
      entityCode: factory.code,
      entityName: factory.name,
      periodKey,
      goalConfig: goal,
      tripsCount: fTrips.length,
      kmTotal,
      tmvHours: null,
      tmaHours,
      tmcHours,
      tmeHours,
      mealExpenseTotal: 0,
      scheduleCompliancePct,
      metrics,
      overallAttainmentPct,
      overallStatus,
    };
  });
}

export interface GoalMonthlyEvolutionPoint {
  monthKey: string;
  label: string;
  tripsTarget: number | null;
  tripsActual: number;
  kmTarget: number | null;
  kmActual: number;
  avgAttainmentPct: number | null;
}

export function computeGoalMonthlyEvolution(
  drivers: Driver[],
  trips: Trip[],
  mileageLogs: MileageRecord[],
  mealExpenses: MealRecord[],
  goals: GoalConfig[],
  definitions: KpiDefinition[],
  monthsBack = 6,
  referenceDate = new Date()
): GoalMonthlyEvolutionPoint[] {
  const points: GoalMonthlyEvolutionPoint[] = [];
  for (let i = monthsBack - 1; i >= 0; i--) {
    const dt = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - i, 1);
    const monthKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    const rows = computeDriverGoalProgressRows(
      drivers,
      trips,
      mileageLogs,
      mealExpenses,
      goals,
      definitions,
      monthKey
    );

    const tripsActual = rows.reduce((acc, r) => acc + r.tripsCount, 0);
    const kmActual = rows.reduce((acc, r) => acc + r.kmTotal, 0);
    const targetsTrips = rows
      .map((r) => r.goalConfig?.targetTrips)
      .filter((v): v is number => typeof v === 'number' && v > 0);
    const targetsKm = rows
      .map((r) => r.goalConfig?.targetKm)
      .filter((v): v is number => typeof v === 'number' && v > 0);
    const attainments = rows
      .map((r) => r.overallAttainmentPct)
      .filter((v): v is number => typeof v === 'number');

    points.push({
      monthKey,
      label: formatMonthLabel(monthKey),
      tripsTarget: targetsTrips.length > 0 ? targetsTrips.reduce((a, b) => a + b, 0) : null,
      tripsActual,
      kmTarget: targetsKm.length > 0 ? targetsKm.reduce((a, b) => a + b, 0) : null,
      kmActual,
      avgAttainmentPct:
        attainments.length > 0
          ? Number((attainments.reduce((a, b) => a + b, 0) / attainments.length).toFixed(1))
          : null,
    });
  }
  return points;
}

// ============================================================================
// 4. CENTRAL DE IMPORTAÇÃO (EXCEL / CSV): MAPEAMENTO E VALIDAÇÃO
// ============================================================================

export interface ImportFieldSpec {
  key: string;
  label: string;
  required: boolean;
  aliases: string[];
}

export const IMPORT_FIELD_SPECS: Record<ImportDataType, ImportFieldSpec[]> = {
  TRIPS: [
    { key: 'orderNumber', label: 'Nº Pedido / Viagem', required: false, aliases: ['pedido', 'numero do pedido', 'n pedido', 'viagem', 'tripnumber', 'id viagem', 'ordem'] },
    { key: 'driverCode', label: 'COD Motorista', required: false, aliases: ['cod motorista', 'cod_motorista', 'matricula', 'codigo motorista'] },
    { key: 'driverRef', label: 'Motorista (Nome)', required: false, aliases: ['motorista', 'condutor', 'driver'] },
    { key: 'factoryCode', label: 'COD Fábrica', required: false, aliases: ['cod fabrica', 'cod_fabrica', 'codigo fabrica', 'fabrica cod'] },
    { key: 'factoryRef', label: 'Fábrica (Nome)', required: false, aliases: ['fabrica', 'destino', 'unidade', 'factory'] },
    { key: 'vehicleRef', label: 'Carreta / Placa', required: false, aliases: ['carreta', 'placa', 'veiculo', 'caminhao', 'vehicle', 'plate'] },
    { key: 'nfSaida', label: 'NF Saída', required: false, aliases: ['nf saida', 'nf_saida', 'nota fiscal saida'] },
    { key: 'departureDate', label: 'Data de Puxada', required: false, aliases: ['data de puxada', 'data do agendamento', 'data agendamento', 'agendamento', 'data', 'data saida', 'puxada', 'saida', 'departuredate'] },
    { key: 'startKm', label: 'KM Saída', required: false, aliases: ['km saida', 'km inicial', 'hodometro inicial', 'startkm'] },
    { key: 'saidaRevenda', label: 'Saída Revenda', required: false, aliases: ['saida revenda', 'saida_revenda'] },
    { key: 'arrivalDate', label: 'Chegada Fábrica', required: false, aliases: ['chegada fabrica', 'chegada_fabrica', 'chegada'] },
    { key: 'unloadingStartDate', label: 'Entrada Carregamento', required: false, aliases: ['entrada carregamento', 'entrada_carregamento', 'inicio carregamento'] },
    { key: 'factoryDepartureDate', label: 'Saída Fábrica', required: false, aliases: ['saida fabrica', 'saida_fabrica'] },
    { key: 'returnDate', label: 'Chegada Revenda', required: false, aliases: ['chegada revenda', 'chegada_revenda', 'retorno', 'fim'] },
    { key: 'nfChegada', label: 'NF de Chegada', required: false, aliases: ['nf de chegada', 'nf_de_chegada', 'nota fiscal chegada'] },
    { key: 'endKm', label: 'KM Chegada', required: false, aliases: ['km chegada', 'km final', 'hodometro final', 'endkm'] },
    { key: 'notes', label: 'Observações', required: false, aliases: ['observacao', 'observacoes', 'obs', 'notes'] },
  ],
  MOVEMENTS: [
    { key: 'orderNumber', label: 'Nº Pedido / Viagem', required: true, aliases: ['pedido', 'viagem', 'tripnumber', 'numero do pedido'] },
    { key: 'departureDate', label: 'Saída Revenda', required: false, aliases: ['saida revenda', 'saida', 'departuredate'] },
    { key: 'arrivalDate', label: 'Chegada Fábrica', required: false, aliases: ['chegada fabrica', 'arrivaldate'] },
    { key: 'unloadingStartDate', label: 'Entrada Carregamento', required: false, aliases: ['entrada carregamento', 'inicio carregamento', 'unloadingstartdate'] },
    { key: 'factoryDepartureDate', label: 'Saída da Fábrica', required: false, aliases: ['saida fabrica', 'saida da fabrica', 'saida carregamento', 'saida do carregamento', 'factorydeparturedate'] },
    { key: 'returnDate', label: 'Chegada Revenda', required: false, aliases: ['chegada revenda', 'retorno', 'returndate'] },
    { key: 'status', label: 'Status Resultante', required: false, aliases: ['status', 'etapa'] },
  ],
  MILEAGE: [
    { key: 'vehicleRef', label: 'Veículo (Placa)', required: true, aliases: ['placa', 'veiculo', 'plate'] },
    { key: 'date', label: 'Data', required: true, aliases: ['data', 'date', 'dia'] },
    { key: 'startKm', label: 'KM Inicial', required: true, aliases: ['km inicial', 'hodometro inicial', 'startkm', 'inicial'] },
    { key: 'endKm', label: 'KM Final', required: true, aliases: ['km final', 'hodometro final', 'endkm', 'final'] },
    { key: 'driverRef', label: 'Motorista (opcional)', required: false, aliases: ['motorista', 'matricula', 'driver'] },
    { key: 'tripNumber', label: 'Nº Pedido / Viagem (opcional)', required: false, aliases: ['pedido', 'viagem', 'tripnumber'] },
    { key: 'notes', label: 'Observações', required: false, aliases: ['obs', 'observacao', 'notes'] },
  ],
  MEALS: [
    { key: 'driverRef', label: 'Motorista (Matrícula ou Nome)', required: true, aliases: ['motorista', 'matricula', 'driver'] },
    { key: 'date', label: 'Data', required: true, aliases: ['data', 'date', 'dia'] },
    { key: 'mealType', label: 'Tipo Refeição', required: true, aliases: ['tipo', 'refeicao', 'tipo refeicao', 'mealtype'] },
    { key: 'amount', label: 'Valor (R$)', required: true, aliases: ['valor', 'gasto', 'custo', 'amount', 'total'] },
    { key: 'tripNumber', label: 'Nº Pedido / Viagem (opcional)', required: false, aliases: ['pedido', 'viagem', 'tripnumber'] },
    { key: 'location', label: 'Local / Estabelecimento', required: false, aliases: ['local', 'cidade', 'restaurante', 'location'] },
    { key: 'notes', label: 'Observações', required: false, aliases: ['obs', 'observacao', 'notes'] },
  ],
  PRODUCTIVITY: [
    { key: 'driverRef', label: 'Motorista (Matrícula ou Nome)', required: true, aliases: ['motorista', 'matricula', 'driver'] },
    { key: 'periodKey', label: 'Competência (AAAA-MM)', required: true, aliases: ['mes', 'competencia', 'periodo', 'periodkey'] },
    { key: 'targetTrips', label: 'Meta Viagens', required: false, aliases: ['meta viagens', 'viagens meta', 'targettrips'] },
    { key: 'targetKm', label: 'Meta KM', required: false, aliases: ['meta km', 'targetkm'] },
    { key: 'maxMealExpense', label: 'Limite Refeições (R$)', required: false, aliases: ['limite refeicao', 'meta refeicao', 'maxmealexpense'] },
    { key: 'notes', label: 'Observações', required: false, aliases: ['obs', 'observacao', 'notes'] },
  ],
};

function normalizeHeaderToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function autoMapColumns(headers: string[], importType: ImportDataType): Record<string, string> {
  const specs = IMPORT_FIELD_SPECS[importType];
  const mapping: Record<string, string> = {};
  const usedHeaders = new Set<string>();

  for (const spec of specs) {
    const match = headers.find((h) => {
      if (usedHeaders.has(h)) return false;
      const norm = normalizeHeaderToken(h);
      if (!norm) return false;
      return spec.aliases.some((alias) => norm === alias);
    });
    if (match) {
      mapping[spec.key] = match;
      usedHeaders.add(match);
    }
  }

  for (const spec of specs) {
    if (mapping[spec.key]) continue;
    const match = headers.find((h) => {
      if (usedHeaders.has(h)) return false;
      const norm = normalizeHeaderToken(h);
      if (!norm) return false;
      return spec.aliases.some((alias) => alias.length >= 6 && norm.includes(alias));
    });
    if (match) {
      mapping[spec.key] = match;
      usedHeaders.add(match);
    }
  }
  return mapping;
}

export function parseBrNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim().replace(/R\$\s*/gi, '').replace(/\s+/g, '');
  if (!cleaned) return null;
  // Support 1.234,56 or 1234,56 or 1234.56
  if (cleaned.includes(',') && cleaned.includes('.')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    cleaned = cleaned.replace(',', '.');
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function normalizeImportDate(raw: unknown, fallbackDateKey?: string | null): string | null {
  return parseImportDateTime(raw, fallbackDateKey).iso;
}

export function normalizeMealType(raw: unknown): MealType {
  const token = normalizeHeaderToken(String(raw ?? ''));
  if (token.includes('cafe') || token.includes('manha')) return 'CAFE';
  if (token.includes('almoc')) return 'ALMOCO';
  if (token.includes('jant')) return 'JANTAR';
  if (token.includes('lanch')) return 'LANCHE';
  if (token.includes('pernoit') || token.includes('diaria') || token.includes('hotel')) return 'PERNOITE';
  return 'OUTROS';
}

function normalizeOfficialCode(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function isPureNumericCode(code: string): boolean {
  return /^\d+$/.test(code);
}

function matchByOfficialCode<T>(
  rawCode: string,
  items: T[],
  getCodes: (item: T) => string[]
): T | undefined {
  const exactTrim = rawCode.trim().toUpperCase();
  const exactClean = normalizeOfficialCode(rawCode);
  if (!exactTrim && !exactClean) return undefined;

  // 1. Exact string or alphanumeric normalized match (preserves leading zeros and prefixes like G1073)
  const exactMatch = items.find((item) =>
    getCodes(item).some((candidate) => {
      const cTrim = candidate.trim().toUpperCase();
      const cClean = normalizeOfficialCode(candidate);
      return (exactTrim && cTrim === exactTrim) || (exactClean && cClean === exactClean);
    })
  );
  if (exactMatch) return exactMatch;

  // 2. Unambiguous numeric zero-equivalence ONLY when both input and candidate are pure digits
  if (exactClean && isPureNumericCode(exactClean)) {
    const inputNum = String(Number(exactClean));
    const numericMatches = items.filter((item) =>
      getCodes(item).some((candidate) => {
        const cClean = normalizeOfficialCode(candidate);
        return Boolean(cClean) && isPureNumericCode(cClean) && String(Number(cClean)) === inputNum;
      })
    );
    if (numericMatches.length === 1) {
      return numericMatches[0];
    }
  }

  return undefined;
}

function areNamesNoticeablyDifferent(spreadsheetName: string, officialName: string): boolean {
  const a = normalizeHeaderToken(spreadsheetName);
  const b = normalizeHeaderToken(officialName);
  if (!a || !b || a === b) return false;
  if (b.includes(a) || a.includes(b)) return false;
  return true;
}

export function findDriverMatch(
  ref: string,
  drivers: Driver[],
  codeRef?: string,
  _auxInputs?: ParsedInputsMetadata,
  users?: UserAccount[],
  allowNameFallbackWhenNoCode = true
): Driver | undefined {
  const cleanCode = (codeRef ?? '').trim();
  const cleanRef = ref.trim();

  const resolveByCode = (candidateCode: string): Driver | undefined => {
    const direct = matchByOfficialCode(candidateCode, drivers, (d) => [d.code, d.id]);
    if (direct) return direct;

    if (users && users.length > 0) {
      const matchedUser = matchByOfficialCode(candidateCode, users, (u) =>
        [u.driverCode || '', u.matricula || ''].filter(Boolean)
      );
      if (matchedUser?.driverId) {
        const linked = drivers.find((d) => d.id === matchedUser.driverId);
        if (linked) return linked;
      }
      if (matchedUser?.driverCode) {
        const byUserCode = matchByOfficialCode(matchedUser.driverCode, drivers, (d) => [d.code]);
        if (byUserCode) return byUserCode;
      }
    }
    return undefined;
  };

  // Primary rule: if COD MOTORISTA is supplied, match ONLY by official code/matrícula (no name fallback).
  if (cleanCode) {
    return resolveByCode(cleanCode);
  }

  if (!cleanRef) return undefined;

  // Single-column flows (e.g. MEALS / PRODUCTIVITY) may supply either a code or exact unique full name.
  const byRefAsCode = resolveByCode(cleanRef);
  if (byRefAsCode) return byRefAsCode;

  if (allowNameFallbackWhenNoCode) {
    const refToken = normalizeHeaderToken(cleanRef);
    if (refToken) {
      const exactNameMatches = drivers.filter((d) => normalizeHeaderToken(d.name) === refToken);
      if (exactNameMatches.length === 1) {
        return exactNameMatches[0];
      }
    }
  }

  return undefined;
}

export function findFactoryMatch(
  ref: string,
  factories: Factory[],
  codeRef?: string,
  _auxInputs?: ParsedInputsMetadata,
  allowNameFallbackWhenNoCode = true
): Factory | undefined {
  const cleanCode = (codeRef ?? '').trim();
  const cleanRef = ref.trim();

  // Primary rule: if COD FÁBRICA is supplied, match ONLY by official code/id (no name fallback).
  if (cleanCode) {
    return matchByOfficialCode(cleanCode, factories, (f) => [f.code, f.id]);
  }

  if (!cleanRef) return undefined;

  const byRefAsCode = matchByOfficialCode(cleanRef, factories, (f) => [f.code, f.id]);
  if (byRefAsCode) return byRefAsCode;

  if (allowNameFallbackWhenNoCode) {
    const refToken = normalizeHeaderToken(cleanRef);
    if (refToken) {
      const exactNameMatches = factories.filter((f) => normalizeHeaderToken(f.name) === refToken);
      if (exactNameMatches.length === 1) {
        return exactNameMatches[0];
      }
    }
  }

  return undefined;
}

export function findVehicleMatch(ref: string, vehicles: Vehicle[]): Vehicle | undefined {
  const trimmedUpper = ref.trim().toUpperCase();
  const plateClean = ref.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (!plateClean) return undefined;

  return vehicles.find(
    (v) =>
      v.plate.replace(/[^a-zA-Z0-9]/g, '').toUpperCase() === plateClean ||
      v.id.trim().toUpperCase() === trimmedUpper
  );
}

export type ImportRowActionStatus =
  | 'READY_INSERT'
  | 'READY_UPDATE'
  | 'SKIP_DUPLICATE'
  | 'PROTECTED_REALTIME'
  | 'ERROR';

export interface ImportDiagnosticIssue {
  fileName: string;
  sheetName: string;
  rowNumber: number;
  column: string;
  rawValue: string;
  reason: string;
  suggestion: string;
  severity: 'ERRO_CRITICO' | 'PENDENCIA' | 'ADVERTENCIA';
}

export interface ImportRowPreview {
  rowIndex: number;
  originalRowIndex: number;
  sourceFileName: string;
  sourceSheetName: string;
  status: ImportRowActionStatus;
  message: string;
  mappedValues: Record<string, string>;
  isIncomplete: boolean;
  pendingFields: string[];
  warnings: string[];
  willAutoRegister: string[];
  matchedDriver?: { id: string; code: string; name: string };
  matchedFactory?: { id: string; code: string; name: string; uf: string };
  matchedVehicle?: { id: string; plate: string };
  driverPendingAssociation?: boolean;
  factoryPendingAssociation?: boolean;
  vehiclePendingAssociation?: boolean;
  rejectionReason?: string;
  issues: ImportDiagnosticIssue[];
}

export interface ImportPreviewReport {
  importType: ImportDataType;
  totalRows: number;
  readyInsertCount: number;
  readyUpdateCount: number;
  pendingAlertCount: number;
  pendingDriverCount?: number;
  pendingFactoryCount?: number;
  pendingVehicleCount: number;
  warningCount: number;
  duplicateCount: number;
  protectedRealtimeCount: number;
  errorCount: number;
  linkedDriversCount: number;
  linkedFactoriesCount: number;
  linkedVehiclesCount: number;
  detectedPeriods: string[];
  issues: ImportDiagnosticIssue[];
  rows: ImportRowPreview[];
}

export function buildImportTripFingerprint(params: {
  driverCode?: string;
  driverName?: string;
  factoryCode?: string;
  factoryName?: string;
  vehiclePlate?: string;
  puxadaDate?: string;
  departureDate?: string;
  startKm?: number;
  endKm?: number;
  nfSaida?: string;
}): string {
  const drv = normalizeHeaderToken(params.driverCode || params.driverName || '');
  const fac = normalizeHeaderToken(params.factoryCode || params.factoryName || '');
  const plate = (params.vehiclePlate || 'PENDENTE').replace(/[^a-zA-Z0-9]/g, '').toUpperCase() || 'PENDENTE';
  const puxada = (params.puxadaDate || params.departureDate || '').slice(0, 10);
  const dep = (params.departureDate || '').slice(0, 16);
  const skm = params.startKm !== undefined ? String(Math.round(params.startKm)) : '';
  const ekm = params.endKm !== undefined ? String(Math.round(params.endKm)) : '';
  const nf = normalizeHeaderToken(params.nfSaida || '');
  return `TRIPFP|${drv}|${fac}|${plate}|${puxada}|${dep}|${skm}|${ekm}|${nf}`;
}

export function validateAndPreviewImportRows(params: {
  importType: ImportDataType;
  rawRows: Array<Record<string, unknown>>;
  mapping: Record<string, string>;
  drivers: Driver[];
  factories: Factory[];
  vehicles: Vehicle[];
  users?: UserAccount[];
  trips: Trip[];
  mileageLogs: MileageRecord[];
  mealExpenses: MealRecord[];
  allowOverwriteRealtime?: boolean;
  auxInputs?: ParsedInputsMetadata;
}): ImportPreviewReport {
  const {
    importType,
    rawRows,
    mapping,
    drivers,
    factories,
    vehicles,
    users = [],
    trips,
    mileageLogs,
    mealExpenses,
    allowOverwriteRealtime = false,
    auxInputs,
  } = params;

  const previewRows: ImportRowPreview[] = [];
  const allIssues: ImportDiagnosticIssue[] = [];
  const detectedIsoDates: string[] = [];
  const seenKeysInBatch = new Set<string>();
  const linkedDriverIds = new Set<string>();
  const linkedFactoryIds = new Set<string>();
  const linkedVehicleIds = new Set<string>();

  const existingTripFingerprints = new Set<string>(
    trips.map((t) =>
      buildImportTripFingerprint({
        driverCode: t.driverCode,
        driverName: t.driverName,
        factoryCode: t.factoryCode,
        factoryName: t.factoryName,
        vehiclePlate: t.vehiclePlate,
        puxadaDate: t.puxadaDate,
        departureDate: t.departureDate,
        startKm: t.startKm,
        endKm: t.endKm,
        nfSaida: t.nfSaida,
      })
    )
  );

  let readyInsertCount = 0;
  let readyUpdateCount = 0;
  let pendingAlertCount = 0;
  let pendingDriverCount = 0;
  let pendingFactoryCount = 0;
  let pendingVehicleCount = 0;
  let warningCount = 0;
  let duplicateCount = 0;
  let protectedRealtimeCount = 0;
  let errorCount = 0;

  rawRows.forEach((rawRow, idx) => {
    const sourceFileName = String(rawRow.__sourceFileName ?? 'planilha.xlsx');
    const sourceSheetName = String(rawRow.__sourceSheetName ?? 'DADOS');
    const originalRowIndex = Number(rawRow.__originalRowIndex ?? idx + 1);

    const mappedValues: Record<string, string> = {};
    const rawMappedValues: Record<string, unknown> = {};
    for (const spec of IMPORT_FIELD_SPECS[importType]) {
      const colName = mapping[spec.key];
      const val = colName ? rawRow[colName] : undefined;
      rawMappedValues[spec.key] = val;
      mappedValues[spec.key] = val !== undefined && val !== null ? String(val).trim() : '';
    }

    const rowPendingFields: string[] = [];
    const rowWarnings: string[] = [];
    const rowIssues: ImportDiagnosticIssue[] = [];

    const addIssue = (
      severity: ImportDiagnosticIssue['severity'],
      column: string,
      rawValue: string,
      reason: string,
      suggestion: string
    ) => {
      const issue: ImportDiagnosticIssue = {
        fileName: sourceFileName,
        sheetName: sourceSheetName,
        rowNumber: originalRowIndex,
        column,
        rawValue,
        reason,
        suggestion,
        severity,
      };
      rowIssues.push(issue);
      allIssues.push(issue);
    };

    const pushRow = (
      status: ImportRowActionStatus,
      message: string,
      extra?: Partial<
        Pick<
          ImportRowPreview,
          | 'matchedDriver'
          | 'matchedFactory'
          | 'matchedVehicle'
          | 'driverPendingAssociation'
          | 'factoryPendingAssociation'
          | 'vehiclePendingAssociation'
          | 'rejectionReason'
        >
      >
    ) => {
      const isIncomplete = rowPendingFields.length > 0 || rowWarnings.length > 0;
      if (status === 'READY_INSERT' || status === 'READY_UPDATE') {
        if (status === 'READY_INSERT') readyInsertCount += 1;
        else readyUpdateCount += 1;
        if (rowPendingFields.length > 0) pendingAlertCount += 1;
        if (extra?.driverPendingAssociation) pendingDriverCount += 1;
        if (extra?.factoryPendingAssociation) pendingFactoryCount += 1;
        if (extra?.vehiclePendingAssociation) pendingVehicleCount += 1;
        if (rowWarnings.length > 0) warningCount += 1;
        if (extra?.matchedDriver) linkedDriverIds.add(extra.matchedDriver.id);
        if (extra?.matchedFactory) linkedFactoryIds.add(extra.matchedFactory.id);
        if (extra?.matchedVehicle) linkedVehicleIds.add(extra.matchedVehicle.id);
      } else if (status === 'SKIP_DUPLICATE') {
        duplicateCount += 1;
      } else if (status === 'PROTECTED_REALTIME') {
        protectedRealtimeCount += 1;
      } else {
        errorCount += 1;
      }

      previewRows.push({
        rowIndex: idx + 1,
        originalRowIndex,
        sourceFileName,
        sourceSheetName,
        status,
        message,
        mappedValues,
        isIncomplete,
        pendingFields: rowPendingFields,
        warnings: rowWarnings,
        willAutoRegister: [],
        issues: rowIssues,
        ...extra,
      });
    };

    if (importType === 'TRIPS') {
      const hasAnyMappedContent = Object.values(mappedValues).some((v) => v.length > 0);
      if (!hasAnyMappedContent) {
        return;
      }

      const puxadaRes = parseImportDateTime(rawMappedValues.departureDate);
      const baseDateKey = puxadaRes.dateKey;
      const saidaRevendaRes = parseImportDateTime(rawMappedValues.saidaRevenda, baseDateKey);
      const arrivalRes = parseImportDateTime(rawMappedValues.arrivalDate, baseDateKey);
      const loadingRes = parseImportDateTime(rawMappedValues.unloadingStartDate, baseDateKey);
      const factoryDepRes = parseImportDateTime(rawMappedValues.factoryDepartureDate, baseDateKey);
      const returnRes = parseImportDateTime(rawMappedValues.returnDate, baseDateKey);

      const effectiveDepartureIso = saidaRevendaRes.iso || puxadaRes.iso;
      const effectiveBaseDateKey =
        baseDateKey ||
        saidaRevendaRes.dateKey ||
        arrivalRes.dateKey ||
        loadingRes.dateKey ||
        factoryDepRes.dateKey ||
        returnRes.dateKey;

      if (effectiveBaseDateKey) {
        detectedIsoDates.push(effectiveBaseDateKey);
      }

      // 1. Official Driver Matching (unregistered driver is imported with pending link, NEVER rejected)
      const drvCode = mappedValues.driverCode;
      const drvNameRaw = mappedValues.driverRef;
      const hasDriverCodeCol = Boolean(mapping.driverCode);
      const matchedDrv = hasDriverCodeCol
        ? drvCode
          ? findDriverMatch(drvNameRaw, drivers, drvCode, auxInputs, users, false)
          : undefined
        : findDriverMatch(drvNameRaw, drivers, undefined, auxInputs, users, true);

      const driverPendingAssociation = !matchedDrv;
      if (!matchedDrv) {
        rowPendingFields.push('driverLink');
        const reason = hasDriverCodeCol && !drvCode
          ? 'Código do motorista não informado — importado com vínculo pendente.'
          : drvCode
          ? `Motorista código "${drvCode}" não cadastrado no Firebase — importado com vínculo pendente para associação automática.`
          : `Motorista "${drvNameRaw || '(não informado)'}" não cadastrado no Firebase — importado com vínculo pendente.`;
        rowWarnings.push(reason);
        addIssue(
          'PENDENCIA',
          mapping.driverCode || mapping.driverRef || 'COD MOTORISTA',
          drvCode || drvNameRaw,
          reason,
          'Cadastre o motorista com este código no Firebase para vincular automaticamente.'
        );
      } else if (drvNameRaw && areNamesNoticeablyDifferent(drvNameRaw, matchedDrv.name)) {
        const msg = `Conferência: nome na planilha ("${drvNameRaw}") difere do cadastro oficial ("${matchedDrv.name}") para código ${matchedDrv.code}.`;
        rowWarnings.push(msg);
        addIssue(
          'ADVERTENCIA',
          mapping.driverRef || 'MOTORISTA',
          drvNameRaw,
          msg,
          'O vínculo oficial foi mantido pelo COD MOTORISTA cadastrado no Firebase.'
        );
      }

      // 2. Official Factory Matching (unregistered factory is imported with pending link, NEVER rejected)
      const facCode = mappedValues.factoryCode;
      const facNameRaw = mappedValues.factoryRef;
      const hasFactoryCodeCol = Boolean(mapping.factoryCode);
      const matchedFac = hasFactoryCodeCol
        ? facCode
          ? findFactoryMatch(facNameRaw, factories, facCode, auxInputs, false)
          : undefined
        : findFactoryMatch(facNameRaw, factories, undefined, auxInputs, true);

      const factoryPendingAssociation = !matchedFac;
      if (!matchedFac) {
        rowPendingFields.push('factoryLink');
        const reason = hasFactoryCodeCol && !facCode
          ? 'Código da fábrica não informado — importada com vínculo pendente.'
          : facCode
          ? `Fábrica código "${facCode}" não cadastrada no Firebase — importada com vínculo pendente para associação automática.`
          : `Fábrica "${facNameRaw || '(não informada)'}" não cadastrada no Firebase — importada com vínculo pendente.`;
        rowWarnings.push(reason);
        addIssue(
          'PENDENCIA',
          mapping.factoryCode || mapping.factoryRef || 'COD FÁBRICA',
          facCode || facNameRaw,
          reason,
          'Cadastre a fábrica com este código no Firebase para vincular automaticamente.'
        );
      } else if (facNameRaw && areNamesNoticeablyDifferent(facNameRaw, matchedFac.name)) {
        const msg = `Conferência: fábrica na planilha ("${facNameRaw}") difere do cadastro oficial ("${matchedFac.name}") para código ${matchedFac.code}.`;
        rowWarnings.push(msg);
        addIssue(
          'ADVERTENCIA',
          mapping.factoryRef || 'FÁBRICA',
          facNameRaw,
          msg,
          'O vínculo oficial foi mantido pelo COD FÁBRICA cadastrado no Firebase.'
        );
      }

      // 3. Official Vehicle Matching (blank OR unregistered plate is imported with pending link, NEVER rejected)
      const rawVehicleInput = mappedValues.vehicleRef;
      const plateClean = rawVehicleInput.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      const matchedVeh = rawVehicleInput ? findVehicleMatch(rawVehicleInput, vehicles) : undefined;
      const vehiclePendingAssociation = !matchedVeh;

      if (!plateClean) {
        rowPendingFields.push('vehiclePlate');
        rowWarnings.push('Carreta/placa em branco na planilha — viagem marcada com veículo pendente de associação');
        addIssue(
          'PENDENCIA',
          mapping.vehicleRef || 'CARRETA',
          '',
          'Carreta/placa em branco na planilha.',
          'Associar uma placa já cadastrada em Histórico de Viagens -> Editar.'
        );
      } else if (!matchedVeh) {
        rowPendingFields.push('vehiclePlate');
        const reason = `Veículo/Carreta "${rawVehicleInput}" não cadastrado na frota oficial — importado com vínculo pendente para associação automática.`;
        rowWarnings.push(reason);
        addIssue(
          'PENDENCIA',
          mapping.vehicleRef || 'CARRETA',
          rawVehicleInput,
          reason,
          'Cadastre esta placa em Veículos no Firebase para vincular automaticamente.'
        );
      }

      // Only unidentifiable/structurally invalid rows are marked ERROR
      const hasStructuralIdentity = Boolean(
        matchedDrv ||
        drvCode ||
        drvNameRaw ||
        matchedFac ||
        facCode ||
        facNameRaw ||
        rawVehicleInput ||
        effectiveDepartureIso ||
        arrivalRes.iso ||
        loadingRes.iso ||
        factoryDepRes.iso ||
        returnRes.iso ||
        mappedValues.orderNumber ||
        mappedValues.nfSaida ||
        mappedValues.nfChegada
      );
      if (!hasStructuralIdentity) {
        const fullReason =
          'Linha estruturalmente inválida: não foi possível identificar motorista, fábrica, placa, data ou pedido/NF.';
        addIssue(
          'ERRO_CRITICO',
          'LINHA',
          '',
          fullReason,
          'Verifique se a linha possui os campos mínimos da viagem na planilha.'
        );
        return pushRow('ERROR', fullReason, { rejectionReason: fullReason });
      }

      // Date/time validations (non-blocking: import with alerts)
      if (!effectiveDepartureIso) {
        rowPendingFields.push('departureDate');
        rowWarnings.push(
          puxadaRes.invalidReason || saidaRevendaRes.invalidReason || 'Data de puxada/saída ausente'
        );
        addIssue(
          'PENDENCIA',
          mapping.departureDate || 'DATA DE PUXADA',
          mappedValues.departureDate || mappedValues.saidaRevenda,
          puxadaRes.invalidReason || 'Data de puxada/saída não informada ou inválida.',
          'Corrigir data/hora de saída na edição da viagem.'
        );
      } else {
        if (puxadaRes.hadValue && !puxadaRes.iso) {
          rowPendingFields.push('puxadaDate');
          rowWarnings.push(`Data de Puxada inválida ("${mappedValues.departureDate}")`);
          addIssue(
            'PENDENCIA',
            mapping.departureDate || 'DATA DE PUXADA',
            mappedValues.departureDate,
            puxadaRes.invalidReason || 'Data de Puxada inválida',
            'Corrigir data de puxada.'
          );
        }
        if (saidaRevendaRes.hadValue && !saidaRevendaRes.iso) {
          rowPendingFields.push('departureDate');
          rowWarnings.push(`Saída Revenda inválida ("${mappedValues.saidaRevenda}")`);
          addIssue(
            'PENDENCIA',
            mapping.saidaRevenda || 'SAIDA REVENDA',
            mappedValues.saidaRevenda,
            saidaRevendaRes.invalidReason || 'Horário de Saída Revenda inválido',
            'Revisar horário de saída da revenda.'
          );
        }
      }

      const stageChecks: Array<{
        key: string;
        label: string;
        col: string;
        raw: string;
        res: ReturnType<typeof parseImportDateTime>;
      }> = [
        {
          key: 'arrivalDate',
          label: 'Chegada Fábrica',
          col: mapping.arrivalDate || 'CHEGADA FÁBRICA',
          raw: mappedValues.arrivalDate,
          res: arrivalRes,
        },
        {
          key: 'unloadingStartDate',
          label: 'Entrada Carregamento',
          col: mapping.unloadingStartDate || 'ENTRADA CARREGAMENTO',
          raw: mappedValues.unloadingStartDate,
          res: loadingRes,
        },
        {
          key: 'factoryDepartureDate',
          label: 'Saída Fábrica',
          col: mapping.factoryDepartureDate || 'SAIDA FÁBRICA',
          raw: mappedValues.factoryDepartureDate,
          res: factoryDepRes,
        },
        {
          key: 'returnDate',
          label: 'Chegada Revenda',
          col: mapping.returnDate || 'CHEGADA REVENDA',
          raw: mappedValues.returnDate,
          res: returnRes,
        },
      ];

      for (const st of stageChecks) {
        if (st.res.hadValue && !st.res.iso) {
          rowPendingFields.push(st.key);
          rowWarnings.push(`${st.label} inválida ("${st.raw}")`);
          addIssue(
            'ADVERTENCIA',
            st.col,
            st.raw,
            st.res.invalidReason || `${st.label} inválida`,
            `Ajustar data/hora de ${st.label} para cálculo preciso do KPI.`
          );
        } else if (!st.res.hadValue && mapping[st.key]) {
          rowPendingFields.push(st.key);
          rowWarnings.push(`${st.label} não preenchida`);
        }
      }

      // Chronology checks (warning only — never drops record)
      const depMs = effectiveDepartureIso ? parseDateSafe(effectiveDepartureIso)?.getTime() : undefined;
      const arrMs = arrivalRes.iso ? parseDateSafe(arrivalRes.iso)?.getTime() : undefined;
      const loadMs = loadingRes.iso ? parseDateSafe(loadingRes.iso)?.getTime() : undefined;
      const facDepMs = factoryDepRes.iso ? parseDateSafe(factoryDepRes.iso)?.getTime() : undefined;
      const retMs = returnRes.iso ? parseDateSafe(returnRes.iso)?.getTime() : undefined;

      if (facDepMs !== undefined && retMs !== undefined && retMs < facDepMs) {
        rowPendingFields.push('returnDate');
        rowWarnings.push('Chegada Revenda anterior à Saída Fábrica (horário invertido)');
        addIssue(
          'ADVERTENCIA',
          mapping.returnDate || 'CHEGADA REVENDA',
          `${mappedValues.factoryDepartureDate} -> ${mappedValues.returnDate}`,
          'Horário de Chegada Revenda é anterior à Saída Fábrica.',
          'Conferir data/hora de retorno e saída da fábrica.'
        );
      } else if (loadMs !== undefined && facDepMs !== undefined && facDepMs < loadMs) {
        rowWarnings.push('Saída Fábrica anterior à Entrada Carregamento');
      } else if (arrMs !== undefined && loadMs !== undefined && loadMs < arrMs) {
        rowWarnings.push('Entrada Carregamento anterior à Chegada Fábrica');
      } else if (depMs !== undefined && arrMs !== undefined && arrMs < depMs) {
        rowWarnings.push('Chegada Fábrica anterior à Saída Revenda');
      }

      // KM checks
      const startKm = parseBrNumber(rawMappedValues.startKm);
      const endKm = parseBrNumber(rawMappedValues.endKm);
      if (startKm === null) {
        rowPendingFields.push('startKm');
        rowWarnings.push('KM Saída ausente ou inválido');
        addIssue(
          'PENDENCIA',
          mapping.startKm || 'KM SAIDA',
          mappedValues.startKm,
          'KM de saída não informado.',
          'Informar hodômetro inicial na revisão.'
        );
      }
      if (endKm === null) {
        rowPendingFields.push('endKm');
        rowWarnings.push('KM Chegada ausente ou inválido');
        addIssue(
          'PENDENCIA',
          mapping.endKm || 'KM CHEGADA',
          mappedValues.endKm,
          'KM de chegada não informado.',
          'Informar hodômetro final para contabilizar KM rodado.'
        );
      } else if (startKm !== null && endKm < startKm) {
        rowPendingFields.push('endKm');
        rowWarnings.push(`KM Chegada (${endKm}) menor que KM Saída (${startKm})`);
        addIssue(
          'ADVERTENCIA',
          mapping.endKm || 'KM CHEGADA',
          `${startKm} -> ${endKm}`,
          'Hodômetro final menor que inicial.',
          'Corrigir KM na edição da viagem.'
        );
      }

      // Realtime conflict check if explicit order/NF matches an existing TEMPO_REAL trip
      const explicitOrder = mappedValues.orderNumber || mappedValues.nfSaida;
      const matchedDriverInfo = matchedDrv
        ? { id: matchedDrv.id, code: matchedDrv.code, name: matchedDrv.name }
        : undefined;
      const matchedFactoryInfo = matchedFac
        ? {
            id: matchedFac.id,
            code: matchedFac.code,
            name: matchedFac.name,
            uf: matchedFac.uf,
          }
        : undefined;
      const matchedVehicleInfo = matchedVeh ? { id: matchedVeh.id, plate: matchedVeh.plate } : undefined;

      if (explicitOrder) {
        const matchedRealTrip = trips.find(
          (t) =>
            t.tripNumber.toUpperCase() === explicitOrder.toUpperCase() ||
            (t.orderNumbers ?? []).some((o) => o.toUpperCase() === explicitOrder.toUpperCase())
        );
        if (matchedRealTrip) {
          if (matchedRealTrip.dataOrigin === 'TEMPO_REAL' && !allowOverwriteRealtime) {
            return pushRow(
              'PROTECTED_REALTIME',
              `Viagem ${matchedRealTrip.tripNumber} possui registro em Tempo Real — protegida contra sobrescrita.`
            );
          }
          if (matchedRealTrip.dataOrigin === 'TEMPO_REAL' && allowOverwriteRealtime) {
            return pushRow(
              'READY_UPDATE',
              `Atualizará viagem em Tempo Real #${matchedRealTrip.tripNumber} (autorização administrativa).`,
              {
                matchedDriver: matchedDriverInfo,
                matchedFactory: matchedFactoryInfo,
                matchedVehicle: matchedVehicleInfo,
                driverPendingAssociation,
                factoryPendingAssociation,
                vehiclePendingAssociation,
              }
            );
          }
        }
      }

      const fp = buildImportTripFingerprint({
        driverCode: matchedDrv?.code || drvCode || drvNameRaw || 'PENDENTE',
        driverName: matchedDrv?.name || drvNameRaw || 'Motorista Não Cadastrado',
        factoryCode: matchedFac?.code || facCode || facNameRaw || 'PENDENTE',
        factoryName: matchedFac?.name || facNameRaw || 'Fábrica Não Cadastrada',
        vehiclePlate: matchedVeh?.plate || plateClean || 'PENDENTE',
        puxadaDate: puxadaRes.dateKey || effectiveBaseDateKey || '',
        departureDate: effectiveDepartureIso || '',
        startKm: startKm ?? undefined,
        endKm: endKm ?? undefined,
        nfSaida: mappedValues.nfSaida,
      });

      if (seenKeysInBatch.has(fp)) {
        return pushRow('SKIP_DUPLICATE', 'Registro idêntico duplicado dentro da própria seleção.');
      }
      seenKeysInBatch.add(fp);

      if (existingTripFingerprints.has(fp)) {
        return pushRow('SKIP_DUPLICATE', 'Viagem idêntica já importada anteriormente na base.');
      }

      const drvDisplay = matchedDrv
        ? `${matchedDrv.code} — ${matchedDrv.name}`
        : `${drvCode || drvNameRaw || 'Pendente'} (vínculo pendente)`;
      const facDisplay = matchedFac
        ? `${matchedFac.code} — ${matchedFac.name}`
        : `${facCode || facNameRaw || 'Pendente'} (vínculo pendente)`;
      const plateDisplay = matchedVeh?.plate || (plateClean ? `${plateClean} (vínculo pendente)` : 'Pendente de veículo');
      const alertNote = rowWarnings.length > 0 ? ` · Alertas: ${rowWarnings.join('; ')}` : '';
      return pushRow(
        'READY_INSERT',
        `${drvDisplay} → ${facDisplay} (${plateDisplay})${alertNote}`,
        {
          matchedDriver: matchedDriverInfo,
          matchedFactory: matchedFactoryInfo,
          matchedVehicle: matchedVehicleInfo,
          driverPendingAssociation,
          factoryPendingAssociation,
          vehiclePendingAssociation,
        }
      );
    }

    if (importType === 'MOVEMENTS') {
      const orderNum = mappedValues.orderNumber;
      if (!orderNum) {
        const msg = 'Número do pedido/viagem obrigatório.';
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }
      const existingTrip = trips.find(
        (t) =>
          t.tripNumber.toUpperCase() === orderNum.toUpperCase() ||
          (t.orderNumbers ?? []).some((o) => o.toUpperCase() === orderNum.toUpperCase())
      );
      if (!existingTrip) {
        const msg = `Viagem/Pedido "${orderNum}" não encontrado no banco.`;
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }
      if (existingTrip.dataOrigin === 'TEMPO_REAL' && !allowOverwriteRealtime) {
        return pushRow(
          'PROTECTED_REALTIME',
          `Viagem ${existingTrip.tripNumber} possui movimentações em tempo real — protegida contra sobrescrita.`
        );
      }
      return pushRow('READY_UPDATE', `Movimentações prontas para atualizar ${existingTrip.tripNumber}.`);
    }

    if (importType === 'MILEAGE') {
      const veh = findVehicleMatch(mappedValues.vehicleRef, vehicles);
      const dt = normalizeImportDate(rawMappedValues.date)?.slice(0, 10);
      const startKm = parseBrNumber(rawMappedValues.startKm);
      const endKm = parseBrNumber(rawMappedValues.endKm);

      if (!veh) {
        const msg = `Veículo/Placa "${mappedValues.vehicleRef}" não encontrado no cadastro oficial do Firebase.`;
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }
      if (!dt) {
        const msg = `Data inválida: "${mappedValues.date}".`;
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }
      if (startKm === null || endKm === null || startKm < 0 || endKm < startKm) {
        const msg = `Hodômetro inválido (${mappedValues.startKm} → ${mappedValues.endKm}).`;
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }

      const kmDriven = Math.round(endKm - startKm);
      const batchKey = `KM:${veh.id}:${dt}:${Math.round(startKm)}:${Math.round(endKm)}`;
      if (seenKeysInBatch.has(batchKey)) {
        return pushRow('SKIP_DUPLICATE', 'Lançamento repetido nesta planilha.');
      }
      seenKeysInBatch.add(batchKey);

      const linkedTrip = mappedValues.tripNumber
        ? trips.find((t) => t.tripNumber.toUpperCase() === mappedValues.tripNumber.toUpperCase())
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
        mileageLogs
      );

      if (conflict.isExactDuplicate) {
        return pushRow('SKIP_DUPLICATE', conflict.reason || 'Duplicidade já registrada.');
      }
      if (conflict.isDivergent) {
        rowWarnings.push(conflict.reason || 'Divergência de KM');
        return pushRow('READY_INSERT', `Importará para conferência (DIVERGÊNCIA: ${conflict.reason})`, {
          matchedVehicle: { id: veh.id, plate: veh.plate },
        });
      }
      return pushRow('READY_INSERT', `Pronto para importar (${veh.plate} • ${kmDriven} km em ${dt}).`, {
        matchedVehicle: { id: veh.id, plate: veh.plate },
      });
    }

    if (importType === 'MEALS') {
      const drv = findDriverMatch(mappedValues.driverRef, drivers, undefined, auxInputs, users, true);
      const dt = normalizeImportDate(rawMappedValues.date)?.slice(0, 10);
      const amount = parseBrNumber(rawMappedValues.amount);
      const mealType = normalizeMealType(mappedValues.mealType);

      if (!drv) {
        const msg = `Motorista "${mappedValues.driverRef}" não encontrado no cadastro oficial do Firebase.`;
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }
      if (!dt) {
        const msg = `Data inválida: "${mappedValues.date}".`;
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }
      if (amount === null || amount < 0) {
        const msg = `Valor inválido: "${mappedValues.amount}".`;
        return pushRow('ERROR', msg, { rejectionReason: msg });
      }

      const batchKey = `MEAL:${drv.id}:${dt}:${mealType}:${amount.toFixed(2)}`;
      if (seenKeysInBatch.has(batchKey)) {
        return pushRow('SKIP_DUPLICATE', 'Refeição repetida nesta planilha.');
      }
      seenKeysInBatch.add(batchKey);

      const existingMeal = mealExpenses.find(
        (m) =>
          m.driverId === drv.id &&
          m.date === dt &&
          m.mealType === mealType &&
          Math.abs(m.amount - amount) < 0.01
      );
      if (existingMeal) {
        return pushRow('SKIP_DUPLICATE', `Despesa idêntica já lançada para ${drv.name} em ${dt}.`);
      }

      return pushRow('READY_INSERT', `Pronta (${drv.code} — ${drv.name} • ${MEAL_TYPE_LABELS[mealType]} • R$ ${amount.toFixed(2)}).`, {
        matchedDriver: { id: drv.id, code: drv.code, name: drv.name },
      });
    }

    // PRODUCTIVITY (Metas históricas por motorista/mês)
    const drv = findDriverMatch(mappedValues.driverRef, drivers, undefined, auxInputs, users, true);
    const periodKey = mappedValues.periodKey.trim();
    if (!drv) {
      const msg = `Motorista "${mappedValues.driverRef}" não encontrado no cadastro oficial do Firebase.`;
      return pushRow('ERROR', msg, { rejectionReason: msg });
    }
    if (!/^\d{4}-\d{2}$/.test(periodKey) && periodKey !== 'DEFAULT') {
      const msg = `Competência inválida (use AAAA-MM): "${periodKey}".`;
      return pushRow('ERROR', msg, { rejectionReason: msg });
    }
    return pushRow('READY_INSERT', `Meta mensal pronta para ${drv.code} — ${drv.name} (${periodKey}).`, {
      matchedDriver: { id: drv.id, code: drv.code, name: drv.name },
    });
  });

  return {
    importType,
    totalRows: rawRows.length,
    readyInsertCount,
    readyUpdateCount,
    pendingAlertCount,
    pendingDriverCount,
    pendingFactoryCount,
    pendingVehicleCount,
    warningCount,
    duplicateCount,
    protectedRealtimeCount,
    errorCount,
    linkedDriversCount: linkedDriverIds.size,
    linkedFactoriesCount: linkedFactoryIds.size,
    linkedVehiclesCount: linkedVehicleIds.size,
    detectedPeriods: formatImportedPeriodsList(detectedIsoDates),
    issues: allIssues,
    rows: previewRows,
  };
}

// ============================================================================
// 5. VISÃO EXECUTIVA & DETECÇÃO DE ATRASOS PARA DASHBOARD ADMINISTRATIVO
// ============================================================================

export function isTripDelayed(
  trip: Trip,
  nowMs = Date.now(),
  delayAlertHours = 24
): boolean {
  if (trip.dataOrigin === 'IMPORTACAO') return false;
  if (trip.status === 'CANCELADA') return false;
  if (trip.hasOccurrence && trip.occurrenceSummary?.toLowerCase().includes('atraso')) {
    return true;
  }
  if (trip.status === 'CONCLUIDA') return false;

  // Scheduled trip still awaiting start past scheduled date/time + 1h grace
  if (trip.status === 'PROGRAMADA' || trip.status === 'ASSUMIDA' || trip.status === 'AGUARDANDO_INICIO') {
    const sched = resolveTripSchedule(trip);
    const targetTime = sched.endTime || sched.startTime || '23:59';
    const schedStr =
      sched.dateKey ? `${sched.dateKey}T${targetTime}` : trip.agendamentoDateTime;
    const schedDt = parseDateSafe(schedStr);
    if (schedDt && nowMs - schedDt.getTime() > 60 * 60_000) {
      return true;
    }
  }

  // Active in-progress trip exceeding SLA hours since departure
  const depDt = parseDateSafe(trip.departureDate);
  if (depDt && nowMs - depDt.getTime() > delayAlertHours * 3_600_000) {
    return true;
  }

  return false;
}

export function filterTripsByStatusCategory(
  trips: Trip[],
  statusFilter: string
): Trip[] {
  if (!statusFilter || statusFilter === 'ALL') return trips;
  if (statusFilter === 'ACTIVE') {
    return trips.filter((t) => t.status !== 'CONCLUIDA' && t.status !== 'CANCELADA');
  }
  if (statusFilter === 'DELAYED') {
    return trips.filter((t) => isTripDelayed(t));
  }
  return trips.filter((t) => t.status === (statusFilter as TripStatus));
}

export interface ExecutiveOverviewSnapshot {
  totalTrips: number;
  inProgressTrips: number;
  completedTrips: number;
  delayedTrips: number;
  scheduledTrips: number;
  tmvHours: number | null;
  tmaHours: number | null;
  tmcHours: number | null;
  tmeHours: number | null;
  consolidatedKm: number;
  mealTotalSpent: number;
  mealCount: number;
  goalAttainmentPct: number | null;
}

export function computeExecutiveOverview(params: {
  trips: Trip[];
  drivers: Driver[];
  mileageLogs: MileageRecord[];
  mealExpenses: MealRecord[];
  goals: GoalConfig[];
  definitions: KpiDefinition[];
  period: PeriodFilter;
  delayAlertHours?: number;
  referenceDate?: Date;
}): ExecutiveOverviewSnapshot {
  const {
    trips,
    drivers,
    mileageLogs,
    mealExpenses,
    goals,
    definitions,
    period,
    delayAlertHours = 24,
    referenceDate = new Date(),
  } = params;

  const periodTrips = filterTripsByPeriod(trips, period, referenceDate, false);
  const nowMs = referenceDate.getTime();

  const inProgressTrips = periodTrips.filter(
    (t) =>
      t.status !== 'CONCLUIDA' &&
      t.status !== 'CANCELADA' &&
      t.status !== 'PROGRAMADA' &&
      t.status !== 'AGUARDANDO_INICIO'
  ).length;
  const scheduledTrips = periodTrips.filter(
    (t) => t.status === 'PROGRAMADA' || t.status === 'AGUARDANDO_INICIO'
  ).length;
  const completedTrips = periodTrips.filter((t) => t.status === 'CONCLUIDA').length;
  const delayedTrips = periodTrips.filter((t) => isTripDelayed(t, nowMs, delayAlertHours)).length;

  const tmvHours = aggregateKpi(periodTrips, getDefinitionByCode(definitions, 'TMV')).value;
  const tmaHours = aggregateKpi(periodTrips, getDefinitionByCode(definitions, 'TMA')).value;
  const tmcHours = aggregateKpi(periodTrips, getDefinitionByCode(definitions, 'TMC')).value;
  const tmeHours = aggregateKpi(periodTrips, getDefinitionByCode(definitions, 'TME')).value;

  const currentMonthKey = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;
  const tripIdsSet = new Set(periodTrips.map((t) => t.id));
  const periodRange = getPeriodRange(period, referenceDate);

  // Filter mileage logs overlapping period trips or within the selected period range
  const activeLogs = mileageLogs.filter(
    (m) =>
      m.validationStatus !== 'DUPLICADO_IGNORADO' &&
      ((m.tripId && tripIdsSet.has(m.tripId)) || isDateInRange(m.date, periodRange))
  );
  const mileageSummary = summarizeMileage(activeLogs);
  const realizedPeriodTrips = periodTrips.filter(isTripRealized);
  const tripKmSum = realizedPeriodTrips.reduce((acc, t) => acc + (computeTripMetrics(t).kmDriven ?? 0), 0);
  const consolidatedKm = Math.max(mileageSummary.effectiveTotalKm, tripKmSum);

  const relevantMeals = mealExpenses.filter(
    (m) => (m.tripId && tripIdsSet.has(m.tripId)) || isDateInRange(m.date, periodRange)
  );
  const mealTotalSpent = Number(
    relevantMeals.reduce((acc, m) => acc + m.amount, 0).toFixed(2)
  );

  const driverGoals = computeDriverGoalProgressRows(
    drivers,
    trips,
    mileageLogs,
    mealExpenses,
    goals,
    definitions,
    currentMonthKey
  );
  const configuredAttainments = driverGoals
    .map((g) => g.overallAttainmentPct)
    .filter((v): v is number => v !== null);
  const goalAttainmentPct =
    configuredAttainments.length > 0
      ? Number(
          (configuredAttainments.reduce((a, b) => a + b, 0) / configuredAttainments.length).toFixed(1)
        )
      : null;

  return {
    totalTrips: periodTrips.length,
    inProgressTrips,
    completedTrips,
    delayedTrips,
    scheduledTrips,
    tmvHours,
    tmaHours,
    tmcHours,
    tmeHours,
    consolidatedKm,
    mealTotalSpent,
    mealCount: relevantMeals.length,
    goalAttainmentPct,
  };
}
