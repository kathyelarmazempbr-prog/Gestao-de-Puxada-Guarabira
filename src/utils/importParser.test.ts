import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as XLSX from 'xlsx';
import type { Driver, Factory, Trip, UserAccount, Vehicle } from '../types.ts';
import {
  parseImportDateTime,
  parseImportWorkbookBuffer,
} from './importParser.ts';
import {
  autoMapColumns,
  buildImportTripFingerprint,
  findDriverMatch,
  findFactoryMatch,
  findVehicleMatch,
  validateAndPreviewImportRows,
} from './logisticsModules.ts';

const NOW_ISO = '2026-12-01T00:00:00.000Z';

function makeDriver(id: string, code: string, name: string): Driver {
  return { id, code, name, status: 'ATIVO', createdAt: NOW_ISO, updatedAt: NOW_ISO };
}

function makeFactory(id: string, code: string, name: string, uf = 'PE'): Factory {
  return { id, code, name, uf, status: 'ATIVO', createdAt: NOW_ISO, updatedAt: NOW_ISO };
}

function makeVehicle(id: string, plate: string): Vehicle {
  return { id, plate, status: 'ATIVO', createdAt: NOW_ISO, updatedAt: NOW_ISO };
}

test('parseImportDateTime preserves local dates without UTC shift and rejects invalid calendar dates', () => {
  const validBr = parseImportDateTime('02/11/2026 13:45');
  assert.equal(validBr.iso, '2026-11-02T13:45:00');
  assert.equal(validBr.dateKey, '2026-11-02');
  assert.equal(validBr.invalidReason, undefined);

  const serial = (Date.UTC(2026, 10, 2, 13, 45, 0) - Date.UTC(1899, 11, 30)) / 86_400_000;
  const fromSerial = parseImportDateTime(serial);
  assert.equal(fromSerial.iso, '2026-11-02T13:45:00');
  assert.equal(fromSerial.dateKey, '2026-11-02');

  const timeFrac = parseImportDateTime(13.75 / 24, '2026-11-02');
  assert.equal(timeFrac.iso, '2026-11-02T13:45:00');

  const invalidMonth = parseImportDateTime('18/111/2026 15:40');
  assert.equal(invalidMonth.iso, null);
  assert.equal(invalidMonth.hadValue, true);
  assert.ok(invalidMonth.invalidReason?.includes('Data inválida'));

  const leapInvalid = parseImportDateTime('31/02/2026');
  assert.equal(leapInvalid.iso, null);
});

test('Official code matching is strict, preserves leading zeros, uses user matricula linkage, and never fuzzy-matches names', () => {
  const drivers: Driver[] = [
    makeDriver('drv-9013', '9013', 'ALUISIO'),
    makeDriver('drv-095', '095', 'MOTORISTA A'),
    makeDriver('drv-95', '95', 'MOTORISTA B'),
  ];
  const users: UserAccount[] = [
    {
      id: 'usr_9013',
      matricula: '9013',
      driverCode: '9013',
      driverId: 'drv-9013',
      name: 'ALUISIO',
      role: 'MOTORISTA',
      active: true,
      createdAt: NOW_ISO,
    },
    {
      id: 'usr_g9013',
      matricula: 'MAT9013',
      driverCode: '9013',
      driverId: 'drv-9013',
      name: 'ALUISIO',
      role: 'MOTORISTA',
      active: true,
      createdAt: NOW_ISO,
    },
  ];
  const factories: Factory[] = [
    makeFactory('950', '950', 'ITAPISSUMA', 'PE'),
  ];
  const vehicles: Vehicle[] = [
    makeVehicle('veh-QFT5753', 'QFT5753'),
  ];

  // Exact code & user matricula linkage
  assert.equal(findDriverMatch('QUALQUER', drivers, '9013', undefined, users, false)?.id, 'drv-9013');
  assert.equal(findDriverMatch('QUALQUER', drivers, 'MAT9013', undefined, users, false)?.id, 'drv-9013');

  // Leading-zero exact preservation vs ambiguous numeric collision
  assert.equal(findDriverMatch('', drivers, '095', undefined, users, false)?.id, 'drv-095');
  assert.equal(findDriverMatch('', drivers, '95', undefined, users, false)?.id, 'drv-95');

  // Unregistered code MUST NOT fall back to driver/factory name
  assert.equal(findDriverMatch('ALUISIO', drivers, '9999', undefined, users, false), undefined);
  assert.equal(findFactoryMatch('ITAPISSUMA', factories, '999', undefined, false), undefined);

  // Substring partial name NEVER matches even without code
  assert.equal(findDriverMatch('ALU', drivers, undefined, undefined, users, true), undefined);
  assert.equal(findFactoryMatch('ITAPI', factories, undefined, undefined, true), undefined);

  // Vehicle plate normalized (dash/spaces) vs unmatched plate
  assert.equal(findVehicleMatch('qft-5753', vehicles)?.id, 'veh-QFT5753');
  assert.equal(findVehicleMatch('QFT5743', vehicles), undefined);
});

test('Novembro-2026 CSV against partial baseline entities accepts all 42 rows (including G1053/G1110) with pending links and 0 critical errors', () => {
  const csvPath = path.resolve(process.cwd(), 'public/assets/aistudio/Novembro-2026_e4b3c6b8.CSV');
  const buf = fs.readFileSync(csvPath);
  const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  const parsed = parseImportWorkbookBuffer(arrayBuf, 'Novembro-2026.CSV');
  assert.equal(parsed.rows.length, 42);
  assert.equal(parsed.skippedEmptyRows, 16);

  const mapping = autoMapColumns(parsed.headers, 'TRIPS');
  const preview = validateAndPreviewImportRows({
    importType: 'TRIPS',
    rawRows: parsed.rows,
    mapping,
    drivers: [makeDriver('drv-9013', '9013', 'ALUISIO')],
    factories: [makeFactory('950', '950', 'ITAPISSUMA', 'PE')],
    vehicles: [makeVehicle('veh-QFT5753', 'QFT5753')],
    trips: [],
    mileageLogs: [],
    mealExpenses: [],
  });

  // All 42 rows MUST be accepted for import even when driver/factory/vehicle are not yet registered
  assert.equal(preview.readyInsertCount, 42);
  assert.equal(preview.errorCount, 0);
  assert.equal(preview.linkedDriversCount, 1);
  assert.equal(preview.linkedFactoriesCount, 1);
  assert.equal(preview.linkedVehiclesCount, 0);

  // Row 7 matches driver 9013 + factory 950 with blank CARRETA -> vehicle pending
  const row7 = preview.rows.find((r) => r.originalRowIndex === 7);
  assert.equal(row7?.status, 'READY_INSERT');
  assert.equal(row7?.matchedDriver?.id, 'drv-9013');
  assert.equal(row7?.matchedFactory?.id, '950');
  assert.equal(row7?.matchedVehicle, undefined);
  assert.equal(row7?.driverPendingAssociation, false);
  assert.equal(row7?.factoryPendingAssociation, false);
  assert.equal(row7?.vehiclePendingAssociation, true);
  assert.ok(row7?.pendingFields.includes('vehiclePlate'));
  assert.equal(row7?.willAutoRegister.length, 0);

  // Row 2 has driver 9013 + factory 950 + unregistered vehicle RLT5J54 -> READY_INSERT with vehicle pending
  const row2 = preview.rows.find((r) => r.originalRowIndex === 2);
  assert.equal(row2?.status, 'READY_INSERT');
  assert.equal(row2?.vehiclePendingAssociation, true);
  assert.ok(row2?.warnings.some((w) => w.includes('RLT5J54')));

  // Row 13 has unregistered G1060, factory 436, vehicle RLT5J44 -> READY_INSERT with pending entity alerts
  const row13 = preview.rows.find((r) => r.originalRowIndex === 13);
  assert.equal(row13?.status, 'READY_INSERT');
  assert.equal(row13?.driverPendingAssociation, true);
  assert.equal(row13?.factoryPendingAssociation, true);
  assert.equal(row13?.vehiclePendingAssociation, true);
  assert.ok(row13?.pendingFields.includes('driverLink'));
  assert.ok(row13?.pendingFields.includes('factoryLink'));
  assert.ok(row13?.pendingFields.includes('vehiclePlate'));
  assert.ok(row13?.warnings.some((w) => w.includes('G1060')));
  assert.ok(row13?.warnings.some((w) => w.includes('436')));
  assert.ok(row13?.warnings.some((w) => w.includes('RLT5J44')));

  // Unregistered G1053 and G1110 rows are accepted (NEVER rejected)
  const pendingDrivers = preview.rows.filter(
    (r) => r.mappedValues.driverCode === 'G1053' || r.mappedValues.driverCode === 'G1110'
  );
  assert.ok(pendingDrivers.length > 0);
  for (const r of pendingDrivers) {
    assert.equal(r.status, 'READY_INSERT');
    assert.equal(r.driverPendingAssociation, true);
  }
});

test('Only rows lacking minimum structural trip identity are marked ERROR', () => {
  const preview = validateAndPreviewImportRows({
    importType: 'TRIPS',
    rawRows: [
      {
        __sourceFileName: 'invalida.csv',
        __sourceSheetName: 'DADOS',
        __originalRowIndex: 2,
        OBS: 'Anotação solta sem motorista, fábrica, placa, data ou pedido',
      },
    ],
    mapping: { notes: 'OBS' },
    drivers: [],
    factories: [],
    vehicles: [],
    trips: [],
    mileageLogs: [],
    mealExpenses: [],
  });
  assert.equal(preview.errorCount, 1);
  assert.equal(preview.rows[0]?.status, 'ERROR');
});

test('Novembro-2026 CSV with all official entities registered imports all 42 rows, handles divergent-name alert, and blocks duplicates on re-import', () => {
  const csvPath = path.resolve(process.cwd(), 'public/assets/aistudio/Novembro-2026_e4b3c6b8.CSV');
  const buf = fs.readFileSync(csvPath);
  const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  const parsed = parseImportWorkbookBuffer(arrayBuf, 'Novembro-2026.CSV');
  const mapping = autoMapColumns(parsed.headers, 'TRIPS');

  const allDrivers: Driver[] = [
    makeDriver('drv-9013', '9013', 'ALUISIO'),
    makeDriver('drv-G1060', 'G1060', 'JOAO PAULO'),
    makeDriver('drv-G1044', 'G1044', 'GILDO'),
    makeDriver('drv-G1021', 'G1021', 'ALEXANDRE'),
    makeDriver('drv-G1053', 'G1053', 'JOSE ALBERTO'),
    makeDriver('drv-G1110', 'G1110', 'WANDERSON'),
  ];
  const allFactories: Factory[] = [
    makeFactory('950', '950', 'ITAPISSUMA', 'PE'),
    makeFactory('436', '436', 'J.PESSOA', 'PB'),
    makeFactory('426', '426', 'AÇU', 'RN'),
    makeFactory('3006', '3006', 'SERGIPE', 'SE'),
  ];
  const allVehicles: Vehicle[] = [
    makeVehicle('veh-RLT5J54', 'RLT5J54'),
    makeVehicle('veh-RLU3F59', 'RLU3F59'),
    makeVehicle('veh-RLR5J44', 'RLR5J44'),
    makeVehicle('veh-RLT5J44', 'RLT5J44'),
    makeVehicle('veh-QFT5743', 'QFT5743'),
  ];

  const preview = validateAndPreviewImportRows({
    importType: 'TRIPS',
    rawRows: parsed.rows,
    mapping,
    drivers: allDrivers,
    factories: allFactories,
    vehicles: allVehicles,
    trips: [],
    mileageLogs: [],
    mealExpenses: [],
  });

  assert.equal(preview.readyInsertCount, 42);
  assert.equal(preview.errorCount, 0);
  assert.equal(preview.duplicateCount, 0);
  assert.equal(preview.linkedDriversCount, 6);
  assert.equal(preview.linkedFactoriesCount, 4);
  assert.equal(preview.linkedVehiclesCount, 5);
  assert.equal(preview.pendingVehicleCount, 6);
  assert.deepEqual(preview.detectedPeriods, ['Nov/26']);

  const row7 = preview.rows.find((r) => r.originalRowIndex === 7);
  assert.ok(row7?.isIncomplete);
  assert.ok(row7?.pendingFields.includes('vehiclePlate'));

  const row10 = preview.rows.find((r) => r.originalRowIndex === 10);
  assert.ok(row10?.isIncomplete);
  assert.ok(row10?.pendingFields.includes('endKm'));

  const row20 = preview.rows.find((r) => r.originalRowIndex === 20);
  assert.ok(row20?.warnings.some((w) => w.includes('horário invertido')));

  const row21 = preview.rows.find((r) => r.originalRowIndex === 21);
  assert.ok(row21?.warnings.some((w) => w.includes('18/111/2026')));

  // Re-importing the exact same batch (including Row 7 with empty vehiclePlate) classifies all 42 as duplicates
  const existingSimulated: Trip[] = preview.rows.map((r, i) => {
    const dep =
      parseImportDateTime(r.mappedValues.saidaRevenda, parseImportDateTime(r.mappedValues.departureDate).dateKey).iso || '';
    const puxada = parseImportDateTime(r.mappedValues.departureDate).dateKey || '';
    return {
      id: `trip_${i}`,
      tripNumber: `IMP-${i}`,
      driverId: r.matchedDriver!.id,
      driverCode: r.matchedDriver!.code,
      driverName: r.matchedDriver!.name,
      factoryId: r.matchedFactory!.id,
      factoryCode: r.matchedFactory!.code,
      factoryName: r.matchedFactory!.name,
      factoryUf: r.matchedFactory!.uf,
      vehicleId: r.matchedVehicle?.id || '',
      vehiclePlate: r.matchedVehicle?.plate || '',
      puxadaDate: puxada,
      departureDate: dep,
      startKm: Number(r.mappedValues.startKm),
      endKm: r.mappedValues.endKm ? Number(r.mappedValues.endKm) : undefined,
      nfSaida: r.mappedValues.nfSaida || undefined,
      status: 'CONCLUIDA',
      dataOrigin: 'IMPORTACAO',
      createdBy: 'adm',
      createdByName: 'Admin',
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };
  });

  const duplicatePreview = validateAndPreviewImportRows({
    importType: 'TRIPS',
    rawRows: parsed.rows,
    mapping,
    drivers: allDrivers,
    factories: allFactories,
    vehicles: allVehicles,
    trips: existingSimulated,
    mileageLogs: [],
    mealExpenses: [],
  });
  assert.equal(duplicatePreview.duplicateCount, 42);
  assert.equal(duplicatePreview.readyInsertCount, 0);

  // Divergent name on official code still links officially and emits conferência warning
  const divergentPreview = validateAndPreviewImportRows({
    importType: 'TRIPS',
    rawRows: [
      {
        __sourceFileName: 'teste.csv',
        __sourceSheetName: 'DADOS',
        __originalRowIndex: 2,
        'COD MOTORISTA': '9013',
        MOTORISTA: 'NOME DIFERENTE',
        'COD FÁBRICA': '950',
        FÁBRICA: 'ITAPISSUMA',
        CARRETA: 'RLT5J54',
        'DATA DE PUXADA': '10/11/2026',
      },
    ],
    mapping,
    drivers: allDrivers,
    factories: allFactories,
    vehicles: allVehicles,
    trips: [],
    mileageLogs: [],
    mealExpenses: [],
  });
  assert.equal(divergentPreview.readyInsertCount, 1);
  assert.equal(divergentPreview.rows[0]?.matchedDriver?.name, 'ALUISIO');
  assert.ok(divergentPreview.rows[0]?.warnings.some((w) => w.includes('Conferência: nome na planilha')));
});

test('Multi-sheet XLSX with INPUTS first and Row-2 Col-B headers on DADOS strips PII and parses serial dates', () => {
  const wb = XLSX.utils.book_new();

  const inputsAoa = [
    ['COD MOTORISTA', 'MOTORISTA', 'APELIDO', 'CPF', '', 'COD FÁBRICA', 'FÁBRICA', 'UF', '', 'CARRETA'],
    ['9013', 'ALUISIO SILVA', 'ALUISIO', '123.456.789-00', '', '950', 'ITAPISSUMA', 'PE', '', 'RLT5J54'],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(inputsAoa), 'INPUTS');

  const serialDep = (Date.UTC(2026, 11, 1, 8, 30, 0) - Date.UTC(1899, 11, 30)) / 86_400_000;
  const dadosAoa = [
    [],
    ['', 'COD MOTORISTA', 'MOTORISTA', 'COD FÁBRICA', 'FÁBRICA', 'CARRETA', 'DATA DE PUXADA', 'KM SAIDA', 'KM CHEGADA', 'NF DE CHEGADA '],
    ['', '9013', 'ALUISIO SILVA', '950', 'ITAPISSUMA', 'RLT5J54', serialDep, 1000, 1350, 'NF-889'],
    ['', 'TOTAL', '', '', '', '', '', 1000, 1350, ''],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dadosAoa), 'DADOS');

  const outBytes = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  const parsed = parseImportWorkbookBuffer(outBytes, 'Dezembro-2026.xlsx');

  assert.equal(parsed.dadosSheetName, 'DADOS');
  assert.equal(parsed.inputsSheetName, 'INPUTS');
  assert.equal(parsed.headerRowNumber, 2);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.skippedSummaryRows, 1);
  assert.equal(parsed.auxInputs.drivers.length, 1);
  assert.equal(parsed.auxInputs.factories[0]?.uf, 'PE');
  assert.equal(JSON.stringify(parsed).includes('123.456.789-00'), false);

  const fp = buildImportTripFingerprint({
    driverCode: '9013',
    factoryCode: '950',
    vehiclePlate: 'RLT5J54',
    puxadaDate: '2026-12-01',
    departureDate: '2026-12-01T08:30:00',
    startKm: 1000,
    endKm: 1350,
  });
  assert.ok(fp.includes('2026-12-01'));
});

test('filterTripsForKpis respects originFilter separating PLATAFORMA and IMPORTACAO trips', async () => {
  const { DEFAULT_KPI_GLOBAL_FILTER, filterTripsForKpis } = await import('./kpiEngine.ts');
  const baseTrip = {
    driverId: 'drv1',
    driverCode: '9013',
    driverName: 'Aluisio',
    factoryId: 'fac1',
    factoryCode: '950',
    factoryName: 'Itapissuma',
    factoryUf: 'PE',
    vehicleId: 'veh1',
    vehiclePlate: 'RLT5J54',
    departureDate: '2026-11-10T08:00:00',
    status: 'CONCLUIDA' as const,
    createdBy: 'adm',
    createdByName: 'Admin',
    createdAt: '2026-11-10T08:00:00',
    updatedAt: '2026-11-10T08:00:00',
  };

  const sampleTrips: Trip[] = [
    { ...baseTrip, id: 't1', tripNumber: 'PLAT-1', dataOrigin: 'TEMPO_REAL' },
    { ...baseTrip, id: 't2', tripNumber: 'PLAT-2', dataOrigin: 'MANUAL' },
    { ...baseTrip, id: 't3', tripNumber: 'IMP-1', dataOrigin: 'IMPORTACAO' },
  ];

  const baseFilter = { ...DEFAULT_KPI_GLOBAL_FILTER, period: { preset: 'all' as const } };
  assert.equal(filterTripsForKpis(sampleTrips, { ...baseFilter, originFilter: 'ALL' }).length, 3);
  assert.equal(filterTripsForKpis(sampleTrips, { ...baseFilter, originFilter: 'PLATAFORMA' }).length, 2);
  assert.equal(filterTripsForKpis(sampleTrips, { ...baseFilter, originFilter: 'IMPORTACAO' }).length, 1);
});
