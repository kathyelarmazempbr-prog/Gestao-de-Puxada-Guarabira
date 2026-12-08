import test from 'node:test';
import assert from 'node:assert/strict';
import type { Trip, ImportBatchLog, DatabaseSnapshot } from '../types.ts';

function simulateDeleteImportBatch(
  batchId: string,
  state: DatabaseSnapshot
): {
  deletedTripIds: string[];
  remainingTrips: Trip[];
  remainingBatches: ImportBatchLog[];
} {
  const cleanBatchId = batchId.trim();
  const tripsToDelete = state.trips.filter((t: Trip) => t.importBatchId === cleanBatchId);
  const deletedTripIds = tripsToDelete.map((t: Trip) => t.id);

  const remainingTrips = state.trips.filter((t: Trip) => t.importBatchId !== cleanBatchId);
  const remainingBatches = (state.importBatches ?? []).filter((b: ImportBatchLog) => b.id !== cleanBatchId);

  return {
    deletedTripIds,
    remainingTrips,
    remainingBatches,
  };
}

test('Batch deletion strictly removes only trips linked to that specific importBatchId', () => {
  const initialBatches: ImportBatchLog[] = [
    {
      id: 'batch-nov-2026',
      importType: 'TRIPS',
      fileName: 'Novembro-2026.CSV',
      totalRows: 1,
      insertedCount: 1,
      skippedDuplicateCount: 0,
      updatedCount: 0,
      errorCount: 0,
      summary: 'Importação concluída',
      importedBy: 'admin-1',
      importedByName: 'Administrador',
      createdAt: '2026-11-01T10:00:00Z',
      warnings: [],
    },
    {
      id: 'batch-out-2026',
      importType: 'TRIPS',
      fileName: 'Outubro-2026.xlsx',
      totalRows: 5,
      insertedCount: 5,
      skippedDuplicateCount: 0,
      updatedCount: 0,
      errorCount: 0,
      summary: 'Importação concluída',
      importedBy: 'admin-1',
      importedByName: 'Administrador',
      createdAt: '2026-10-01T10:00:00Z',
      warnings: [],
    },
  ];

  const initialTrips: Trip[] = [
    // Trip from the target batch to delete
    {
      id: 'trip-from-nov-batch',
      tripNumber: 'VIA-NOV-01',
      driverId: 'drv-1',
      driverCode: '001',
      driverName: 'Motorista 1',
      factoryId: 'fac-1',
      factoryCode: 'F01',
      factoryName: 'Fábrica 1',
      factoryUf: 'PB',
      vehicleId: 'veh-1',
      vehiclePlate: 'ABC1234',
      status: 'CONCLUIDA',
      departureDate: '2026-11-01T08:00:00Z',
      dataOrigin: 'IMPORTACAO',
      importBatchId: 'batch-nov-2026',
      sourceFileName: 'Novembro-2026.CSV',
      createdBy: 'admin-1',
      createdByName: 'Administrador',
      createdAt: '2026-11-01T10:00:00Z',
      updatedAt: '2026-11-01T10:00:00Z',
    },
    // Trip from another batch (MUST NOT be deleted)
    {
      id: 'trip-from-out-batch',
      tripNumber: 'VIA-OUT-01',
      driverId: 'drv-2',
      driverCode: '002',
      driverName: 'Motorista 2',
      factoryId: 'fac-1',
      factoryCode: 'F01',
      factoryName: 'Fábrica 1',
      factoryUf: 'PB',
      vehicleId: 'veh-2',
      vehiclePlate: 'XYZ5678',
      status: 'CONCLUIDA',
      departureDate: '2026-10-01T08:00:00Z',
      dataOrigin: 'IMPORTACAO',
      importBatchId: 'batch-out-2026',
      sourceFileName: 'Outubro-2026.xlsx',
      createdBy: 'admin-1',
      createdByName: 'Administrador',
      createdAt: '2026-10-01T10:00:00Z',
      updatedAt: '2026-10-01T10:00:00Z',
    },
    // Manual trip (MUST NOT be deleted)
    {
      id: 'trip-manual-01',
      tripNumber: 'VIA-MAN-01',
      driverId: 'drv-1',
      driverCode: '001',
      driverName: 'Motorista 1',
      factoryId: 'fac-1',
      factoryCode: 'F01',
      factoryName: 'Fábrica 1',
      factoryUf: 'PB',
      vehicleId: 'veh-1',
      vehiclePlate: 'ABC1234',
      status: 'CONCLUIDA',
      departureDate: '2026-11-05T08:00:00Z',
      dataOrigin: 'MANUAL',
      createdBy: 'admin-1',
      createdByName: 'Administrador',
      createdAt: '2026-11-05T08:00:00Z',
      updatedAt: '2026-11-05T12:00:00Z',
    },
    // Realtime trip (MUST NOT be deleted)
    {
      id: 'trip-realtime-01',
      tripNumber: 'VIA-RT-01',
      driverId: 'drv-1',
      driverCode: '001',
      driverName: 'Motorista 1',
      factoryId: 'fac-1',
      factoryCode: 'F01',
      factoryName: 'Fábrica 1',
      factoryUf: 'PB',
      vehicleId: 'veh-1',
      vehiclePlate: 'ABC1234',
      status: 'EM_TRANSITO',
      departureDate: '2026-11-08T08:00:00Z',
      dataOrigin: 'TEMPO_REAL',
      createdBy: 'drv-1',
      createdByName: 'Motorista 1',
      createdAt: '2026-11-08T08:00:00Z',
      updatedAt: '2026-11-08T08:30:00Z',
    },
  ];

  const mockState: DatabaseSnapshot = {
    drivers: [],
    factories: [],
    vehicles: [],
    trips: initialTrips,
    timeOffs: [],
    occurrences: [],
    mileageLogs: [],
    mealExpenses: [],
    goals: [],
    importBatches: initialBatches,
    auditLogs: [],
    settings: {
      companyName: 'Puxada Pau Brasil Guarabira',
      baseCity: 'Guarabira - PB',
      defaultTargetTripsPerDriverMonth: 10,
      allowOperatorDelete: false,
      requireGpsOnDriverEvents: false,
      allowSimultaneousDriverTrips: false,
      tripDelayAlertHours: 24,
      kpiDefinitions: [],
      requiredTripFields: [],
      updatedAt: new Date().toISOString(),
    },
  };

  const result = simulateDeleteImportBatch('batch-nov-2026', mockState);

  // 1. Only the 1 trip from batch-nov-2026 is deleted
  assert.equal(result.deletedTripIds.length, 1);
  assert.equal(result.deletedTripIds[0], 'trip-from-nov-batch');

  // 2. Remaining trips must keep other batches, manual trips, and real-time trips
  assert.equal(result.remainingTrips.length, 3);
  const remainingIds = result.remainingTrips.map((t) => t.id);
  assert.ok(remainingIds.includes('trip-from-out-batch'), 'Other batch trips must be preserved');
  assert.ok(remainingIds.includes('trip-manual-01'), 'Manual trips must be preserved');
  assert.ok(remainingIds.includes('trip-realtime-01'), 'Realtime trips must be preserved');

  // 3. Batch list has removed only batch-nov-2026
  assert.equal(result.remainingBatches.length, 1);
  assert.equal(result.remainingBatches[0].id, 'batch-out-2026');
});
