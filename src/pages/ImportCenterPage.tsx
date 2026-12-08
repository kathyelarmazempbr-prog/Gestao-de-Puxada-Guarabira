import { useMemo, useState } from 'react';
import type { ChangeEvent } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  History,
  Info,
  Lock,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { api } from '../services/api.ts';
import type { ImportBatchLog, ImportDataType, UserRole } from '../types.ts';
import {
  mergeAuxInputsMetadata,
  parseImportWorkbookBuffer,
  suggestDefaultImportType,
} from '../utils/importParser.ts';
import type { ParsedInputsMetadata } from '../utils/importParser.ts';
import {
  autoMapColumns,
  IMPORT_FIELD_SPECS,
  IMPORT_TYPE_LABELS,
} from '../utils/logisticsModules.ts';
import type { ImportPreviewReport, ImportRowActionStatus } from '../utils/logisticsModules.ts';

interface ImportCenterPageProps {
  importBatches: ImportBatchLog[];
  userRole: UserRole;
  onRefreshData: () => Promise<void>;
}

interface LoadedImportFile {
  name: string;
  dadosSheetName: string;
  inputsSheetName?: string;
  headerRowNumber: number;
  headers: string[];
  rows: Array<Record<string, unknown>>;
  skippedEmptyRows: number;
  skippedSummaryRows: number;
  auxInputs: ParsedInputsMetadata;
}

const PREVIEW_STATUS_META: Record<ImportRowActionStatus, { label: string; cls: string }> = {
  READY_INSERT: {
    label: 'Inserir',
    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-400/35',
  },
  READY_UPDATE: {
    label: 'Atualizar',
    cls: 'bg-cyan-500/15 text-cyan-200 border-cyan-400/35',
  },
  SKIP_DUPLICATE: {
    label: 'Duplicidade ignorada',
    cls: 'bg-slate-700/60 text-slate-300 border-slate-500/40',
  },
  PROTECTED_REALTIME: {
    label: 'Protegido (Tempo Real)',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-400/35',
  },
  ERROR: {
    label: 'Erro',
    cls: 'bg-rose-500/15 text-rose-300 border-rose-400/35',
  },
};

const TEMPLATE_EXAMPLES: Record<ImportDataType, Array<Record<string, string | number>>> = {
  TRIPS: [
    {
      'COD MOTORISTA': '101',
      MOTORISTA: 'JOAO SILVA',
      'COD FÁBRICA': '950',
      FÁBRICA: 'RECIFE',
      CARRETA: 'QFR1A23',
      'NF SAIDA': '123456',
      'DATA DE PUXADA': '10/11/2026',
      'KM SAIDA': 120100,
      'SAIDA REVENDA': '10/11/2026 06:30',
      'CHEGADA FÁBRICA': '10/11/2026 10:15',
      'ENTRADA CARREGAMENTO': '10/11/2026 11:00',
      'SAIDA FÁBRICA': '10/11/2026 13:00',
      'CHEGADA REVENDA': '10/11/2026 16:45',
      'NF DE CHEGADA': '654321',
      'KM CHEGADA': 120540,
    },
  ],
  MOVEMENTS: [
    {
      'Nº Pedido / Viagem': 'PED-9001',
      'Saída Revenda': '10/11/2026 06:30',
      'Chegada Fábrica': '10/11/2026 10:15',
      'Entrada Carregamento': '10/11/2026 11:00',
      'Saída Fábrica': '10/11/2026 13:00',
      'Chegada Revenda': '10/11/2026 16:45',
      Status: 'CONCLUIDA',
    },
  ],
  MILEAGE: [
    {
      Placa: 'QFR1A23',
      Data: '2026-11-10',
      'KM Inicial': 120100,
      'KM Final': 120540,
      Motorista: 'MOT01',
      'Nº Pedido': 'PED-9001',
      Observações: 'Relatório de tacógrafo',
    },
  ],
  MEALS: [
    {
      Motorista: 'MOT01',
      Data: '2026-11-10',
      'Tipo Refeição': 'Almoço',
      'Valor (R$)': 38.5,
      'Nº Pedido': 'PED-9001',
      Local: 'Posto São Cristóvão',
      Observações: 'Comprovante físico',
    },
  ],
  PRODUCTIVITY: [
    {
      Motorista: 'MOT01',
      'Competência (AAAA-MM)': '2026-11',
      'Meta Viagens': 18,
      'Meta KM': 6500,
      'Limite Refeições (R$)': 850,
      Observações: 'Meta mensal definida',
    },
  ],
};

function mergeDistinctHeaders(files: LoadedImportFile[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const file of files) {
    for (const h of file.headers) {
      if (!seen.has(h)) {
        seen.add(h);
        result.push(h);
      }
    }
  }
  return result;
}

export function ImportCenterPage({
  importBatches,
  userRole,
  onRefreshData,
}: ImportCenterPageProps) {
  const isAdmin = userRole === 'ADMINISTRADOR';
  const canImport = isAdmin;

  const [importType, setImportType] = useState<ImportDataType>('TRIPS');
  const [selectedFiles, setSelectedFiles] = useState<LoadedImportFile[]>([]);
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [rawRows, setRawRows] = useState<Array<Record<string, unknown>>>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [allowOverwriteRealtime, setAllowOverwriteRealtime] = useState(false);
  const [showAllPreviewRows, setShowAllPreviewRows] = useState(false);

  const [previewReport, setPreviewReport] = useState<ImportPreviewReport | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [lastBatchResult, setLastBatchResult] = useState<ImportBatchLog | null>(null);
  const [inspectingBatch, setInspectingBatch] = useState<ImportBatchLog | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fieldSpecs = IMPORT_FIELD_SPECS[importType];

  const mergedAuxInputs = useMemo(
    () => mergeAuxInputsMetadata(selectedFiles.map((f) => f.auxInputs)),
    [selectedFiles]
  );

  const sheetsProcessed = useMemo(
    () =>
      selectedFiles.flatMap((f) =>
        f.inputsSheetName ? [`${f.name}: ${f.dadosSheetName} + ${f.inputsSheetName}`] : [`${f.name}: ${f.dadosSheetName}`]
      ),
    [selectedFiles]
  );

  const totalSkippedEmpty = useMemo(
    () => selectedFiles.reduce((acc, f) => acc + f.skippedEmptyRows + f.skippedSummaryRows, 0),
    [selectedFiles]
  );

  function handleChangeImportType(nextType: ImportDataType) {
    setImportType(nextType);
    setPreviewReport(null);
    setLastBatchResult(null);
    setError(null);
    if (headers.length > 0) {
      setMapping(autoMapColumns(headers, nextType));
    }
  }

  function handleDownloadTemplate() {
    const sample = TEMPLATE_EXAMPLES[importType];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, importType === 'TRIPS' ? 'DADOS' : 'Modelo');
    XLSX.writeFile(wb, `modelo_importacao_${importType.toLowerCase()}.xlsx`);
  }

  function handleExportDiagnostics() {
    if (!previewReport || previewReport.issues.length === 0) return;
    const rows = previewReport.issues.map((issue) => ({
      Arquivo: issue.fileName,
      Aba: issue.sheetName,
      Linha: issue.rowNumber,
      Severidade: issue.severity,
      Coluna: issue.column,
      'Valor Encontrado': issue.rawValue || '(vazio)',
      Motivo: issue.reason,
      'Sugestão de Correção': issue.suggestion,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Diagnostico');
    XLSX.writeFile(wb, `diagnostico_importacao_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  async function handleFilesSelected(e: ChangeEvent<HTMLInputElement>) {
    if (!canImport) return;
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setError(null);
    setPreviewReport(null);
    setLastBatchResult(null);

    const newlyParsed: LoadedImportFile[] = [];
    const fileErrors: string[] = [];

    for (const file of files) {
      try {
        const buffer = await file.arrayBuffer();
        const parsed = parseImportWorkbookBuffer(buffer, file.name);
        if (parsed.headers.length === 0 || parsed.rows.length === 0) {
          fileErrors.push(`${file.name}: nenhuma linha de dados encontrada na aba "${parsed.dadosSheetName}".`);
          continue;
        }
        newlyParsed.push({
          name: parsed.fileName,
          dadosSheetName: parsed.dadosSheetName,
          inputsSheetName: parsed.inputsSheetName,
          headerRowNumber: parsed.headerRowNumber,
          headers: parsed.headers,
          rows: parsed.rows,
          skippedEmptyRows: parsed.skippedEmptyRows,
          skippedSummaryRows: parsed.skippedSummaryRows,
          auxInputs: parsed.auxInputs,
        });
      } catch (err) {
        fileErrors.push(
          `${file.name}: ${err instanceof Error ? err.message : 'erro ao processar planilha.'}`
        );
      }
    }

    if (newlyParsed.length === 0) {
      setError(
        fileErrors.length > 0
          ? fileErrors.join(' | ')
          : 'Nenhum registro válido foi encontrado nos arquivos selecionados.'
      );
      return;
    }

    if (fileErrors.length > 0) {
      setError(`Alguns arquivos não puderam ser carregados: ${fileErrors.join(' | ')}`);
    }

    const updatedFiles = [
      ...selectedFiles.filter((existing) => !newlyParsed.some((np) => np.name === existing.name)),
      ...newlyParsed,
    ];
    const combinedHeaders = mergeDistinctHeaders(updatedFiles);
    const combinedRows = updatedFiles.flatMap((f) => f.rows);

    const suggestedType =
      selectedFiles.length === 0 ? suggestDefaultImportType(combinedHeaders) : importType;

    setSelectedFiles(updatedFiles);
    setImportType(suggestedType);
    setFileName(updatedFiles.map((f) => f.name).join(', '));
    setHeaders(combinedHeaders);
    setRawRows(combinedRows);
    setMapping(autoMapColumns(combinedHeaders, suggestedType));
  }

  function handleRemoveFile(fileNameToRemove: string) {
    const updatedFiles = selectedFiles.filter((f) => f.name !== fileNameToRemove);
    setSelectedFiles(updatedFiles);
    setPreviewReport(null);
    setError(null);
    if (updatedFiles.length === 0) {
      setFileName('');
      setHeaders([]);
      setRawRows([]);
      setMapping({});
    } else {
      const combinedHeaders = mergeDistinctHeaders(updatedFiles);
      const combinedRows = updatedFiles.flatMap((f) => f.rows);
      setFileName(updatedFiles.map((f) => f.name).join(', '));
      setHeaders(combinedHeaders);
      setRawRows(combinedRows);
      setMapping(autoMapColumns(combinedHeaders, importType));
    }
  }

  async function handleRunPreview(overwriteOverride?: boolean) {
    if (rawRows.length === 0 || !canImport) return;
    setLoadingPreview(true);
    setError(null);
    try {
      const report = await api.previewImport({
        importType,
        rows: rawRows,
        mapping,
        allowOverwriteRealtime: overwriteOverride ?? allowOverwriteRealtime,
        auxInputs: mergedAuxInputs,
      });
      setPreviewReport(report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao validar prévia da importação.');
    } finally {
      setLoadingPreview(false);
    }
  }

  async function handleCommitImport() {
    if (!previewReport || rawRows.length === 0 || !canImport) return;
    setCommitting(true);
    setError(null);
    try {
      const batch = await api.commitImport({
        importType,
        fileName: fileName || 'planilha.xlsx',
        rows: rawRows,
        mapping,
        allowOverwriteRealtime: isAdmin && allowOverwriteRealtime,
        auxInputs: mergedAuxInputs,
        sheetsProcessed,
      });
      setLastBatchResult(batch);
      setPreviewReport(null);
      setSelectedFiles([]);
      setRawRows([]);
      setHeaders([]);
      setFileName('');
      setMapping({});
      await onRefreshData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao efetivar importação.');
    } finally {
      setCommitting(false);
    }
  }

  const displayedPreviewRows = useMemo(() => {
    if (!previewReport) return [];
    if (showAllPreviewRows || previewReport.rows.length <= 100) return previewReport.rows;
    return previewReport.rows.slice(0, 100);
  }, [previewReport, showAllPreviewRows]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight flex items-center gap-2.5">
            <Upload className="h-6 w-6 text-cyan-400" />
            Central de Importação de Planilhas (Excel / CSV)
          </h1>
          <p className="text-xs sm:text-sm text-slate-400 mt-1">
            Importação exclusiva de Administrador para viagens históricas (DADOS + INPUTS), KM, refeições e metas. Dados parciais são importados com alertas visuais para ajuste posterior.
          </p>
        </div>

        <button
          type="button"
          onClick={handleDownloadTemplate}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.09] border border-cyan-400/30 text-xs font-semibold text-cyan-200 cursor-pointer shrink-0"
        >
          <Download className="h-4 w-4" />
          Baixar Planilha Modelo ({IMPORT_TYPE_LABELS[importType]})
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-xl bg-rose-500/15 border border-rose-400/35 px-4 py-3 text-xs text-rose-200 flex items-center justify-between gap-2"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Fechar alerta de erro"
            className="cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {lastBatchResult && (
        <div
          role="status"
          className="rounded-2xl bg-emerald-500/15 border border-emerald-400/40 p-4 space-y-2.5 text-xs"
        >
          <div className="flex items-center justify-between">
            <span className="font-bold text-emerald-200 flex items-center gap-2 text-sm">
              <CheckCircle2 className="h-4 w-4" />
              Importação Concluída e Persistida: {lastBatchResult.fileName}
            </span>
            <button
              type="button"
              onClick={() => setLastBatchResult(null)}
              aria-label="Fechar resumo da importação"
              className="text-emerald-200 hover:text-white cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p className="text-slate-100">{lastBatchResult.summary}</p>
          <div className="flex flex-wrap gap-3 font-mono text-[11px] text-emerald-200">
            <span>Inseridos: {lastBatchResult.insertedCount}</span>
            <span>Atualizados: {lastBatchResult.updatedCount}</span>
            <span>Com pendência (alerta): {lastBatchResult.pendingCount ?? 0}</span>
            <span>Duplicidades ignoradas: {lastBatchResult.skippedDuplicateCount}</span>
            <span>Erros: {lastBatchResult.errorCount}</span>
            {lastBatchResult.periodLabels && lastBatchResult.periodLabels.length > 0 && (
              <span className="text-cyan-200">
                Períodos: {lastBatchResult.periodLabels.join(', ')}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Step 1: Select Type + Upload File */}
      <div className="surface-card rounded-2xl p-5 space-y-4 border border-blue-500/20">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-white">1. Tipo de Dados & Seleção de Planilhas (.xlsx, .xls, .csv)</h2>
          <span className="text-[11px] font-mono text-cyan-300">
            <ShieldCheck className="h-3.5 w-3.5 inline mr-1" />
            Registros em tempo real protegidos por padrão
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {(Object.keys(IMPORT_TYPE_LABELS) as ImportDataType[]).map((typeKey) => {
            const active = importType === typeKey;
            return (
              <button
                key={typeKey}
                type="button"
                disabled={!canImport}
                onClick={() => handleChangeImportType(typeKey)}
                className={`text-left rounded-xl px-3.5 py-2.5 border text-xs font-semibold transition-all cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'bg-gradient-to-r from-[#1D4ED8]/90 to-[#0EA5E9]/85 border-cyan-300/45 text-white'
                    : 'bg-[#060E23] border-blue-500/20 text-slate-300 hover:border-cyan-400/35'
                }`}
              >
                {IMPORT_TYPE_LABELS[typeKey]}
              </button>
            );
          })}
        </div>

        {canImport ? (
          <div className="space-y-4">
            <label className="block rounded-2xl border-2 border-dashed border-cyan-400/35 hover:border-cyan-300/70 bg-[#060E23]/80 p-6 text-center cursor-pointer transition-colors">
              <FileSpreadsheet className="h-8 w-8 text-cyan-400 mx-auto mb-2" />
              <p className="text-xs sm:text-sm font-semibold text-white">
                {selectedFiles.length > 0
                  ? `${selectedFiles.length} arquivo(s) selecionado(s) · ${rawRows.length} viagem(ns)/linha(s) válidas`
                  : 'Clique aqui para selecionar uma ou várias planilhas Excel ou CSV'}
              </p>
              <p className="text-[11px] text-slate-400 mt-1">
                Suporte a múltiplas abas (DADOS + INPUTS), cabeçalho automático (linha 1 ou 2), CSV brasileiro (;) e múltiplos meses simultaneamente.
              </p>
              <input
                id="import-file-input"
                type="file"
                accept=".xlsx,.xls,.csv"
                multiple
                onChange={handleFilesSelected}
                aria-label="Selecionar planilhas Excel ou CSV"
                className="hidden"
              />
            </label>

            {selectedFiles.length > 0 && (
              <div className="rounded-xl bg-[#060E23] border border-blue-500/20 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-slate-200">
                    Arquivos Carregados para Consolidação:
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                    {totalSkippedEmpty > 0 && (
                      <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-600/40">
                        {totalSkippedEmpty} linha(s) vazia(s)/rodapé ignoradas
                      </span>
                    )}
                    {mergedAuxInputs.summaryText && (
                      <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-200 border border-cyan-400/30">
                        {mergedAuxInputs.summaryText}
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {selectedFiles.map((f) => (
                    <div
                      key={f.name}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#08132B] text-xs border border-blue-500/15"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <span className="font-mono text-cyan-300 truncate font-medium">
                          {f.name}
                        </span>
                        <span className="text-slate-300 font-mono text-[11px]">
                          {f.rows.length} linha(s)
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-blue-200 text-[10px] font-mono">
                          Aba: {f.dadosSheetName} (cab. L{f.headerRowNumber})
                        </span>
                        {f.inputsSheetName && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-200 text-[10px] font-mono">
                            +{f.inputsSheetName}
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveFile(f.name)}
                        aria-label={`Remover arquivo ${f.name}`}
                        className="text-slate-400 hover:text-rose-300 cursor-pointer text-xs font-semibold"
                      >
                        Remover
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="rounded-xl bg-amber-500/10 border border-amber-400/30 p-4 text-xs text-amber-200 flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0" />
            <span>
              A importação de planilhas é restrita ao perfil <strong>ADMINISTRADOR</strong>. Seu perfil atual permite apenas consultar o histórico de lotes importados.
            </span>
          </div>
        )}
      </div>

      {/* Step 2: Column Mapping */}
      {canImport && headers.length > 0 && rawRows.length > 0 && (
        <div className="surface-card rounded-2xl p-5 space-y-4 border border-blue-500/20">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-white">2. Mapeamento de Colunas & Regras</h2>
              <p className="text-xs text-slate-400">
                Campos não preenchidos ou ausentes não impedem a importação — são sinalizados com alerta para ajuste posterior.
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleRunPreview()}
              disabled={loadingPreview}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] text-xs font-bold text-white cursor-pointer shrink-0"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {loadingPreview ? 'Analisando...' : 'Validar Prévia da Importação'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {fieldSpecs.map((spec) => (
              <div key={spec.key} className="rounded-xl bg-[#060E23] border border-blue-500/20 p-3">
                <label htmlFor={`map-${spec.key}`} className="block font-semibold text-slate-200 mb-1.5">
                  {spec.label} {spec.required && <span className="text-rose-400">*</span>}
                </label>
                <select
                  id={`map-${spec.key}`}
                  value={mapping[spec.key] || ''}
                  onChange={(e) => {
                    setMapping((prev) => ({ ...prev, [spec.key]: e.target.value }));
                    setPreviewReport(null);
                  }}
                  className="w-full rounded-lg bg-[#08132B] border border-blue-500/25 px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="">— Não mapear —</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="flex items-start gap-2.5 rounded-xl bg-blue-500/10 border border-cyan-400/30 p-3 text-xs text-cyan-100">
              <ShieldCheck className="h-4 w-4 text-cyan-300 shrink-0 mt-0.5" />
              <span>
                <strong className="text-cyan-200">Vínculo exclusivo com cadastros oficiais do Firebase:</strong> motoristas (<span className="font-mono">COD MOTORISTA</span>), fábricas (<span className="font-mono">COD FÁBRICA</span>) e carretas utilizam somente os registros existentes no banco (sem criação automática). Linhas com código/placa não cadastrado são rejeitadas; viagens com Carreta em branco são importadas com veículo pendente de associação.
              </span>
            </div>

            {isAdmin && (importType === 'TRIPS' || importType === 'MOVEMENTS') && (
              <label className="flex items-start gap-2.5 rounded-xl bg-amber-500/10 border border-amber-400/30 p-3 text-xs text-amber-100 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowOverwriteRealtime}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setAllowOverwriteRealtime(checked);
                    if (previewReport) {
                      void handleRunPreview(checked);
                    }
                  }}
                  className="mt-0.5"
                />
                <span>
                  <strong className="text-amber-300">Autorização Administrativa (Opcional):</strong> permitir atualizar dados faltantes sobre viagens já registradas em tempo real pelo motorista.
                </span>
              </label>
            )}
          </div>
        </div>
      )}

      {/* Step 3: Validation Preview */}
      {previewReport && (
        <div className="surface-card rounded-2xl overflow-hidden border border-cyan-500/30">
          <div className="px-5 py-4 border-b border-blue-500/20 bg-[#07112B] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="space-y-1.5">
              <h2 className="text-sm font-bold text-white">
                3. Prévia Validada ({previewReport.totalRows} linhas analisadas)
              </h2>
              <div className="flex flex-wrap gap-2 text-[11px] font-mono">
                <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                  Inserir: {previewReport.readyInsertCount}
                </span>
                <span className="px-2 py-0.5 rounded bg-cyan-500/15 text-cyan-200">
                  Atualizar: {previewReport.readyUpdateCount}
                </span>
                <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-200">
                  Motoristas vinc.: {previewReport.linkedDriversCount}
                </span>
                <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-200">
                  Fábricas vinc.: {previewReport.linkedFactoriesCount}
                </span>
                <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-200">
                  Veículos vinc.: {previewReport.linkedVehiclesCount}
                </span>
                {previewReport.pendingAlertCount > 0 && (
                  <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-400/30">
                    Com Pendência: {previewReport.pendingAlertCount}
                  </span>
                )}
                <span className="px-2 py-0.5 rounded bg-slate-700/60 text-slate-300">
                  Duplicados: {previewReport.duplicateCount}
                </span>
                <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">
                  Protegidos Tempo Real: {previewReport.protectedRealtimeCount}
                </span>
                <span className="px-2 py-0.5 rounded bg-rose-500/15 text-rose-300">
                  Rejeitadas (Erros): {previewReport.errorCount}
                </span>
                {previewReport.detectedPeriods.length > 0 && (
                  <span className="px-2 py-0.5 rounded bg-blue-500/15 text-blue-200">
                    Competências: {previewReport.detectedPeriods.join(', ')}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {previewReport.issues.length > 0 && (
                <button
                  type="button"
                  onClick={handleExportDiagnostics}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-amber-400/35 text-xs font-semibold text-amber-200 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" />
                  Exportar Alertas ({previewReport.issues.length})
                </button>
              )}

              <button
                type="button"
                disabled={
                  committing ||
                  (previewReport.readyInsertCount === 0 && previewReport.readyUpdateCount === 0)
                }
                onClick={handleCommitImport}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 disabled:opacity-45 text-xs font-extrabold text-slate-950 cursor-pointer shrink-0"
              >
                <CheckCircle2 className="h-4 w-4" />
                {committing
                  ? 'Gravando no Firebase...'
                  : `Confirmar Importação (${previewReport.readyInsertCount + previewReport.readyUpdateCount} registros)`}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 bg-[#07112B] border-b border-blue-500/20 text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">Origem / Linha</th>
                  <th className="px-4 py-2.5">Situação</th>
                  <th className="px-4 py-2.5">Vínculos Oficiais & Resumo / Motivo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-blue-500/10">
                {displayedPreviewRows.map((row) => {
                  const meta = PREVIEW_STATUS_META[row.status];
                  return (
                    <tr key={`${row.sourceFileName}-${row.rowIndex}`} className="hover:bg-white/[0.02]">
                      <td className="px-4 py-2.5 font-mono text-slate-400 whitespace-nowrap">
                        <div>#{row.originalRowIndex}</div>
                        <div className="text-[10px] text-slate-500 truncate max-w-[140px]">
                          {row.sourceFileName}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-semibold ${meta.cls}`}
                          >
                            {row.status === 'PROTECTED_REALTIME' && <Lock className="h-3 w-3" />}
                            {row.status === 'ERROR' && <AlertTriangle className="h-3 w-3" />}
                            {meta.label}
                          </span>
                          {row.isIncomplete && row.status !== 'ERROR' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-amber-500/15 text-amber-300 border-amber-400/35 text-[10px] font-semibold">
                              <AlertTriangle className="h-2.5 w-2.5" />
                              Pendência ({row.warnings.length})
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-slate-200 space-y-1">
                        <div>{row.rejectionReason || row.message}</div>
                        {(row.matchedDriver || row.matchedFactory || row.matchedVehicle || row.vehiclePendingAssociation) && (
                          <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
                            {row.matchedDriver && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-cyan-200 border border-blue-400/25">
                                Mot: {row.matchedDriver.code} — {row.matchedDriver.name}
                              </span>
                            )}
                            {row.matchedFactory && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-cyan-200 border border-blue-400/25">
                                Fáb: {row.matchedFactory.code} — {row.matchedFactory.name} ({row.matchedFactory.uf})
                              </span>
                            )}
                            {row.matchedVehicle ? (
                              <span className="px-1.5 py-0.5 rounded bg-blue-500/15 text-cyan-200 border border-blue-400/25">
                                Veíc: {row.matchedVehicle.plate}
                              </span>
                            ) : row.vehiclePendingAssociation && row.status !== 'ERROR' ? (
                              <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-200 border border-amber-400/30">
                                Veíc: Pendente de associação
                              </span>
                            ) : null}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {previewReport.rows.length > 100 && !showAllPreviewRows && (
            <div className="px-5 py-2.5 bg-[#060E23] border-t border-blue-500/15 flex items-center justify-between text-xs text-slate-400">
              <span>Exibindo 100 de {previewReport.rows.length} linhas da prévia.</span>
              <button
                type="button"
                onClick={() => setShowAllPreviewRows(true)}
                className="text-cyan-300 hover:underline font-semibold cursor-pointer"
              >
                Mostrar todas as linhas
              </button>
            </div>
          )}
        </div>
      )}

      {/* Batch History */}
      <div className="surface-card rounded-2xl overflow-hidden border border-blue-500/20">
        <div className="px-5 py-4 border-b border-blue-500/15 flex items-center justify-between">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <History className="h-4 w-4 text-cyan-400" />
            Histórico de Lotes Importados ({importBatches.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-blue-500/20 bg-[#07112B] text-[11px] uppercase tracking-wider text-slate-400">
                <th className="px-4 py-3">Data / Hora</th>
                <th className="px-4 py-3">Tipo</th>
                <th className="px-4 py-3">Arquivo & Períodos</th>
                <th className="px-4 py-3">Responsável</th>
                <th className="px-4 py-3 text-right">Resultado</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-500/10">
              {importBatches.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-slate-400">
                    Nenhuma planilha importada até o momento.
                  </td>
                </tr>
              ) : (
                importBatches.map((batch) => (
                  <tr key={batch.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-3 font-mono text-slate-300 whitespace-nowrap">
                      {new Date(batch.createdAt).toLocaleString('pt-BR')}
                    </td>
                    <td className="px-4 py-3 font-semibold text-cyan-300 whitespace-nowrap">
                      {IMPORT_TYPE_LABELS[batch.importType]}
                    </td>
                    <td className="px-4 py-3 text-white">
                      <div className="font-medium">{batch.fileName}</div>
                      <div className="text-[11px] text-slate-400">{batch.summary}</div>
                      {batch.periodLabels && batch.periodLabels.length > 0 && (
                        <div className="mt-1 flex flex-wrap gap-1">
                          {batch.periodLabels.map((pl) => (
                            <span
                              key={pl}
                              className="px-1.5 py-0.5 rounded bg-blue-500/15 border border-blue-400/25 text-[10px] font-mono text-cyan-200"
                            >
                              {pl}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-300 whitespace-nowrap">{batch.importedByName}</td>
                    <td className="px-4 py-3 text-right font-mono text-[11px] whitespace-nowrap">
                      <span className="text-emerald-300">+{batch.insertedCount} ins.</span>
                      {batch.updatedCount > 0 && (
                        <span className="text-cyan-300 ml-2">{batch.updatedCount} atual.</span>
                      )}
                      {(batch.pendingCount ?? 0) > 0 && (
                        <span className="text-amber-300 ml-2">{batch.pendingCount} pend.</span>
                      )}
                      {batch.skippedDuplicateCount > 0 && (
                        <span className="text-slate-400 ml-2">{batch.skippedDuplicateCount} dup.</span>
                      )}
                      {batch.errorCount > 0 && (
                        <span className="text-rose-300 ml-2">{batch.errorCount} err.</span>
                      )}
                      {batch.warnings.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setInspectingBatch(batch)}
                          className="ml-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 border border-amber-400/30 text-amber-200 hover:bg-amber-500/25 cursor-pointer"
                        >
                          <Info className="h-3 w-3" />
                          Alertas ({batch.warnings.length})
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {inspectingBatch && (
        <div
          className="fixed inset-0 z-[60] bg-[#020612]/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Alertas do lote importado"
        >
          <div className="surface-card rounded-2xl max-w-2xl w-full max-h-[80vh] overflow-hidden border border-amber-400/35 shadow-2xl flex flex-col">
            <div className="px-5 py-4 border-b border-blue-500/20 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-bold text-white">
                  Alertas e Pendências — {inspectingBatch.fileName}
                </h4>
                <p className="text-xs text-slate-400 mt-0.5">{inspectingBatch.summary}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectingBatch(null)}
                aria-label="Fechar alertas do lote"
                className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-2 text-xs">
              {inspectingBatch.warnings.map((w, i) => (
                <div
                  key={`${i}-${w.slice(0, 20)}`}
                  className="rounded-xl bg-amber-500/10 border border-amber-400/25 px-3 py-2 text-amber-100 font-mono"
                >
                  {w}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
