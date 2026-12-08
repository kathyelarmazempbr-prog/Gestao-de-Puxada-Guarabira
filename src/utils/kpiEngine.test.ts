import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_DRIVERS, INITIAL_FACTORIES, INITIAL_KPI_DEFINITIONS, INITIAL_VEHICLES } from '../data/seed.ts';
import type { Trip } from '../types.ts';
import {
  aggregateKpi,
  compareKpiPeriods,
  computeDynamicRankings,
  computeFactoryKpiRows,
  computeKpiDashboardCards,
  computeKpiMonthlySeries,
  DEFAULT_KPI_GLOBAL_FILTER,
  evaluateKpiDelta,
  filterTripsForKpis,
  formatKpiHours,
  getDefinitionByCode,
} from './kpiEngine.ts';
import { INSUFFICIENT_DATA_LABEL, isTripRealized, parseDateSafe, parseNumericKm } from './analytics.ts';

function makeTrip(overrides: Partial<Trip>): Trip {
  return {
    id: 'trip-1',
    tripNumber: 'VG-100',
    driverId: 'drv-9013',
    driverCode: '9013',
    driverName: 'ALUISIO ALVES DE ALMEIDA JUNIOR',
    factoryId: '950',
    factoryCode: '950',
    factoryName: 'ITAPISSUMA',
    factoryUf: 'PE',
    vehicleId: 'veh-RLT5J54',
    vehiclePlate: 'RLT5J54',
    departureDate: '2026-11-10T06:00',
    arrivalDate: '2026-11-10T10:00',
    status: 'CONCLUIDA',
    createdBy: 'usr-admin',
    createdByName: 'Admin',
    createdAt: '2026-11-10T06:00:00.000Z',
    updatedAt: '2026-11-10T10:00:00.000Z',
    ...overrides,
  };
}

const REF_DATE = new Date(2026, 10, 26, 12, 0, 0);

test('aggregateKpi strictly excludes incomplete trips and never invents values', () => {
  const tmaDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TMA')!;
  const tmvDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TMV')!;
  const kmDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'KM')!;

  const trips: Trip[] = [
    makeTrip({
      id: 't1',
      departureDate: '2026-11-10T06:00',
      arrivalDate: '2026-11-10T07:00',
      factoryDepartureDate: '2026-11-10T10:00', // TMA = 3h
      returnDate: '2026-11-10T09:30', // TMV = 3.5h
      startKm: 1000,
      endKm: 1350, // KM = 350
    }),
    makeTrip({
      id: 't2',
      departureDate: '2026-11-12T06:00',
      returnDate: '2026-11-12T09:00', // TMV = 3h
      // Missing factoryDepartureDate and KM!
    }),
    makeTrip({
      id: 't3',
      status: 'CANCELADA',
      departureDate: '2026-11-14T06:00',
      arrivalDate: '2026-11-14T20:00',
      kmDriven: 999,
    }),
    makeTrip({
      id: 't4',
      status: 'EM_CARREGAMENTO',
      departureDate: '2026-11-15T06:00',
      arrivalDate: '2026-11-15T22:00',
      kmDriven: 888,
    }),
    makeTrip({
      id: 't5',
      status: 'PROGRAMADA',
      departureDate: '2026-11-16T06:00',
    }),
  ];

  const tmv = aggregateKpi(trips, tmvDef);
  assert.equal(tmv.totalTrips, 2);
  assert.equal(tmv.consideredCount, 2);
  assert.equal(tmv.incompleteCount, 0);
  assert.equal(tmv.value, 3.25);
  assert.equal(formatKpiHours(tmv.value), '03h 15min');

  const tma = aggregateKpi(trips, tmaDef);
  assert.equal(tma.totalTrips, 2);
  assert.equal(tma.consideredCount, 1);
  assert.equal(tma.incompleteCount, 1);
  assert.equal(tma.value, 3);

  const km = aggregateKpi(trips, kmDef);
  assert.equal(km.consideredCount, 1);
  assert.equal(km.incompleteCount, 1);
  assert.equal(km.value, 350);
  assert.equal(km.avgPerTrip, 350);

  // When no trips have TME timestamps, value must be null
  const tmeDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TME')!;
  const tme = aggregateKpi(trips, tmeDef);
  assert.equal(tme.value, null);
  assert.equal(formatKpiHours(tme.value), INSUFFICIENT_DATA_LABEL);
});

test('configurable KPI formula dynamically changes calculated results', () => {
  const trip = makeTrip({
    departureDate: '2026-11-10T06:00',
    arrivalDate: '2026-11-10T10:00',
    unloadingStartDate: '2026-11-10T11:00',
    unloadingEndDate: '2026-11-10T12:00', // 1h after unloadingStartDate
    factoryDepartureDate: '2026-11-10T14:00', // 3h after unloadingStartDate
  });

  const defaultTma = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TMA')!;
  assert.equal(aggregateKpi([trip], defaultTma).value, 4);

  const customTma = {
    ...defaultTma,
    startEvent: 'arrivalDate' as const,
    endEvent: 'unloadingEndDate' as const,
  };
  assert.equal(aggregateKpi([trip], customTma).value, 2);
});

test('evaluateKpiDelta classifies duration reductions as MELHORA and KM increases as NEUTRO', () => {
  const tmaDown = evaluateKpiDelta(3.2, 4.0, 'LOWER_IS_BETTER');
  assert.equal(tmaDown.trendDirection, 'DOWN');
  assert.equal(tmaDown.deltaPct, -20);
  assert.equal(tmaDown.evaluation, 'MELHORA');

  const tmeUp = evaluateKpiDelta(2.5, 2.0, 'LOWER_IS_BETTER');
  assert.equal(tmeUp.trendDirection, 'UP');
  assert.equal(tmeUp.evaluation, 'PIORA');

  const kmUp = evaluateKpiDelta(5000, 4000, 'NEUTRAL');
  assert.equal(kmUp.trendDirection, 'UP');
  assert.equal(kmUp.evaluation, 'NEUTRO');

  const stable = evaluateKpiDelta(10.1, 10.0, 'LOWER_IS_BETTER');
  assert.equal(stable.evaluation, 'ESTABILIDADE');
});

test('integrated filters, dashboard cards, factory KPIs, rankings, and period comparison stay consistent', () => {
  const trips: Trip[] = [
    // October baseline
    makeTrip({
      id: 'oct-1',
      tripNumber: 'VG-001',
      driverId: 'drv-9013',
      factoryId: '950',
      vehicleId: 'veh-RLT5J54',
      departureDate: '2026-10-10T06:00',
      arrivalDate: '2026-10-10T12:00', // TMV = 6h
      waitStartDate: '2026-10-10T12:00',
      unloadingStartDate: '2026-10-10T14:00', // TME = 2h
      factoryDepartureDate: '2026-10-10T16:00', // TMA = 4h
      returnDate: '2026-10-10T22:00', // TMC = 16h
      kmDriven: 400,
    }),
    // November current
    makeTrip({
      id: 'nov-1',
      tripNumber: 'VG-002',
      driverId: 'drv-9013',
      factoryId: '950',
      vehicleId: 'veh-RLT5J54',
      departureDate: '2026-11-10T06:00',
      arrivalDate: '2026-11-10T10:00', // TMV = 4h
      waitStartDate: '2026-11-10T10:00',
      unloadingStartDate: '2026-11-10T11:00', // TME = 1h
      factoryDepartureDate: '2026-11-10T13:00', // TMA = 3h
      returnDate: '2026-11-10T18:00', // TMC = 12h
      kmDriven: 420,
    }),
    makeTrip({
      id: 'nov-2',
      tripNumber: 'VG-003',
      driverId: 'drv-G1060',
      driverCode: 'G1060',
      driverName: 'HILDO STEFANI AQUINO MELO',
      factoryId: '426',
      factoryCode: '426',
      factoryName: 'FONTE DA MATA',
      vehicleId: 'veh-RLT5J44',
      vehiclePlate: 'RLT5J44',
      departureDate: '2026-11-15T06:00',
      arrivalDate: '2026-11-15T08:00', // TMV = 2h
      kmDriven: 200,
    }),
  ];

  // Global filter for factory 950 thisMonth
  const facFilter = { ...DEFAULT_KPI_GLOBAL_FILTER, factoryId: '950' };
  const filtered = filterTripsForKpis(trips, facFilter, REF_DATE);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].id, 'nov-1');

  const cards = computeKpiDashboardCards(trips, INITIAL_KPI_DEFINITIONS, facFilter, REF_DATE);
  const tmvCard = cards.find((c) => c.definition.code === 'TMV')!;
  assert.equal(tmvCard.current.value, 12);
  assert.equal(tmvCard.previous?.value, 16);
  assert.equal(tmvCard.delta.evaluation, 'MELHORA');

  const factoryRows = computeFactoryKpiRows(
    INITIAL_FACTORIES,
    trips,
    INITIAL_KPI_DEFINITIONS,
    DEFAULT_KPI_GLOBAL_FILTER,
    REF_DATE
  );
  assert.equal(factoryRows[0].tripsCount, 1);

  const kmRanking = computeDynamicRankings(
    INITIAL_DRIVERS,
    trips,
    INITIAL_KPI_DEFINITIONS,
    'KM',
    DEFAULT_KPI_GLOBAL_FILTER,
    1,
    'BEST',
    REF_DATE
  );
  assert.equal(kmRanking[0].driver.code, '9013');
  assert.equal(kmRanking[0].value, 420);

  const cmp = compareKpiPeriods(
    trips,
    INITIAL_KPI_DEFINITIONS,
    { preset: 'lastMonth' },
    { preset: 'thisMonth' },
    'Out/26',
    'Nov/26',
    { factoryId: 'ALL', driverId: 'ALL', vehicleId: 'ALL' },
    REF_DATE
  );
  assert.equal(cmp.tripsA, 1);
  assert.equal(cmp.tripsB, 2);
  const cmpTmv = cmp.metrics.find((m) => m.code === 'TMV')!;
  assert.equal(cmpTmv.previous.value, 16);
  assert.equal(cmpTmv.current.value, 12);
  assert.equal(cmpTmv.delta.evaluation, 'MELHORA');
});

test('official KPI formulas (TMV, TMA, TMC, TME) calculate exact fictional hours and handle edge cases', () => {
  const tmvDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TMV')!;
  const tmaDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TMA')!;
  const tmcDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TMC')!;
  const tmeDef = INITIAL_KPI_DEFINITIONS.find((d) => d.code === 'TME')!;

  const fictionalTrip = makeTrip({
    id: 'fictional-1',
    departureDate: '2026-12-02T05:00',
    arrivalDate: '2026-12-02T08:00',
    unloadingStartDate: '2026-12-02T09:00',
    factoryDepartureDate: '2026-12-02T10:30',
    returnDate: '2026-12-02T13:30',
  });

  const tmvRes = aggregateKpi([fictionalTrip], tmvDef);
  assert.equal(tmvRes.value, 8.5);
  assert.equal(formatKpiHours(tmvRes.value), '08h 30min');

  const tmaRes = aggregateKpi([fictionalTrip], tmaDef);
  assert.equal(tmaRes.value, 2.5);
  assert.equal(formatKpiHours(tmaRes.value), '02h 30min');

  const tmcRes = aggregateKpi([fictionalTrip], tmcDef);
  assert.equal(tmcRes.value, 1.5);
  assert.equal(formatKpiHours(tmcRes.value), '01h 30min');

  const tmeRes = aggregateKpi([fictionalTrip], tmeDef);
  assert.equal(tmeRes.value, 1.0);
  assert.equal(formatKpiHours(tmeRes.value), '01h 00min');

  // Edge cases: missing events
  const missingReturnTrip = makeTrip({ ...fictionalTrip, returnDate: undefined });
  assert.equal(aggregateKpi([missingReturnTrip], tmvDef).value, null);

  const missingUnloadTrip = makeTrip({ ...fictionalTrip, unloadingStartDate: undefined });
  assert.equal(aggregateKpi([missingUnloadTrip], tmcDef).value, null);
  assert.equal(aggregateKpi([missingUnloadTrip], tmeDef).value, null);

  // Invalid time order (end before start)
  const invalidTimeTrip = makeTrip({
    ...fictionalTrip,
    departureDate: '2026-12-02T13:30',
    returnDate: '2026-12-02T05:00',
  });
  assert.equal(aggregateKpi([invalidTimeTrip], tmvDef).value, null);
});

test('imported trips without NF/vehicle/scheduling fields are recognized and evaluated per KPI', () => {
  const importedPartial = makeTrip({
    id: 'IMP-202611-007',
    tripNumber: 'IMP-202611-007',
    dataOrigin: 'IMPORTACAO',
    status: 'EM_TRANSITO', // Non-cancelled trip with valid returnDate counts as concluded
    vehicleId: '',
    vehiclePlate: '',
    nfSaida: undefined,
    nfChegada: undefined,
    scheduledDate: undefined,
    departureDate: '2026-11-20T05:00',
    arrivalDate: '2026-11-20T09:00',
    unloadingStartDate: undefined,
    factoryDepartureDate: undefined,
    returnDate: '2026-11-21T11:00', // TMV = 30h
    kmDriven: 356,
  });

  assert.equal(isTripRealized(importedPartial), true);

  const decRef = new Date(2026, 11, 7, 12, 0, 0);
  const cardsNov = computeKpiDashboardCards(
    [importedPartial],
    [], // Empty definitions must fallback safely to INITIAL_KPI_DEFINITIONS
    { ...DEFAULT_KPI_GLOBAL_FILTER, period: { preset: 'lastMonth' } },
    decRef
  );

  const tmv = cardsNov.find((c) => c.definition.code === 'TMV')!;
  const km = cardsNov.find((c) => c.definition.code === 'KM')!;
  const tme = cardsNov.find((c) => c.definition.code === 'TME')!;
  const tma = cardsNov.find((c) => c.definition.code === 'TMA')!;

  assert.equal(tmv.current.totalTrips, 1);
  assert.equal(tmv.current.consideredCount, 1);
  assert.equal(tmv.current.value, 30);
  assert.equal(km.current.consideredCount, 1);
  assert.equal(km.current.value, 356);
  // Missing timestamps yield null (Dados insuficientes), never 0
  assert.equal(tme.current.value, null);
  assert.equal(tme.current.consideredCount, 0);
  assert.equal(tma.current.value, null);
});

test('parses Firestore Timestamp-like objects, BR strings, Excel serials, and formatted KMs', () => {
  const tsLike = { toDate: () => new Date(2026, 10, 10, 6, 0, 0) };
  const secLike = { seconds: Math.floor(new Date(2026, 10, 10, 10, 0, 0).getTime() / 1000), nanoseconds: 0 };
  assert.equal(parseDateSafe(tsLike)?.getFullYear(), 2026);
  assert.equal(parseDateSafe(secLike)?.getHours(), 10);
  assert.equal(parseDateSafe('10/11/2026 08:30')?.getMonth(), 10);
  assert.equal(parseDateSafe('10/11/2026 08:30')?.getMinutes(), 30);
  assert.equal(parseDateSafe(46336.25)?.getFullYear(), 2026);
  assert.equal(parseNumericKm('1.177 km'), 1177);
  assert.equal(parseNumericKm('356'), 356);
});

test('entity matching supports official IDs and official codes/plates, plus origin and month/year filters', () => {
  const trips: Trip[] = [
    makeTrip({
      id: 'imp-1',
      dataOrigin: 'IMPORTACAO',
      factoryId: 'legacy-fac-id',
      factoryCode: '0950', // Leading zero code
      driverId: 'legacy-drv-id',
      driverCode: '9013',
      vehicleId: 'legacy-veh-id',
      vehiclePlate: 'RLT-5J54',
      departureDate: '2026-11-02T05:00',
      returnDate: '2026-11-03T11:00',
      kmDriven: 355,
    }),
    makeTrip({
      id: 'plat-1',
      dataOrigin: 'TEMPO_REAL',
      factoryId: '436',
      factoryCode: '436',
      driverId: 'drv-9013',
      driverCode: '9013',
      vehicleId: 'veh-RLU3F59',
      vehiclePlate: 'RLU3F59',
      departureDate: '2025-05-10T06:00',
      returnDate: '2025-05-11T10:00',
      kmDriven: 1177,
    }),
  ];

  const decRef = new Date(2026, 11, 7, 12, 0, 0);
  const lookup = {
    factories: INITIAL_FACTORIES,
    drivers: INITIAL_DRIVERS,
    vehicles: INITIAL_VEHICLES,
  };

  // Match official factory '950' and vehicle 'veh-RLT5J54' by code/plate
  const facFiltered = filterTripsForKpis(
    trips,
    {
      ...DEFAULT_KPI_GLOBAL_FILTER,
      period: { preset: 'all' },
      factoryId: '950',
      driverId: 'drv-9013',
      vehicleId: 'veh-RLT5J54',
    },
    decRef,
    lookup
  );
  assert.equal(facFiltered.length, 1);
  assert.equal(facFiltered[0].id, 'imp-1');

  // Origin filters
  const impOnly = filterTripsForKpis(
    trips,
    { ...DEFAULT_KPI_GLOBAL_FILTER, period: { preset: 'all' }, originFilter: 'IMPORTACAO' },
    decRef,
    lookup
  );
  assert.equal(impOnly.length, 1);
  assert.equal(impOnly[0].id, 'imp-1');

  const platOnly = filterTripsForKpis(
    trips,
    { ...DEFAULT_KPI_GLOBAL_FILTER, period: { preset: 'all' }, originFilter: 'PLATAFORMA' },
    decRef,
    lookup
  );
  assert.equal(platOnly.length, 1);
  assert.equal(platOnly[0].id, 'plat-1');

  // Specific month anchor in 2025 includes 2025-05 in monthly series
  const series2025 = computeKpiMonthlySeries(
    trips,
    INITIAL_KPI_DEFINITIONS,
    { factoryId: 'ALL', driverId: 'ALL', vehicleId: 'ALL', originFilter: 'ALL' },
    6,
    decRef,
    'ALL',
    lookup,
    '2025-05'
  );
  const may25 = series2025.find((p) => p.monthKey === '2025-05');
  assert.ok(may25);
  assert.equal(may25.tripsCount, 1);
  assert.equal(may25.KM.value, 1177);

  // getDefinitionByCode fills missing startEvent/endEvent
  const brokenDef = getDefinitionByCode(
    [{ ...INITIAL_KPI_DEFINITIONS[0], startEvent: undefined, endEvent: undefined }],
    'TMV'
  );
  assert.equal(brokenDef.startEvent, 'departureDate');
  assert.equal(brokenDef.endEvent, 'returnDate');
});


