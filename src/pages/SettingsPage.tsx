import { useState } from 'react';
import type { FormEvent } from 'react';
import { CheckCircle, FileSpreadsheet, History, Pencil, Plus, Settings, Shield, Trash2, Users, XCircle } from 'lucide-react';
import { api } from '../services/api.ts';
import type { AuditLog, Driver, PlatformSettings, UserAccount, UserRole } from '../types.ts';
import { formatDateTime } from './TripsHistoryPage.tsx';

interface SettingsPageProps {
  currentUser: UserAccount;
  settings: PlatformSettings;
  users: UserAccount[];
  drivers: Driver[];
  auditLogs: AuditLog[];
  onChanged: () => void;
  onOpenImport?: () => void;
}

export function SettingsPage({
  currentUser,
  settings,
  users,
  drivers,
  auditLogs,
  onChanged,
  onOpenImport,
}: SettingsPageProps) {
  const isAdmin = currentUser.role === 'ADMINISTRADOR';
  const activeDrivers = drivers.filter((d) => d.status === 'ATIVO');

  // Settings form state
  const [companyName, setCompanyName] = useState(settings.companyName);
  const [baseCity, setBaseCity] = useState(settings.baseCity);
  const [targetTrips, setTargetTrips] = useState(String(settings.defaultTargetTripsPerDriverMonth));
  const [allowOperatorDelete, setAllowOperatorDelete] = useState(settings.allowOperatorDelete);
  const [requireGpsOnDriverEvents, setRequireGpsOnDriverEvents] = useState(
    Boolean(settings.requireGpsOnDriverEvents)
  );
  const [allowSimultaneousDriverTrips, setAllowSimultaneousDriverTrips] = useState(
    Boolean(settings.allowSimultaneousDriverTrips)
  );
  const [tripDelayAlertHours, setTripDelayAlertHours] = useState(
    String(settings.tripDelayAlertHours ?? 12)
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);

  // New user form
  const [newMatricula, setNewMatricula] = useState('');
  const [newName, setNewName] = useState('');
  const [newFuncao, setNewFuncao] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('OPERADOR');
  const [newDriverId, setNewDriverId] = useState(activeDrivers[0]?.id ?? '');
  const [newPassword, setNewPassword] = useState('');
  const [userError, setUserError] = useState<string | null>(null);
  const [savingUser, setSavingUser] = useState(false);

  const [editingUser, setEditingUser] = useState<UserAccount | null>(null);
  const [editMatricula, setEditMatricula] = useState('');
  const [editName, setEditName] = useState('');
  const [editFuncao, setEditFuncao] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('OPERADOR');
  const [editPassword, setEditPassword] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editDriverId, setEditDriverId] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deletingUser, setDeletingUser] = useState<UserAccount | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openEditModal(u: UserAccount) {
    setEditingUser(u);
    setEditMatricula(u.matricula);
    setEditName(u.name);
    setEditFuncao(u.funcao || '');
    setEditRole(u.role);
    setEditPassword('');
    setEditActive(u.active);
    setEditDriverId(u.driverId || activeDrivers[0]?.id || '');
    setUserError(null);
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editingUser) return;
    setSavingEdit(true);
    setUserError(null);
    try {
      if (!editMatricula.trim()) {
        throw new Error('A matrícula é obrigatória.');
      }
      if (editRole === 'MOTORISTA' && !editDriverId) {
        throw new Error('Selecione um motorista vinculado.');
      }
      await api.updateUser(editingUser.id, {
        matricula: editMatricula.trim().toUpperCase(),
        name: editName.trim(),
        funcao: editFuncao.trim() || undefined,
        role: editRole,
        active: editActive,
        password: editPassword ? editPassword : undefined,
        driverId: editRole === 'MOTORISTA' ? editDriverId : undefined,
      });
      setEditingUser(null);
      onChanged();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Erro ao atualizar usuário.');
    } finally {
      setSavingEdit(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deletingUser) return;
    setDeleting(true);
    setUserError(null);
    try {
      await api.deleteUser(deletingUser.id);
      setDeletingUser(null);
      onChanged();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Erro ao excluir usuário.');
    } finally {
      setDeleting(false);
    }
  }

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsMsg(null);
    try {
      await api.updateSettings({
        companyName,
        baseCity,
        defaultTargetTripsPerDriverMonth: Number(targetTrips) || 12,
        allowOperatorDelete,
        requireGpsOnDriverEvents,
        allowSimultaneousDriverTrips,
        tripDelayAlertHours: Math.max(1, Number(tripDelayAlertHours) || 12),
      });
      setSettingsMsg('Configurações salvas com sucesso.');
      onChanged();
    } catch (err) {
      setSettingsMsg(err instanceof Error ? err.message : 'Erro ao salvar configurações.');
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleCreateUser(e: FormEvent) {
    e.preventDefault();
    setSavingUser(true);
    setUserError(null);
    try {
      if (!newMatricula.trim()) {
        setUserError('A matrícula é obrigatória.');
        setSavingUser(false);
        return;
      }
      if (newRole === 'MOTORISTA' && !newDriverId) {
        setUserError('Selecione qual motorista cadastrado será vinculado a este acesso.');
        setSavingUser(false);
        return;
      }
      await api.createUser({
        matricula: newMatricula.trim().toUpperCase(),
        name: newName,
        funcao: newFuncao || undefined,
        role: newRole,
        password: newPassword,
        driverId: newRole === 'MOTORISTA' ? newDriverId : undefined,
      });
      setNewMatricula('');
      setNewName('');
      setNewFuncao('');
      setNewPassword('');
      onChanged();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Erro ao criar usuário.');
    } finally {
      setSavingUser(false);
    }
  }

  async function handleRoleChange(user: UserAccount, role: UserRole) {
    setUserError(null);
    try {
      const driverId =
        role === 'MOTORISTA' ? user.driverId || activeDrivers[0]?.id : undefined;
      await api.updateUser(user.id, { role, driverId });
      onChanged();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Erro ao atualizar perfil.');
    }
  }

  async function handleDriverLinkChange(user: UserAccount, driverId: string) {
    setUserError(null);
    try {
      await api.updateUser(user.id, { driverId });
      onChanged();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Erro ao vincular motorista.');
    }
  }

  async function handleToggleActive(user: UserAccount) {
    setUserError(null);
    try {
      await api.updateUser(user.id, { active: !user.active });
      onChanged();
    } catch (err) {
      setUserError(err instanceof Error ? err.message : 'Erro ao alterar status do usuário.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2">
        <div>
          <span className="text-[11px] font-bold text-blue-400 tracking-wider uppercase">Controle Operacional / Governança</span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">Configurações e Acessos</h2>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Parâmetros operacionais, regras do aplicativo do motorista, gestão de usuários e auditoria
          </p>
        </div>
      </div>

      {/* Platform Settings */}
      <section className="surface-card rounded-2xl p-6">
        <div className="flex items-center gap-2 mb-4">
          <Settings className="h-4 w-4 text-cyan-400" />
          <h3 className="text-base font-bold text-white">Parâmetros da Plataforma e Tempo Real</h3>
        </div>

        <form onSubmit={saveSettings} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="cfg-company" className="block text-xs font-medium text-slate-200 mb-1">
              Nome da operação
            </label>
            <input
              id="cfg-company"
              type="text"
              disabled={!isAdmin}
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 disabled:opacity-60 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="cfg-city" className="block text-xs font-medium text-slate-200 mb-1">
              Base operacional
            </label>
            <input
              id="cfg-city"
              type="text"
              disabled={!isAdmin}
              value={baseCity}
              onChange={(e) => setBaseCity(e.target.value)}
              className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 disabled:opacity-60 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="cfg-target" className="block text-xs font-medium text-slate-200 mb-1">
              Meta mensal de referência por motorista
            </label>
            <input
              id="cfg-target"
              type="number"
              min={1}
              max={200}
              disabled={!isAdmin}
              value={targetTrips}
              onChange={(e) => setTargetTrips(e.target.value)}
              className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 disabled:opacity-60 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="cfg-delay" className="block text-xs font-medium text-slate-200 mb-1">
              Alerta de viagem atrasada ao vivo (horas)
            </label>
            <input
              id="cfg-delay"
              type="number"
              min={1}
              max={168}
              disabled={!isAdmin}
              value={tripDelayAlertHours}
              onChange={(e) => setTripDelayAlertHours(e.target.value)}
              className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 disabled:opacity-60 focus:border-cyan-400 focus:outline-none"
            />
          </div>

          <div className="sm:col-span-2 grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
            <label className="inline-flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer rounded-xl bg-[#060E23] border border-blue-500/20 px-3.5 py-3">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={allowOperatorDelete}
                onChange={(e) => setAllowOperatorDelete(e.target.checked)}
                className="h-4 w-4 rounded border-blue-500/40 bg-[#060E23] text-cyan-400"
              />
              Permitir que OPERADOR exclua viagens
            </label>

            <label className="inline-flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer rounded-xl bg-[#060E23] border border-blue-500/20 px-3.5 py-3">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={requireGpsOnDriverEvents}
                onChange={(e) => setRequireGpsOnDriverEvents(e.target.checked)}
                className="h-4 w-4 rounded border-blue-500/40 bg-[#060E23] text-cyan-400"
              />
              Exigir GPS nos registros do motorista
            </label>

            <label className="inline-flex items-center gap-2.5 text-xs text-slate-200 cursor-pointer rounded-xl bg-[#060E23] border border-blue-500/20 px-3.5 py-3">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={allowSimultaneousDriverTrips}
                onChange={(e) => setAllowSimultaneousDriverTrips(e.target.checked)}
                className="h-4 w-4 rounded border-blue-500/40 bg-[#060E23] text-cyan-400"
              />
              Permitir viagens simultâneas por motorista
            </label>
          </div>

          {isAdmin && (
            <div className="sm:col-span-2 flex items-center justify-between pt-2">
              <span className="text-xs font-medium text-cyan-300">{settingsMsg}</span>
              <button
                type="submit"
                disabled={savingSettings}
                className="px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl shadow-md shadow-blue-950/40 cursor-pointer"
              >
                {savingSettings ? 'Salvando...' : 'Salvar Configurações'}
              </button>
            </div>
          )}
        </form>
      </section>

      {/* Admin-Only Spreadsheet Import Card */}
      {isAdmin && onOpenImport && (
        <section className="surface-card rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-cyan-500/25">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-cyan-400" />
              <h3 className="text-base font-bold text-white">
                Central de Importação de Planilhas (Administrador)
              </h3>
            </div>
            <p className="text-xs text-slate-300 max-w-2xl">
              Importe uma ou várias planilhas históricas (.xlsx, .xls ou .csv no padrão DADOS / INPUTS) com consolidação automática em Histórico de Viagens, Geral e Indicadores. Registros com campos incompletos recebem alerta não bloqueante para revisão posterior.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenImport}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl shadow-md shadow-blue-950/40 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Abrir Central de Importação
          </button>
        </section>
      )}

      {/* User Management (Admin Only) */}
      {isAdmin ? (
        <section className="surface-card rounded-2xl p-6 space-y-5">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-cyan-400" />
            <h3 className="text-base font-bold text-white">Usuários e Perfis de Acesso</h3>
          </div>

          {userError && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-400/35 px-3.5 py-2.5 text-xs text-rose-200">
              {userError}
            </div>
          )}

          <form
            onSubmit={handleCreateUser}
            className={`grid grid-cols-1 sm:grid-cols-2 ${
              newRole === 'MOTORISTA' ? 'lg:grid-cols-7' : 'lg:grid-cols-6'
            } gap-3 items-end`}
          >
            <div>
              <label htmlFor="u-matricula" className="block text-xs font-medium text-slate-200 mb-1">
                Matrícula *
              </label>
              <input
                id="u-matricula"
                type="text"
                required
                value={newMatricula}
                onChange={(e) => setNewMatricula(e.target.value.toUpperCase())}
                placeholder="Ex.: 9013"
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="u-name" className="block text-xs font-medium text-slate-200 mb-1">
                Nome *
              </label>
              <input
                id="u-name"
                type="text"
                required
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Nome completo"
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="u-funcao" className="block text-xs font-medium text-slate-200 mb-1">
                Função
              </label>
              <input
                id="u-funcao"
                type="text"
                value={newFuncao}
                onChange={(e) => setNewFuncao(e.target.value)}
                placeholder="Ex.: Supervisor"
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="u-role" className="block text-xs font-medium text-slate-200 mb-1">
                Perfil *
              </label>
              <select
                id="u-role"
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
              >
                <option value="ADMINISTRADOR" className="bg-[#08132B]">ADMINISTRADOR</option>
                <option value="SUPERVISOR" className="bg-[#08132B]">SUPERVISOR</option>
                <option value="OPERADOR" className="bg-[#08132B]">OPERADOR</option>
                <option value="CONSULTA" className="bg-[#08132B]">CONSULTA</option>
                <option value="MOTORISTA" className="bg-[#08132B]">MOTORISTA</option>
              </select>
            </div>
            {newRole === 'MOTORISTA' && (
              <div>
                <label htmlFor="u-driver" className="block text-xs font-medium text-slate-200 mb-1">
                  Motorista *
                </label>
                <select
                  id="u-driver"
                  required
                  value={newDriverId}
                  onChange={(e) => setNewDriverId(e.target.value)}
                  className="w-full rounded-xl bg-[#060E23] border border-cyan-400/35 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                >
                  {activeDrivers.map((d) => (
                    <option key={d.id} value={d.id} className="bg-[#08132B]">
                      {d.code} — {d.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label htmlFor="u-pass" className="block text-xs font-medium text-slate-200 mb-1">
                Senha *
              </label>
              <input
                id="u-pass"
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Mín. 6 chars"
                className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={savingUser}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl shadow-md shadow-blue-950/40 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {savingUser ? 'Criando...' : 'Adicionar'}
            </button>
          </form>

          <div className="overflow-x-auto border-t border-blue-500/15 pt-4">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-blue-500/15 text-slate-400 text-[11px] font-semibold uppercase tracking-wider">
                  <th className="py-2.5 px-3">Matrícula</th>
                  <th className="py-2.5 px-3">Nome</th>
                  <th className="py-2.5 px-3">Função</th>
                  <th className="py-2.5 px-3">Perfil</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Último Acesso</th>
                  <th className="py-2.5 px-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-blue-500/10">
                    <td className="py-3 px-3 font-mono font-bold text-cyan-300">{u.matricula}</td>
                    <td className="py-3 px-3 font-semibold text-white">{u.name}</td>
                    <td className="py-3 px-3 text-slate-300">{u.funcao || '—'}</td>
                    <td className="py-3 px-3">
                      <select
                        aria-label={`Perfil de ${u.name}`}
                        value={u.role}
                        onChange={(e) => handleRoleChange(u, e.target.value as UserRole)}
                        className="rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-1 text-xs text-slate-100"
                      >
                        <option value="ADMINISTRADOR" className="bg-[#08132B]">ADMINISTRADOR</option>
                        <option value="SUPERVISOR" className="bg-[#08132B]">SUPERVISOR</option>
                        <option value="OPERADOR" className="bg-[#08132B]">OPERADOR</option>
                        <option value="CONSULTA" className="bg-[#08132B]">CONSULTA</option>
                        <option value="MOTORISTA" className="bg-[#08132B]">MOTORISTA</option>
                      </select>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-md border text-xs font-medium ${
                          u.active
                            ? 'text-cyan-200 bg-cyan-500/18 border-cyan-400/35'
                            : 'text-rose-200 bg-rose-500/18 border-rose-400/35'
                        }`}
                      >
                        {u.active ? 'Ativo' : 'Inativo'}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-400">
                      {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : 'Nunca'}
                    </td>
                    <td className="py-3 px-3 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditModal(u)}
                          title="Editar Perfil"
                          className="p-1.5 rounded-lg bg-blue-600/20 hover:bg-blue-600/40 text-cyan-300 transition-colors cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleActive(u)}
                          title={u.active ? 'Desativar Usuário' : 'Reativar Usuário'}
                          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                            u.active
                              ? 'bg-amber-500/20 hover:bg-amber-500/40 text-amber-300'
                              : 'bg-cyan-500/20 hover:bg-cyan-500/40 text-cyan-300'
                          }`}
                        >
                          {u.active ? <XCircle className="h-3.5 w-3.5" /> : <CheckCircle className="h-3.5 w-3.5" />}
                        </button>
                        <button
                          type="button"
                          disabled={currentUser.id === u.id}
                          onClick={() => setDeletingUser(u)}
                          title={currentUser.id === u.id ? 'Você não pode excluir seu próprio usuário' : 'Excluir Perfil'}
                          className="p-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/40 text-rose-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Edit User Modal */}
          {editingUser && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
              <div className="surface-card w-full max-w-lg rounded-2xl border border-blue-500/30 p-6 space-y-4 shadow-2xl">
                <div className="flex items-center justify-between border-b border-blue-500/15 pb-3">
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <Pencil className="h-4 w-4 text-cyan-400" />
                    Editar Perfil de Usuário
                  </h3>
                  <button
                    type="button"
                    onClick={() => setEditingUser(null)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                  >
                    ✕
                  </button>
                </div>

                <form onSubmit={handleSaveEdit} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-200 mb-1">Matrícula *</label>
                      <input
                        type="text"
                        required
                        value={editMatricula}
                        onChange={(e) => setEditMatricula(e.target.value.toUpperCase())}
                        className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-200 mb-1">Nome *</label>
                      <input
                        type="text"
                        required
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-200 mb-1">Função</label>
                      <input
                        type="text"
                        value={editFuncao}
                        onChange={(e) => setEditFuncao(e.target.value)}
                        className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-200 mb-1">Perfil *</label>
                      <select
                        value={editRole}
                        onChange={(e) => setEditRole(e.target.value as UserRole)}
                        className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                      >
                        <option value="ADMINISTRADOR">ADMINISTRADOR</option>
                        <option value="SUPERVISOR">SUPERVISOR</option>
                        <option value="OPERADOR">OPERADOR</option>
                        <option value="CONSULTA">CONSULTA</option>
                        <option value="MOTORISTA">MOTORISTA</option>
                      </select>
                    </div>
                    {editRole === 'MOTORISTA' && (
                      <div className="sm:col-span-2">
                        <label className="block text-xs font-medium text-slate-200 mb-1">Motorista Vinculado *</label>
                        <select
                          value={editDriverId}
                          onChange={(e) => setEditDriverId(e.target.value)}
                          className="w-full rounded-xl bg-[#060E23] border border-cyan-400/35 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                        >
                          {activeDrivers.map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.code} — {d.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-slate-200 mb-1">Nova Senha (opcional)</label>
                      <input
                        type="password"
                        placeholder="Deixe em branco para manter"
                        value={editPassword}
                        onChange={(e) => setEditPassword(e.target.value)}
                        className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100 focus:border-cyan-400 focus:outline-none"
                      />
                    </div>
                    <div className="sm:col-span-2 flex items-center gap-2 pt-2">
                      <input
                        type="checkbox"
                        id="edit-active-chk"
                        checked={editActive}
                        onChange={(e) => setEditActive(e.target.checked)}
                        className="h-4 w-4 rounded border-blue-500/40 bg-[#060E23] text-cyan-400"
                      />
                      <label htmlFor="edit-active-chk" className="text-xs font-medium text-slate-200 cursor-pointer">
                        Usuário Ativo (com permissão de acesso)
                      </label>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-blue-500/15">
                    <button
                      type="button"
                      onClick={() => setEditingUser(null)}
                      className="px-4 py-2 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-xl cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="px-4 py-2 text-xs font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] rounded-xl shadow-md cursor-pointer"
                    >
                      {savingEdit ? 'Salvando...' : 'Salvar Alterações'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}

          {/* Delete Confirmation Modal */}
          {deletingUser && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
              <div className="surface-card w-full max-w-md rounded-2xl border border-rose-500/30 p-6 space-y-4 shadow-2xl">
                <div className="flex items-center gap-3 text-rose-400">
                  <Trash2 className="h-6 w-6" />
                  <h3 className="text-base font-bold text-white">Confirmar Exclusão de Usuário</h3>
                </div>
                <p className="text-xs text-slate-300">
                  Tem certeza que deseja excluir permanentemente o acesso do usuário <strong className="text-white">{deletingUser.name}</strong> (Matrícula: <strong className="text-cyan-300 font-mono">{deletingUser.matricula}</strong>)?
                </p>
                <p className="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-2.5">
                  Atenção: Os dados operacionais (viagens, ocorrências, folgas e histórico) serão rigorosamente preservados. Apenas o perfil e as credenciais de acesso serão removidos.
                </p>
                <div className="flex items-center justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setDeletingUser(null)}
                    className="px-4 py-2 text-xs font-semibold text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-xl cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleConfirmDelete}
                    className="px-4 py-2 text-xs font-semibold text-white bg-rose-600 hover:bg-rose-500 rounded-xl shadow-md shadow-rose-950/40 cursor-pointer"
                  >
                    {deleting ? 'Excluindo...' : 'Confirmar Exclusão'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>
      ) : (
        <section className="surface-card rounded-2xl p-6 flex items-center gap-3 text-xs text-slate-300">
          <Shield className="h-4 w-4 text-cyan-400 shrink-0" />
          <span>
            Seu perfil atual é <strong className="text-white">{currentUser.role}</strong>. A gestão de usuários e parâmetros globais é restrita a administradores.
          </span>
        </section>
      )}

      {/* Audit Logs */}
      <section className="surface-card rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-blue-500/15 flex items-center gap-2">
          <History className="h-4 w-4 text-cyan-400" />
          <h3 className="text-base font-bold text-white">
            Histórico de Alterações (Auditoria)
          </h3>
        </div>
        <div className="overflow-x-auto max-h-80 overflow-y-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-blue-500/15 bg-[#060E23]/90 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <th className="py-3 px-5">Data/Hora</th>
                <th className="py-3 px-3">Usuário</th>
                <th className="py-3 px-3">Ação</th>
                <th className="py-3 px-5">Descrição</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-8 text-center text-slate-400">
                    Nenhum evento registrado ainda.
                  </td>
                </tr>
              ) : (
                auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-blue-500/10">
                    <td className="py-3 px-5 font-mono text-slate-400 whitespace-nowrap">
                      {formatDateTime(log.createdAt)}
                    </td>
                    <td className="py-3 px-3 font-medium text-slate-100 whitespace-nowrap">
                      {log.performedByName}
                    </td>
                    <td className="py-3 px-3 font-mono font-semibold text-cyan-300 whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-3 px-5 text-slate-300">{log.summary}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
