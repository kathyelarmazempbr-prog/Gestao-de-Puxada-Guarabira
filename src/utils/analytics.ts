import type {
  Driver,
  Factory,
  Occurrence,
  PeriodFilter,
  PeriodPreset,
  Trip,
  TripStatus,
  Vehicle,
} from '../types.ts';

export const INSUFFICIENT_DATA_LABEL = 'Dados insuficientes';
export const NOT_INFORMED_LABEL = 'Não informado';

export interface DateRange {
  start: Date | null;
  end: Date | null;
}

function excelSerialToDate(serial: number): Date | null {
  if (!Number.isFinite(serial) || serial < 20000 || serial > 80000) return null;
  const wholeDays = Math.floor(serial);
  const fracDay = serial - wholeDays;
  // Excel epoch (1899-12-30) in local calendar components
  const baseUtcMs = Date.UTC(1899, 11, 30) + wholeDays * 86_400_000;
  const utcDt = new Date(baseUtcMs);
  const totalSeconds = Math.round(fracDay * 86_400);
  const hh = Math.floor(totalSeconds / 3600) % 24;
  const mm = Math.floor((totalSeconds % 3600) / 60);
  const ss = totalSeconds % 60;
  const localDt = new Date(
    utcDt.getUTCFullYear(),
    utcDt.getUTCMonth(),
    utcDt.getUTCDate(),
    hh,
    mm,
    ss,
    0
  );
  return Number.isNaN(localDt.getTime()) ? null : localDt;
}

export function parseDateSafe(value?: unknown): Date | null {
  if (value === null || value === undefined) return null;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === 'object') {
    const obj = value as { toDate?: unknown; seconds?: unknown; nanoseconds?: unknown };
    if (typeof obj.toDate === 'function') {
      try {
        const converted = (obj.toDate as () => Date)();
        return converted instanceof Date && !Number.isNaN(converted.getTime()) ? converted : null;
      } catch {
        return null;
      }
    }
    if (typeof obj.seconds === 'number' && Number.isFinite(obj.seconds)) {
      const ms = obj.seconds * 1000 + (typeof obj.nanoseconds === 'number' ? obj.nanoseconds / 1e6 : 0);
      const dt = new Date(ms);
      return Number.isNaN(dt.getTime()) ? null : dt;
    }
    return null;
  }

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    if (value >= 20000 && value <= 80000) {
      return excelSerialToDate(value);
    }
    if (value > 1e10) {
      const dt = new Date(value);
      return Number.isNaN(dt.getTime()) ? null : dt;
    }
    return null;
  }

  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;

  // Numeric string representing Excel serial date (e.g. "46346" or "46346.625")
  if (/^\d{5}(?:\.\d+)?$/.test(trimmed)) {
    const serial = Number(trimmed);
    const excelDt = excelSerialToDate(serial);
    if (excelDt) return excelDt;
  }

  // If YYYY-MM-DD only, interpret as local midnight to avoid UTC off-by-one day shift
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    const dt = new Date(y, m - 1, d, 0, 0, 0, 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  // YYYY-MM-DD HH:mm[:ss] (without timezone) -> local time
  const isoLocalMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (isoLocalMatch) {
    const [, y, m, d, hh, mm, ss = '0'] = isoLocalMatch;
    const dt = new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss), 0);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  // Brazilian DD/MM/YYYY [HH:mm[:ss]]
  const brMatch = trimmed.match(
    /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[T ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]);
    let year = Number(brMatch[3]);
    if (year < 100) year += 2000;
    const hh = Number(brMatch[4] ?? 0);
    const mm = Number(brMatch[5] ?? 0);
    const ss = Number(brMatch[6] ?? 0);
    const dt = new Date(year, month - 1, day, hh, mm, ss, 0);
    if (
      !Number.isNaN(dt.getTime()) &&
      dt.getFullYear() === year &&
      dt.getMonth() === month - 1 &&
      dt.getDate() === day
    ) {
      return dt;
    }
    return null;
  }

  const dt = new Date(trimmed);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function parseNumericKm(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/km/gi, '').trim();
  if (!cleaned) return null;
  // Normalize Brazilian formatting like "697.341" or "697.341,5" or "356,5"
  let normalized = cleaned.replace(/\s+/g, '');
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(normalized)) {
    normalized = normalized.replace(/\./g, '').replace(',', '.');
  } else if (/^\d+,\d+$/.test(normalized)) {
    normalized = normalized.replace(',', '.');
  } else if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(normalized)) {
    normalized = normalized.replace(/,/g, '');
  }
  const num = Number(normalized);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

export function getTripAnchorDate(trip: Partial<Trip>): string | undefined {
  const candidates = [
    trip.departureDate,
    trip.puxadaDate,
    trip.arrivalDate,
    trip.returnDate,
    trip.endDate,
    trip.scheduledDate,
    trip.createdAt,
  ];
  for (const cand of candidates) {
    if (cand && parseDateSafe(cand)) return cand;
  }
  return trip.departureDate || undefined;
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
}

export function endOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999);
}

export function getPeriodRange(filter: PeriodFilter, referenceDate = new Date()): DateRange {
  const ref = new Date(referenceDate);
  const todayStart = startOfDay(ref);
  const todayEnd = endOfDay(ref);

  switch (filter.preset) {
    case 'today':
      return { start: todayStart, end: todayEnd };
    case 'last7': {
      const start = new Date(todayStart);
      start.setDate(start.getDate() - 6);
      return { start, end: todayEnd };
    }
    case 'last15': {
      const start = new Date(todayStart);
      start.setDate(start.getDate() - 14);
      return { start, end: todayEnd };
    }
    case 'thisMonth': {
      const start = new Date(ref.getFullYear(), ref.getMonth(), 1, 0, 0, 0, 0);
      const end = new Date(ref.getFullYear(), ref.getMonth() + 1, 0, 23, 59, 59, 999);
      return { start, end };
    }
    case 'lastMonth': {
      const start = new Date(ref.getFullYear(), ref.getMonth() - 1, 1, 0, 0, 0, 0);
      const end = new Date(ref.getFullYear(), ref.getMonth(), 0, 23, 59, 59, 999);
      return { start, end };
    }
    case 'last3Months': {
      const start = new Date(ref.getFullYear(), ref.getMonth() - 2, 1, 0, 0, 0, 0);
      return { start, end: todayEnd };
    }
    case 'last6Months': {
      const start = new Date(ref.getFullYear(), ref.getMonth() - 5, 1, 0, 0, 0, 0);
      return { start, end: todayEnd };
    }
    case 'thisYear': {
      const start = new Date(ref.getFullYear(), 0, 1, 0, 0, 0, 0);
      const end = new Date(ref.getFullYear(), 11, 31, 23, 59, 59, 999);
      return { start, end };
    }
    case 'lastYear': {
      const start = new Date(ref.getFullYear() - 1, 0, 1, 0, 0, 0, 0);
      const end = new Date(ref.getFullYear() - 1, 11, 31, 23, 59, 59, 999);
      return { start, end };
    }
    case 'custom': {
      const s = parseDateSafe(filter.startDate);
      const e = parseDateSafe(filter.endDate);
      return {
        start: s ? startOfDay(s) : null,
        end: e ? endOfDay(e) : null,
      };
    }
    case 'all':
    default:
      return { start: null, end: null };
  }
}

export const PERIOD_PRESET_LABELS: Record<PeriodPreset, string> = {
  today: 'Hoje',
  last7: 'Últimos 7 dias',
  last15: 'Últimos 15 dias',
  thisMonth: 'Este mês',
  lastMonth: 'Mês anterior',
  last3Months: 'Últimos 3 meses',
  last6Months: 'Últimos 6 meses',
  thisYear: 'Este ano',
  lastYear: 'Ano anterior',
  all: 'Todo o período',
  custom: 'Período personalizado',
};

export function isDateInRange(dateValue: unknown, range: DateRange): boolean {
  const dt = parseDateSafe(dateValue);
  if (!dt) return false;
  if (range.start && dt < range.start) return false;
  if (range.end && dt > range.end) return false;
  return true;
}

export function isTripRealized(
  trip: Partial<Pick<Trip, 'status' | 'dataOrigin' | 'returnDate' | 'endDate'>>
): boolean {
  if (trip.status === 'CANCELADA') return false;
  if (trip.status === 'CONCLUIDA') return true;
  // Historical or imported trips with dealership return recorded count as concluded
  // even when administrative/scheduling workflow fields were not used.
  return Boolean(parseDateSafe(trip.returnDate) || parseDateSafe(trip.endDate));
}

export function isTripInProgressStatus(trip: Pick<Trip, 'status'>): boolean {
  return (
    trip.status !== 'CONCLUIDA' &&
    trip.status !== 'CANCELADA' &&
    trip.status !== 'PROGRAMADA' &&
    trip.status !== 'AGUARDANDO_INICIO'
  );
}

export function filterTripsByPeriod(
  trips: Trip[],
  filter: PeriodFilter,
  referenceDate = new Date(),
  includeCancelled = false
): Trip[] {
  const range = getPeriodRange(filter, referenceDate);
  return trips.filter((trip) => {
    if (!includeCancelled && trip.status === 'CANCELADA') return false;
    return isDateInRange(getTripAnchorDate(trip), range);
  });
}

export function filterRealizedTripsByPeriod(
  trips: Trip[],
  filter: PeriodFilter,
  referenceDate = new Date()
): Trip[] {
  const range = getPeriodRange(filter, referenceDate);
  return trips.filter((trip) => {
    if (!isTripRealized(trip)) return false;
    return isDateInRange(getTripAnchorDate(trip), range);
  });
}

export interface TripCalculatedMetrics {
  arrivalHours: number | null;
  returnHours: number | null;
  totalCycleHours: number | null;
  kmDriven: number | null;
}

export function computeTripMetrics(trip: Trip): TripCalculatedMetrics {
  const dep = parseDateSafe(trip.departureDate);
  const arr = parseDateSafe(trip.arrivalDate);
  const factoryDep = parseDateSafe(trip.factoryDepartureDate);
  const unloadEnd = parseDateSafe(trip.unloadingEndDate);
  const unload = parseDateSafe(trip.unloadingDate);
  const ret = parseDateSafe(trip.returnDate);
  const end = parseDateSafe(trip.endDate);

  let arrivalHours: number | null = null;
  if (dep && arr && arr.getTime() >= dep.getTime()) {
    arrivalHours = Number(((arr.getTime() - dep.getTime()) / 3_600_000).toFixed(2));
  }

  let returnHours: number | null = null;
  const returnOrigin = factoryDep ?? unloadEnd ?? unload ?? arr;
  if (returnOrigin && ret && ret.getTime() >= returnOrigin.getTime()) {
    returnHours = Number(((ret.getTime() - returnOrigin.getTime()) / 3_600_000).toFixed(2));
  }

  let totalCycleHours: number | null = null;
  if (typeof trip.totalDurationHours === 'number' && Number.isFinite(trip.totalDurationHours) && trip.totalDurationHours >= 0) {
    totalCycleHours = Number(trip.totalDurationHours.toFixed(2));
  } else {
    const cycleEnd = end ?? ret;
    if (dep && cycleEnd && cycleEnd.getTime() >= dep.getTime()) {
      totalCycleHours = Number(((cycleEnd.getTime() - dep.getTime()) / 3_600_000).toFixed(2));
    }
  }

  let kmDriven: number | null = null;
  const directKm = parseNumericKm(trip.kmDriven);
  const startKm = parseNumericKm(trip.startKm);
  const endKm = parseNumericKm(trip.endKm);
  if (directKm !== null) {
    kmDriven = Math.round(directKm);
  } else if (startKm !== null && endKm !== null && endKm >= startKm) {
    kmDriven = Math.round(endKm - startKm);
  }

  return {
    arrivalHours,
    returnHours,
    totalCycleHours,
    kmDriven,
  };
}

export function formatDurationHours(hours: number | null): string {
  if (hours === null || !Number.isFinite(hours)) return NOT_INFORMED_LABEL;
  const wholeHours = Math.floor(hours);
  const mins = Math.round((hours - wholeHours) * 60);
  if (wholeHours === 0) return `${mins}min`;
  if (mins === 0) return `${wholeHours}h`;
  return `${wholeHours}h ${String(mins).padStart(2, '0')}m`;
}

export function getMonthKey(dateStr: unknown): string | null {
  const dt = parseDateSafe(dateStr);
  if (!dt) return null;
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  return `${months[m - 1] ?? m}/${String(y).slice(-2)}`;
}

export function averageOrNull(values: Array<number | null | undefined>): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, v) => acc + v, 0);
  return Number((sum / valid.length).toFixed(2));
}

export interface DashboardKpis {
  totalTripsAllTime: number;
  totalTripsPeriod: number;
  tripsThisMonth: number;
  tripsThisYear: number;
  scheduledTripsAllTime: number;
  inProgressTripsAllTime: number;
  scheduledTripsPeriod: number;
  inProgressTripsPeriod: number;
  registeredDriversCount: number;
  activeDriversCount: number;
  participatingDriversPeriod: number;
  registeredVehiclesCount: number;
  activeVehiclesCount: number;
  activeFactoriesCount: number;
  topFactory: { id: string; code: string; name: string; uf: string; count: number } | null;
  topDriver: { id: string; code: string; name: string; count: number } | null;
  avgTripsPerDriver: number | null;
  avgTripsPerFactory: number | null;
  avgTripsPerVehicle: number | null;
  avgTripsPerDay: number | null;
  avgCycleHours: number | null;
  avgArrivalHours: number | null;
  avgReturnHours: number | null;
  totalKmPeriod: number | null;
}

export function computeDashboardKpis(
  trips: Trip[],
  drivers: Driver[],
  factories: Factory[],
  vehicles: Vehicle[],
  filter: PeriodFilter,
  referenceDate = new Date()
): DashboardKpis {
  const realizedAll = trips.filter(isTripRealized);
  const periodTrips = filterRealizedTripsByPeriod(trips, filter, referenceDate);
  const monthTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisMonth' }, referenceDate);
  const yearTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisYear' }, referenceDate);

  const periodOperationalTrips = filterTripsByPeriod(trips, filter, referenceDate, false);
  const scheduledTripsAllTime = trips.filter(
    (t) => t.status === 'PROGRAMADA' || t.status === 'AGUARDANDO_INICIO'
  ).length;
  const inProgressTripsAllTime = trips.filter(isTripInProgressStatus).length;
  const scheduledTripsPeriod = periodOperationalTrips.filter(
    (t) => t.status === 'PROGRAMADA' || t.status === 'AGUARDANDO_INICIO'
  ).length;
  const inProgressTripsPeriod = periodOperationalTrips.filter(isTripInProgressStatus).length;

  const activeDrivers = drivers.filter((d) => d.status === 'ATIVO');
  const activeFactories = factories.filter((f) => f.status === 'ATIVO');
  const activeVehicles = vehicles.filter((v) => v.status === 'ATIVO');

  const participatingDriverIds = new Set(periodTrips.map((t) => t.driverId));

  // Top factory in period
  const factoryCountMap = new Map<string, number>();
  for (const t of periodTrips) {
    factoryCountMap.set(t.factoryId, (factoryCountMap.get(t.factoryId) ?? 0) + 1);
  }
  let topFactory: DashboardKpis['topFactory'] = null;
  for (const [factoryId, count] of factoryCountMap.entries()) {
    if (!topFactory || count > topFactory.count) {
      const f = factories.find((x) => x.id === factoryId);
      const sample = periodTrips.find((t) => t.factoryId === factoryId);
      topFactory = {
        id: factoryId,
        code: f?.code ?? sample?.factoryCode ?? factoryId,
        name: f?.name ?? sample?.factoryName ?? factoryId,
        uf: f?.uf ?? sample?.factoryUf ?? '',
        count,
      };
    }
  }

  // Top driver in period
  const driverCountMap = new Map<string, number>();
  for (const t of periodTrips) {
    driverCountMap.set(t.driverId, (driverCountMap.get(t.driverId) ?? 0) + 1);
  }
  let topDriver: DashboardKpis['topDriver'] = null;
  for (const [driverId, count] of driverCountMap.entries()) {
    if (!topDriver || count > topDriver.count) {
      const d = drivers.find((x) => x.id === driverId);
      const sample = periodTrips.find((t) => t.driverId === driverId);
      topDriver = {
        id: driverId,
        code: d?.code ?? sample?.driverCode ?? driverId,
        name: d?.name ?? sample?.driverName ?? driverId,
        count,
      };
    }
  }

  const avgTripsPerDriver =
    periodTrips.length > 0 && activeDrivers.length > 0
      ? Number((periodTrips.length / activeDrivers.length).toFixed(2))
      : null;

  const avgTripsPerFactory =
    periodTrips.length > 0 && activeFactories.length > 0
      ? Number((periodTrips.length / activeFactories.length).toFixed(2))
      : null;

  const avgTripsPerVehicle =
    periodTrips.length > 0 && activeVehicles.length > 0
      ? Number((periodTrips.length / activeVehicles.length).toFixed(2))
      : null;

  // Avg trips per day in period
  let avgTripsPerDay: number | null = null;
  if (periodTrips.length > 0) {
    const range = getPeriodRange(filter, referenceDate);
    if (range.start && range.end) {
      const days = Math.max(1, Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000));
      avgTripsPerDay = Number((periodTrips.length / days).toFixed(2));
    } else {
      const distinctDays = new Set(
        periodTrips
          .map((t) => parseDateSafe(t.departureDate))
          .filter((d): d is Date => d !== null)
          .map((d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`)
      );
      avgTripsPerDay = distinctDays.size > 0 ? Number((periodTrips.length / distinctDays.size).toFixed(2)) : null;
    }
  }

  const metricsList = periodTrips.map(computeTripMetrics);
  const avgCycleHours = averageOrNull(metricsList.map((m) => m.totalCycleHours));
  const avgArrivalHours = averageOrNull(metricsList.map((m) => m.arrivalHours));
  const avgReturnHours = averageOrNull(metricsList.map((m) => m.returnHours));

  const validKms = metricsList.map((m) => m.kmDriven).filter((k): k is number => k !== null);
  const totalKmPeriod = validKms.length > 0 ? validKms.reduce((acc, k) => acc + k, 0) : null;

  return {
    totalTripsAllTime: realizedAll.length,
    totalTripsPeriod: periodTrips.length,
    tripsThisMonth: monthTrips.length,
    tripsThisYear: yearTrips.length,
    scheduledTripsAllTime,
    inProgressTripsAllTime,
    scheduledTripsPeriod,
    inProgressTripsPeriod,
    registeredDriversCount: drivers.length,
    activeDriversCount: activeDrivers.length,
    participatingDriversPeriod: participatingDriverIds.size,
    registeredVehiclesCount: vehicles.length,
    activeVehiclesCount: activeVehicles.length,
    activeFactoriesCount: activeFactories.length,
    topFactory,
    topDriver,
    avgTripsPerDriver,
    avgTripsPerFactory,
    avgTripsPerVehicle,
    avgTripsPerDay,
    avgCycleHours,
    avgArrivalHours,
    avgReturnHours,
    totalKmPeriod,
  };
}

export interface MonthlySeriesPoint {
  monthKey: string;
  label: string;
  total: number;
  byFactory: Record<string, number>;
}

export function computeMonthlyEvolution(
  trips: Trip[],
  factories: Factory[],
  monthsBack = 6,
  referenceDate = new Date()
): MonthlySeriesPoint[] {
  const realized = trips.filter(isTripRealized);
  const keysSet = new Set<string>();

  for (let i = monthsBack - 1; i >= 0; i--) {
    const dt = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - i, 1);
    keysSet.add(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
  }
  for (const t of realized) {
    const k = getMonthKey(t.departureDate);
    if (k) keysSet.add(k);
  }

  const sortedKeys = Array.from(keysSet).sort();
  return sortedKeys.map((monthKey) => {
    const monthTrips = realized.filter((t) => getMonthKey(t.departureDate) === monthKey);
    const byFactory: Record<string, number> = {};
    for (const f of factories) {
      byFactory[f.id] = 0;
    }
    for (const t of monthTrips) {
      byFactory[t.factoryId] = (byFactory[t.factoryId] ?? 0) + 1;
    }
    return {
      monthKey,
      label: formatMonthLabel(monthKey),
      total: monthTrips.length,
      byFactory,
    };
  });
}

export interface DriverStats {
  driver: Driver;
  totalTripsAllTime: number;
  tripsInPeriod: number;
  tripsThisMonth: number;
  tripsThisYear: number;
  participationPct: number;
  avgTripsPerMonth: number | null;
  avgDurationHours: number | null;
  avgArrivalHours: number | null;
  avgReturnHours: number | null;
  totalKmDriven: number | null;
  daysInTrip: number | null;
  lastTrip: Trip | null;
  tripsByFactory: Array<{ factoryId: string; code: string; name: string; uf: string; count: number }>;
  tripsByVehicle: Array<{ vehicleId: string; plate: string; count: number }>;
  monthlyEvolution: Array<{ monthKey: string; label: string; count: number }>;
  rank: number;
}

export function computeDriverPerformance(
  drivers: Driver[],
  trips: Trip[],
  factories: Factory[],
  vehicles: Vehicle[],
  filter: PeriodFilter,
  referenceDate = new Date(),
  factoryFilterId?: string
): DriverStats[] {
  const realizedAll = trips.filter(isTripRealized);
  let periodTrips = filterRealizedTripsByPeriod(trips, filter, referenceDate);
  if (factoryFilterId && factoryFilterId !== 'ALL') {
    periodTrips = periodTrips.filter((t) => t.factoryId === factoryFilterId);
  }
  const monthTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisMonth' }, referenceDate);
  const yearTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisYear' }, referenceDate);

  const totalPeriodCount = periodTrips.length;

  const stats: DriverStats[] = drivers.map((driver) => {
    const allDriverTrips = realizedAll.filter((t) => t.driverId === driver.id);
    const driverPeriodTrips = periodTrips.filter((t) => t.driverId === driver.id);
    const driverMonthTrips = monthTrips.filter((t) => t.driverId === driver.id);
    const driverYearTrips = yearTrips.filter((t) => t.driverId === driver.id);

    const metrics = driverPeriodTrips.map(computeTripMetrics);
    const avgDurationHours = averageOrNull(metrics.map((m) => m.totalCycleHours));
    const avgArrivalHours = averageOrNull(metrics.map((m) => m.arrivalHours));
    const avgReturnHours = averageOrNull(metrics.map((m) => m.returnHours));
    const kms = metrics.map((m) => m.kmDriven).filter((k): k is number => k !== null);
    const totalKmDriven = kms.length > 0 ? kms.reduce((a, b) => a + b, 0) : null;

    // Distinct active travel days from departure..end/return dates when available
    const travelDayKeys = new Set<string>();
    for (const t of driverPeriodTrips) {
      const start = parseDateSafe(t.departureDate);
      const end = parseDateSafe(t.endDate ?? t.returnDate ?? t.arrivalDate);
      if (start && end && end.getTime() >= start.getTime()) {
        const cursor = startOfDay(start);
        const last = startOfDay(end);
        let guard = 0;
        while (cursor <= last && guard < 60) {
          travelDayKeys.add(`${cursor.getFullYear()}-${cursor.getMonth()}-${cursor.getDate()}`);
          cursor.setDate(cursor.getDate() + 1);
          guard++;
        }
      } else if (start) {
        travelDayKeys.add(`${start.getFullYear()}-${start.getMonth()}-${start.getDate()}`);
      }
    }
    const daysInTrip = driverPeriodTrips.length > 0 && travelDayKeys.size > 0 ? travelDayKeys.size : null;

    // Avg trips per month based on active months with data (all time)
    const activeMonths = new Set(
      allDriverTrips.map((t) => getMonthKey(t.departureDate)).filter((k): k is string => k !== null)
    );
    const avgTripsPerMonth =
      allDriverTrips.length > 0 && activeMonths.size > 0
        ? Number((allDriverTrips.length / activeMonths.size).toFixed(2))
        : null;

    // Trips by factory (in period)
    const tripsByFactory = factories.map((f) => ({
      factoryId: f.id,
      code: f.code,
      name: f.name,
      uf: f.uf,
      count: driverPeriodTrips.filter((t) => t.factoryId === f.id).length,
    }));

    // Trips by vehicle (in period)
    const tripsByVehicle = vehicles.map((v) => ({
      vehicleId: v.id,
      plate: v.plate,
      count: driverPeriodTrips.filter((t) => t.vehicleId === v.id).length,
    }));

    // Last trip (all time, sorted descending by departureDate)
    const sortedAll = [...allDriverTrips].sort((a, b) => {
      const da = parseDateSafe(a.departureDate)?.getTime() ?? 0;
      const db = parseDateSafe(b.departureDate)?.getTime() ?? 0;
      return db - da;
    });

    // Monthly evolution across last 6 months
    const monthlyEvolution: Array<{ monthKey: string; label: string; count: number }> = [];
    for (let i = 5; i >= 0; i--) {
      const dt = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - i, 1);
      const monthKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      monthlyEvolution.push({
        monthKey,
        label: formatMonthLabel(monthKey),
        count: allDriverTrips.filter((t) => getMonthKey(t.departureDate) === monthKey).length,
      });
    }

    const participationPct =
      totalPeriodCount > 0 ? Number(((driverPeriodTrips.length / totalPeriodCount) * 100).toFixed(1)) : 0;

    return {
      driver,
      totalTripsAllTime: allDriverTrips.length,
      tripsInPeriod: driverPeriodTrips.length,
      tripsThisMonth: driverMonthTrips.length,
      tripsThisYear: driverYearTrips.length,
      participationPct,
      avgTripsPerMonth,
      avgDurationHours,
      avgArrivalHours,
      avgReturnHours,
      totalKmDriven,
      daysInTrip,
      lastTrip: sortedAll[0] ?? null,
      tripsByFactory,
      tripsByVehicle,
      monthlyEvolution,
      rank: 0,
    };
  });

  // Sort descending by tripsInPeriod, then avgDuration (faster is tie-breaker), then name
  stats.sort((a, b) => {
    if (b.tripsInPeriod !== a.tripsInPeriod) return b.tripsInPeriod - a.tripsInPeriod;
    return a.driver.name.localeCompare(b.driver.name, 'pt-BR');
  });

  stats.forEach((s, idx) => {
    s.rank = idx + 1;
  });

  return stats;
}

export interface FactoryAnalysis {
  factory: Factory;
  totalTripsAllTime: number;
  tripsInPeriod: number;
  tripsThisMonth: number;
  tripsThisYear: number;
  participationPct: number;
  avgDurationHours: number | null;
  avgArrivalHours: number | null;
  totalKmDriven: number | null;
  driversServed: Array<{ driverId: string; code: string; name: string; count: number }>;
  vehiclesUsed: Array<{ vehicleId: string; plate: string; count: number }>;
  lastTrip: Trip | null;
  monthlyEvolution: Array<{ monthKey: string; label: string; count: number }>;
}

export function computeFactoryAnalysis(
  factories: Factory[],
  trips: Trip[],
  filter: PeriodFilter,
  referenceDate = new Date()
): FactoryAnalysis[] {
  const realizedAll = trips.filter(isTripRealized);
  const periodTrips = filterRealizedTripsByPeriod(trips, filter, referenceDate);
  const monthTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisMonth' }, referenceDate);
  const yearTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisYear' }, referenceDate);
  const totalPeriodCount = periodTrips.length;

  return factories
    .map((factory) => {
      const allF = realizedAll.filter((t) => t.factoryId === factory.id);
      const periodF = periodTrips.filter((t) => t.factoryId === factory.id);
      const monthF = monthTrips.filter((t) => t.factoryId === factory.id);
      const yearF = yearTrips.filter((t) => t.factoryId === factory.id);

      const metrics = periodF.map(computeTripMetrics);
      const avgDurationHours = averageOrNull(metrics.map((m) => m.totalCycleHours));
      const avgArrivalHours = averageOrNull(metrics.map((m) => m.arrivalHours));
      const kms = metrics.map((m) => m.kmDriven).filter((k): k is number => k !== null);
      const totalKmDriven = kms.length > 0 ? kms.reduce((a, b) => a + b, 0) : null;

      const driverMap = new Map<string, { driverId: string; code: string; name: string; count: number }>();
      const vehicleMap = new Map<string, { vehicleId: string; plate: string; count: number }>();
      for (const t of periodF) {
        const dEntry = driverMap.get(t.driverId) ?? {
          driverId: t.driverId,
          code: t.driverCode,
          name: t.driverName,
          count: 0,
        };
        dEntry.count += 1;
        driverMap.set(t.driverId, dEntry);

        const vEntry = vehicleMap.get(t.vehicleId) ?? {
          vehicleId: t.vehicleId,
          plate: t.vehiclePlate,
          count: 0,
        };
        vEntry.count += 1;
        vehicleMap.set(t.vehicleId, vEntry);
      }

      const sortedAll = [...allF].sort((a, b) => {
        const da = parseDateSafe(a.departureDate)?.getTime() ?? 0;
        const db = parseDateSafe(b.departureDate)?.getTime() ?? 0;
        return db - da;
      });

      const monthlyEvolution: Array<{ monthKey: string; label: string; count: number }> = [];
      for (let i = 5; i >= 0; i--) {
        const dt = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - i, 1);
        const monthKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
        monthlyEvolution.push({
          monthKey,
          label: formatMonthLabel(monthKey),
          count: allF.filter((t) => getMonthKey(t.departureDate) === monthKey).length,
        });
      }

      return {
        factory,
        totalTripsAllTime: allF.length,
        tripsInPeriod: periodF.length,
        tripsThisMonth: monthF.length,
        tripsThisYear: yearF.length,
        participationPct: totalPeriodCount > 0 ? Number(((periodF.length / totalPeriodCount) * 100).toFixed(1)) : 0,
        avgDurationHours,
        avgArrivalHours,
        totalKmDriven,
        driversServed: Array.from(driverMap.values()).sort((a, b) => b.count - a.count),
        vehiclesUsed: Array.from(vehicleMap.values()).sort((a, b) => b.count - a.count),
        lastTrip: sortedAll[0] ?? null,
        monthlyEvolution,
      };
    })
    .sort((a, b) => b.tripsInPeriod - a.tripsInPeriod || a.factory.name.localeCompare(b.factory.name, 'pt-BR'));
}

export interface VehicleAnalysis {
  vehicle: Vehicle;
  totalTripsAllTime: number;
  tripsInPeriod: number;
  tripsThisMonth: number;
  tripsThisYear: number;
  participationPct: number;
  totalKmDriven: number | null;
  avgDurationHours: number | null;
  factoriesServed: Array<{ factoryId: string; code: string; name: string; count: number }>;
  driversUsed: Array<{ driverId: string; code: string; name: string; count: number }>;
  lastTrip: Trip | null;
}

export function computeVehicleAnalysis(
  vehicles: Vehicle[],
  trips: Trip[],
  filter: PeriodFilter,
  referenceDate = new Date()
): VehicleAnalysis[] {
  const realizedAll = trips.filter(isTripRealized);
  const periodTrips = filterRealizedTripsByPeriod(trips, filter, referenceDate);
  const monthTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisMonth' }, referenceDate);
  const yearTrips = filterRealizedTripsByPeriod(trips, { preset: 'thisYear' }, referenceDate);
  const totalPeriodCount = periodTrips.length;

  return vehicles
    .map((vehicle) => {
      const allV = realizedAll.filter((t) => t.vehicleId === vehicle.id);
      const periodV = periodTrips.filter((t) => t.vehicleId === vehicle.id);
      const monthV = monthTrips.filter((t) => t.vehicleId === vehicle.id);
      const yearV = yearTrips.filter((t) => t.vehicleId === vehicle.id);

      const metrics = periodV.map(computeTripMetrics);
      const avgDurationHours = averageOrNull(metrics.map((m) => m.totalCycleHours));
      const kms = metrics.map((m) => m.kmDriven).filter((k): k is number => k !== null);
      const totalKmDriven = kms.length > 0 ? kms.reduce((a, b) => a + b, 0) : null;

      const factoryMap = new Map<string, { factoryId: string; code: string; name: string; count: number }>();
      const driverMap = new Map<string, { driverId: string; code: string; name: string; count: number }>();
      for (const t of periodV) {
        const fEntry = factoryMap.get(t.factoryId) ?? {
          factoryId: t.factoryId,
          code: t.factoryCode,
          name: t.factoryName,
          count: 0,
        };
        fEntry.count += 1;
        factoryMap.set(t.factoryId, fEntry);

        const dEntry = driverMap.get(t.driverId) ?? {
          driverId: t.driverId,
          code: t.driverCode,
          name: t.driverName,
          count: 0,
        };
        dEntry.count += 1;
        driverMap.set(t.driverId, dEntry);
      }

      const sortedAll = [...allV].sort((a, b) => {
        const da = parseDateSafe(a.departureDate)?.getTime() ?? 0;
        const db = parseDateSafe(b.departureDate)?.getTime() ?? 0;
        return db - da;
      });

      return {
        vehicle,
        totalTripsAllTime: allV.length,
        tripsInPeriod: periodV.length,
        tripsThisMonth: monthV.length,
        tripsThisYear: yearV.length,
        participationPct: totalPeriodCount > 0 ? Number(((periodV.length / totalPeriodCount) * 100).toFixed(1)) : 0,
        totalKmDriven,
        avgDurationHours,
        factoriesServed: Array.from(factoryMap.values()).sort((a, b) => b.count - a.count),
        driversUsed: Array.from(driverMap.values()).sort((a, b) => b.count - a.count),
        lastTrip: sortedAll[0] ?? null,
      };
    })
    .sort((a, b) => b.tripsInPeriod - a.tripsInPeriod || a.vehicle.plate.localeCompare(b.vehicle.plate));
}

export interface PeriodComparisonResult {
  periodALabel: string;
  periodBLabel: string;
  totalA: number;
  totalB: number;
  deltaTrips: number;
  deltaPct: number | null;
  topGrowingFactory: { name: string; code: string; delta: number; countA: number; countB: number } | null;
  topDecliningFactory: { name: string; code: string; delta: number; countA: number; countB: number } | null;
  topGrowingDriver: { name: string; code: string; delta: number; countA: number; countB: number } | null;
  topDecliningDriver: { name: string; code: string; delta: number; countA: number; countB: number } | null;
  factoryBreakdown: Array<{ id: string; code: string; name: string; countA: number; countB: number; delta: number }>;
  driverBreakdown: Array<{ id: string; code: string; name: string; countA: number; countB: number; delta: number }>;
}

/**
 * Compares Period B (current/target) vs Period A (baseline), e.g., Period A = Outubro, Period B = Novembro.
 */
export function comparePeriods(
  trips: Trip[],
  drivers: Driver[],
  factories: Factory[],
  periodA: PeriodFilter,
  periodB: PeriodFilter,
  periodALabel: string,
  periodBLabel: string,
  referenceDate = new Date()
): PeriodComparisonResult {
  const tripsA = filterRealizedTripsByPeriod(trips, periodA, referenceDate);
  const tripsB = filterRealizedTripsByPeriod(trips, periodB, referenceDate);

  const totalA = tripsA.length;
  const totalB = tripsB.length;
  const deltaTrips = totalB - totalA;
  const deltaPct = totalA > 0 ? Number(((deltaTrips / totalA) * 100).toFixed(1)) : totalB > 0 ? 100 : null;

  const factoryBreakdown = factories.map((f) => {
    const countA = tripsA.filter((t) => t.factoryId === f.id).length;
    const countB = tripsB.filter((t) => t.factoryId === f.id).length;
    return {
      id: f.id,
      code: f.code,
      name: f.name,
      countA,
      countB,
      delta: countB - countA,
    };
  });

  const driverBreakdown = drivers.map((d) => {
    const countA = tripsA.filter((t) => t.driverId === d.id).length;
    const countB = tripsB.filter((t) => t.driverId === d.id).length;
    return {
      id: d.id,
      code: d.code,
      name: d.name,
      countA,
      countB,
      delta: countB - countA,
    };
  });

  const growingFactories = factoryBreakdown.filter((f) => f.delta > 0).sort((a, b) => b.delta - a.delta);
  const decliningFactories = factoryBreakdown.filter((f) => f.delta < 0).sort((a, b) => a.delta - b.delta);

  const growingDrivers = driverBreakdown.filter((d) => d.delta > 0).sort((a, b) => b.delta - a.delta);
  const decliningDrivers = driverBreakdown.filter((d) => d.delta < 0).sort((a, b) => a.delta - b.delta);

  return {
    periodALabel,
    periodBLabel,
    totalA,
    totalB,
    deltaTrips,
    deltaPct,
    topGrowingFactory: growingFactories[0] ?? null,
    topDecliningFactory: decliningFactories[0] ?? null,
    topGrowingDriver: growingDrivers[0] ?? null,
    topDecliningDriver: decliningDrivers[0] ?? null,
    factoryBreakdown,
    driverBreakdown,
  };
}

export function compareMonths(
  trips: Trip[],
  drivers: Driver[],
  factories: Factory[],
  monthKeyA: string, // e.g., "2026-10"
  monthKeyB: string  // e.g., "2026-11"
): PeriodComparisonResult {
  const [yA, mA] = monthKeyA.split('-').map(Number);
  const [yB, mB] = monthKeyB.split('-').map(Number);
  const startA = `${yA}-${String(mA).padStart(2, '0')}-01`;
  const endADate = new Date(yA, mA, 0);
  const endA = `${yA}-${String(mA).padStart(2, '0')}-${String(endADate.getDate()).padStart(2, '0')}`;

  const startB = `${yB}-${String(mB).padStart(2, '0')}-01`;
  const endBDate = new Date(yB, mB, 0);
  const endB = `${yB}-${String(mB).padStart(2, '0')}-${String(endBDate.getDate()).padStart(2, '0')}`;

  return comparePeriods(
    trips,
    drivers,
    factories,
    { preset: 'custom', startDate: startA, endDate: endA },
    { preset: 'custom', startDate: startB, endDate: endB },
    formatMonthLabel(monthKeyA),
    formatMonthLabel(monthKeyB)
  );
}

export const TRIP_STATUS_META: Record<
  TripStatus,
  { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' | 'danger' }
> = {
  PROGRAMADA: { label: 'Programada', tone: 'neutral' },
  ASSUMIDA: { label: 'Assumida', tone: 'info' },
  AGUARDANDO_INICIO: { label: 'Aguardando início', tone: 'neutral' },
  EM_DESLOCAMENTO_FABRICA: { label: 'Em deslocamento para fábrica', tone: 'info' },
  AGUARDANDO_CARREGAMENTO: { label: 'Aguardando carregamento', tone: 'warning' },
  EM_CARREGAMENTO: { label: 'Em carregamento', tone: 'warning' },
  EM_RETORNO_REVENDA: { label: 'Em retorno para revenda', tone: 'info' },
  CONCLUIDA: { label: 'Viagem concluída', tone: 'success' },
  COM_OCORRENCIA: { label: 'Com ocorrência', tone: 'danger' },
  REGISTRO_PENDENTE: { label: 'Registro pendente', tone: 'warning' },
  CANCELADA: { label: 'Viagem cancelada', tone: 'danger' },
  // Legacy statuses
  EM_TRANSITO: { label: 'Em Trânsito', tone: 'info' },
  DESCARREGANDO: { label: 'Descarregando', tone: 'warning' },
  RETORNANDO: { label: 'Retornando', tone: 'info' },
};

export const OCCURRENCE_TYPE_LABELS: Record<Occurrence['type'], string> = {
  ATRASO: 'Atraso',
  PROBLEMA_MECANICO: 'Problema mecânico',
  FILA_FABRICA: 'Fila na fábrica',
  PROBLEMA_CARREGAMENTO: 'Problema de carregamento',
  PROBLEMA_ESTRADA: 'Problema na estrada',
  ACIDENTE: 'Acidente',
  PROBLEMA_OPERACIONAL: 'Problema operacional',
  PROBLEMA_DESCARGA: 'Problema de descarga',
  ALTERACAO_DESTINO: 'Alteração de destino',
  OUTROS: 'Outros',
};
