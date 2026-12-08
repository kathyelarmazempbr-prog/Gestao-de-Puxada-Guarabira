import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { AlertCircle, Plus, Trash2, X } from 'lucide-react';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { api } from '../services/api.ts';
import type { Occurrence, OccurrenceType, Trip } from '../types.ts';
import { OCCURRENCE_TYPE_LABELS } from '../utils/analytics.ts';
import { formatDateTime } from './TripsHistoryPage.tsx';

interface OccurrencesPageProps {
  occurrences: Occurrence[];
  trips: Trip[];
  canCreate: boolean;
  canDelete: boolean;
  preselectedTrip: Trip | null;
  onClearPreselectedTrip: () => void;
  onChanged: () => void;
}

export function OccurrencesPage({
  occurrences,
  trips,
  canCreate,
  canDelete,
  preselectedTrip,
  onClearPreselectedTrip,
  onChanged,
}: OccurrencesPageProps) {
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [tripId, setTripId] = useState('');
  const [date, setDate] = useState('');
  const [type, setType] = useState<OccurrenceType>('ATRASO');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Occurrence | null>(null);

  useEffect(() => {
    if (preselectedTrip) {
      setTripId(preselectedTrip.id);
      setDate(new Date().toISOString().slice(0, 16));
      setType('ATRASO');
      setDescription('');
      setError(null);
      setModalOpen(true);
      onClearPreselectedTrip();
    }
  }, [preselectedTrip, onClearPreselectedTrip]);

  const filtered = occurrences.filter((o) => (typeFilter === 'ALL' ? true : o.type === typeFilter));

  function openNew() {
    setTripId(trips[0]?.id ?? '');
    const dt = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    setDate(
      `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(
        dt.getHours()
      )}:${pad(dt.getMinutes())}`
    );
    setType('ATRASO');
    setDescription('');
    setError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.createOccurrence({ tripId, date, type, description });
      setModalOpen(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar ocorrência.');
    } finally {
      setSaving(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    await api.deleteOccurrence(deleteTarget.id);
    setDeleteTarget(null);
    onChanged();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2">
        <div>
          <span className="text-[11px] font-bold text-amber-400 tracking-wider uppercase">Controle de Incidentes / Operações</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">Gestão de Ocorrências</h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            <span className="tabular-nums font-semibold text-slate-200">{filtered.length}</span> intercorrências registradas · Atrasos, falhas mecânicas e desvios operacionais
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label="Filtrar por tipo de ocorrência"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-xl bg-[#091122] border border-white/10 px-3.5 py-2 text-xs text-slate-100 focus:border-blue-400 focus:outline-none"
          >
            <option value="ALL" className="bg-[#08132B]">Todos os tipos</option>
            {(Object.keys(OCCURRENCE_TYPE_LABELS) as OccurrenceType[]).map((t) => (
              <option key={t} value={t} className="bg-[#08132B]">
                {OCCURRENCE_TYPE_LABELS[t]}
              </option>
            ))}
          </select>

          {canCreate && (
            <button
              type="button"
              disabled={trips.length === 0}
              onClick={openNew}
              title={trips.length === 0 ? 'Cadastre uma viagem primeiro' : undefined}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50 rounded-xl shadow-sm transition-all whitespace-nowrap cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Registrar Ocorrência
            </button>
          )}
        </div>
      </div>

      <div className="surface-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 px-5">Data</th>
                <th className="py-3.5 px-3">Viagem</th>
                <th className="py-3.5 px-3">Tipo</th>
                <th className="py-3.5 px-3">Motorista</th>
                <th className="py-3.5 px-3">Fábrica</th>
                <th className="py-3.5 px-3">Veículo</th>
                <th className="py-3.5 px-3">Descrição</th>
                <th className="py-3.5 px-3">Responsável</th>
                {canDelete && <th className="py-3.5 px-5 text-right">Ações</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={canDelete ? 9 : 8} className="py-12 text-center text-slate-400">
                    {trips.length === 0
                      ? 'Nenhuma viagem cadastrada ainda. Registre uma viagem para poder vincular ocorrências.'
                      : 'Nenhuma ocorrência registrada.'}
                  </td>
                </tr>
              ) : (
                filtered.map((occ) => (
                  <tr key={occ.id} className="hover:bg-blue-500/10 transition-colors">
                    <td className="py-3.5 px-5 font-mono text-slate-300 whitespace-nowrap">
                      {formatDateTime(occ.date)}
                    </td>
                    <td className="py-3.5 px-3 font-mono font-semibold text-white whitespace-nowrap">
                      #{occ.tripNumber}
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/35 text-amber-200 text-xs font-semibold">
                        <AlertCircle className="h-3 w-3" />
                        {OCCURRENCE_TYPE_LABELS[occ.type]}
                      </span>
                    </td>
                    <td className="py-3.5 px-3 text-slate-200">
                      {occ.driverCode} — {occ.driverName}
                    </td>
                    <td className="py-3.5 px-3 text-slate-200">
                      {occ.factoryCode} — {occ.factoryName}
                    </td>
                    <td className="py-3.5 px-3 font-mono text-cyan-300 font-medium">{occ.vehiclePlate}</td>
                    <td className="py-3.5 px-3 text-slate-200 max-w-md">{occ.description}</td>
                    <td className="py-3.5 px-3 text-slate-400">{occ.registeredByName}</td>
                    {canDelete && (
                      <td className="py-3.5 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(occ)}
                          aria-label={`Excluir ocorrência da viagem ${occ.tripNumber}`}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#020612]/75 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg surface-card rounded-2xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-blue-500/20 bg-gradient-to-r from-[#091533] via-[#0F2352] to-[#0A193D] text-white">
              <h3 className="text-base font-semibold text-white">Registrar Ocorrência em Viagem</h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Fechar janela de ocorrência"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              {error && (
                <div className="rounded-xl bg-rose-500/15 border border-rose-400/35 p-2.5 text-xs text-rose-200">
                  {error}
                </div>
              )}
              <div>
                <label htmlFor="occ-trip" className="block text-xs font-medium text-slate-200 mb-1">
                  Viagem *
                </label>
                <select
                  id="occ-trip"
                  required
                  value={tripId}
                  onChange={(e) => setTripId(e.target.value)}
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
                >
                  {trips.map((t) => (
                    <option key={t.id} value={t.id} className="bg-[#08132B]">
                      #{t.tripNumber} — {t.driverName} → {t.factoryName} ({t.vehiclePlate})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="occ-type" className="block text-xs font-medium text-slate-200 mb-1">
                    Tipo *
                  </label>
                  <select
                    id="occ-type"
                    required
                    value={type}
                    onChange={(e) => setType(e.target.value as OccurrenceType)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
                  >
                    {(Object.keys(OCCURRENCE_TYPE_LABELS) as OccurrenceType[]).map((t) => (
                      <option key={t} value={t} className="bg-[#08132B]">
                        {OCCURRENCE_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="occ-date" className="block text-xs font-medium text-slate-200 mb-1">
                    Data e hora *
                  </label>
                  <input
                    id="occ-date"
                    type="datetime-local"
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="occ-desc" className="block text-xs font-medium text-slate-200 mb-1">
                  Descrição detalhada *
                </label>
                <textarea
                  id="occ-desc"
                  required
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Descreva o ocorrido..."
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-200 bg-slate-800/80 border border-slate-700 hover:bg-slate-700/80 rounded-xl cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl cursor-pointer"
                >
                  {saving ? 'Salvando...' : 'Salvar Ocorrência'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Excluir ocorrência?"
        description="Esta ação removerá o registro desta ocorrência permanentemente."
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
