import type {
  DataOriginSource,
  Driver,
  Factory,
  ImportBatchLog,
  ImportBatchStatus,
  ImportDataType,
  MealRecord,
  MealType,
  MileageRecord,
  Trip,
  UserAccount,
  Vehicle,
} from '../types.ts';
import type { ParsedInputsMetadata } from './importParser.ts';
import { parseImportDateTime } from './importParser.ts';
import {
  findDriverMatch,
  findFactoryMatch,
  findVehicleMatch,
  normalizeImportDate,
  normalizeMealType,
  parseBrNumber,
  validateAndPreviewImportRows,
} from './logisticsModules.ts';

export interface TripPersistenceOp {
  docId: string;
  trip: Trip;
  isCreate: boolean;
}

export interface TripPersistenceFailure {
  docId: string;
  tripNumber: string;
  rowNumber: number;
  collection: 'trips';
  operation: 'writeBatch' | 'setDoc';
  errorCode: string;
  errorMessage: string;
}

export interface PersistTripsResult {
  persistedCount: number;
  failedOps: TripPersistenceFailure[];
}

export interface PendingTripRecord {
  id: string;
  driverId?: string;
  driverCode?: string;
  driverName?: string;
  driverVinculado?: boolean;
  factoryId?: string;
  factoryCode?: string;
  factoryName?: string;
  factoryUf?: string;
  factoryVinculado?: boolean;
  vehicleId?: string;
  vehiclePlate?: string;
  vehicleVinculado?: boolean;
  importPendingFields?: string[];
  importWarnings?: string[];
  isIncomplete?: boolean;
}

export interface ImportPersistenceAdapter {
  createBatchId: () => string;
  createTripId: () => string;
  createProcessingBatch: (batchDoc: {
    id: string;
    importType: ImportDataType;
    status: ImportBatchStatus;
    fileName: string;
    totalRows: number;
    insertedCount: number;
    skippedDuplicateCount: number;
    updatedCount: number;
    errorCount: number;
    pendingCount: number;
    warningCount: number;
    persistedTripsCount: number;
    periodLabels: string[];
    sheetsProcessed: string[];
    summary: string;
    warnings: string[];
    importedBy: string;
    importedByName: string;
  }) => Promise<void>;
  resumeProcessingBatch?: (
    batchId: string,
    patch: {
      status: ImportBatchStatus;
      summary: string;
      periodLabels: string[];
      sheetsProcessed: string[];
    }
  ) => Promise<void>;
  persistTrips: (ops: TripPersistenceOp[]) => Promise<PersistTripsResult | void>;
  countPersistedTripsForBatch: (batchId: string) => Promise<number>;
  finalizeBatch: (
    batchId: string,
    patch: {
      status: ImportBatchStatus;
      insertedCount: number;
      skippedDuplicateCount: number;
      updatedCount: number;
      errorCount: number;
      pendingCount: number;
      warningCount: number;
      persistedTripsCount: number;
      periodLabels: string[];
      sheetsProcessed: string[];
      summary: string;
      warnings: string[];
    }
  ) => Promise<void>;
  appendAuditLog: (entry: {
    action: string;
    entityType: 'IMPORT';
    entityId: string;
    summary: string;
  }) => Promise<void>;
  createMileageImport?: (payload: {
    vehicleId: string;
    date: string;
    startKm: number;
    endKm: number;
    originSource: DataOriginSource;
    importBatchId: string;
  }) => Promise<void>;
  createMealImport?: (payload: {
    driverId: string;
    date: string;
    mealType: MealType;
    amount: number;
    location?: string;
    importBatchId: string;
  }) => Promise<void>;
  saveGoalImport?: (payload: {
    scope: 'MOTORISTA';
    targetEntityId: string;
    periodKey: string;
    targetTrips?: number;
    targetKm?: number;
    maxMealExpense?: number;
    notes?: string;
  }) => Promise<void>;
}

export interface AutoLinkPersistenceAdapter {
  queryPendingTrips: (
    flagField: 'driverVinculado' | 'vehicleVinculado' | 'factoryVinculado'
  ) => Promise<PendingTripRecord[]>;
  updatePendingTrips: (
    updates: Array<{ id: string; patch: Record<string, unknown> }>
  ) => Promise<void>;
}

function normalizeCodeToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeTextToken(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function codesMatchForAutoLink(tripCode: string, officialCode: string): boolean {
  const cleanTrip = normalizeCodeToken(tripCode);
  const cleanOfficial = normalizeCodeToken(officialCode);
  if (!cleanTrip || !cleanOfficial || cleanTrip === 'PENDENTE') return false;
  if (cleanTrip === cleanOfficial) return true;
  if (/^\d+$/.test(cleanTrip) && /^\d+$/.test(cleanOfficial)) {
    return String(Number(cleanTrip)) === String(Number(cleanOfficial));
  }
  return false;
}

export async function executeCommitImportLifecycle(params: {
  payload: {
    importType: ImportDataType;
    fileName: string;
    rows: Array<Record<string, unknown>>;
    mapping: Record<string, string>;
    allowOverwriteRealtime?: boolean;
    auxInputs?: ParsedInputsMetadata;
    sheetsProcessed?: string[];
    resumeBatchId?: string;
  };
  snapshot: {
    drivers: Driver[];
    factories: Factory[];
    vehicles: Vehicle[];
    users: UserAccount[];
    trips: Trip[];
    mileageLogs: MileageRecord[];
    mealExpenses: MealRecord[];
  };
  actor: { uid: string; name: string };
  adapter: ImportPersistenceAdapter;
}): Promise<ImportBatchLog> {
  const { payload, snapshot, actor, adapter } = params;

  const preview = validateAndPreviewImportRows({
    importType: payload.importType,
    rawRows: payload.rows,
    mapping: payload.mapping,
    drivers: snapshot.drivers,
    factories: snapshot.factories,
    vehicles: snapshot.vehicles,
    users: snapshot.users,
    trips: snapshot.trips,
    mileageLogs: snapshot.mileageLogs,
    mealExpenses: snapshot.mealExpenses,
    allowOverwriteRealtime: payload.allowOverwriteRealtime,
    auxInputs: payload.auxInputs,
  });

  // Step 1 & 2: Use resumed batchId or generate new unique ID, and register PROCESSANDO
  const isResuming = Boolean(payload.resumeBatchId && payload.resumeBatchId.trim());
  const batchId = isResuming ? payload.resumeBatchId!.trim() : adapter.createBatchId();
  const nowIso = new Date().toISOString();
  const safeFileName = (payload.fileName || 'planilha.xlsx').slice(0, 255);
  const safePeriods = preview.detectedPeriods.slice(0, 36).map((s) => s.slice(0, 24));
  const safeSheets = (payload.sheetsProcessed ?? []).slice(0, 36).map((s) => s.slice(0, 80));

  if (isResuming && adapter.resumeProcessingBatch) {
    await adapter.resumeProcessingBatch(batchId, {
      status: 'PROCESSANDO',
      summary: `Retomando processamento de ${safeFileName}...`,
      periodLabels: safePeriods,
      sheetsProcessed: safeSheets,
    });
  } else {
    await adapter.createProcessingBatch({
      id: batchId,
      importType: payload.importType,
      status: 'PROCESSANDO',
      fileName: safeFileName,
      totalRows: preview.totalRows,
      insertedCount: 0,
      skippedDuplicateCount: 0,
      updatedCount: 0,
      errorCount: 0,
      pendingCount: 0,
      warningCount: 0,
      persistedTripsCount: 0,
      periodLabels: safePeriods,
      sheetsProcessed: safeSheets,
      summary: `Processando importação de ${safeFileName}...`,
      warnings: [],
      importedBy: actor.uid,
      importedByName: actor.name.slice(0, 120),
    });
  }

  let insertedCount = 0;
  let skippedDuplicateCount = 0;
  let updatedCount = 0;
  let errorCount = 0;
  let pendingCount = 0;
  let pendingDriverCount = 0;
  let pendingFactoryCount = 0;
  let pendingVehicleCount = 0;
  let warningCount = 0;
  const warnings: string[] = [];
  const linkedDriverIds = new Set<string>();
  const linkedFactoryIds = new Set<string>();
  const linkedVehicleIds = new Set<string>();

  const hasDriverCodeCol = Boolean(payload.mapping.driverCode);
  const hasFactoryCodeCol = Boolean(payload.mapping.factoryCode);
  const tripOps: TripPersistenceOp[] = [];

  try {
    for (const row of preview.rows) {
      if (row.status === 'ERROR') {
        errorCount += 1;
        warnings.push(`Linha ${row.originalRowIndex}: ${row.message}`);
        continue;
      }
      if (row.status === 'SKIP_DUPLICATE' || row.status === 'PROTECTED_REALTIME') {
        skippedDuplicateCount += 1;
        if (row.status === 'PROTECTED_REALTIME') {
          warnings.push(`Linha ${row.originalRowIndex}: ${row.message}`);
        }
        continue;
      }

      const mv = row.mappedValues;
      const rawRow = payload.rows[row.rowIndex - 1] ?? {};
      const getRawCol = (fieldKey: string): unknown => {
        const col = payload.mapping[fieldKey];
        return col ? rawRow[col] : mv[fieldKey];
      };

      if (payload.importType === 'TRIPS') {
        const drv = hasDriverCodeCol
          ? mv.driverCode
            ? findDriverMatch(
                mv.driverRef,
                snapshot.drivers,
                mv.driverCode,
                payload.auxInputs,
                snapshot.users,
                false
              )
            : undefined
          : findDriverMatch(
              mv.driverRef,
              snapshot.drivers,
              undefined,
              payload.auxInputs,
              snapshot.users,
              true
            );

        const fac = hasFactoryCodeCol
          ? mv.factoryCode
            ? findFactoryMatch(
                mv.factoryRef,
                snapshot.factories,
                mv.factoryCode,
                payload.auxInputs,
                false
              )
            : undefined
          : findFactoryMatch(
              mv.factoryRef,
              snapshot.factories,
              undefined,
              payload.auxInputs,
              true
            );

        const rawVehicleInput = mv.vehicleRef;
        const plateClean = rawVehicleInput.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 16);
        const veh = rawVehicleInput ? findVehicleMatch(rawVehicleInput, snapshot.vehicles) : undefined;

        const driverId = drv ? drv.id : '';
        const driverCode = drv ? drv.code : (mv.driverCode || mv.driverRef || 'PENDENTE').slice(0, 40);
        const driverName = drv ? drv.name : (mv.driverRef || 'Motorista Não Cadastrado').slice(0, 120);
        const driverVinculado = Boolean(drv);

        const factoryId = fac ? fac.id : '';
        const factoryCode = fac ? fac.code : (mv.factoryCode || mv.factoryRef || 'PENDENTE').slice(0, 40);
        const factoryName = fac ? fac.name : (mv.factoryRef || 'Fábrica Não Cadastrada').slice(0, 120);
        const factoryUf = fac ? fac.uf : 'ND';
        const factoryVinculado = Boolean(fac);

        const vehicleId = veh ? veh.id : '';
        const vehiclePlate = veh ? veh.plate : (plateClean || rawVehicleInput || '').slice(0, 16);
        const vehicleVinculado = Boolean(veh);

        if (drv) linkedDriverIds.add(drv.id);
        else pendingDriverCount += 1;

        if (fac) linkedFactoryIds.add(fac.id);
        else pendingFactoryCount += 1;

        if (veh) linkedVehicleIds.add(veh.id);
        else pendingVehicleCount += 1;

        const hasRowPendency = !drv || !fac || !veh || row.pendingFields.length > 0;
        if (hasRowPendency) {
          pendingCount += 1;
        }
        if (row.warnings.length > 0) {
          warningCount += 1;
          warnings.push(`Linha ${row.originalRowIndex}: ${row.warnings.join('; ')}`);
        }

        const puxadaRes = parseImportDateTime(getRawCol('departureDate'));
        const baseDateKey = puxadaRes.dateKey;
        const saidaRevendaRes = parseImportDateTime(getRawCol('saidaRevenda'), baseDateKey);
        const arrivalRes = parseImportDateTime(getRawCol('arrivalDate'), baseDateKey);
        const loadingRes = parseImportDateTime(getRawCol('unloadingStartDate'), baseDateKey);
        const factoryDepRes = parseImportDateTime(getRawCol('factoryDepartureDate'), baseDateKey);
        const returnRes = parseImportDateTime(getRawCol('returnDate'), baseDateKey);

        const departureIso =
          saidaRevendaRes.iso ||
          puxadaRes.iso ||
          arrivalRes.iso ||
          loadingRes.iso ||
          factoryDepRes.iso ||
          returnRes.iso ||
          nowIso;

        const startKmRaw = parseBrNumber(getRawCol('startKm'));
        const endKmRaw = parseBrNumber(getRawCol('endKm'));
        const startKm = startKmRaw !== null && startKmRaw >= 0 ? startKmRaw : undefined;
        const endKm = endKmRaw !== null && endKmRaw >= 0 ? endKmRaw : undefined;
        const kmDriven =
          startKm !== undefined && endKm !== undefined && endKm >= startKm
            ? Math.round(endKm - startKm)
            : undefined;

        const periodStamp = (baseDateKey || departureIso.slice(0, 10)).replace(/-/g, '').slice(0, 6);
        const explicitOrder = mv.orderNumber || mv.nfSaida;
        const tripId = adapter.createTripId();
        const tripNumber = (
          explicitOrder || `IMP-${periodStamp || 'HIST'}-${String(row.originalRowIndex).padStart(3, '0')}`
        ).slice(0, 80);

        if (row.status === 'READY_UPDATE' && explicitOrder) {
          const targetTrip = snapshot.trips.find(
            (t) =>
              t.tripNumber.toUpperCase() === explicitOrder.toUpperCase() ||
              (t.orderNumbers ?? []).some((o) => o.toUpperCase() === explicitOrder.toUpperCase())
          );
          if (targetTrip) {
            const mergedTrip: Trip = {
              ...targetTrip,
              puxadaDate: targetTrip.puxadaDate || puxadaRes.dateKey || undefined,
              arrivalDate: targetTrip.arrivalDate || arrivalRes.iso || undefined,
              unloadingStartDate: targetTrip.unloadingStartDate || loadingRes.iso || undefined,
              factoryDepartureDate: targetTrip.factoryDepartureDate || factoryDepRes.iso || undefined,
              returnDate: targetTrip.returnDate || returnRes.iso || undefined,
              endDate: targetTrip.endDate || returnRes.iso || factoryDepRes.iso || undefined,
              startKm: targetTrip.startKm ?? startKm,
              endKm: targetTrip.endKm ?? endKm,
              kmDriven: targetTrip.kmDriven ?? kmDriven,
              nfSaida: targetTrip.nfSaida || (mv.nfSaida || undefined),
              nfChegada: targetTrip.nfChegada || (mv.nfChegada || undefined),
              importBatchId: batchId,
              sourceFileName: row.sourceFileName,
              sourceSheetName: row.sourceSheetName,
              originalRowIndex: row.originalRowIndex,
              updatedAt: nowIso,
            };
            tripOps.push({
              docId: targetTrip.id,
              trip: mergedTrip,
              isCreate: false,
            });
            updatedCount += 1;
            continue;
          }
        }

        const trip: Trip = {
          id: tripId,
          tripNumber,
          orderNumbers: explicitOrder ? [explicitOrder] : undefined,
          puxadaDate: puxadaRes.dateKey || undefined,
          driverId,
          driverCode,
          driverName,
          driverUid: drv?.uid,
          driverVinculado,
          factoryId,
          factoryCode,
          factoryName,
          factoryUf,
          factoryVinculado,
          vehicleId,
          vehiclePlate,
          vehicleVinculado,
          departureDate: departureIso,
          arrivalDate: arrivalRes.iso || undefined,
          unloadingStartDate: loadingRes.iso || undefined,
          factoryDepartureDate: factoryDepRes.iso || undefined,
          returnDate: returnRes.iso || undefined,
          endDate: returnRes.iso || factoryDepRes.iso || undefined,
          startKm,
          endKm,
          kmDriven,
          nfSaida: mv.nfSaida || undefined,
          nfChegada: mv.nfChegada || undefined,
          notes: mv.notes || undefined,
          status: 'CONCLUIDA',
          dataOrigin: 'IMPORTACAO',
          importBatchId: batchId,
          sourceFileName: row.sourceFileName,
          sourceSheetName: row.sourceSheetName,
          originalRowIndex: row.originalRowIndex,
          isIncomplete: row.isIncomplete || hasRowPendency,
          importPendingFields: row.pendingFields,
          importWarnings: row.warnings,
          createdBy: actor.uid,
          createdByName: actor.name,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        tripOps.push({
          docId: tripId,
          trip,
          isCreate: true,
        });
        insertedCount += 1;
      } else if (payload.importType === 'MOVEMENTS') {
        const orderNum = mv.orderNumber;
        const existingTrip = snapshot.trips.find(
          (t) =>
            t.tripNumber.toUpperCase() === orderNum.toUpperCase() ||
            (t.orderNumbers ?? []).some((o) => o.toUpperCase() === orderNum.toUpperCase())
        );
        if (!existingTrip) {
          errorCount += 1;
          continue;
        }
        const updatedTrip: Trip = {
          ...existingTrip,
          departureDate: normalizeImportDate(getRawCol('departureDate')) || existingTrip.departureDate,
          arrivalDate: normalizeImportDate(getRawCol('arrivalDate')) || existingTrip.arrivalDate,
          unloadingStartDate:
            normalizeImportDate(getRawCol('unloadingStartDate')) || existingTrip.unloadingStartDate,
          factoryDepartureDate:
            normalizeImportDate(getRawCol('factoryDepartureDate')) || existingTrip.factoryDepartureDate,
          returnDate: normalizeImportDate(getRawCol('returnDate')) || existingTrip.returnDate,
          endDate: normalizeImportDate(getRawCol('returnDate')) || existingTrip.endDate,
          status:
            existingTrip.returnDate || normalizeImportDate(getRawCol('returnDate'))
              ? 'CONCLUIDA'
              : existingTrip.status,
          importBatchId: batchId,
          updatedAt: nowIso,
        };
        tripOps.push({
          docId: existingTrip.id,
          trip: updatedTrip,
          isCreate: false,
        });
        updatedCount += 1;
      } else if (payload.importType === 'MILEAGE' && adapter.createMileageImport) {
        const veh = findVehicleMatch(mv.vehicleRef, snapshot.vehicles);
        const dt = normalizeImportDate(getRawCol('date'))?.slice(0, 10);
        const startKm = parseBrNumber(getRawCol('startKm'));
        const endKm = parseBrNumber(getRawCol('endKm'));
        if (!veh || !dt || startKm === null || endKm === null) {
          errorCount += 1;
          continue;
        }
        linkedVehicleIds.add(veh.id);
        await adapter.createMileageImport({
          vehicleId: veh.id,
          date: dt,
          startKm,
          endKm,
          originSource: 'IMPORTACAO',
          importBatchId: batchId,
        });
        insertedCount += 1;
      } else if (payload.importType === 'MEALS' && adapter.createMealImport) {
        const drv = findDriverMatch(
          mv.driverRef,
          snapshot.drivers,
          undefined,
          payload.auxInputs,
          snapshot.users,
          true
        );
        const dt = normalizeImportDate(getRawCol('date'))?.slice(0, 10);
        const amount = parseBrNumber(getRawCol('amount'));
        if (!drv || !dt || amount === null) {
          errorCount += 1;
          continue;
        }
        linkedDriverIds.add(drv.id);
        await adapter.createMealImport({
          driverId: drv.id,
          date: dt,
          mealType: normalizeMealType(mv.mealType),
          amount,
          location: mv.location,
          importBatchId: batchId,
        });
        insertedCount += 1;
      } else if (payload.importType === 'PRODUCTIVITY' && adapter.saveGoalImport) {
        const drv = findDriverMatch(
          mv.driverRef,
          snapshot.drivers,
          undefined,
          payload.auxInputs,
          snapshot.users,
          true
        );
        const periodKey = mv.periodKey.trim();
        if (!drv || !periodKey) {
          errorCount += 1;
          continue;
        }
        linkedDriverIds.add(drv.id);
        await adapter.saveGoalImport({
          scope: 'MOTORISTA',
          targetEntityId: drv.id,
          periodKey,
          targetTrips: parseBrNumber(getRawCol('targetTrips')) ?? undefined,
          targetKm: parseBrNumber(getRawCol('targetKm')) ?? undefined,
          maxMealExpense: parseBrNumber(getRawCol('maxMealExpense')) ?? undefined,
          notes: mv.notes || undefined,
        });
        insertedCount += 1;
      }
    }

    // Step 3: Persist all individual trip records in the database with per-row failure tracking
    let failedOps: TripPersistenceFailure[] = [];
    if (tripOps.length > 0) {
      const persistOutcome = await adapter.persistTrips(tripOps);
      if (persistOutcome && Array.isArray(persistOutcome.failedOps)) {
        failedOps = persistOutcome.failedOps;
      }
    }

    if (failedOps.length > 0) {
      errorCount += failedOps.length;
      for (const fail of failedOps) {
        warnings.push(
          `Linha ${fail.rowNumber} [${fail.collection}/${fail.operation}] (${fail.errorCode}): ${fail.errorMessage}`
        );
      }
    }

    // Step 5: Re-query the database to confirm exact persisted trip count for this batch
    const persistedTripsCount =
      payload.importType === 'TRIPS' || payload.importType === 'MOVEMENTS'
        ? await adapter.countPersistedTripsForBatch(batchId)
        : insertedCount;

    if (
      (payload.importType === 'TRIPS' || payload.importType === 'MOVEMENTS') &&
      insertedCount + updatedCount > 0 &&
      persistedTripsCount === 0
    ) {
      const firstFail = failedOps[0];
      throw new Error(
        firstFail
          ? `Falha ao gravar em "${firstFail.collection}" (${firstFail.operation} / ${firstFail.errorCode}): ${firstFail.errorMessage}`
          : 'As viagens não foram confirmadas na consulta de verificação do Firebase. Nenhum registro foi removido; tente novamente ou verifique as permissões.'
      );
    }

    const pendingEntityPieces: string[] = [];
    if (pendingDriverCount > 0) pendingEntityPieces.push(`${pendingDriverCount} sem motorista`);
    if (pendingFactoryCount > 0) pendingEntityPieces.push(`${pendingFactoryCount} sem fábrica`);
    if (pendingVehicleCount > 0) pendingEntityPieces.push(`${pendingVehicleCount} sem veículo`);

    const linkageDetails =
      payload.importType === 'TRIPS'
        ? ` | Vínculos oficiais: ${linkedDriverIds.size} motorista(s), ${linkedFactoryIds.size} fábrica(s), ${linkedVehicleIds.size} veículo(s)${
            pendingEntityPieces.length > 0 ? ` (${pendingEntityPieces.join(', ')})` : ''
          }`
        : '';
    const effectiveInserted =
      payload.importType === 'TRIPS' && failedOps.length > 0
        ? Math.max(0, insertedCount - failedOps.length)
        : insertedCount;
    const summary = `Importação ${payload.importType}: ${effectiveInserted} inserido(s), ${updatedCount} atualizado(s), ${skippedDuplicateCount} ignorado(s), ${pendingCount} com pendência(s), ${errorCount} erro(s)${linkageDetails}.`.slice(
      0,
      600
    );

    const finalStatus: ImportBatchStatus =
      failedOps.length > 0 && persistedTripsCount > 0
        ? 'CONCLUIDO_PARCIALMENTE'
        : pendingCount > 0
        ? 'CONCLUIDO_COM_PENDENCIAS'
        : 'CONCLUIDO';
    const trimmedWarnings = warnings.slice(0, 200).map((w) => w.slice(0, 300));

    // Step 6: Update batch document with verified counts and final status
    await adapter.finalizeBatch(batchId, {
      status: finalStatus,
      insertedCount: effectiveInserted,
      skippedDuplicateCount,
      updatedCount,
      errorCount,
      pendingCount,
      warningCount,
      persistedTripsCount,
      periodLabels: safePeriods,
      sheetsProcessed: safeSheets,
      summary,
      warnings: trimmedWarnings,
    });

    await adapter
      .appendAuditLog({
        action: 'IMPORT_SPREADSHEET',
        entityType: 'IMPORT',
        entityId: batchId,
        summary,
      })
      .catch(() => undefined);

    return {
      id: batchId,
      importType: payload.importType,
      status: finalStatus,
      fileName: safeFileName,
      totalRows: preview.totalRows,
      insertedCount: effectiveInserted,
      skippedDuplicateCount,
      updatedCount,
      errorCount,
      pendingCount,
      warningCount,
      persistedTripsCount,
      periodLabels: safePeriods,
      sheetsProcessed: safeSheets,
      summary,
      warnings: trimmedWarnings,
      importedBy: actor.uid,
      importedByName: actor.name,
      createdAt: nowIso,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    // NEVER auto-delete any already-persisted trips or the batch record on error!
    const errMsg = err instanceof Error ? err.message : 'Erro desconhecido ao persistir lote.';
    await adapter
      .finalizeBatch(batchId, {
        status: 'ERRO',
        insertedCount,
        skippedDuplicateCount,
        updatedCount,
        errorCount: errorCount + 1,
        pendingCount,
        warningCount,
        persistedTripsCount:
          payload.importType === 'TRIPS' || payload.importType === 'MOVEMENTS'
            ? await adapter.countPersistedTripsForBatch(batchId).catch(() => 0)
            : insertedCount,
        periodLabels: safePeriods,
        sheetsProcessed: safeSheets,
        summary: `Erro ao concluir importação de ${safeFileName}: ${errMsg}`.slice(0, 600),
        warnings: [...warnings, errMsg].slice(0, 200).map((w) => w.slice(0, 300)),
      })
      .catch(() => undefined);
    throw err;
  }
}

export async function executeAutoLinkForDriver(
  adapter: AutoLinkPersistenceAdapter,
  driver: { id: string; code: string; name: string; uid?: string }
): Promise<number> {
  const pendingTrips = await adapter.queryPendingTrips('driverVinculado');
  const normOfficialName = normalizeTextToken(driver.name);
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];

  for (const t of pendingTrips) {
    const tripCode = String(t.driverCode || '');
    const tripName = String(t.driverName || '');
    const matchedByCode = codesMatchForAutoLink(tripCode, driver.code);
    const matchedByName =
      (!tripCode || tripCode.toUpperCase() === 'PENDENTE') &&
      Boolean(normOfficialName) &&
      normalizeTextToken(tripName) === normOfficialName;

    if (matchedByCode || matchedByName) {
      const nextPending = (t.importPendingFields ?? []).filter((f) => f !== 'driverLink');
      const patch: Record<string, unknown> = {
        driverId: driver.id,
        driverCode: driver.code,
        driverName: driver.name,
        driverVinculado: true,
        importPendingFields: nextPending,
        isIncomplete: nextPending.length > 0 || (t.importWarnings?.length ?? 0) > 0,
      };
      if (driver.uid) {
        patch.driverUid = driver.uid;
      }
      updates.push({ id: t.id, patch });
    }
  }

  if (updates.length > 0) {
    await adapter.updatePendingTrips(updates);
  }
  return updates.length;
}

export async function executeAutoLinkForVehicle(
  adapter: AutoLinkPersistenceAdapter,
  vehicle: { id: string; plate: string }
): Promise<number> {
  const pendingTrips = await adapter.queryPendingTrips('vehicleVinculado');
  const cleanPlate = vehicle.plate.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
  if (!cleanPlate) return 0;

  const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
  for (const t of pendingTrips) {
    const tripPlate = String(t.vehiclePlate || '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toUpperCase();
    if (tripPlate && tripPlate === cleanPlate) {
      const nextPending = (t.importPendingFields ?? []).filter((f) => f !== 'vehiclePlate');
      updates.push({
        id: t.id,
        patch: {
          vehicleId: vehicle.id,
          vehiclePlate: vehicle.plate,
          vehicleVinculado: true,
          importPendingFields: nextPending,
          isIncomplete: nextPending.length > 0 || (t.importWarnings?.length ?? 0) > 0,
        },
      });
    }
  }

  if (updates.length > 0) {
    await adapter.updatePendingTrips(updates);
  }
  return updates.length;
}

export async function executeAutoLinkForFactory(
  adapter: AutoLinkPersistenceAdapter,
  factory: { id: string; code: string; name: string; uf: string }
): Promise<number> {
  const pendingTrips = await adapter.queryPendingTrips('factoryVinculado');
  const normOfficialName = normalizeTextToken(factory.name);
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];

  for (const t of pendingTrips) {
    const tripCode = String(t.factoryCode || '');
    const tripName = String(t.factoryName || '');
    const matchedByCode = codesMatchForAutoLink(tripCode, factory.code);
    const matchedByName =
      (!tripCode || tripCode.toUpperCase() === 'PENDENTE') &&
      Boolean(normOfficialName) &&
      normalizeTextToken(tripName) === normOfficialName;

    if (matchedByCode || matchedByName) {
      const nextPending = (t.importPendingFields ?? []).filter((f) => f !== 'factoryLink');
      updates.push({
        id: t.id,
        patch: {
          factoryId: factory.id,
          factoryCode: factory.code,
          factoryName: factory.name,
          factoryUf: factory.uf,
          factoryVinculado: true,
          importPendingFields: nextPending,
          isIncomplete: nextPending.length > 0 || (t.importWarnings?.length ?? 0) > 0,
        },
      });
    }
  }

  if (updates.length > 0) {
    await adapter.updatePendingTrips(updates);
  }
  return updates.length;
}
