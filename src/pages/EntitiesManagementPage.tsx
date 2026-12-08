import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { Edit3, Plus, Power, Search, X } from 'lucide-react';
import { EntityStatusBadge } from '../components/StatusBadge.tsx';
import { api } from '../services/api.ts';
import type { Driver, EntityStatus, Factory, Trip, Vehicle } from '../types.ts';
import {
  computeDriverPerformance,
  computeFactoryAnalysis,
  computeVehicleAnalysis,
  formatDurationHours,
  NOT_INFORMED_LABEL,
} from '../utils/analytics.ts';
import { formatDateTime } from './TripsHistoryPage.tsx';

// === DRIVERS MANAGEMENT ===
export function DriversManagementPage({
  drivers,
  trips,
  factories,
  vehicles,
  canManage,
  onChanged,
  onOpenProfile,
}: {
  drivers: Driver[];
  trips: Trip[];
  factories: Factory[];
  vehicles: Vehicle[];
  canManage: boolean;
  onChanged: () => void;
  onOpenProfile: (driverId: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Driver | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<EntityStatus>('ATIVO');
  const [avatarUrl, setAvatarUrl] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stats = useMemo(
    () => computeDriverPerformance(drivers, trips, factories, vehicles, { preset: 'all' }),
    [drivers, trips, factories, vehicles]
  );

  const filtered = stats.filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return s.driver.name.toLowerCase().includes(q) || s.driver.code.toLowerCase().includes(q);
  });

  function openNew() {
    setEditing(null);
    setCode('');
    setName('');
    setNotes('');
    setStatus('ATIVO');
    setAvatarUrl('');
    setError(null);
    setModalOpen(true);
  }

  function openEdit(d: Driver) {
    setEditing(d);
    setCode(d.code);
    setName(d.name);
    setNotes(d.notes ?? '');
    setStatus(d.status);
    setAvatarUrl(d.avatarUrl ?? '');
    setError(null);
    setModalOpen(true);
  }

  async function handleAvatarSelect(file: File | undefined) {
    if (!file) return;
    if (file.size > 2_000_000) {
      setError('A imagem deve ter no máximo 2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 256;
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          setAvatarUrl(canvas.toDataURL('image/jpeg', 0.78));
          setError(null);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await api.updateDriver(editing.id, {
          code,
          name,
          status,
          notes,
          avatarUrl: avatarUrl || null,
        });
      } else {
        await api.createDriver({
          code,
          name,
          status,
          notes,
          avatarUrl: avatarUrl || undefined,
        });
      }
      setModalOpen(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar motorista.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(d: Driver) {
    try {
      await api.updateDriver(d.id, { status: d.status === 'ATIVO' ? 'INATIVO' : 'ATIVO' });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar status.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2">
        <div>
          <span className="text-[11px] font-bold text-blue-400 tracking-wider uppercase">Cadastros Operacionais / Equipe</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">Cadastro de Motoristas</h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            <span className="tabular-nums font-semibold text-slate-200">{drivers.length}</span> motoristas cadastrados · Pesquise por nome ou código funcional
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Pesquisar motorista ou código..."
              aria-label="Pesquisar motoristas"
              className="rounded-xl bg-[#091122] border border-white/10 pl-9 pr-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-blue-400 focus:outline-none"
            />
          </div>
          {canManage && (
            <button
              type="button"
              onClick={openNew}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-xl shadow-sm transition-all whitespace-nowrap cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Novo Motorista
            </button>
          )}
        </div>
      </div>

      <div className="surface-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 px-5">Código</th>
                <th className="py-3.5 px-3">Nome</th>
                <th className="py-3.5 px-3">Status</th>
                <th className="py-3.5 px-3 text-right">Total</th>
                <th className="py-3.5 px-3 text-right">Mês</th>
                <th className="py-3.5 px-3 text-right">Ano</th>
                <th className="py-3.5 px-3 text-right">Duração Média</th>
                <th className="py-3.5 px-3">Última Viagem</th>
                <th className="py-3.5 px-5 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10 text-xs">
              {filtered.map((s) => (
                <tr key={s.driver.id} className="hover:bg-blue-500/10 transition-colors">
                  <td className="py-3.5 px-5 font-mono font-semibold text-cyan-300">{s.driver.code}</td>
                  <td className="py-3.5 px-3 font-semibold text-white">
                    <div className="flex items-center gap-2">
                      {s.driver.avatarUrl && (
                        <img
                          src={s.driver.avatarUrl}
                          alt={s.driver.name}
                          className="h-6 w-6 rounded-full object-cover border border-cyan-400/40 shrink-0"
                        />
                      )}
                      <span>{s.driver.name}</span>
                    </div>
                  </td>
                  <td className="py-3.5 px-3">
                    <EntityStatusBadge status={s.driver.status} />
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-bold text-white">
                    {s.totalTripsAllTime}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono text-slate-300">{s.tripsThisMonth}</td>
                  <td className="py-3.5 px-3 text-right font-mono text-slate-300">{s.tripsThisYear}</td>
                  <td className="py-3.5 px-3 text-right font-mono text-slate-300">
                    {formatDurationHours(s.avgDurationHours)}
                  </td>
                  <td className="py-3.5 px-3 font-mono text-slate-400">
                    {s.lastTrip ? `#${s.lastTrip.tripNumber} · ${formatDateTime(s.lastTrip.departureDate)}` : NOT_INFORMED_LABEL}
                  </td>
                  <td className="py-3.5 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenProfile(s.driver.id)}
                        className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                      >
                        Ficha
                      </button>
                      {canManage && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEdit(s.driver)}
                            aria-label={`Editar motorista ${s.driver.name}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-blue-500/20 cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleStatus(s.driver)}
                            aria-label={`${s.driver.status === 'ATIVO' ? 'Desativar' : 'Ativar'} motorista ${s.driver.name}`}
                            title={s.driver.status === 'ATIVO' ? 'Desativar' : 'Ativar'}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <SimpleModal
          title={editing ? `Editar Motorista (${editing.code})` : 'Cadastrar Novo Motorista'}
          onClose={() => setModalOpen(false)}
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-400/35 p-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="drv-code" className="block text-xs font-medium text-slate-200 mb-1">
                  Código *
                </label>
                <input
                  id="drv-code"
                  type="text"
                  required
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Ex.: G1120"
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="drv-status" className="block text-xs font-medium text-slate-200 mb-1">
                  Status
                </label>
                <select
                  id="drv-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as EntityStatus)}
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
                >
                  <option value="ATIVO" className="bg-[#08132B]">Ativo</option>
                  <option value="INATIVO" className="bg-[#08132B]">Inativo</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="drv-name" className="block text-xs font-medium text-slate-200 mb-1">
                Nome completo *
              </label>
              <input
                id="drv-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="drv-notes" className="block text-xs font-medium text-slate-200 mb-1">
                Observações
              </label>
              <textarea
                id="drv-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-between gap-3 rounded-xl bg-[#060E23] border border-blue-500/20 px-3 py-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt="Foto do motorista"
                    className="h-9 w-9 rounded-full object-cover border border-cyan-400/40 shrink-0"
                  />
                ) : (
                  <div className="h-9 w-9 rounded-full bg-blue-500/20 border border-blue-400/30 flex items-center justify-center text-[11px] font-bold text-cyan-200 shrink-0">
                    Foto
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-200 truncate">Foto do perfil (opcional)</p>
                  <p className="text-[11px] text-slate-400 truncate">Exibida no aplicativo do motorista</p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {avatarUrl && (
                  <button
                    type="button"
                    onClick={() => setAvatarUrl('')}
                    className="text-[11px] text-rose-300 hover:underline cursor-pointer"
                  >
                    Remover
                  </button>
                )}
                <label className="px-2.5 py-1.5 rounded-lg bg-blue-500/20 border border-blue-400/30 text-[11px] font-semibold text-cyan-200 cursor-pointer">
                  Escolher
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={(e) => handleAvatarSelect(e.target.files?.[0])}
                  />
                </label>
              </div>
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
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </form>
        </SimpleModal>
      )}
    </div>
  );
}

// === FACTORIES MANAGEMENT ===
export function FactoriesManagementPage({
  factories,
  trips,
  canManage,
  onChanged,
  onOpenAnalysis,
}: {
  factories: Factory[];
  trips: Trip[];
  canManage: boolean;
  onChanged: () => void;
  onOpenAnalysis: (factoryId: string) => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Factory | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [uf, setUf] = useState('');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<EntityStatus>('ATIVO');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const analyses = useMemo(
    () => computeFactoryAnalysis(factories, trips, { preset: 'all' }),
    [factories, trips]
  );

  function openNew() {
    setEditing(null);
    setCode('');
    setName('');
    setUf('');
    setNotes('');
    setStatus('ATIVO');
    setError(null);
    setModalOpen(true);
  }

  function openEdit(f: Factory) {
    setEditing(f);
    setCode(f.code);
    setName(f.name);
    setUf(f.uf);
    setNotes(f.notes ?? '');
    setStatus(f.status);
    setError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await api.updateFactory(editing.id, { name, uf, status, notes });
      } else {
        await api.createFactory({ code, name, uf, status, notes });
      }
      setModalOpen(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar fábrica.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(f: Factory) {
    await api.updateFactory(f.id, { status: f.status === 'ATIVO' ? 'INATIVO' : 'ATIVO' });
    onChanged();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2">
        <div>
          <span className="text-[11px] font-bold text-blue-400 tracking-wider uppercase">Cadastros Operacionais / Destinos</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">Cadastro de Fábricas</h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            <span className="tabular-nums font-semibold text-slate-200">{factories.length}</span> unidades industriais com relacionamento por código original
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-xl shadow-sm transition-all whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Nova Fábrica
          </button>
        )}
      </div>

      <div className="surface-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 px-5">Código</th>
                <th className="py-3.5 px-3">Fábrica</th>
                <th className="py-3.5 px-3">Estado</th>
                <th className="py-3.5 px-3">Status</th>
                <th className="py-3.5 px-3 text-right">Viagens</th>
                <th className="py-3.5 px-3">Observações</th>
                <th className="py-3.5 px-5 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10 text-xs">
              {analyses.map((a) => (
                <tr key={a.factory.id} className="hover:bg-blue-500/10 transition-colors">
                  <td className="py-3.5 px-5 font-mono font-semibold text-cyan-300">{a.factory.code}</td>
                  <td className="py-3.5 px-3 font-semibold text-white">{a.factory.name}</td>
                  <td className="py-3.5 px-3 font-mono text-slate-300">{a.factory.uf}</td>
                  <td className="py-3.5 px-3">
                    <EntityStatusBadge status={a.factory.status} />
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-bold text-white">
                    {a.totalTripsAllTime}
                  </td>
                  <td className="py-3.5 px-3 text-slate-400 max-w-xs truncate">
                    {a.factory.notes || '—'}
                  </td>
                  <td className="py-3.5 px-5 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenAnalysis(a.factory.id)}
                        className="text-xs font-semibold text-cyan-300 hover:text-cyan-200 cursor-pointer"
                      >
                        Análise
                      </button>
                      {canManage && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEdit(a.factory)}
                            aria-label={`Editar fábrica ${a.factory.name}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-blue-500/20 cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleStatus(a.factory)}
                            aria-label={`${a.factory.status === 'ATIVO' ? 'Desativar' : 'Ativar'} fábrica ${a.factory.name}`}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <SimpleModal
          title={editing ? `Editar Fábrica (${editing.code})` : 'Cadastrar Nova Fábrica'}
          onClose={() => setModalOpen(false)}
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-400/35 p-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="fac-code" className="block text-xs font-medium text-slate-200 mb-1">
                  Código (ID) *
                </label>
                <input
                  id="fac-code"
                  type="text"
                  required
                  disabled={Boolean(editing)}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Ex.: 950"
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 disabled:opacity-60 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="fac-uf" className="block text-xs font-medium text-slate-200 mb-1">
                  UF *
                </label>
                <input
                  id="fac-uf"
                  type="text"
                  required
                  maxLength={2}
                  value={uf}
                  onChange={(e) => setUf(e.target.value.toUpperCase())}
                  placeholder="PE"
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="fac-status" className="block text-xs font-medium text-slate-200 mb-1">
                  Status
                </label>
                <select
                  id="fac-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as EntityStatus)}
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
                >
                  <option value="ATIVO" className="bg-[#08132B]">Ativo</option>
                  <option value="INATIVO" className="bg-[#08132B]">Inativo</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="fac-name" className="block text-xs font-medium text-slate-200 mb-1">
                Nome da fábrica *
              </label>
              <input
                id="fac-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="fac-notes" className="block text-xs font-medium text-slate-200 mb-1">
                Observações
              </label>
              <textarea
                id="fac-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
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
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </form>
        </SimpleModal>
      )}
    </div>
  );
}

// === VEHICLES MANAGEMENT ===
export function VehiclesManagementPage({
  vehicles,
  trips,
  canManage,
  onChanged,
}: {
  vehicles: Vehicle[];
  trips: Trip[];
  canManage: boolean;
  onChanged: () => void;
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Vehicle | null>(null);
  const [plate, setPlate] = useState('');
  const [model, setModel] = useState('Carreta Rodoviária');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState<EntityStatus>('ATIVO');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const analyses = useMemo(
    () => computeVehicleAnalysis(vehicles, trips, { preset: 'all' }),
    [vehicles, trips]
  );

  function openNew() {
    setEditing(null);
    setPlate('');
    setModel('Carreta Rodoviária');
    setNotes('');
    setStatus('ATIVO');
    setError(null);
    setModalOpen(true);
  }

  function openEdit(v: Vehicle) {
    setEditing(v);
    setPlate(v.plate);
    setModel(v.model ?? '');
    setNotes(v.notes ?? '');
    setStatus(v.status);
    setError(null);
    setModalOpen(true);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      if (editing) {
        await api.updateVehicle(editing.id, { plate, model, status, notes });
      } else {
        await api.createVehicle({ plate, model, status, notes });
      }
      setModalOpen(false);
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar veículo.');
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(v: Vehicle) {
    await api.updateVehicle(v.id, { status: v.status === 'ATIVO' ? 'INATIVO' : 'ATIVO' });
    onChanged();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2">
        <div>
          <span className="text-[11px] font-bold text-blue-400 tracking-wider uppercase">Cadastros Operacionais / Frota</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">Cadastro de Veículos</h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            <span className="tabular-nums font-semibold text-slate-200">{vehicles.length}</span> carretas e composições ativas na frota
          </p>
        </div>
        {canManage && (
          <button
            type="button"
            onClick={openNew}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-xl shadow-sm transition-all whitespace-nowrap cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            Novo Veículo
          </button>
        )}
      </div>

      <div className="surface-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3.5 px-5">Placa</th>
                <th className="py-3.5 px-3">Tipo / Modelo</th>
                <th className="py-3.5 px-3">Status</th>
                <th className="py-3.5 px-3">Cadastro</th>
                <th className="py-3.5 px-3 text-right">Total Viagens</th>
                <th className="py-3.5 px-3 text-right">No Mês</th>
                <th className="py-3.5 px-3">Última Viagem</th>
                <th className="py-3.5 px-5 text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10 text-xs">
              {analyses.map((a) => (
                <tr key={a.vehicle.id} className="hover:bg-blue-500/10 transition-colors">
                  <td className="py-3.5 px-5 font-mono font-bold text-cyan-300">{a.vehicle.plate}</td>
                  <td className="py-3.5 px-3 text-slate-200">{a.vehicle.model || 'Carreta'}</td>
                  <td className="py-3.5 px-3">
                    <EntityStatusBadge status={a.vehicle.status} />
                  </td>
                  <td className="py-3.5 px-3 font-mono text-slate-400">
                    {new Date(a.vehicle.createdAt).toLocaleDateString('pt-BR')}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono font-bold text-white">
                    {a.totalTripsAllTime}
                  </td>
                  <td className="py-3.5 px-3 text-right font-mono text-slate-300">{a.tripsThisMonth}</td>
                  <td className="py-3.5 px-3 font-mono text-slate-400">
                    {a.lastTrip ? `#${a.lastTrip.tripNumber}` : NOT_INFORMED_LABEL}
                  </td>
                  <td className="py-3.5 px-5 text-right whitespace-nowrap">
                    {canManage && (
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEdit(a.vehicle)}
                          aria-label={`Editar veículo ${a.vehicle.plate}`}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-300 hover:bg-blue-500/20 cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleStatus(a.vehicle)}
                          aria-label={`${a.vehicle.status === 'ATIVO' ? 'Desativar' : 'Ativar'} veículo ${a.vehicle.plate}`}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-amber-300 hover:bg-amber-500/15 cursor-pointer"
                        >
                          <Power className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {modalOpen && (
        <SimpleModal
          title={editing ? `Editar Veículo (${editing.plate})` : 'Cadastrar Novo Veículo'}
          onClose={() => setModalOpen(false)}
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="rounded-xl bg-rose-500/15 border border-rose-400/35 p-2.5 text-xs text-rose-200">
                {error}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="veh-plate" className="block text-xs font-medium text-slate-200 mb-1">
                  Placa *
                </label>
                <input
                  id="veh-plate"
                  type="text"
                  required
                  value={plate}
                  onChange={(e) => setPlate(e.target.value.toUpperCase())}
                  placeholder="Ex.: RLT5J54"
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="veh-status" className="block text-xs font-medium text-slate-200 mb-1">
                  Status
                </label>
                <select
                  id="veh-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value as EntityStatus)}
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
                >
                  <option value="ATIVO" className="bg-[#08132B]">Ativo</option>
                  <option value="INATIVO" className="bg-[#08132B]">Inativo</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="veh-model" className="block text-xs font-medium text-slate-200 mb-1">
                Descrição / Modelo
              </label>
              <input
                id="veh-model"
                type="text"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="veh-notes" className="block text-xs font-medium text-slate-200 mb-1">
                Observações
              </label>
              <textarea
                id="veh-notes"
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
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
                {saving ? 'Salvando...' : 'Salvar'}
              </button>
            </div>
          </form>
        </SimpleModal>
      )}
    </div>
  );
}

function SimpleModal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#020612]/75 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-lg surface-card rounded-2xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-blue-500/20 bg-gradient-to-r from-[#091533] via-[#0F2352] to-[#0A193D] text-white">
          <h3 className="text-base font-semibold text-white">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar janela"
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}
