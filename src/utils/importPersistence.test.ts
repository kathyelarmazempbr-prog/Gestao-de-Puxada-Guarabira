import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { Driver, Factory, ImportBatchLog, Trip, Vehicle } from '../types.ts';
import { parseImportWorkbookBuffer } from './importParser.ts';
import { autoMapColumns, validateAndPreviewImportRows } from './logisticsModules.ts';
import {
  executeAutoLinkForDriver,
  executeAutoLinkForFactory,
  executeAutoLinkForVehicle,
  executeCommitImportLifecycle,
} from './importPersistence.ts';
import type {
  AutoLinkPersistenceAdapter,
  ImportPersistenceAdapter,
  PendingTripRecord,
  TripPersistenceOp,
} from './importPersistence.ts';

function createInMemoryStore() {
  const trips = new Map<string, Trip>();
  const batches = new Map<string, ImportBatchLog>();
  const auditLogs: Array<Record<string, unknown>> = [];
  const lifecycleTrace: string[] = [];
  let deleteCallCount = 0;
  let seq = 0;

  const assertFirestoreRulesCompliantTrip = (t: Trip) => {
    assert.ok(t.id.length >= 1 && t.id.length <= 128);
    assert.ok(t.tripNumber.length >= 1 && t.tripNumber.length <= 80);
    assert.ok(t.driverId === '' || /^[a-zA-Z0-9_-]+$/.test(t.driverId));
    assert.ok(t.driverCode.length >= 1 && t.driverCode.length <= 40);
    assert.ok(t.driverName.length >= 1 && t.driverName.length <= 120);
    assert.ok(t.factoryId === '' || /^[a-zA-Z0-9_-]+$/.test(t.factoryId));
    assert.ok(t.factoryCode.length >= 1 && t.factoryCode.length <= 40);
    assert.ok(t.factoryName.length >= 1 && t.factoryName.length <= 120);
    assert.equal(t.factoryUf.length, 2);
    assert.ok(t.vehicleId === '' || /^[a-zA-Z0-9_-]+$/.test(t.vehicleId));
    assert.ok(t.vehiclePlate.length <= 16);
  };

  const importAdapter: ImportPersistenceAdapter = {
    createBatchId: () => `imp_${++seq}`,
    createTripId: () => `trip_${++seq}`,
    async createProcessingBatch(batchDoc) {
      lifecycleTrace.push(`CREATE_BATCH:${batchDoc.id}:${batchDoc.status}`);
      assert.equal(batchDoc.status, 'PROCESSANDO');
      batches.set(batchDoc.id, {
        ...batchDoc,
        createdAt: '2026-12-08T10:00:00.000Z',
        updatedAt: '2026-12-08T10:00:00.000Z',
      });
    },
    async persistTrips(ops: TripPersistenceOp[]) {
      lifecycleTrace.push(`PERSIST_TRIPS:${ops.length}`);
      for (const op of ops) {
        assertFirestoreRulesCompliantTrip(op.trip);
        trips.set(op.docId, op.trip);
      }
    },
    async countPersistedTripsForBatch(batchId: string) {
      let count = 0;
      for (const t of trips.values()) {
        if (t.importBatchId === batchId) count += 1;
      }
      lifecycleTrace.push(`VERIFY_COUNT:${batchId}:${count}`);
      return count;
    },
    async finalizeBatch(batchId, patch) {
      lifecycleTrace.push(`FINALIZE_BATCH:${batchId}:${patch.status}`);
      const existing = batches.get(batchId);
      assert.ok(existing, `Batch ${batchId} must exist before finalizeBatch`);
      batches.set(batchId, {
        ...existing,
        ...patch,
        updatedAt: '2026-12-08T10:00:05.000Z',
      });
    },
    async appendAuditLog(entry) {
      lifecycleTrace.push(`AUDIT:${entry.entityId}`);
      auditLogs.push(entry);
    },
  };

  const autoLinkAdapter: AutoLinkPersistenceAdapter = {
    async queryPendingTrips(flagField) {
      const result: PendingTripRecord[] = [];
      for (const t of trips.values()) {
        if (t[flagField] === false) {
          result.push({
            id: t.id,
            driverId: t.driverId,
            driverCode: t.driverCode,
            driverName: t.driverName,
            driverVinculado: t.driverVinculado,
            factoryId: t.factoryId,
            factoryCode: t.factoryCode,
            factoryName: t.factoryName,
            factoryUf: t.factoryUf,
            factoryVinculado: t.factoryVinculado,
            vehicleId: t.vehicleId,
            vehiclePlate: t.vehiclePlate,
            vehicleVinculado: t.vehicleVinculado,
            importPendingFields: t.importPendingFields,
            importWarnings: t.importWarnings,
            isIncomplete: t.isIncomplete,
          });
        }
      }
      return result;
    },
    async updatePendingTrips(updates) {
      for (const item of updates) {
        const existing = trips.get(item.id);
        if (existing) {
          trips.set(item.id, {
            ...existing,
            ...(item.patch as Partial<Trip>),
          });
        }
      }
    },
  };

  const manualDeleteBatch = (batchId: string) => {
    deleteCallCount += 1;
    let deletedTrips = 0;
    for (const [id, t] of Array.from(trips.entries())) {
      if (t.importBatchId === batchId) {
        trips.delete(id);
        deletedTrips += 1;
      }
    }
    batches.delete(batchId);
    return { success: true, deletedTrips, batchId };
  };

  return {
    trips,
    batches,
    auditLogs,
    lifecycleTrace,
    getDeleteCallCount: () => deleteCallCount,
    importAdapter,
    autoLinkAdapter,
    manualDeleteBatch,
  };
}

test('Import Lifecycle Tests 1-5: missing registrations (G1053/G1110), 10-step persistence, zero auto-delete, auto-linking, and isolated batch deletion', async () => {
  const csvPath = path.resolve(process.cwd(), 'public/assets/aistudio/Novembro-2026_e4b3c6b8.CSV');
  const buf = fs.readFileSync(csvPath);
  const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  const parsed = parseImportWorkbookBuffer(arrayBuf, 'Novembro-2026.CSV');
  const mapping = autoMapColumns(parsed.headers, 'TRIPS');
  const store = createInMemoryStore();

  // Official baseline: only driver 9013 & factory 950 exist (simulates G1053, G1110, 436, 426, 3006, RLT5J54 missing!)
  const drivers: Driver[] = [
    {
      id: 'drv-9013',
      code: '9013',
      name: 'ALUISIO',
      status: 'ATIVO',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ];
  const factories: Factory[] = [
    {
      id: '950',
      code: '950',
      name: 'ITAPISSUMA',
      uf: 'PE',
      status: 'ATIVO',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    },
  ];
  const vehicles: Vehicle[] = [];

  // TEST 1 + TEST 2: Commit without pre-registered drivers/factories/vehicles
  const batchResult = await executeCommitImportLifecycle({
    payload: {
      importType: 'TRIPS',
      fileName: 'Novembro-2026.CSV',
      rows: parsed.rows,
      mapping,
      sheetsProcessed: ['Novembro-2026.CSV: DADOS'],
    },
    snapshot: {
      drivers,
      factories,
      vehicles,
      users: [],
      trips: [],
      mileageLogs: [],
      mealExpenses: [],
    },
    actor: { uid: 'usr_admin', name: 'Administrador' },
    adapter: store.importAdapter,
  });

  // Verify 10-step order: PROCESSANDO batch first -> persist trips -> verify count -> finalize batch
  assert.equal(store.lifecycleTrace[0], `CREATE_BATCH:${batchResult.id}:PROCESSANDO`);
  assert.equal(store.lifecycleTrace[1], 'PERSIST_TRIPS:42');
  assert.equal(store.lifecycleTrace[2], `VERIFY_COUNT:${batchResult.id}:42`);
  assert.equal(store.lifecycleTrace[3], `FINALIZE_BATCH:${batchResult.id}:CONCLUIDO_COM_PENDENCIAS`);

  assert.equal(batchResult.status, 'CONCLUIDO_COM_PENDENCIAS');
  assert.equal(batchResult.insertedCount, 42);
  assert.equal(batchResult.persistedTripsCount, 42);
  assert.equal(batchResult.errorCount, 0);
  assert.equal(store.trips.size, 42);
  assert.equal(store.batches.size, 1);

  // Verify G1053 & G1110 trips were persisted with original codes/names and pending link flags
  const persistedTrips = Array.from(store.trips.values());
  const g1053Trips = persistedTrips.filter((t) => t.driverCode === 'G1053');
  const g1110Trips = persistedTrips.filter((t) => t.driverCode === 'G1110');
  assert.ok(g1053Trips.length > 0);
  assert.ok(g1110Trips.length > 0);
  assert.equal(g1053Trips[0]?.driverId, '');
  assert.equal(g1053Trips[0]?.driverVinculado, false);
  assert.equal(g1053Trips[0]?.dataOrigin, 'IMPORTACAO');
  assert.equal(g1053Trips[0]?.importBatchId, batchResult.id);
  assert.equal(g1053Trips[0]?.sourceFileName, 'Novembro-2026.CSV');

  // TEST 3: Guarantee zero automatic deletions during import (even if an error occurs mid-write)
  assert.equal(store.getDeleteCallCount(), 0);
  const failingAdapter: ImportPersistenceAdapter = {
    ...store.importAdapter,
    createBatchId: () => 'imp_fail_case',
    async countPersistedTripsForBatch() {
      return 0; // Simulate verification mismatch
    },
  };
  await assert.rejects(
    executeCommitImportLifecycle({
      payload: {
        importType: 'TRIPS',
        fileName: 'Parcial.CSV',
        rows: parsed.rows.slice(0, 2),
        mapping,
      },
      snapshot: {
        drivers,
        factories,
        vehicles,
        users: [],
        trips: [],
        mileageLogs: [],
        mealExpenses: [],
      },
      actor: { uid: 'usr_admin', name: 'Administrador' },
      adapter: failingAdapter,
    })
  );
  assert.equal(store.getDeleteCallCount(), 0);
  assert.equal(store.batches.get('imp_fail_case')?.status, 'ERRO');
  // Previous 42 trips MUST still be intact
  assert.equal(
    Array.from(store.trips.values()).filter((t) => t.importBatchId === batchResult.id).length,
    42
  );

  // TEST 4: Posterior auto-linking when G1053, G1110, factory 436, and vehicle RLT5J54 are registered
  const linkedG1053 = await executeAutoLinkForDriver(store.autoLinkAdapter, {
    id: 'drv-G1053',
    code: 'G1053',
    name: 'JOSE ALBERTO',
    uid: 'usr_g1053',
  });
  const linkedG1110 = await executeAutoLinkForDriver(store.autoLinkAdapter, {
    id: 'drv-G1110',
    code: 'G1110',
    name: 'WANDERSON',
  });
  assert.equal(linkedG1053, g1053Trips.length);
  assert.equal(linkedG1110, g1110Trips.length);

  for (const t of Array.from(store.trips.values()).filter((x) => x.driverCode === 'G1053')) {
    assert.equal(t.driverId, 'drv-G1053');
    assert.equal(t.driverVinculado, true);
    assert.equal(t.driverUid, 'usr_g1053');
    assert.equal(t.importPendingFields?.includes('driverLink'), false);
  }

  const linkedFac436 = await executeAutoLinkForFactory(store.autoLinkAdapter, {
    id: '436',
    code: '436',
    name: 'JOAO PESSOA',
    uf: 'PB',
  });
  assert.ok(linkedFac436 > 0);
  for (const t of Array.from(store.trips.values()).filter((x) => x.factoryCode === '436')) {
    assert.equal(t.factoryId, '436');
    assert.equal(t.factoryUf, 'PB');
    assert.equal(t.factoryVinculado, true);
    assert.equal(t.importPendingFields?.includes('factoryLink'), false);
  }

  const linkedVeh = await executeAutoLinkForVehicle(store.autoLinkAdapter, {
    id: 'veh-RLT5J54',
    plate: 'RLT5J54',
  });
  assert.ok(linkedVeh > 0);
  for (const t of Array.from(store.trips.values()).filter((x) => x.vehiclePlate === 'RLT5J54')) {
    assert.equal(t.vehicleId, 'veh-RLT5J54');
    assert.equal(t.vehicleVinculado, true);
    assert.equal(t.importPendingFields?.includes('vehiclePlate'), false);
  }

  // Re-previewing the exact same Novembro-2026 file after auto-linking classifies all 42 as duplicates
  const rePreview = validateAndPreviewImportRows({
    importType: 'TRIPS',
    rawRows: parsed.rows,
    mapping,
    drivers: [
      ...drivers,
      { id: 'drv-G1053', code: 'G1053', name: 'JOSE ALBERTO', status: 'ATIVO', createdAt: '', updatedAt: '' },
      { id: 'drv-G1110', code: 'G1110', name: 'WANDERSON', status: 'ATIVO', createdAt: '', updatedAt: '' },
    ],
    factories: [
      ...factories,
      { id: '436', code: '436', name: 'JOAO PESSOA', uf: 'PB', status: 'ATIVO', createdAt: '', updatedAt: '' },
    ],
    vehicles: [
      { id: 'veh-RLT5J54', plate: 'RLT5J54', status: 'ATIVO', createdAt: '', updatedAt: '' },
    ],
    trips: Array.from(store.trips.values()),
    mileageLogs: [],
    mealExpenses: [],
  });
  assert.equal(rePreview.duplicateCount, 42);
  assert.equal(rePreview.readyInsertCount, 0);

  // TEST 5: Manual batch deletion removes ONLY trips from that batch and preserves manual trips
  store.trips.set('manual_trip_1', {
    id: 'manual_trip_1',
    tripNumber: 'MAN-001',
    driverId: 'drv-9013',
    driverCode: '9013',
    driverName: 'ALUISIO',
    factoryId: '950',
    factoryCode: '950',
    factoryName: 'ITAPISSUMA',
    factoryUf: 'PE',
    vehicleId: 'veh-RLT5J54',
    vehiclePlate: 'RLT5J54',
    departureDate: '2026-11-15T08:00:00',
    status: 'CONCLUIDA',
    dataOrigin: 'MANUAL',
    createdBy: 'usr_admin',
    createdByName: 'Administrador',
    createdAt: '2026-11-15T08:00:00',
    updatedAt: '2026-11-15T08:00:00',
  });

  const delRes = store.manualDeleteBatch(batchResult.id);
  assert.equal(delRes.deletedTrips, 42);
  assert.equal(store.batches.has(batchResult.id), false);
  assert.equal(store.trips.has('manual_trip_1'), true);
});

test('Partial batch persistence (CONCLUIDO_PARCIALMENTE) preserves valid trips and logs exact Firestore failure diagnostics, and resumeBatchId reuses existing batch without duplicates', async () => {
  const csvPath = path.resolve(process.cwd(), 'public/assets/aistudio/Novembro-2026_e4b3c6b8.CSV');
  const buf = fs.readFileSync(csvPath);
  const arrayBuf = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  const parsed = parseImportWorkbookBuffer(arrayBuf, 'Novembro-2026.CSV');
  const mapping = autoMapColumns(parsed.headers, 'TRIPS');
  const store = createInMemoryStore();

  // Simulate 40 rows persisted and 2 rows failing with permission-denied on trips/setDoc
  const partialAdapter: ImportPersistenceAdapter = {
    ...store.importAdapter,
    async persistTrips(ops) {
      const failedOps = [];
      let persistedCount = 0;
      for (let idx = 0; idx < ops.length; idx++) {
        const op = ops[idx];
        if (idx >= ops.length - 2) {
          failedOps.push({
            docId: op.docId,
            tripNumber: op.trip.tripNumber,
            rowNumber: op.trip.originalRowIndex ?? idx + 1,
            collection: 'trips' as const,
            operation: 'setDoc' as const,
            errorCode: 'permission-denied',
            errorMessage: 'Simulated permission error on row',
          });
        } else {
          store.trips.set(op.docId, op.trip);
          persistedCount += 1;
        }
      }
      return { persistedCount, failedOps };
    },
  };

  const partialResult = await executeCommitImportLifecycle({
    payload: {
      importType: 'TRIPS',
      fileName: 'Novembro-2026.CSV',
      rows: parsed.rows,
      mapping,
      sheetsProcessed: ['Novembro-2026.CSV: DADOS'],
    },
    snapshot: {
      drivers: [],
      factories: [],
      vehicles: [],
      users: [],
      trips: [],
      mileageLogs: [],
      mealExpenses: [],
    },
    actor: { uid: 'usr_g1073', name: 'Admin' },
    adapter: partialAdapter,
  });

  assert.equal(partialResult.status, 'CONCLUIDO_PARCIALMENTE');
  assert.equal(partialResult.persistedTripsCount, 40);
  assert.equal(partialResult.insertedCount, 40);
  assert.equal(partialResult.errorCount, 2);
  assert.equal(store.trips.size, 40);
  assert.equal(store.getDeleteCallCount(), 0);
  assert.ok(
    partialResult.warnings.some((w) => w.includes('[trips/setDoc] (permission-denied)')),
    'Expected exact collection/operation/errorCode diagnostic in batch warnings'
  );

  // Now simulate resuming an ERRO batch (0 trips persisted initially) using resumeBatchId
  store.batches.set('imp-failed-resume', {
    id: 'imp-failed-resume',
    importType: 'TRIPS',
    status: 'ERRO',
    fileName: 'Novembro-2026.CSV',
    totalRows: 42,
    insertedCount: 42,
    skippedDuplicateCount: 0,
    updatedCount: 0,
    errorCount: 1,
    pendingCount: 36,
    warningCount: 36,
    persistedTripsCount: 0,
    periodLabels: ['11/2026'],
    sheetsProcessed: ['Novembro-2026.CSV: DADOS'],
    summary: 'Erro ao concluir importação: Missing or insufficient permissions.',
    warnings: [],
    importedBy: 'usr_g1073',
    importedByName: 'Admin',
    createdAt: '2026-12-08T09:00:00.000Z',
    updatedAt: '2026-12-08T09:00:01.000Z',
  });

  const batchesCountBefore = store.batches.size;
  let resumeHookCalled = false;
  const resumeAdapter: ImportPersistenceAdapter = {
    ...store.importAdapter,
    async resumeProcessingBatch(batchId, patch) {
      resumeHookCalled = true;
      const existing = store.batches.get(batchId);
      assert.ok(existing);
      store.batches.set(batchId, { ...existing, ...patch });
    },
  };

  const resumedResult = await executeCommitImportLifecycle({
    payload: {
      importType: 'TRIPS',
      fileName: 'Novembro-2026.CSV',
      rows: parsed.rows.slice(0, 5),
      mapping,
      resumeBatchId: 'imp-failed-resume',
    },
    snapshot: {
      drivers: [],
      factories: [],
      vehicles: [],
      users: [],
      trips: Array.from(store.trips.values()),
      mileageLogs: [],
      mealExpenses: [],
    },
    actor: { uid: 'usr_g1073', name: 'Admin' },
    adapter: resumeAdapter,
  });

  assert.equal(resumeHookCalled, true);
  assert.equal(resumedResult.id, 'imp-failed-resume');
  assert.equal(store.batches.size, batchesCountBefore);
});

