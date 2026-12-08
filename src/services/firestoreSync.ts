import {
  collection,
  doc,
  getDocFromServer,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db } from '../lib/firebase.ts';
import { getStandaloneActiveUser } from './firebaseClientAdapter.ts';
import type {
  Driver,
  DriverTimeOff,
  GoalConfig,
  GpsCoordinates,
  ImportBatchLog,
  MealRecord,
  MileageRecord,
  Occurrence,
  Trip,
  TripStepKey,
  UserAccount,
} from '../types.ts';

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
}

export async function syncFirebaseUserProfile(user: UserAccount): Promise<void> {
  const uid = sanitizeId(user.id);
  const email = (user.email || '').slice(0, 160);
  try {
    const userRef = doc(db, 'users', uid);
    const existingSnap = await getDocFromServer(userRef).catch(() => null);

    if (existingSnap?.exists()) {
      const existingData = existingSnap.data() as Record<string, unknown>;
      const patch: Record<string, unknown> = {
        name: (user.name || String(existingData.name || 'Usuário')).slice(0, 120),
        updatedAt: serverTimestamp(),
      };
      if (user.avatarUrl) {
        patch.avatarUrl = user.avatarUrl.slice(0, 700000);
      }
      if (user.role === 'ADMINISTRADOR') {
        patch.role = user.role;
        patch.active = user.active;
        patch.blocked = Boolean(user.blocked);
        if (user.driverId) patch.driverId = sanitizeId(user.driverId);
        if (user.driverCode) patch.driverCode = user.driverCode.slice(0, 40);
        if (user.matricula) patch.matricula = user.matricula.slice(0, 40);
      }
      await updateDoc(userRef, patch);
      return;
    }

    const payload: Record<string, unknown> = {
      uid,
      ownerUid: uid,
      matricula: user.matricula.slice(0, 40),
      driverCode: (user.driverCode || user.matricula).slice(0, 40),
      name: user.name.slice(0, 120) || 'Usuário',
      role: user.role,
      active: user.active,
      blocked: Boolean(user.blocked),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (email) payload.email = email;
    if (user.funcao) payload.funcao = user.funcao.slice(0, 120);
    if (user.driverId) payload.driverId = sanitizeId(user.driverId);
    if (user.avatarUrl) payload.avatarUrl = user.avatarUrl.slice(0, 700000);

    await setDoc(userRef, payload);
  } catch (err) {
    console.warn('Firestore user profile sync note:', err instanceof Error ? err.message : err);
  }
}

export async function mirrorDriverToFirestore(driver: Driver): Promise<void> {
  const docId = sanitizeId(driver.id);
  const driverRef = doc(db, 'drivers', docId);
  try {
    const snap = await getDocFromServer(driverRef).catch(() => null);
    if (snap?.exists()) {
      const updatePayload: Record<string, unknown> = {
        code: driver.code.slice(0, 30),
        name: driver.name.slice(0, 120),
        status: driver.status,
        blocked: Boolean(driver.blocked),
        updatedAt: serverTimestamp(),
      };
      if (driver.uid) updatePayload.uid = sanitizeId(driver.uid);
      if (driver.email) updatePayload.email = driver.email.slice(0, 160);
      if (driver.avatarUrl) updatePayload.avatarUrl = driver.avatarUrl.slice(0, 700000);
      if (driver.notes !== undefined) updatePayload.notes = (driver.notes || '').slice(0, 500);
      await updateDoc(driverRef, updatePayload);
      return;
    }

    const createPayload: Record<string, unknown> = {
      id: docId,
      code: driver.code.slice(0, 30),
      name: driver.name.slice(0, 120),
      status: driver.status,
      blocked: Boolean(driver.blocked),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (driver.uid) createPayload.uid = sanitizeId(driver.uid);
    if (driver.email) createPayload.email = driver.email.slice(0, 160);
    if (driver.avatarUrl) createPayload.avatarUrl = driver.avatarUrl.slice(0, 700000);
    if (driver.notes) createPayload.notes = driver.notes.slice(0, 500);
    await setDoc(driverRef, createPayload);
  } catch (err) {
    console.warn(`Firestore driver mirror (${docId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorUserStatusToFirestore(targetUser: UserAccount): Promise<void> {
  const uid = sanitizeId(targetUser.id);
  const userRef = doc(db, 'users', uid);
  try {
    const snap = await getDocFromServer(userRef).catch(() => null);
    if (!snap?.exists()) return;
    const patch: Record<string, unknown> = {
      name: targetUser.name.slice(0, 120),
      role: targetUser.role,
      active: targetUser.active,
      blocked: Boolean(targetUser.blocked),
      updatedAt: serverTimestamp(),
    };
    if (targetUser.driverId) patch.driverId = sanitizeId(targetUser.driverId);
    if (targetUser.driverCode) patch.driverCode = targetUser.driverCode.slice(0, 40);
    if (targetUser.matricula) patch.matricula = targetUser.matricula.slice(0, 40);
    await updateDoc(userRef, patch);
  } catch (err) {
    console.warn(`Firestore user status mirror (${uid}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorTripCreateToFirestore(trip: Trip): Promise<void> {
  const actor = getStandaloneActiveUser();
  const tripDocId = sanitizeId(trip.id);
  const ownerUid = sanitizeId(actor?.id || trip.driverId || 'sistema');
  const path = `trips/${tripDocId}`;

  try {
    const docPayload: Record<string, unknown> = {
      id: tripDocId,
      tripNumber: trip.tripNumber.slice(0, 40),
      ownerUid,
      driverId: sanitizeId(trip.driverId),
      driverCode: trip.driverCode.slice(0, 40),
      driverName: trip.driverName.slice(0, 120),
      factoryId: sanitizeId(trip.factoryId),
      factoryCode: trip.factoryCode.slice(0, 40),
      factoryName: trip.factoryName.slice(0, 120),
      factoryUf: trip.factoryUf.slice(0, 2),
      vehicleId: trip.vehicleId ? sanitizeId(trip.vehicleId) : '',
      vehiclePlate: (trip.vehiclePlate || '').slice(0, 16),
      status: trip.status,
      departureDate: trip.departureDate.slice(0, 40),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (trip.driverUid) docPayload.driverUid = sanitizeId(trip.driverUid);
    if (Array.isArray(trip.orderNumbers) && trip.orderNumbers.length > 0) {
      docPayload.orderNumbers = trip.orderNumbers.slice(0, 50).map((s) => String(s).slice(0, 80));
    }
    if (trip.puxadaDate) docPayload.puxadaDate = trip.puxadaDate.slice(0, 30);
    if (trip.agendamentoDateTime) docPayload.agendamentoDateTime = trip.agendamentoDateTime.slice(0, 40);
    if (trip.agendamentoStartTime) docPayload.agendamentoStartTime = trip.agendamentoStartTime.slice(0, 10);
    if (trip.agendamentoEndTime) docPayload.agendamentoEndTime = trip.agendamentoEndTime.slice(0, 10);
    if (trip.agendamentoImageUrl) docPayload.agendamentoImageUrl = trip.agendamentoImageUrl.slice(0, 1000);
    if (trip.agendamentoStoragePath) docPayload.agendamentoStoragePath = trip.agendamentoStoragePath.slice(0, 500);
    if (trip.produtosImageUrl) docPayload.produtosImageUrl = trip.produtosImageUrl.slice(0, 1000);
    if (trip.produtosStoragePath) docPayload.produtosStoragePath = trip.produtosStoragePath.slice(0, 500);
    if (trip.arrivalDate) docPayload.arrivalDate = trip.arrivalDate.slice(0, 40);
    if (trip.scheduledDate) docPayload.scheduledDate = trip.scheduledDate.slice(0, 20);
    if (trip.scheduledTime) docPayload.scheduledTime = trip.scheduledTime.slice(0, 10);
    if (typeof trip.overrideTimeOff === 'boolean') docPayload.overrideTimeOff = trip.overrideTimeOff;
    if (typeof trip.startKm === 'number' && trip.startKm >= 0) {
      docPayload.startKm = trip.startKm;
    }
    if (trip.startKmRecordedAt) docPayload.startKmRecordedAt = trip.startKmRecordedAt.slice(0, 40);
    if (trip.startKmRecordedBy) docPayload.startKmRecordedBy = sanitizeId(trip.startKmRecordedBy);
    if (trip.startKmRecordedByName) docPayload.startKmRecordedByName = trip.startKmRecordedByName.slice(0, 120);
    if (typeof trip.endKm === 'number' && trip.endKm >= 0) {
      docPayload.endKm = trip.endKm;
    }
    if (trip.endKmRecordedAt) docPayload.endKmRecordedAt = trip.endKmRecordedAt.slice(0, 40);
    if (trip.endKmRecordedBy) docPayload.endKmRecordedBy = sanitizeId(trip.endKmRecordedBy);
    if (trip.endKmRecordedByName) docPayload.endKmRecordedByName = trip.endKmRecordedByName.slice(0, 120);
    if (typeof trip.kmDriven === 'number' && trip.kmDriven >= 0) {
      docPayload.kmDriven = trip.kmDriven;
    }
    if (trip.notes) {
      docPayload.notes = trip.notes.slice(0, 1000);
    }
    if (trip.dataOrigin) {
      docPayload.dataOrigin = trip.dataOrigin;
    }
    if (trip.importBatchId) {
      docPayload.importBatchId = trip.importBatchId.slice(0, 128);
    }

    await setDoc(doc(db, 'trips', tripDocId), docPayload);
  } catch (err) {
    console.warn(`Firestore mirror (${path}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export const mirrorScheduleCreateToFirestore = mirrorTripCreateToFirestore;

export async function mirrorTripUpdateToFirestore(trip: Trip): Promise<void> {
  const tripDocId = sanitizeId(trip.id);
  try {
    const updatePayload: Record<string, unknown> = {
      tripNumber: trip.tripNumber.slice(0, 80),
      driverId: sanitizeId(trip.driverId),
      driverCode: trip.driverCode.slice(0, 40),
      driverName: trip.driverName.slice(0, 120),
      factoryId: sanitizeId(trip.factoryId),
      factoryCode: trip.factoryCode.slice(0, 40),
      factoryName: trip.factoryName.slice(0, 120),
      factoryUf: trip.factoryUf.slice(0, 2),
      vehicleId: trip.vehicleId ? sanitizeId(trip.vehicleId) : '',
      vehiclePlate: (trip.vehiclePlate || '').slice(0, 16),
      status: trip.status,
      departureDate: trip.departureDate.slice(0, 40),
      updatedAt: serverTimestamp(),
    };
    if (Array.isArray(trip.orderNumbers) && trip.orderNumbers.length > 0) {
      updatePayload.orderNumbers = trip.orderNumbers.slice(0, 50).map((s) => String(s).slice(0, 80));
    }
    if (trip.puxadaDate) updatePayload.puxadaDate = trip.puxadaDate.slice(0, 30);
    if (trip.agendamentoDateTime) updatePayload.agendamentoDateTime = trip.agendamentoDateTime.slice(0, 40);
    if (trip.agendamentoStartTime) updatePayload.agendamentoStartTime = trip.agendamentoStartTime.slice(0, 10);
    if (trip.agendamentoEndTime) updatePayload.agendamentoEndTime = trip.agendamentoEndTime.slice(0, 10);
    if (trip.scheduledDate) updatePayload.scheduledDate = trip.scheduledDate.slice(0, 20);
    if (trip.scheduledTime) updatePayload.scheduledTime = trip.scheduledTime.slice(0, 10);
    if (trip.agendamentoImageUrl) updatePayload.agendamentoImageUrl = trip.agendamentoImageUrl.slice(0, 1000);
    if (trip.agendamentoStoragePath) updatePayload.agendamentoStoragePath = trip.agendamentoStoragePath.slice(0, 500);
    if (trip.produtosImageUrl) updatePayload.produtosImageUrl = trip.produtosImageUrl.slice(0, 1000);
    if (trip.produtosStoragePath) updatePayload.produtosStoragePath = trip.produtosStoragePath.slice(0, 500);
    if (trip.arrivalDate) updatePayload.arrivalDate = trip.arrivalDate.slice(0, 40);
    if (typeof trip.startKm === 'number' && trip.startKm >= 0) updatePayload.startKm = trip.startKm;
    if (typeof trip.endKm === 'number' && trip.endKm >= 0) updatePayload.endKm = trip.endKm;
    if (typeof trip.kmDriven === 'number' && trip.kmDriven >= 0) updatePayload.kmDriven = trip.kmDriven;
    if (trip.notes) updatePayload.notes = trip.notes.slice(0, 1000);

    await updateDoc(doc(db, 'trips', tripDocId), updatePayload);
  } catch (err) {
    console.warn(`Firestore trip update mirror (${tripDocId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorTripAssumeToFirestore(trip: Trip): Promise<void> {
  const actor = getStandaloneActiveUser();
  const tripDocId = sanitizeId(trip.id);
  try {
    const assumePayload: Record<string, unknown> = {
      status: trip.status,
      assumedAt: (trip.assumedAt || new Date().toISOString()).slice(0, 40),
      assumedBy: sanitizeId(trip.assumedBy || actor?.id || 'motorista'),
      assumedByName: (trip.assumedByName || actor?.name || 'Motorista').slice(0, 120),
      updatedAt: serverTimestamp(),
    };
    if (typeof trip.startKm === 'number' && trip.startKm >= 0) {
      assumePayload.startKm = trip.startKm;
      assumePayload.startKmRecordedAt = (trip.startKmRecordedAt || trip.assumedAt || new Date().toISOString()).slice(0, 40);
      assumePayload.startKmRecordedBy = sanitizeId(trip.startKmRecordedBy || trip.assumedBy || actor?.id || 'motorista');
      assumePayload.startKmRecordedByName = (trip.startKmRecordedByName || trip.assumedByName || actor?.name || 'Motorista').slice(0, 120);
    }
    await updateDoc(doc(db, 'trips', tripDocId), assumePayload);
  } catch (err) {
    console.warn(`Firestore assume mirror (${tripDocId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorTimeOffToFirestore(tf: DriverTimeOff): Promise<void> {
  const actor = getStandaloneActiveUser();
  const docId = sanitizeId(tf.id);
  try {
    const payload: Record<string, unknown> = {
      id: docId,
      driverId: sanitizeId(tf.driverId),
      driverCode: tf.driverCode.slice(0, 40),
      driverName: tf.driverName.slice(0, 120),
      date: tf.date.slice(0, 20),
      status: tf.status,
      createdBy: sanitizeId(actor?.id || 'sistema'),
      createdByName: (tf.createdByName || actor?.name || 'Administração').slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (tf.driverUid) payload.driverUid = sanitizeId(tf.driverUid);
    if (tf.endDate) payload.endDate = tf.endDate.slice(0, 20);
    if (tf.reason) payload.reason = tf.reason.slice(0, 300);
    if (tf.notes) payload.notes = tf.notes.slice(0, 500);

    await setDoc(doc(db, 'timeOffs', docId), payload, { merge: true });
  } catch (err) {
    console.warn(`Firestore timeOff mirror (${docId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorTripStepToFirestore(
  trip: Trip,
  step: TripStepKey,
  gps?: GpsCoordinates | null
): Promise<void> {
  const actor = getStandaloneActiveUser();
  const tripDocId = sanitizeId(trip.id);
  const ownerUid = sanitizeId(actor?.id || trip.driverId || 'sistema');

  try {
    const updatePayload: Record<string, unknown> = {
      status: trip.status,
      updatedAt: serverTimestamp(),
    };

    if (step === 'SAIDA_REVENDA') {
      if (trip.departureDate) updatePayload.departureDate = trip.departureDate.slice(0, 40);
      if (typeof trip.startKm === 'number' && trip.startKm >= 0) {
        updatePayload.startKm = trip.startKm;
        if (trip.startKmRecordedAt) updatePayload.startKmRecordedAt = trip.startKmRecordedAt.slice(0, 40);
        if (trip.startKmRecordedBy) updatePayload.startKmRecordedBy = sanitizeId(trip.startKmRecordedBy);
        if (trip.startKmRecordedByName) updatePayload.startKmRecordedByName = trip.startKmRecordedByName.slice(0, 120);
      }
    } else if (step === 'CHEGADA_FABRICA') {
      if (trip.arrivalDate) updatePayload.arrivalDate = trip.arrivalDate.slice(0, 40);
      if (trip.waitStartDate) updatePayload.waitStartDate = trip.waitStartDate.slice(0, 40);
    } else if (step === 'ENTRADA_CARREGAMENTO') {
      if (trip.unloadingStartDate) updatePayload.unloadingStartDate = trip.unloadingStartDate.slice(0, 40);
    } else if (step === 'SAIDA_CARREGAMENTO') {
      if (trip.unloadingEndDate) updatePayload.unloadingEndDate = trip.unloadingEndDate.slice(0, 40);
      if (trip.factoryDepartureDate) updatePayload.factoryDepartureDate = trip.factoryDepartureDate.slice(0, 40);
    } else if (step === 'CHEGADA_REVENDA') {
      if (trip.returnDate) updatePayload.returnDate = trip.returnDate.slice(0, 40);
      if (trip.endDate) updatePayload.endDate = trip.endDate.slice(0, 40);
      if (typeof trip.endKm === 'number') updatePayload.endKm = trip.endKm;
      if (trip.endKmRecordedAt) updatePayload.endKmRecordedAt = trip.endKmRecordedAt.slice(0, 40);
      if (trip.endKmRecordedBy) updatePayload.endKmRecordedBy = sanitizeId(trip.endKmRecordedBy);
      if (trip.endKmRecordedByName) updatePayload.endKmRecordedByName = trip.endKmRecordedByName.slice(0, 120);
      if (typeof trip.kmDriven === 'number') updatePayload.kmDriven = trip.kmDriven;
      if (trip.notes) updatePayload.notes = trip.notes.slice(0, 1000);
    }

    await updateDoc(doc(db, 'trips', tripDocId), updatePayload);

    const lastEvent = trip.events?.[trip.events.length - 1];
    if (lastEvent) {
      const eventId = sanitizeId(lastEvent.id);
      const eventPayload: Record<string, unknown> = {
        id: eventId,
        tripId: tripDocId,
        step,
        ownerUid,
        driverId: sanitizeId(trip.driverId),
        vehicleId: sanitizeId(trip.vehicleId),
        factoryId: sanitizeId(trip.factoryId),
        resultingStatus: trip.status,
        recordedAt: serverTimestamp(),
      };
      if (gps && typeof gps.lat === 'number' && typeof gps.lng === 'number') {
        eventPayload.lat = gps.lat;
        eventPayload.lng = gps.lng;
      }
      if (lastEvent.notes) {
        eventPayload.notes = lastEvent.notes.slice(0, 500);
      }
      await setDoc(doc(db, 'trips', tripDocId, 'events', eventId), eventPayload);
    }
  } catch (err) {
    console.warn(`Firestore step mirror (${tripDocId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorOccurrenceToFirestore(occ: Occurrence): Promise<void> {
  const actor = getStandaloneActiveUser();
  const occId = sanitizeId(occ.id);
  try {
    await setDoc(doc(db, 'occurrences', occId), {
      id: occId,
      tripId: sanitizeId(occ.tripId),
      ownerUid: sanitizeId(actor?.id || 'sistema'),
      type: occ.type,
      description: occ.description.slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Firestore occurrence mirror skipped:', err instanceof Error ? err.message : err);
  }
}

export async function mirrorMileageToFirestore(record: MileageRecord): Promise<void> {
  const actor = getStandaloneActiveUser();
  const docId = sanitizeId(record.id);
  try {
    const payload: Record<string, unknown> = {
      id: docId,
      ownerUid: sanitizeId(actor?.id || 'sistema'),
      vehicleId: sanitizeId(record.vehicleId),
      vehiclePlate: record.vehiclePlate.slice(0, 16),
      date: record.date.slice(0, 20),
      startKm: record.startKm,
      endKm: record.endKm,
      kmDriven: record.kmDriven,
      originSource: record.originSource,
      validationStatus: record.validationStatus,
      createdBy: sanitizeId(actor?.id || 'sistema'),
      createdByName: (record.createdByName || actor?.name || 'Operação').slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (record.driverId) payload.driverId = sanitizeId(record.driverId);
    if (record.driverCode) payload.driverCode = record.driverCode.slice(0, 40);
    if (record.driverName) payload.driverName = record.driverName.slice(0, 120);
    if (record.driverUid) payload.driverUid = sanitizeId(record.driverUid);
    if (record.tripId) payload.tripId = sanitizeId(record.tripId);
    if (record.tripNumber) payload.tripNumber = record.tripNumber.slice(0, 80);
    if (record.divergenceReason) payload.divergenceReason = record.divergenceReason.slice(0, 500);
    if (record.matchedRecordId) payload.matchedRecordId = record.matchedRecordId.slice(0, 128);
    if (record.validatedByName) payload.validatedByName = record.validatedByName.slice(0, 120);
    if (record.validatedAt) payload.validatedAt = record.validatedAt.slice(0, 40);
    if (record.notes) payload.notes = record.notes.slice(0, 500);

    await setDoc(doc(db, 'mileageLogs', docId), payload, { merge: true });
  } catch (err) {
    console.warn(`Firestore mileage mirror (${docId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorMealToFirestore(meal: MealRecord): Promise<void> {
  const actor = getStandaloneActiveUser();
  const docId = sanitizeId(meal.id);
  try {
    const payload: Record<string, unknown> = {
      id: docId,
      ownerUid: sanitizeId(actor?.id || 'sistema'),
      driverId: sanitizeId(meal.driverId),
      driverCode: meal.driverCode.slice(0, 40),
      driverName: meal.driverName.slice(0, 120),
      date: meal.date.slice(0, 20),
      mealType: meal.mealType,
      amount: meal.amount,
      originSource: meal.originSource,
      createdBy: sanitizeId(actor?.id || 'sistema'),
      createdByName: (meal.createdByName || actor?.name || 'Operação').slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (meal.driverUid) payload.driverUid = sanitizeId(meal.driverUid);
    if (meal.tripId) payload.tripId = sanitizeId(meal.tripId);
    if (meal.tripNumber) payload.tripNumber = meal.tripNumber.slice(0, 80);
    if (meal.location) payload.location = meal.location.slice(0, 160);
    if (meal.notes) payload.notes = meal.notes.slice(0, 500);
    if (meal.receiptUrl) payload.receiptUrl = meal.receiptUrl.slice(0, 1000);
    if (meal.receiptStoragePath) payload.receiptStoragePath = meal.receiptStoragePath.slice(0, 500);

    await setDoc(doc(db, 'mealExpenses', docId), payload, { merge: true });
  } catch (err) {
    console.warn(`Firestore meal mirror (${docId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorGoalToFirestore(goal: GoalConfig): Promise<void> {
  const actor = getStandaloneActiveUser();
  const docId = sanitizeId(goal.id);
  try {
    const payload: Record<string, unknown> = {
      id: docId,
      scope: goal.scope,
      targetEntityId: goal.targetEntityId.slice(0, 128),
      targetEntityCode: goal.targetEntityCode.slice(0, 40),
      targetEntityName: goal.targetEntityName.slice(0, 120),
      periodKey: goal.periodKey.slice(0, 20),
      createdBy: sanitizeId(actor?.id || 'sistema'),
      createdByName: (goal.createdByName || actor?.name || 'Gestão').slice(0, 120),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (typeof goal.targetTrips === 'number') payload.targetTrips = goal.targetTrips;
    if (typeof goal.targetKm === 'number') payload.targetKm = goal.targetKm;
    if (typeof goal.targetTmvHours === 'number') payload.targetTmvHours = goal.targetTmvHours;
    if (typeof goal.targetTmaHours === 'number') payload.targetTmaHours = goal.targetTmaHours;
    if (typeof goal.targetTmcHours === 'number') payload.targetTmcHours = goal.targetTmcHours;
    if (typeof goal.targetTmeHours === 'number') payload.targetTmeHours = goal.targetTmeHours;
    if (typeof goal.maxMealExpense === 'number') payload.maxMealExpense = goal.maxMealExpense;
    if (typeof goal.targetScheduleCompliancePct === 'number') {
      payload.targetScheduleCompliancePct = goal.targetScheduleCompliancePct;
    }
    if (goal.notes) payload.notes = goal.notes.slice(0, 500);

    await setDoc(doc(db, 'goals', docId), payload, { merge: true });
  } catch (err) {
    console.warn(`Firestore goal mirror (${docId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export async function mirrorImportBatchToFirestore(batch: ImportBatchLog): Promise<void> {
  const actor = getStandaloneActiveUser();
  const docId = sanitizeId(batch.id);
  try {
    await setDoc(doc(db, 'importBatches', docId), {
      id: docId,
      importType: batch.importType,
      fileName: batch.fileName.slice(0, 255),
      totalRows: batch.totalRows,
      insertedCount: batch.insertedCount,
      skippedDuplicateCount: batch.skippedDuplicateCount,
      updatedCount: batch.updatedCount,
      errorCount: batch.errorCount,
      summary: batch.summary.slice(0, 600),
      warnings: (batch.warnings || []).slice(0, 200).map((w) => String(w).slice(0, 300)),
      importedBy: sanitizeId(actor?.id || 'sistema'),
      importedByName: (batch.importedByName || actor?.name || 'Gestão').slice(0, 120),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    console.warn(`Firestore import batch mirror (${docId}) skipped:`, err instanceof Error ? err.message : err);
  }
}

export function subscribeFirestoreRealtimeSignal(
  user: UserAccount,
  onSignal: () => void,
  onStatusChange?: (connected: boolean) => void
): () => void {
  const isDriver = user.role === 'MOTORISTA';
  const tripsQuery = isDriver && user.driverId
    ? query(collection(db, 'trips'), where('driverId', '==', sanitizeId(user.driverId)))
    : collection(db, 'trips');

  const timeOffsQuery = isDriver && user.driverId
    ? query(collection(db, 'timeOffs'), where('driverId', '==', sanitizeId(user.driverId)))
    : collection(db, 'timeOffs');

  const unsubTrips = onSnapshot(
    tripsQuery,
    () => {
      onStatusChange?.(true);
      onSignal();
    },
    (err) => {
      console.warn('Realtime trips snapshot notice:', err?.message || err);
      onStatusChange?.(false);
    }
  );

  const unsubTimeOffs = onSnapshot(
    timeOffsQuery,
    () => {
      onStatusChange?.(true);
      onSignal();
    },
    (err) => {
      console.warn('Realtime timeOffs snapshot notice:', err?.message || err);
      onStatusChange?.(false);
    }
  );

  return () => {
    unsubTrips();
    unsubTimeOffs();
  };
}
