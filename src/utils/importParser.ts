import * as XLSX from 'xlsx';
import type { ImportDataType } from '../types.ts';

export interface AuxDriverInput {
  code: string;
  name: string;
  apelido?: string;
}

export interface AuxFactoryInput {
  code: string;
  name: string;
  uf?: string;
}

export interface AuxVehicleInput {
  plate: string;
  model?: string;
}

export interface ParsedInputsMetadata {
  sheetName?: string;
  drivers: AuxDriverInput[];
  factories: AuxFactoryInput[];
  vehicles: AuxVehicleInput[];
  summaryText?: string;
}

export interface ParsedImportWorkbook {
  fileName: string;
  sheetNames: string[];
  dadosSheetName: string;
  inputsSheetName?: string;
  headerRowNumber: number;
  headers: string[];
  rows: Array<Record<string, unknown>>;
  skippedEmptyRows: number;
  skippedSummaryRows: number;
  auxInputs: ParsedInputsMetadata;
}

export interface ParsedDateTimeResult {
  iso: string | null;
  dateKey: string | null;
  invalidReason?: string;
  hadValue: boolean;
}

const HEADER_SCORE_TOKENS = new Set([
  'cod motorista',
  'motorista',
  'matricula',
  'cod fabrica',
  'fabrica',
  'carreta',
  'placa',
  'nf saida',
  'nf de saida',
  'data de puxada',
  'data puxada',
  'km saida',
  'saida revenda',
  'chegada fabrica',
  'entrada carregamento',
  'saida fabrica',
  'chegada revenda',
  'nf de chegada',
  'nf chegada',
  'km chegada',
  'pedido',
  'numero do pedido',
  'viagem',
  'data',
  'km inicial',
  'km final',
  'valor',
  'tipo refeicao',
  'competencia',
]);

const SENSITIVE_PII_TOKENS = ['cpf', 'rg', 'cnh', 'senha', 'password', 'documento', 'titulo'];

export function normalizeImportToken(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function decodeCsvBytesSmart(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // Strip UTF-8 BOM if present
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(hasUtf8Bom ? bytes.subarray(3) : bytes);
    return text.replace(/^\uFEFF/, '');
  } catch {
    // Fallback to Windows-1252 / Latin-1 (common in Brazilian Excel CSV exports)
    const fallback = new TextDecoder('windows-1252').decode(bytes);
    return fallback.replace(/^\uFEFF/, '');
  }
}

export function detectCsvDelimiter(text: string): string {
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);
  const sample = sampleLines.join('\n');
  const semicolons = (sample.match(/;/g) || []).length;
  const commas = (sample.match(/,/g) || []).length;
  const tabs = (sample.match(/\t/g) || []).length;
  if (tabs > semicolons && tabs > commas) return '\t';
  if (semicolons >= commas) return ';';
  return ',';
}

export function parseDelimitedTextToMatrix(text: string, delimiter = detectCsvDelimiter(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows;
}

function isCellNonEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  return String(value).trim().length > 0;
}

function isCalendarDateValid(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function formatIsoParts(
  year: number,
  month: number,
  day: number,
  hour?: number,
  minute?: number,
  second?: number
): { iso: string; dateKey: string } {
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (hour === undefined || minute === undefined) {
    return { iso: dateKey, dateKey };
  }
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const ss = String(second ?? 0).padStart(2, '0');
  return {
    iso: `${dateKey}T${hh}:${mm}:${ss}`,
    dateKey,
  };
}

/**
 * Timezone-neutral strict date/time parser for spreadsheet imports.
 * Rejects impossible dates (like "18/111/2026 15:40" or "31/02/2026") cleanly
 * with human-readable diagnostic reasons and avoids UTC timezone shifts.
 */
export function parseImportDateTime(raw: unknown, fallbackDateKey?: string | null): ParsedDateTimeResult {
  if (raw === null || raw === undefined) {
    return { iso: null, dateKey: null, hadValue: false };
  }

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) {
      return { iso: null, dateKey: null, hadValue: true, invalidReason: 'Objeto Date inválido' };
    }
    const { iso, dateKey } = formatIsoParts(
      raw.getFullYear(),
      raw.getMonth() + 1,
      raw.getDate(),
      raw.getHours(),
      raw.getMinutes(),
      raw.getSeconds()
    );
    return { iso, dateKey, hadValue: true };
  }

  if (typeof raw === 'number' && Number.isFinite(raw)) {
    // Fractional time only (Excel stores HH:mm as fraction 0 <= val < 1)
    if (raw >= 0 && raw < 1) {
      if (!fallbackDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(fallbackDateKey)) {
        return {
          iso: null,
          dateKey: null,
          hadValue: true,
          invalidReason: 'Horário isolado sem data base de referência',
        };
      }
      const totalSeconds = Math.round(raw * 86_400);
      const hour = Math.floor(totalSeconds / 3600) % 24;
      const minute = Math.floor((totalSeconds % 3600) / 60);
      const second = totalSeconds % 60;
      const [y, m, d] = fallbackDateKey.split('-').map(Number);
      const { iso, dateKey } = formatIsoParts(y, m, d, hour, minute, second);
      return { iso, dateKey, hadValue: true };
    }

    // Excel serial date (days since 1899-12-30 UTC, timezone-neutral)
    if (raw >= 25_000 && raw <= 80_000) {
      const wholeDays = Math.floor(raw);
      const frac = raw - wholeDays;
      const utcMs = Date.UTC(1899, 11, 30) + wholeDays * 86_400_000;
      const baseDt = new Date(utcMs);
      const year = baseDt.getUTCFullYear();
      const month = baseDt.getUTCMonth() + 1;
      const day = baseDt.getUTCDate();
      if (!isCalendarDateValid(year, month, day)) {
        return { iso: null, dateKey: null, hadValue: true, invalidReason: `Serial Excel inválido (${raw})` };
      }
      if (frac > 0.00001) {
        const totalSeconds = Math.round(frac * 86_400);
        const carryDays = Math.floor(totalSeconds / 86_400);
        const finalDt = new Date(utcMs + carryDays * 86_400_000);
        const hour = Math.floor((totalSeconds % 86_400) / 3600);
        const minute = Math.floor((totalSeconds % 3600) / 60);
        const second = totalSeconds % 60;
        const { iso, dateKey } = formatIsoParts(
          finalDt.getUTCFullYear(),
          finalDt.getUTCMonth() + 1,
          finalDt.getUTCDate(),
          hour,
          minute,
          second
        );
        return { iso, dateKey, hadValue: true };
      }
      const { iso, dateKey } = formatIsoParts(year, month, day);
      return { iso, dateKey, hadValue: true };
    }

    return {
      iso: null,
      dateKey: null,
      hadValue: true,
      invalidReason: `Valor numérico fora de faixa de data (${raw})`,
    };
  }

  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === '-' || trimmed === '—' || trimmed.toLowerCase() === 'null') {
    return { iso: null, dateKey: null, hadValue: false };
  }

  // Time-only string: HH:mm or HH:mm:ss combined with fallbackDateKey
  const timeOnly = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (timeOnly) {
    const hour = Number(timeOnly[1]);
    const minute = Number(timeOnly[2]);
    const second = Number(timeOnly[3] ?? '0');
    if (hour > 23 || minute > 59 || second > 59) {
      return { iso: null, dateKey: null, hadValue: true, invalidReason: `Horário inválido ("${trimmed}")` };
    }
    if (!fallbackDateKey || !/^\d{4}-\d{2}-\d{2}$/.test(fallbackDateKey)) {
      return {
        iso: null,
        dateKey: null,
        hadValue: true,
        invalidReason: `Horário "${trimmed}" sem data base para compor data/hora completa`,
      };
    }
    const [y, m, d] = fallbackDateKey.split('-').map(Number);
    const { iso, dateKey } = formatIsoParts(y, m, d, hour, minute, second);
    return { iso, dateKey, hadValue: true };
  }

  // BR format: D/M/YYYY or DD/MM/YYYY or DD/MM/YY with optional HH:mm[:ss] (accepts "/" or "-")
  const brMatch = trimmed.match(
    /^(\d{1,3})[\/\-](\d{1,3})[\/\-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]);
    let year = Number(brMatch[3]);
    if (brMatch[3].length === 2) {
      year += year >= 70 ? 1900 : 2000;
    }

    if (!isCalendarDateValid(year, month, day)) {
      return {
        iso: null,
        dateKey: null,
        hadValue: true,
        invalidReason: `Data inválida ("${trimmed}")`,
      };
    }

    if (brMatch[4] !== undefined && brMatch[5] !== undefined) {
      const hour = Number(brMatch[4]);
      const minute = Number(brMatch[5]);
      const second = Number(brMatch[6] ?? '0');
      if (hour > 23 || minute > 59 || second > 59) {
        return {
          iso: null,
          dateKey: null,
          hadValue: true,
          invalidReason: `Horário inválido ("${trimmed}")`,
        };
      }
      const { iso, dateKey } = formatIsoParts(year, month, day, hour, minute, second);
      return { iso, dateKey, hadValue: true };
    }

    const { iso, dateKey } = formatIsoParts(year, month, day);
    return { iso, dateKey, hadValue: true };
  }

  // ISO format: YYYY-MM-DD [HH:mm[:ss]]
  const isoMatch = trimmed.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?Z?)?$/
  );
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isCalendarDateValid(year, month, day)) {
      return {
        iso: null,
        dateKey: null,
        hadValue: true,
        invalidReason: `Data ISO inválida ("${trimmed}")`,
      };
    }
    if (isoMatch[4] !== undefined && isoMatch[5] !== undefined) {
      const hour = Number(isoMatch[4]);
      const minute = Number(isoMatch[5]);
      const second = Number(isoMatch[6] ?? '0');
      if (hour > 23 || minute > 59 || second > 59) {
        return {
          iso: null,
          dateKey: null,
          hadValue: true,
          invalidReason: `Horário ISO inválido ("${trimmed}")`,
        };
      }
      const { iso, dateKey } = formatIsoParts(year, month, day, hour, minute, second);
      return { iso, dateKey, hadValue: true };
    }
    const { iso, dateKey } = formatIsoParts(year, month, day);
    return { iso, dateKey, hadValue: true };
  }

  return {
    iso: null,
    dateKey: null,
    hadValue: true,
    invalidReason: `Formato de data/hora não reconhecido ("${trimmed}")`,
  };
}

function detectHeaderRowIndex(matrix: unknown[][]): number {
  const maxScan = Math.min(matrix.length, 20);
  let bestIdx = 0;
  let bestScore = -1;

  for (let r = 0; r < maxScan; r += 1) {
    const row = matrix[r] ?? [];
    const tokens = row.map(normalizeImportToken).filter(Boolean);
    if (tokens.length === 0) continue;

    let score = 0;
    for (const token of tokens) {
      if (HEADER_SCORE_TOKENS.has(token)) {
        score += 10;
      } else if (Array.from(HEADER_SCORE_TOKENS).some((known) => token.includes(known))) {
        score += 4;
      } else if (/^[a-z]/.test(token) && token.length <= 35) {
        score += 1;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = r;
    }
  }

  return bestIdx;
}

function isSummaryOrFooterRow(cells: Array<{ header: string; value: unknown }>): boolean {
  const nonEmpty = cells.filter((c) => isCellNonEmpty(c.value));
  if (nonEmpty.length === 0) return true;

  const firstText = normalizeImportToken(nonEmpty[0].value);
  if (
    nonEmpty.length <= 3 &&
    (firstText === 'total' ||
      firstText === 'subtotal' ||
      firstText === 'total geral' ||
      firstText.startsWith('total ') ||
      firstText === 'meta' ||
      firstText === 'resumo')
  ) {
    return true;
  }

  return false;
}

export function extractInputsAuxMetadata(matrix: unknown[][], sheetName?: string): ParsedInputsMetadata {
  const drivers: AuxDriverInput[] = [];
  const factories: AuxFactoryInput[] = [];
  const vehicles: AuxVehicleInput[] = [];
  const seenDrivers = new Set<string>();
  const seenFactories = new Set<string>();
  const seenVehicles = new Set<string>();

  for (let r = 0; r < matrix.length; r += 1) {
    const row = matrix[r] ?? [];
    const normCells = row.map(normalizeImportToken);

    // Detect Driver subtable block (NEVER include CPF/RG/CNH)
    const drvCodeCol = normCells.findIndex(
      (c) => c === 'cod motorista' || c === 'codigo motorista' || c === 'matricula' || c === 'cod'
    );
    const drvNameCol = normCells.findIndex(
      (c) =>
        (c === 'motorista' || c === 'nome motorista' || c === 'nome') &&
        !SENSITIVE_PII_TOKENS.some((p) => c.includes(p))
    );
    const drvNickCol = normCells.findIndex((c) => c === 'apelido' || c === 'cracha');

    if (drvCodeCol >= 0 && drvNameCol >= 0 && drvCodeCol !== drvNameCol) {
      for (let rr = r + 1; rr < matrix.length; rr += 1) {
        const subRow = matrix[rr] ?? [];
        const rawCode = String(subRow[drvCodeCol] ?? '').trim();
        const rawName = String(subRow[drvNameCol] ?? '').trim();
        if (!rawCode && !rawName) break;
        const codeToken = normalizeImportToken(rawCode);
        if (HEADER_SCORE_TOKENS.has(codeToken) || codeToken === 'total') break;
        if (rawCode && rawName) {
          const key = `${rawCode.toUpperCase()}|${rawName.toUpperCase()}`;
          if (!seenDrivers.has(key)) {
            seenDrivers.add(key);
            const rawNick = drvNickCol >= 0 ? String(subRow[drvNickCol] ?? '').trim() : '';
            drivers.push({
              code: rawCode.toUpperCase(),
              name: rawName,
              apelido: rawNick || undefined,
            });
          }
        }
      }
    }

    // Detect Factory subtable block
    const facCodeCol = normCells.findIndex(
      (c) => c === 'cod fabrica' || c === 'codigo fabrica' || c === 'fabrica cod'
    );
    const facNameCol = normCells.findIndex(
      (c) => c === 'fabrica' || c === 'nome fabrica' || c === 'unidade' || c === 'destino'
    );
    const facUfCol = normCells.findIndex((c) => c === 'uf' || c === 'estado');

    if (facCodeCol >= 0 && facNameCol >= 0 && facCodeCol !== facNameCol) {
      for (let rr = r + 1; rr < matrix.length; rr += 1) {
        const subRow = matrix[rr] ?? [];
        const rawCode = String(subRow[facCodeCol] ?? '').trim();
        const rawName = String(subRow[facNameCol] ?? '').trim();
        if (!rawCode && !rawName) break;
        const codeToken = normalizeImportToken(rawCode);
        if (HEADER_SCORE_TOKENS.has(codeToken) || codeToken === 'total') break;
        if (rawCode && rawName) {
          const key = `${rawCode.toUpperCase()}|${rawName.toUpperCase()}`;
          if (!seenFactories.has(key)) {
            seenFactories.add(key);
            const rawUf = facUfCol >= 0 ? String(subRow[facUfCol] ?? '').trim().toUpperCase().slice(0, 2) : '';
            factories.push({
              code: rawCode.toUpperCase(),
              name: rawName,
              uf: /^[A-Z]{2}$/.test(rawUf) ? rawUf : undefined,
            });
          }
        }
      }
    }

    // Detect Vehicle / Carreta subtable block
    const vehCol = normCells.findIndex(
      (c) => c === 'carreta' || c === 'placa' || c === 'veiculo' || c === 'caminhao'
    );
    const modelCol = normCells.findIndex((c) => c === 'modelo' || c === 'frota' || c === 'tipo');

    if (vehCol >= 0) {
      for (let rr = r + 1; rr < matrix.length; rr += 1) {
        const subRow = matrix[rr] ?? [];
        const rawPlate = String(subRow[vehCol] ?? '')
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, '');
        if (!rawPlate) break;
        if (rawPlate.length >= 5 && rawPlate.length <= 16 && /^[A-Z]{3}/.test(rawPlate)) {
          if (!seenVehicles.has(rawPlate)) {
            seenVehicles.add(rawPlate);
            const model = modelCol >= 0 ? String(subRow[modelCol] ?? '').trim() : '';
            vehicles.push({ plate: rawPlate, model: model || undefined });
          }
        } else if (normalizeImportToken(rawPlate) === 'total') {
          break;
        }
      }
    }
  }

  const parts: string[] = [];
  if (drivers.length > 0) parts.push(`${drivers.length} motorista(s)`);
  if (factories.length > 0) parts.push(`${factories.length} fábrica(s)`);
  if (vehicles.length > 0) parts.push(`${vehicles.length} carreta(s)`);

  return {
    sheetName,
    drivers,
    factories,
    vehicles,
    summaryText: parts.length > 0 ? `Aba INPUTS: ${parts.join(', ')}` : undefined,
  };
}

export function mergeAuxInputsMetadata(list: ParsedInputsMetadata[]): ParsedInputsMetadata {
  const drivers: AuxDriverInput[] = [];
  const factories: AuxFactoryInput[] = [];
  const vehicles: AuxVehicleInput[] = [];
  const seenD = new Set<string>();
  const seenF = new Set<string>();
  const seenV = new Set<string>();
  const sheetNames: string[] = [];

  for (const item of list) {
    if (item.sheetName) sheetNames.push(item.sheetName);
    for (const d of item.drivers) {
      const k = `${d.code}|${d.name}`.toUpperCase();
      if (!seenD.has(k)) {
        seenD.add(k);
        drivers.push(d);
      }
    }
    for (const f of item.factories) {
      const k = `${f.code}|${f.name}`.toUpperCase();
      if (!seenF.has(k)) {
        seenF.add(k);
        factories.push(f);
      }
    }
    for (const v of item.vehicles) {
      const k = v.plate.toUpperCase();
      if (!seenV.has(k)) {
        seenV.add(k);
        vehicles.push(v);
      }
    }
  }

  const parts: string[] = [];
  if (drivers.length > 0) parts.push(`${drivers.length} motorista(s)`);
  if (factories.length > 0) parts.push(`${factories.length} fábrica(s)`);
  if (vehicles.length > 0) parts.push(`${vehicles.length} carreta(s)`);

  return {
    sheetName: sheetNames.join(', ') || undefined,
    drivers,
    factories,
    vehicles,
    summaryText: parts.length > 0 ? `Referências INPUTS: ${parts.join(', ')}` : undefined,
  };
}

function selectSheetNames(sheetNames: string[]): { dadosSheetName: string; inputsSheetName?: string } {
  if (sheetNames.length === 0) {
    throw new Error('A planilha não possui abas legíveis.');
  }

  const normalized = sheetNames.map((name) => ({ name, token: normalizeImportToken(name) }));
  const inputsEntry =
    normalized.find((s) => s.token === 'inputs') ??
    normalized.find((s) => s.token.includes('input'));

  const dadosEntry =
    normalized.find((s) => s.token === 'dados') ??
    normalized.find((s) => s.token.includes('dados')) ??
    normalized.find((s) => s.name !== inputsEntry?.name && !s.token.includes('aux') && !s.token.includes('param')) ??
    normalized[0];

  return {
    dadosSheetName: dadosEntry.name,
    inputsSheetName: inputsEntry && inputsEntry.name !== dadosEntry.name ? inputsEntry.name : undefined,
  };
}

export function parseImportMatrix(
  matrix: unknown[][],
  fileName: string,
  dadosSheetName = 'DADOS',
  sheetNames: string[] = [dadosSheetName],
  auxInputs: ParsedInputsMetadata = { drivers: [], factories: [], vehicles: [] }
): ParsedImportWorkbook {
  if (matrix.length === 0) {
    return {
      fileName,
      sheetNames,
      dadosSheetName,
      inputsSheetName: auxInputs.sheetName,
      headerRowNumber: 1,
      headers: [],
      rows: [],
      skippedEmptyRows: 0,
      skippedSummaryRows: 0,
      auxInputs,
    };
  }

  const headerIdx = detectHeaderRowIndex(matrix);
  const rawHeaderRow = matrix[headerIdx] ?? [];

  const columnEntries: Array<{ colIndex: number; header: string }> = [];
  const usedHeaders = new Set<string>();

  for (let c = 0; c < rawHeaderRow.length; c += 1) {
    const cleaned = String(rawHeaderRow[c] ?? '').replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    // Strip any PII/CPF column immediately on ingestion
    const norm = normalizeImportToken(cleaned);
    if (SENSITIVE_PII_TOKENS.some((p) => norm === p || norm.startsWith(`${p} `))) continue;

    let finalHeader = cleaned;
    let suffix = 2;
    while (usedHeaders.has(finalHeader)) {
      finalHeader = `${cleaned} (${suffix})`;
      suffix += 1;
    }
    usedHeaders.add(finalHeader);
    columnEntries.push({ colIndex: c, header: finalHeader });
  }

  const rows: Array<Record<string, unknown>> = [];
  let skippedEmptyRows = 0;
  let skippedSummaryRows = 0;

  for (let r = headerIdx + 1; r < matrix.length; r += 1) {
    const rawRow = matrix[r] ?? [];
    const cells = columnEntries.map((col) => ({
      header: col.header,
      value: rawRow[col.colIndex],
    }));

    const hasAnyValue = cells.some((c) => isCellNonEmpty(c.value));
    if (!hasAnyValue) {
      skippedEmptyRows += 1;
      continue;
    }

    if (isSummaryOrFooterRow(cells)) {
      skippedSummaryRows += 1;
      continue;
    }

    const rowObj: Record<string, unknown> = {
      __sourceFileName: fileName,
      __sourceSheetName: dadosSheetName,
      __originalRowIndex: r + 1, // 1-based Excel row index
    };
    for (const cell of cells) {
      rowObj[cell.header] =
        typeof cell.value === 'string' ? cell.value.trim() : cell.value ?? '';
    }
    rows.push(rowObj);
  }

  return {
    fileName,
    sheetNames,
    dadosSheetName,
    inputsSheetName: auxInputs.sheetName,
    headerRowNumber: headerIdx + 1,
    headers: columnEntries.map((c) => c.header),
    rows,
    skippedEmptyRows,
    skippedSummaryRows,
    auxInputs,
  };
}

export function parseImportWorkbookBuffer(
  buffer: ArrayBuffer,
  fileName: string
): ParsedImportWorkbook {
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const decoded = decodeCsvBytesSmart(buffer);
    const matrix = parseDelimitedTextToMatrix(decoded);
    return parseImportMatrix(matrix, fileName, 'CSV');
  }

  const workbook = XLSX.read(buffer, {
    type: 'array',
    cellDates: false,
    raw: true,
  });

  const { dadosSheetName, inputsSheetName } = selectSheetNames(workbook.SheetNames);
  const dadosSheet = workbook.Sheets[dadosSheetName];
  const dadosRef = dadosSheet?.['!ref'] ? XLSX.utils.decode_range(dadosSheet['!ref']) : null;
  const dadosMatrix = XLSX.utils.sheet_to_json<unknown[]>(dadosSheet, {
    header: 1,
    defval: '',
    blankrows: true,
    raw: true,
    range: dadosRef ? { s: { r: 0, c: 0 }, e: dadosRef.e } : undefined,
  });

  let auxInputs: ParsedInputsMetadata = { drivers: [], factories: [], vehicles: [] };
  if (inputsSheetName && workbook.Sheets[inputsSheetName]) {
    const inputsSheet = workbook.Sheets[inputsSheetName];
    const inputsRef = inputsSheet['!ref'] ? XLSX.utils.decode_range(inputsSheet['!ref']) : null;
    const inputsMatrix = XLSX.utils.sheet_to_json<unknown[]>(inputsSheet, {
      header: 1,
      defval: '',
      blankrows: true,
      raw: true,
      range: inputsRef ? { s: { r: 0, c: 0 }, e: inputsRef.e } : undefined,
    });
    auxInputs = extractInputsAuxMetadata(inputsMatrix, inputsSheetName);
  }

  return parseImportMatrix(
    dadosMatrix,
    fileName,
    dadosSheetName,
    workbook.SheetNames,
    auxInputs
  );
}

export function formatImportedPeriodsList(dates: Array<string | null | undefined>): string[] {
  const monthKeys = new Set<string>();
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

  for (const raw of dates) {
    if (!raw) continue;
    const match = String(raw).match(/^(\d{4})-(\d{2})/);
    if (match) {
      monthKeys.add(`${match[1]}-${match[2]}`);
    }
  }

  return Array.from(monthKeys)
    .sort()
    .map((key) => {
      const [y, m] = key.split('-').map(Number);
      return `${months[(m || 1) - 1]}/${String(y).slice(-2)}`;
    });
}

export function suggestDefaultImportType(headers: string[]): ImportDataType {
  const norm = headers.map(normalizeImportToken);
  if (norm.some((h) => h.includes('motorista') || h.includes('fabrica') || h.includes('puxada'))) {
    return 'TRIPS';
  }
  if (norm.some((h) => h.includes('refeic') || h.includes('valor'))) {
    return 'MEALS';
  }
  if (norm.some((h) => h.includes('competencia') || h.includes('meta'))) {
    return 'PRODUCTIVITY';
  }
  if (norm.some((h) => h.includes('km inicial') && h.includes('km final')) && !norm.some((h) => h.includes('fabrica'))) {
    return 'MILEAGE';
  }
  return 'TRIPS';
}
