import { useMemo, useState } from 'react';
import type { ClipboardEvent, FormEvent } from 'react';
import {
  Camera,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Plus,
  Receipt,
  Search,
  Trash2,
  Utensils,
  X,
} from 'lucide-react';
import { api } from '../services/api.ts';
import { mirrorMealToFirestore } from '../services/firestoreSync.ts';
import { uploadTripImage } from '../services/storage.ts';
import type {
  Driver,
  MealRecord,
  MealType,
  Trip,
  UserRole,
} from '../types.ts';
import { exportToCsv, exportToExcel, exportToPdf } from '../utils/export.ts';
import {
  computeMealAnalytics,
  DATA_ORIGIN_META,
  MEAL_TYPE_LABELS,
} from '../utils/logisticsModules.ts';

interface MealsPageProps {
  mealExpenses: MealRecord[];
  drivers: Driver[];
  trips: Trip[];
  userRole: UserRole;
  onRefreshData: () => Promise<void>;
}

type MealTab = 'LIST' | 'BY_DRIVER' | 'BY_TRIP' | 'BY_MONTH' | 'BY_TYPE';

function formatCurrency(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'R$ 0,00';
  return val.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

export function MealsPage({
  mealExpenses,
  drivers,
  trips,
  userRole,
  onRefreshData,
}: MealsPageProps) {
  const canWrite = userRole === 'ADMINISTRADOR' || userRole === 'SUPERVISOR' || userRole === 'OPERADOR';
  const canDelete = userRole === 'ADMINISTRADOR' || userRole === 'SUPERVISOR';

  const [tab, setTab] = useState<MealTab>('LIST');
  const [driverFilter, setDriverFilter] = useState('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | MealType>('ALL');
  const [monthFilter, setMonthFilter] = useState('ALL');
  const [searchTerm, setSearchTerm] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [formDriverId, setFormDriverId] = useState('');
  const [formTripId, setFormTripId] = useState('');
  const [formDate, setFormDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [formMealType, setFormMealType] = useState<MealType>('ALMOCO');
  const [formAmount, setFormAmount] = useState('');
  const [formLocation, setFormLocation] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [receiptUrl, setReceiptUrl] = useState('');
  const [receiptStoragePath, setReceiptStoragePath] = useState('');
  const [uploadingReceipt, setUploadingReceipt] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<{ url: string; title: string } | null>(null);

  const availableMonths = useMemo(() => {
    const set = new Set<string>();
    for (const m of mealExpenses) {
      if (m.date && m.date.length >= 7) set.add(m.date.slice(0, 7));
    }
    return Array.from(set).sort().reverse();
  }, [mealExpenses]);

  const filteredMeals = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return mealExpenses.filter((m) => {
      if (driverFilter !== 'ALL' && m.driverId !== driverFilter) return false;
      if (typeFilter !== 'ALL' && m.mealType !== typeFilter) return false;
      if (monthFilter !== 'ALL' && m.date.slice(0, 7) !== monthFilter) return false;
      if (q) {
        const hay = `${m.driverName} ${m.tripNumber || ''} ${m.location || ''} ${m.notes || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [mealExpenses, driverFilter, typeFilter, monthFilter, searchTerm]);

  const analytics = useMemo(() => computeMealAnalytics(filteredMeals, trips), [filteredMeals, trips]);

  async function processReceiptBlob(file: File | Blob) {
    setUploadingReceipt(true);
    try {
      const uploaded = await uploadTripImage(file, 'refeicoes');
      setReceiptUrl(uploaded.url);
      setReceiptStoragePath(uploaded.storagePath);
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao enviar comprovante.' });
    } finally {
      setUploadingReceipt(false);
    }
  }

  function handlePasteReceipt(e: ClipboardEvent<HTMLDivElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          void processReceiptBlob(file);
          return;
        }
      }
    }
  }

  async function handleCreateMeal(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const amount = Number(formAmount.replace(',', '.'));
    if (!formDriverId || !Number.isFinite(amount) || amount < 0) {
      setFeedback({ type: 'error', text: 'Selecione o motorista e informe um valor válido em R$.' });
      return;
    }

    setSubmitting(true);
    try {
      const created = await api.createMeal({
        driverId: formDriverId,
        tripId: formTripId || undefined,
        date: formDate,
        mealType: formMealType,
        amount,
        location: formLocation.trim() || undefined,
        notes: formNotes.trim() || undefined,
        receiptUrl: receiptUrl || undefined,
        receiptStoragePath: receiptStoragePath || undefined,
      });
      await mirrorMealToFirestore(created);
      await onRefreshData();
      setShowModal(false);
      setFormDriverId('');
      setFormTripId('');
      setFormAmount('');
      setFormLocation('');
      setFormNotes('');
      setReceiptUrl('');
      setReceiptStoragePath('');
      setFeedback({ type: 'success', text: 'Despesa de refeição registrada com sucesso.' });
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao salvar refeição.' });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteMeal(id: string) {
    try {
      await api.deleteMeal(id);
      await onRefreshData();
    } catch (err) {
      setFeedback({ type: 'error', text: err instanceof Error ? err.message : 'Erro ao excluir refeição.' });
    }
  }

  function handleExport(kind: 'xlsx' | 'csv' | 'pdf') {
    const cols = [
      { header: 'Data', accessor: (r: MealRecord) => r.date },
      { header: 'Motorista', accessor: (r: MealRecord) => r.driverName },
      { header: 'Tipo Refeição', accessor: (r: MealRecord) => MEAL_TYPE_LABELS[r.mealType] },
      { header: 'Valor (R$)', accessor: (r: MealRecord) => r.amount.toFixed(2) },
      { header: 'Viagem / Pedido', accessor: (r: MealRecord) => r.tripNumber || '—' },
      { header: 'Local', accessor: (r: MealRecord) => r.location || '—' },
      { header: 'Origem', accessor: (r: MealRecord) => DATA_ORIGIN_META[r.originSource].shortLabel },
      { header: 'Observação', accessor: (r: MealRecord) => r.notes || '' },
    ];
    if (kind === 'xlsx') exportToExcel('relatorio_refeicoes', 'Refeicoes', cols, filteredMeals);
    else if (kind === 'csv') exportToCsv('relatorio_refeicoes', cols, filteredMeals);
    else exportToPdf('relatorio_refeicoes', 'Relatório de Despesas com Refeições', `Total: ${formatCurrency(analytics.totalSpent)}`, cols, filteredMeals);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-blue-400 font-semibold tracking-wider uppercase">
            <span>Financeiro & Diárias</span>
            <span className="text-slate-600" aria-hidden="true">·</span>
            <span className="text-slate-400 font-mono tabular-nums">{filteredMeals.length} lançamento(s)</span>
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight mt-0.5">
            Refeições e Diárias
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Controle de despesas alimentares com comprovantes e rateio por viagem
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleExport('xlsx')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
            Excel
          </button>
          <button
            type="button"
            onClick={() => handleExport('csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer"
          >
            <Download className="h-4 w-4 text-cyan-400" />
            CSV
          </button>
          <button
            type="button"
            onClick={() => handleExport('pdf')}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-semibold text-slate-200 cursor-pointer"
          >
            <FileText className="h-4 w-4 text-rose-400" />
            PDF
          </button>
          {canWrite && (
            <button
              type="button"
              onClick={() => {
                setFeedback(null);
                setShowModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] text-xs font-bold text-white shadow-lg shadow-blue-600/25 cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              Registrar Refeição
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-medium border flex items-center justify-between ${
            feedback.type === 'error'
              ? 'bg-rose-500/15 border-rose-400/35 text-rose-200'
              : 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="p-1 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="surface-card rounded-2xl p-4 border border-cyan-500/25">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Gasto Total</span>
          <p className="mt-1.5 text-2xl font-extrabold font-mono text-white">
            {formatCurrency(analytics.totalSpent)}
          </p>
          <span className="text-[11px] text-slate-400">{analytics.mealCount} lançamentos</span>
        </div>

        <div className="surface-card rounded-2xl p-4 border border-blue-500/20">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Média por Refeição</span>
          <p className="mt-1.5 text-2xl font-extrabold font-mono text-cyan-300">
            {analytics.avgPerMeal !== null ? formatCurrency(analytics.avgPerMeal) : '—'}
          </p>
          <span className="text-[11px] text-slate-400">Ticket médio unitário</span>
        </div>

        <div className="surface-card rounded-2xl p-4 border border-emerald-500/20">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Média por Viagem</span>
          <p className="mt-1.5 text-2xl font-extrabold font-mono text-emerald-300">
            {analytics.avgPerLinkedTrip !== null ? formatCurrency(analytics.avgPerLinkedTrip) : '—'}
          </p>
          <span className="text-[11px] text-slate-400">{analytics.linkedTripsCount} viagens vinculadas</span>
        </div>

        <div className="surface-card rounded-2xl p-4 border border-amber-500/20">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Maior Categoria</span>
          <p className="mt-1.5 text-lg font-extrabold text-amber-300 truncate">
            {analytics.byType[0] ? analytics.byType[0].label : 'Sem dados'}
          </p>
          <span className="text-[11px] text-slate-400">
            {analytics.byType[0] ? formatCurrency(analytics.byType[0].totalSpent) : 'R$ 0,00'}
          </span>
        </div>
      </div>

      {/* Filters + Tabs */}
      <div className="surface-card rounded-2xl p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar motorista, local ou pedido..."
              className="w-full pl-9 pr-3 py-2 rounded-xl bg-[#060E23] border border-blue-500/25 text-xs text-white placeholder-slate-500"
            />
          </div>

          <select
            aria-label="Filtrar por motorista"
            value={driverFilter}
            onChange={(e) => setDriverFilter(e.target.value)}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100"
          >
            <option value="ALL">Todos os Motoristas</option>
            {drivers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.code} — {d.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por tipo de refeição"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'ALL' | MealType)}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100"
          >
            <option value="ALL">Todos os Tipos</option>
            {(Object.keys(MEAL_TYPE_LABELS) as MealType[]).map((t) => (
              <option key={t} value={t}>
                {MEAL_TYPE_LABELS[t]}
              </option>
            ))}
          </select>

          <select
            aria-label="Filtrar por mês"
            value={monthFilter}
            onChange={(e) => setMonthFilter(e.target.value)}
            className="rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-xs text-slate-100"
          >
            <option value="ALL">Todos os Meses</option>
            {availableMonths.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-blue-500/15">
          {(
            [
              { id: 'LIST', label: 'Lançamentos' },
              { id: 'BY_DRIVER', label: 'Por Motorista' },
              { id: 'BY_TRIP', label: 'Por Viagem' },
              { id: 'BY_MONTH', label: 'Gasto Mensal' },
              { id: 'BY_TYPE', label: 'Por Tipo de Refeição' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                tab === item.id
                  ? 'bg-blue-600 text-white'
                  : 'bg-[#060E23] text-slate-300 hover:bg-white/[0.06]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      <div className="surface-card rounded-2xl overflow-hidden border border-blue-500/20">
        {tab === 'LIST' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-blue-500/20 bg-[#07112B] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Data</th>
                  <th className="px-4 py-3">Motorista</th>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Viagem / Local</th>
                  <th className="px-4 py-3 text-right">Valor</th>
                  <th className="px-4 py-3">Origem</th>
                  <th className="px-4 py-3 text-center">Comprovante</th>
                  {canDelete && <th className="px-4 py-3 text-right">Ação</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10 text-xs">
                {filteredMeals.length === 0 ? (
                  <tr>
                    <td colSpan={canDelete ? 8 : 7} className="px-4 py-10 text-center text-slate-400">
                      Nenhuma despesa de refeição registrada até o momento.
                    </td>
                  </tr>
                ) : (
                  filteredMeals.map((m) => (
                    <tr key={m.id} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-3 font-mono text-slate-200 whitespace-nowrap">
                        {m.date.split('-').reverse().join('/')}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-white">{m.driverName}</div>
                        <div className="text-[11px] font-mono text-slate-400">{m.driverCode}</div>
                      </td>
                      <td className="px-4 py-3">
                        <span className="px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-400/25 text-[11px] font-semibold text-cyan-200">
                          {MEAL_TYPE_LABELS[m.mealType]}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        {m.tripNumber && (
                          <div className="font-mono text-cyan-300 text-[11px]">Pedido: {m.tripNumber}</div>
                        )}
                        <div className="text-slate-300">{m.location || m.notes || '—'}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-extrabold text-emerald-300">
                        {formatCurrency(m.amount)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap text-[11px] text-slate-300">
                        {DATA_ORIGIN_META[m.originSource].shortLabel}
                      </td>
                      <td className="px-4 py-3 text-center">
                        {m.receiptUrl ? (
                          <button
                            type="button"
                            onClick={() =>
                              setPreviewReceipt({
                                url: m.receiptUrl!,
                                title: `Comprovante — ${m.driverName} (${formatCurrency(m.amount)})`,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/15 border border-cyan-400/30 text-[11px] text-cyan-200 cursor-pointer"
                          >
                            <Receipt className="h-3.5 w-3.5" />
                            Ver
                          </button>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      {canDelete && (
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteMeal(m.id)}
                            aria-label={`Excluir refeição de ${m.driverName}`}
                            className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'BY_DRIVER' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-blue-500/20 bg-[#07112B] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Motorista</th>
                  <th className="px-4 py-3 text-right">Qtd. Refeições</th>
                  <th className="px-4 py-3 text-right">Viagens Vinculadas</th>
                  <th className="px-4 py-3 text-right">Média por Refeição</th>
                  <th className="px-4 py-3 text-right">Total Gasto</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10 text-xs">
                {analytics.byDriver.map((row) => (
                  <tr key={row.driverId}>
                    <td className="px-4 py-3 font-semibold text-white">
                      {row.driverCode} — {row.driverName}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-200">{row.mealCount}</td>
                    <td className="px-4 py-3 text-right font-mono text-slate-200">{row.linkedTripsCount}</td>
                    <td className="px-4 py-3 text-right font-mono text-cyan-300">
                      {formatCurrency(row.avgPerMeal)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-300">
                      {formatCurrency(row.totalSpent)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'BY_TRIP' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-blue-500/20 bg-[#07112B] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Viagem / Pedido</th>
                  <th className="px-4 py-3">Motorista</th>
                  <th className="px-4 py-3">Data</th>
                  <th className="px-4 py-3 text-right">Qtd. Refeições</th>
                  <th className="px-4 py-3 text-right">Total na Viagem</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10 text-xs">
                {analytics.byTrip.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                      Nenhuma refeição vinculada a uma viagem específica.
                    </td>
                  </tr>
                ) : (
                  analytics.byTrip.map((row) => (
                    <tr key={row.tripId}>
                      <td className="px-4 py-3 font-mono font-bold text-cyan-300">{row.tripNumber}</td>
                      <td className="px-4 py-3 text-white">{row.driverName}</td>
                      <td className="px-4 py-3 font-mono text-slate-300">{row.date}</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-200">{row.mealCount}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-emerald-300">
                        {formatCurrency(row.totalSpent)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'BY_MONTH' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-blue-500/20 bg-[#07112B] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Competência</th>
                  <th className="px-4 py-3 text-right">Qtd. Lançamentos</th>
                  <th className="px-4 py-3 text-right">Total Mensal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10 text-xs">
                {analytics.byMonth.map((row) => (
                  <tr key={row.monthKey}>
                    <td className="px-4 py-3 font-semibold text-white">{row.label}</td>
                    <td className="px-4 py-3 text-right font-mono text-slate-200">{row.mealCount}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-300">
                      {formatCurrency(row.totalSpent)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === 'BY_TYPE' && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-blue-500/20 bg-[#07112B] text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-3">Tipo de Refeição</th>
                  <th className="px-4 py-3 text-right">Qtd.</th>
                  <th className="px-4 py-3 text-right">Total Gasto</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10 text-xs">
                {analytics.byType.map((row) => (
                  <tr key={row.mealType}>
                    <td className="px-4 py-3 font-semibold text-white">{row.label}</td>
                    <td className="px-4 py-3 text-right font-mono text-slate-200">{row.mealCount}</td>
                    <td className="px-4 py-3 text-right font-mono font-bold text-emerald-300">
                      {formatCurrency(row.totalSpent)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Create Meal Modal */}
      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#020612]/85 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-labelledby="meal-modal-title"
        >
          <div className="w-full max-w-lg rounded-2xl surface-card border border-blue-500/30 p-5 sm:p-6 space-y-4 my-auto">
            <div className="flex items-center justify-between">
              <h2 id="meal-modal-title" className="text-base font-bold text-white flex items-center gap-2">
                <Utensils className="h-5 w-5 text-cyan-400" />
                Lançar Despesa de Refeição
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                aria-label="Fechar modal de refeição"
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateMeal} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="meal-driver" className="block text-slate-300 mb-1">
                    Motorista *
                  </label>
                  <select
                    id="meal-driver"
                    required
                    value={formDriverId}
                    onChange={(e) => setFormDriverId(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-white"
                  >
                    <option value="">Selecione...</option>
                    {drivers.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="meal-date" className="block text-slate-300 mb-1">
                    Data *
                  </label>
                  <input
                    id="meal-date"
                    type="date"
                    required
                    value={formDate}
                    onChange={(e) => setFormDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-white font-mono"
                  />
                </div>

                <div>
                  <label htmlFor="meal-type" className="block text-slate-300 mb-1">
                    Tipo de Refeição *
                  </label>
                  <select
                    id="meal-type"
                    value={formMealType}
                    onChange={(e) => setFormMealType(e.target.value as MealType)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-white"
                  >
                    {(Object.keys(MEAL_TYPE_LABELS) as MealType[]).map((t) => (
                      <option key={t} value={t}>
                        {MEAL_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="meal-amount" className="block text-slate-300 mb-1">
                    Valor (R$) *
                  </label>
                  <input
                    id="meal-amount"
                    type="number"
                    step="0.01"
                    min="0"
                    required
                    value={formAmount}
                    onChange={(e) => setFormAmount(e.target.value)}
                    placeholder="Ex: 38.50"
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-white font-mono"
                  />
                </div>

                <div>
                  <label htmlFor="meal-trip" className="block text-slate-300 mb-1">
                    Viagem vinculada (opcional)
                  </label>
                  <select
                    id="meal-trip"
                    value={formTripId}
                    onChange={(e) => setFormTripId(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-white"
                  >
                    <option value="">Sem vínculo</option>
                    {trips.slice(0, 80).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.tripNumber} • {t.driverName}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="meal-location" className="block text-slate-300 mb-1">
                    Local / Cidade
                  </label>
                  <input
                    id="meal-location"
                    type="text"
                    value={formLocation}
                    onChange={(e) => setFormLocation(e.target.value)}
                    placeholder="Ex: Posto São Cristóvão - PE"
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-white"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="meal-notes" className="block text-slate-300 mb-1">
                  Observações
                </label>
                <input
                  id="meal-notes"
                  type="text"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Detalhes adicionais"
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-white"
                />
              </div>

              {/* Receipt paste/upload */}
              <div
                onPaste={handlePasteReceipt}
                tabIndex={0}
                className="rounded-xl border border-dashed border-cyan-400/40 bg-[#060E23]/80 p-3 text-center space-y-2 focus:outline-none focus:border-cyan-300"
              >
                <div className="flex items-center justify-center gap-2 text-slate-300">
                  <Camera className="h-4 w-4 text-cyan-400" />
                  <span>
                    {uploadingReceipt
                      ? 'Enviando comprovante...'
                      : 'Cole a imagem (Ctrl+V) aqui ou selecione foto do comprovante'}
                  </span>
                </div>
                <div className="flex items-center justify-center gap-2">
                  <label className="px-3 py-1.5 rounded-lg bg-blue-500/20 border border-blue-400/30 text-cyan-200 cursor-pointer hover:bg-blue-500/30">
                    Selecionar Foto
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void processReceiptBlob(file);
                      }}
                    />
                  </label>
                  {receiptUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setReceiptUrl('');
                        setReceiptStoragePath('');
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-rose-300 cursor-pointer"
                    >
                      Remover Foto
                    </button>
                  )}
                </div>
                {receiptUrl && (
                  <img
                    src={receiptUrl}
                    alt="Prévia do comprovante"
                    className="mx-auto max-h-36 rounded-lg border border-white/10 object-contain"
                  />
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 rounded-xl bg-slate-800 text-slate-200 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting || uploadingReceipt}
                  className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] font-bold text-white cursor-pointer"
                >
                  {submitting ? 'Salvando...' : 'Salvar Despesa'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Receipt preview modal */}
      {previewReceipt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
          onClick={() => setPreviewReceipt(null)}
        >
          <div
            className="max-w-2xl w-full rounded-2xl bg-[#07112B] border border-blue-500/30 p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between text-sm font-bold text-white">
              <span>{previewReceipt.title}</span>
              <div className="flex items-center gap-2">
                <a
                  href={previewReceipt.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 rounded-lg text-cyan-300 hover:bg-white/10"
                >
                  <ExternalLink className="h-4 w-4" />
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewReceipt(null)}
                  className="p-1.5 rounded-lg text-slate-300 hover:text-white cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <img
              src={previewReceipt.url}
              alt={previewReceipt.title}
              className="max-h-[75vh] mx-auto object-contain rounded-lg"
            />
          </div>
        </div>
      )}
    </div>
  );
}
