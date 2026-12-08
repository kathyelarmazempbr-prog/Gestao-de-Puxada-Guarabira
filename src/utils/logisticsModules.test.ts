import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_SETTINGS } from '../data/seed.ts';
import type {
  Driver,
  Factory,
  GoalConfig,
  MealRecord,
  MileageRecord,
  Trip,
  Vehicle,
} from '../types.ts';
import {
  autoMapColumns,
  computeDriverGoalProgressRows,
  computeExecutiveOverview,
  computeFactoryGoalProgressRows,
  computeKmDriven,
  computeMealAnalytics,
  detectMileageConflictsAndDuplicates,
  isTripDelayed,
  resolveApplicableGoal,
  summarizeMileage,
  validateAndPreviewImportRows,
} from './logisticsModules.ts';

const baseDriver: Driver = {
  id: 'drv-1',
  code: 'MAT-001',
  name: 'João Silva',
  status: 'ATIVO',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const baseFactory: Factory = {
  id: '950',
  code: '950',
  name: 'Fábrica João Pessoa',
  uf: 'PB',
  status: 'ATIVO',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const baseVehicle: Vehicle = {
  id: 'veh-1',
  plate: 'QSA1A23',
  model: 'Volvo FH',
  status: 'ATIVO',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const sampleTrip: Trip = {
  id: 'trip-1',
  tripNumber: 'PED-1001',
  orderNumbers: ['PED-1001'],
  driverId: 'drv-1',
  driverCode: 'MAT-001',
  driverName: 'João Silva',
  factoryId: '950',
  factoryCode: '950',
  factoryName: 'Fábrica João Pessoa',
  factoryUf: 'PB',
  vehicleId: 'veh-1',
  vehiclePlate: 'QSA1A23',
  departureDate: '2026-11-10T06:00:00.000Z',
  arrivalDate: '2026-11-10T08:00:00.000Z',
  waitStartDate: '2026-11-10T08:00:00.000Z',
  unloadingStartDate: '2026-11-10T09:00:00.000Z',
  unloadingEndDate: '2026-11-10T11:00:00.000Z',
  factoryDepartureDate: '2026-11-10T11:00:00.000Z',
  returnDate: '2026-11-10T14:00:00.000Z',
  endDate: '2026-11-10T14:00:00.000Z',
  startKm: 10000,
  endKm: 10320,
  kmDriven: 320,
  status: 'CONCLUIDA',
  dataOrigin: 'TEMPO_REAL',
  createdBy: 'usr-1',
  createdByName: 'Admin',
  createdAt: '2026-11-10T05:00:00.000Z',
  updatedAt: '2026-11-10T14:00:00.000Z',
};

test('computeKmDriven validates start/end odometer and calculates difference', () => {
  assert.equal(computeKmDriven(12000, 12450), 450);
  assert.equal(computeKmDriven(12000, 12000), 0);
  assert.equal(computeKmDriven(12500, 12400), null);
  assert.equal(computeKmDriven(-10, 100), null);
});

test('detectMileageConflictsAndDuplicates identifies exact duplicates and cross-source divergences without double counting', () => {
  const existing: MileageRecord[] = [
    {
      id: 'km-1',
      driverId: 'drv-1',
      driverCode: 'MAT-001',
      driverName: 'João Silva',
      vehicleId: 'veh-1',
      vehiclePlate: 'QSA1A23',
      tripId: 'trip-1',
      tripNumber: 'PED-1001',
      date: '2026-11-10',
      startKm: 10000,
      endKm: 10320,
      kmDriven: 320,
      originSource: 'TEMPO_REAL',
      validationStatus: 'VALIDADO',
      createdBy: 'drv-user',
      createdByName: 'João Silva',
      createdAt: '2026-11-10T14:00:00.000Z',
      updatedAt: '2026-11-10T14:00:00.000Z',
    },
  ];

  // Exact duplicate
  const dup = detectMileageConflictsAndDuplicates(
    {
      vehicleId: 'veh-1',
      tripId: 'trip-1',
      date: '2026-11-10',
      startKm: 10000,
      endKm: 10320,
      kmDriven: 320,
      originSource: 'IMPORTACAO',
    },
    existing
  );
  assert.equal(dup.validationStatus, 'DUPLICADO_IGNORADO');
  assert.equal(dup.isExactDuplicate, true);

  // Divergence from imported fleet report
  const div = detectMileageConflictsAndDuplicates(
    {
      vehicleId: 'veh-1',
      tripId: 'trip-1',
      date: '2026-11-10',
      startKm: 10000,
      endKm: 10360,
      kmDriven: 360,
      originSource: 'IMPORTACAO',
    },
    existing
  );
  assert.equal(div.validationStatus, 'DIVERGENTE');
  assert.equal(div.isDivergent, true);

  // Summary excludes DUPLICADO_IGNORADO
  const summary = summarizeMileage([
    ...existing,
    {
      ...existing[0],
      id: 'km-dup',
      originSource: 'IMPORTACAO',
      validationStatus: 'DUPLICADO_IGNORADO',
    },
  ]);
  assert.equal(summary.effectiveTotalKm, 320);
  assert.equal(summary.ignoredDuplicateCount, 1);
  assert.equal(summary.totalActiveCount, 1);
});

test('computeMealAnalytics consolidates expenses by driver, trip, month, and type', () => {
  const meals: MealRecord[] = [
    {
      id: 'meal-1',
      driverId: 'drv-1',
      driverCode: 'MAT-001',
      driverName: 'João Silva',
      tripId: 'trip-1',
      tripNumber: 'PED-1001',
      date: '2026-11-10',
      mealType: 'ALMOCO',
      amount: 42.5,
      originSource: 'TEMPO_REAL',
      createdBy: 'usr-drv',
      createdByName: 'João Silva',
      createdAt: '2026-11-10T12:00:00.000Z',
      updatedAt: '2026-11-10T12:00:00.000Z',
    },
    {
      id: 'meal-2',
      driverId: 'drv-1',
      driverCode: 'MAT-001',
      driverName: 'João Silva',
      tripId: 'trip-1',
      tripNumber: 'PED-1001',
      date: '2026-11-10',
      mealType: 'CAFE',
      amount: 17.5,
      originSource: 'MANUAL',
      createdBy: 'usr-admin',
      createdByName: 'Admin',
      createdAt: '2026-11-10T13:00:00.000Z',
      updatedAt: '2026-11-10T13:00:00.000Z',
    },
  ];

  const analytics = computeMealAnalytics(meals, [sampleTrip]);
  assert.equal(analytics.totalSpent, 60);
  assert.equal(analytics.mealCount, 2);
  assert.equal(analytics.linkedTripsCount, 1);
  assert.equal(analytics.avgPerMeal, 30);
  assert.equal(analytics.avgPerLinkedTrip, 60);
  assert.equal(analytics.byDriver[0].totalSpent, 60);
  assert.equal(analytics.byTrip[0].mealCount, 2);
  assert.equal(analytics.byMonth[0].monthKey, '2026-11');
});

test('goals resolution prioritizes period-specific over DEFAULT and evaluates Meta x Realizado', () => {
  const goals: GoalConfig[] = [
    {
      id: 'g-default',
      scope: 'MOTORISTA',
      targetEntityId: 'ALL',
      targetEntityCode: 'GERAL',
      targetEntityName: 'Todos os Motoristas',
      periodKey: 'DEFAULT',
      targetTrips: 10,
      targetKm: 3000,
      createdBy: 'admin',
      createdByName: 'Admin',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    {
      id: 'g-nov',
      scope: 'MOTORISTA',
      targetEntityId: 'drv-1',
      targetEntityCode: 'MAT-001',
      targetEntityName: 'João Silva',
      periodKey: '2026-11',
      targetTrips: 1,
      targetKm: 300,
      targetTmvHours: 10,
      maxMealExpense: 100,
      createdBy: 'admin',
      createdByName: 'Admin',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
    {
      id: 'g-fac',
      scope: 'FABRICA',
      targetEntityId: '950',
      targetEntityCode: '950',
      targetEntityName: 'Fábrica João Pessoa',
      periodKey: '2026-11',
      targetTrips: 2,
      targetTmaHours: 4,
      createdBy: 'admin',
      createdByName: 'Admin',
      createdAt: '2026-11-01T00:00:00.000Z',
      updatedAt: '2026-11-01T00:00:00.000Z',
    },
  ];

  const resolved = resolveApplicableGoal(goals, 'MOTORISTA', 'drv-1', '2026-11');
  assert.equal(resolved?.id, 'g-nov');
  const fallback = resolveApplicableGoal(goals, 'MOTORISTA', 'drv-1', '2026-12');
  assert.equal(fallback?.id, 'g-default');

  const uncompletedTrip: Trip = {
    ...sampleTrip,
    id: 'trip-prog',
    tripNumber: 'PED-1002',
    status: 'PROGRAMADA',
    returnDate: undefined,
    endDate: undefined,
    factoryDepartureDate: undefined,
  };
  const assumedTrip: Trip = {
    ...sampleTrip,
    id: 'trip-ass',
    tripNumber: 'PED-1003',
    status: 'ASSUMIDA',
    returnDate: undefined,
    endDate: undefined,
    factoryDepartureDate: undefined,
  };

  const driverProgress = computeDriverGoalProgressRows(
    [baseDriver],
    [sampleTrip, uncompletedTrip, assumedTrip],
    [],
    [],
    goals,
    INITIAL_SETTINGS.kpiDefinitions,
    '2026-11'
  );
  assert.equal(driverProgress[0].tripsCount, 1);
  assert.equal(driverProgress[0].kmTotal, 320);
  assert.equal(driverProgress[0].overallStatus, 'ATINGIDA');

  const factoryProgress = computeFactoryGoalProgressRows(
    [baseFactory],
    [sampleTrip, uncompletedTrip, assumedTrip],
    goals,
    INITIAL_SETTINGS.kpiDefinitions,
    '2026-11'
  );
  assert.equal(factoryProgress[0].tripsCount, 1);
  assert.equal(factoryProgress[0].tmaHours, 3);
  assert.equal(factoryProgress[0].tmeHours, 1);
  assert.equal(factoryProgress[0].tmcHours, 2);
});

test('import center auto-maps headers and protects real-time trips from silent overwrite', () => {
  const headers = ['Numero do Pedido', 'Motorista', 'Fabrica', 'Placa', 'Data Saida'];
  const mapping = autoMapColumns(headers, 'TRIPS');
  assert.equal(mapping.orderNumber, 'Numero do Pedido');
  assert.equal(mapping.driverRef, 'Motorista');
  assert.equal(mapping.factoryRef, 'Fabrica');
  assert.equal(mapping.vehicleRef, 'Placa');
  assert.equal(mapping.departureDate, 'Data Saida');

  const preview = validateAndPreviewImportRows({
    importType: 'TRIPS',
    rawRows: [
      {
        'Numero do Pedido': 'PED-1001',
        Motorista: 'MAT-001',
        Fabrica: '950',
        Placa: 'QSA1A23',
        'Data Saida': '10/11/2026 06:00',
      },
      {
        'Numero do Pedido': 'PED-2002',
        Motorista: 'MAT-001',
        Fabrica: '950',
        Placa: 'QSA1A23',
        'Data Saida': '11/11/2026 07:00',
      },
      {
        'Numero do Pedido': 'PED-3003',
        Motorista: 'DESCONHECIDO',
        Fabrica: '950',
        Placa: 'QSA1A23',
        'Data Saida': '12/11/2026 07:00',
      },
    ],
    mapping,
    drivers: [baseDriver],
    factories: [baseFactory],
    vehicles: [baseVehicle],
    trips: [sampleTrip],
    mileageLogs: [],
    mealExpenses: [],
    allowOverwriteRealtime: false,
  });

  assert.equal(preview.protectedRealtimeCount, 1);
  assert.equal(preview.readyInsertCount, 2);
  assert.equal(preview.pendingDriverCount, 1);
  assert.equal(preview.errorCount, 0);
});

test('isTripDelayed and computeExecutiveOverview identify active delays and consolidate totals', () => {
  const delayedTrip: Trip = {
    ...sampleTrip,
    id: 'trip-2',
    tripNumber: 'PED-999',
    status: 'EM_DESLOCAMENTO_FABRICA',
    departureDate: '2026-11-08T06:00:00.000Z',
    returnDate: undefined,
    endDate: undefined,
  };
  const now = new Date('2026-11-10T15:00:00.000Z');
  assert.equal(isTripDelayed(delayedTrip, now.getTime(), 24), true);
  assert.equal(isTripDelayed(sampleTrip, now.getTime(), 24), false);

  const overview = computeExecutiveOverview({
    trips: [sampleTrip, delayedTrip],
    drivers: [baseDriver],
    mileageLogs: [
      {
        id: 'km-ov-1',
        driverId: 'drv-1',
        driverCode: 'MAT-001',
        driverName: 'Aluisio Alves',
        vehicleId: 'veh-1',
        vehiclePlate: 'QSA1A23',
        date: '2026-11-12',
        startKm: 50000,
        endKm: 50780,
        kmDriven: 780,
        originSource: 'MANUAL',
        validationStatus: 'PENDENTE_CONFERENCIA',
        createdBy: 'admin',
        createdByName: 'Admin',
        createdAt: '2026-11-12T10:00:00.000Z',
        updatedAt: '2026-11-12T10:00:00.000Z',
      },
    ],
    mealExpenses: [
      {
        id: 'meal-ov-1',
        driverId: 'drv-1',
        driverCode: 'MAT-001',
        driverName: 'Aluisio Alves',
        date: '2026-11-12',
        mealType: 'ALMOCO',
        amount: 48.5,
        originSource: 'MANUAL',
        createdBy: 'admin',
        createdByName: 'Admin',
        createdAt: '2026-11-12T12:00:00.000Z',
        updatedAt: '2026-11-12T12:00:00.000Z',
      },
    ],
    goals: [],
    definitions: INITIAL_SETTINGS.kpiDefinitions,
    period: { preset: 'thisMonth' },
    delayAlertHours: 24,
    referenceDate: now,
  });

  assert.equal(overview.totalTrips, 2);
  assert.equal(overview.completedTrips, 1);
  assert.equal(overview.inProgressTrips, 1);
  assert.equal(overview.delayedTrips, 1);
  assert.equal(overview.consolidatedKm, 780);
  assert.equal(overview.mealTotalSpent, 48.5);
});
