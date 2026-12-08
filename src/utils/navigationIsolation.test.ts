import test from 'node:test';
import assert from 'node:assert/strict';
import type { NavPageId } from '../types.ts';

interface AppNavigationState {
  activePage: NavPageId;
  importModalOpen: boolean;
  tripModalOpen: boolean;
  editingTripId: string | null;
  notificationsOpen: boolean;
  schedulingInitialAction: 'new-trip' | 'new-timeoff' | null;
}

function handleNavigate(
  state: AppNavigationState,
  pageId: NavPageId,
  options?: { openModal?: 'import' | 'new-trip' | 'new-timeoff' }
): AppNavigationState {
  // Navigation Isolation Controller Rule:
  // 1. Immediately force close all modals and popovers from the current page
  const next: AppNavigationState = {
    ...state,
    activePage: pageId,
    importModalOpen: false,
    tripModalOpen: false,
    editingTripId: null,
    notificationsOpen: false,
    schedulingInitialAction: null,
  };

  // 2. Open requested modal strictly inside its authorized tab
  if (options?.openModal === 'import') {
    if (pageId === 'trips') {
      next.importModalOpen = true;
    }
  } else if (options?.openModal === 'new-trip') {
    if (pageId === 'scheduling') {
      next.schedulingInitialAction = 'new-trip';
    }
  } else if (options?.openModal === 'new-timeoff') {
    if (pageId === 'scheduling') {
      next.schedulingInitialAction = 'new-timeoff';
    }
  }

  return next;
}

function canRenderImportCenter(state: AppNavigationState): boolean {
  // Strict rule: Import center can ONLY render when activePage is 'trips'
  return state.activePage === 'trips' && state.importModalOpen;
}

function canRenderTripModalInTripsHistory(state: AppNavigationState): boolean {
  // Strict rule: Trip edit modal can ONLY render when activePage is 'trips'
  return state.activePage === 'trips' && state.tripModalOpen;
}

test('Navigation isolation: switching tabs automatically closes import modal and prevents leakage to Geral', () => {
  // Initial state: user is in Histórico de Viagens with Import modal open
  let state: AppNavigationState = {
    activePage: 'trips',
    importModalOpen: true,
    tripModalOpen: false,
    editingTripId: null,
    notificationsOpen: false,
    schedulingInitialAction: null,
  };

  assert.equal(canRenderImportCenter(state), true, 'Import center allowed in trips tab');

  // User navigates to Geral (dashboard)
  state = handleNavigate(state, 'dashboard');

  assert.equal(state.activePage, 'dashboard');
  assert.equal(state.importModalOpen, false, 'Import modal closed upon leaving trips tab');
  assert.equal(canRenderImportCenter(state), false, 'Import center CANNOT render over Geral');
});

test('Navigation isolation: switching tabs automatically closes trip edit modal', () => {
  let state: AppNavigationState = {
    activePage: 'trips',
    importModalOpen: false,
    tripModalOpen: true,
    editingTripId: 'trip-123',
    notificationsOpen: false,
    schedulingInitialAction: null,
  };

  assert.equal(canRenderTripModalInTripsHistory(state), true);

  // User navigates to Indicadores (performance-center)
  state = handleNavigate(state, 'performance-center');

  assert.equal(state.activePage, 'performance-center');
  assert.equal(state.tripModalOpen, false);
  assert.equal(state.editingTripId, null);
  assert.equal(canRenderTripModalInTripsHistory(state), false);
});

test('Cross-tab action: "Nova Viagem" from Geral or Header redirects directly to Programação and opens modal there', () => {
  let state: AppNavigationState = {
    activePage: 'dashboard',
    importModalOpen: false,
    tripModalOpen: false,
    editingTripId: null,
    notificationsOpen: false,
    schedulingInitialAction: null,
  };

  // User clicks "Nova Viagem" while on Geral
  state = handleNavigate(state, 'scheduling', { openModal: 'new-trip' });

  assert.equal(state.activePage, 'scheduling', 'Switches tab to Programação');
  assert.equal(state.schedulingInitialAction, 'new-trip', 'Triggers new trip modal inside Programação');
  assert.equal(canRenderImportCenter(state), false, 'No import modal rendered');
  assert.equal(state.tripModalOpen, false, 'No global trip modal opened over other tabs');
});

test('Cross-tab action: "Importar Planilhas" from Settings or elsewhere redirects to Histórico de Viagens', () => {
  let state: AppNavigationState = {
    activePage: 'settings',
    importModalOpen: false,
    tripModalOpen: false,
    editingTripId: null,
    notificationsOpen: false,
    schedulingInitialAction: null,
  };

  // User clicks "Abrir Central de Importação" in Settings
  state = handleNavigate(state, 'trips', { openModal: 'import' });

  assert.equal(state.activePage, 'trips', 'Redirected directly to Histórico de Viagens');
  assert.equal(state.importModalOpen, true, 'Import modal opened inside Histórico de Viagens');
  assert.equal(canRenderImportCenter(state), true, 'Authorized to render inside trips tab');
});

test('Closing import modal retains user in Histórico de Viagens', () => {
  let state: AppNavigationState = {
    activePage: 'trips',
    importModalOpen: true,
    tripModalOpen: false,
    editingTripId: null,
    notificationsOpen: false,
    schedulingInitialAction: null,
  };

  // User closes the modal
  state = { ...state, importModalOpen: false };

  assert.equal(state.activePage, 'trips', 'Remains in Histórico de Viagens');
  assert.equal(state.importModalOpen, false);
  assert.equal(canRenderImportCenter(state), false);
});
