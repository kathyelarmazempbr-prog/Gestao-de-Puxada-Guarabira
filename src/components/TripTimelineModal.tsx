import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Edit3,
  ExternalLink,
  FileImage,
  History,
  MapPin,
  Maximize2,
  Navigation,
  ShieldAlert,
  Truck,
  X,
} from 'lucide-react';
import { TripStatusBadge } from './StatusBadge.tsx';
import { api } from '../services/api.ts';
import type { Occurrence, Trip, TripStatus } from '../types.ts';
import { OCCURRENCE_TYPE_LABELS, TRIP_STATUS_META } from '../utils/analytics.ts';
import { DATA_ORIGIN_META } from '../utils/logisticsModules.ts';
import {
  computeTripTimeline,
  formatChronometer,
  formatCompactElapsed,
  isTripActive,
} from '../utils/liveOperations.ts';
import { formatTripScheduleDisplay } from '../utils/scheduling.ts';

interface TripTimelineModalProps {
  trip: Trip | null;
  occurrences: Occurrence[];
  isAdmin: boolean;
  delayAlertHours?: number;
  onClose: () => void;
  onUpdated: (trip: Trip) => void;
}

function toDateTimeLocalInput(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function formatExactTime(iso?: string): string {
  if (!iso) return 'Pendente';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function TripTimelineModal({
  trip,
  occurrences,
  isAdmin,
  delayAlertHours = 12,
  onClose,
  onUpdated,
}: TripTimelineModalProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showCorrectForm, setShowCorrectForm] = useState(false);
  const [justification, setJustification] = useState('');
  const [corrStatus, setCorrStatus] = useState<TripStatus>('CONCLUIDA');
  const [corrDeparture, setCorrDeparture] = useState('');
  const [corrArrival, setCorrArrival] = useState('');
  const [corrLoadingStart, setCorrLoadingStart] = useState('');
  const [corrLoadingEnd, setCorrLoadingEnd] = useState('');
  const [corrReturn, setCorrReturn] = useState('');
  const [corrKm, setCorrKm] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedImage, setSelectedImage] = useState<{ url: string; title: string } | null>(null);

  useEffect(() => {
    if (!trip || !isTripActive(trip)) return;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [trip]);

  useEffect(() => {
    if (!trip) return;
    setShowCorrectForm(false);
    setJustification('');
    setError(null);
    setCorrStatus(trip.status);
    setCorrDeparture(toDateTimeLocalInput(trip.departureDate));
    setCorrArrival(toDateTimeLocalInput(trip.arrivalDate));
    setCorrLoadingStart(toDateTimeLocalInput(trip.unloadingStartDate || trip.unloadingDate));
    setCorrLoadingEnd(toDateTimeLocalInput(trip.factoryDepartureDate || trip.unloadingEndDate));
    setCorrReturn(toDateTimeLocalInput(trip.returnDate || trip.endDate));
    setCorrKm(trip.kmDriven !== undefined ? String(trip.kmDriven) : '');
  }, [trip]);

  if (!trip) return null;

  const timeline = computeTripTimeline(trip, nowMs, delayAlertHours);
  const tripOccurrences = occurrences.filter((o) => o.tripId === trip.id);

  async function handleAdminCorrect(e: FormEvent) {
    e.preventDefault();
    if (!trip) return;
    setSaving(true);
    setError(null);
    try {
      const toIsoIfPresent = (val: string) => (val ? new Date(val).toISOString() : '');
      const updated = await api.adminCorrectTrip(trip.id, {
        justification: justification.trim(),
        status: corrStatus,
        departureDate: toIsoIfPresent(corrDeparture),
        arrivalDate: toIsoIfPresent(corrArrival),
        unloadingStartDate: toIsoIfPresent(corrLoadingStart),
        factoryDepartureDate: toIsoIfPresent(corrLoadingEnd),
        returnDate: toIsoIfPresent(corrReturn),
        kmDriven: corrKm !== '' ? Number(corrKm) : undefined,
      });
      setShowCorrectForm(false);
      onUpdated(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar correção administrativa.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#020612]/85 p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="timeline-modal-title"
    >
      <div className="w-full max-w-3xl rounded-2xl surface-card shadow-2xl overflow-hidden my-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-blue-500/20 bg-gradient-to-r from-[#091533] via-[#0F2352] to-[#0A193D]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              {trip.orderNumbers && trip.orderNumbers.length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-300">Pedido(s):</span>
                  {trip.orderNumbers.map((order) => (
                    <span
                      key={order}
                      className="px-2.5 py-0.5 rounded-lg bg-blue-500/20 border border-cyan-400/35 font-mono text-sm font-extrabold text-cyan-200"
                    >
                      {order}
                    </span>
                  ))}
                </div>
              ) : (
                <h3 id="timeline-modal-title" className="text-lg font-extrabold font-mono text-white">
                  Viagem #{trip.tripNumber}
                </h3>
              )}
              <TripStatusBadge status={trip.status} />
              {timeline.isDelayed && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/20 border border-rose-400/40 text-[11px] font-semibold text-rose-200">
                  <AlertTriangle className="h-3 w-3" /> Atrasada
                </span>
              )}
              {trip.originSource === 'MOTORISTA' && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-400/30 text-[11px] font-semibold text-cyan-200">
                  Registro pelo Motorista
                </span>
              )}
              {trip.dataOrigin && (
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                    trip.dataOrigin === 'TEMPO_REAL'
                      ? 'bg-emerald-500/15 border-emerald-400/35 text-emerald-200'
                      : trip.dataOrigin === 'IMPORTACAO'
                      ? 'bg-amber-500/15 border-amber-400/35 text-amber-200'
                      : 'bg-blue-500/15 border-blue-400/35 text-blue-200'
                  }`}
                >
                  Origem: {DATA_ORIGIN_META[trip.dataOrigin].shortLabel}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 mt-1 truncate">
              Motorista: <strong className="text-white">{trip.driverCode} — {trip.driverName}</strong> ·{' '}
              Veículo:{' '}
              <strong className="font-mono text-cyan-300">
                {trip.vehiclePlate && trip.vehiclePlate !== 'PENDENTE' ? trip.vehiclePlate : 'Pendente de associação'}
              </strong>{' '}
              ·{' '}
              Destino: <strong className="text-white">{trip.factoryCode} — {trip.factoryName}/{trip.factoryUf}</strong>
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
              {formatTripScheduleDisplay(trip, '') && (
                <span className="px-2 py-0.5 rounded-md bg-[#060E23] border border-blue-500/30 font-mono text-cyan-200">
                  Agendamento: {formatTripScheduleDisplay(trip, '')}
                </span>
              )}
              {trip.assumedAt && (
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/35 text-emerald-200">
                  Assumida em {formatExactTime(trip.assumedAt)}
                  {trip.assumedByName ? ` por ${trip.assumedByName}` : ''}
                </span>
              )}
              {trip.overrideTimeOff && (
                <span className="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/35 text-amber-200">
                  Autorização excepcional em dia de folga
                </span>
              )}
              {trip.nfSaida && (
                <span className="px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-400/30 font-mono text-slate-200">
                  NF Saída: {trip.nfSaida}
                </span>
              )}
              {trip.nfChegada && (
                <span className="px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-400/30 font-mono text-slate-200">
                  NF Chegada: {trip.nfChegada}
                </span>
              )}
              {trip.sourceFileName && (
                <span className="px-2 py-0.5 rounded-md bg-white/[0.06] border border-white/15 font-mono text-slate-300">
                  Planilha: {trip.sourceFileName}
                  {trip.sourceSheetName ? ` (${trip.sourceSheetName})` : ''}
                  {trip.originalRowIndex ? ` · Linha ${trip.originalRowIndex}` : ''}
                </span>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar timeline da viagem"
            className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 shrink-0 cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          {(trip.isIncomplete || (trip.importWarnings && trip.importWarnings.length > 0)) && (
            <div className="rounded-xl bg-amber-500/15 border border-amber-400/40 p-3.5 text-xs text-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <strong className="text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Registro Importado com Pendência / Alerta para Conferência
                </strong>
                {trip.importWarnings && trip.importWarnings.length > 0 ? (
                  <ul className="list-disc pl-4 space-y-0.5 text-amber-100/90">
                    {trip.importWarnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                ) : (
                  <p>Existem campos em aberto aguardando confirmação administrativa.</p>
                )}
              </div>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => setShowCorrectForm(true)}
                  className="px-3 py-1.5 rounded-lg bg-amber-500/25 hover:bg-amber-500/35 border border-amber-400/40 text-xs font-semibold text-amber-100 shrink-0 cursor-pointer"
                >
                  Ajustar Horários / KM
                </button>
              )}
            </div>
          )}
          {trip.adjustmentRequestedAt && (
            <div className="rounded-xl bg-amber-500/15 border border-amber-400/40 p-3.5 text-xs text-amber-100">
              <strong className="text-amber-300 block mb-0.5">
                Solicitação de Ajuste Registrada ({formatExactTime(trip.adjustmentRequestedAt)})
              </strong>
              <p>{trip.adjustmentRequestReason || 'Sem motivo detalhado.'}</p>
            </div>
          )}
          {/* Live Timers & KPI Breakdown */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
            <MetricPill
              label="Tempo Total"
              value={formatChronometer(timeline.totalElapsedMs)}
              highlight={isTripActive(trip)}
            />
            <MetricPill
              label="Etapa Atual"
              value={isTripActive(trip) ? formatChronometer(timeline.currentStageElapsedMs) : 'Concluída'}
              highlight={isTripActive(trip)}
            />
            <MetricPill label="TMV (Ida)" value={formatCompactElapsed(timeline.outboundMs)} />
            <MetricPill label="TME (Espera)" value={formatCompactElapsed(timeline.waitMs)} />
            <MetricPill label="TMA (Carga)" value={formatCompactElapsed(timeline.loadingMs)} />
            <MetricPill label="Retorno" value={formatCompactElapsed(timeline.returnMs)} />
          </div>

          {/* 5-Stage Sequential Timeline */}
          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2 mb-4">
              <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                Linha do Tempo Operacional (5 Etapas)
              </h4>
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono font-semibold text-slate-200">
                {trip.startKm !== undefined && (
                  <span>
                    KM Inicial: <strong className="text-white">{trip.startKm.toLocaleString('pt-BR')} km</strong>
                  </span>
                )}
                {trip.endKm !== undefined && (
                  <span>
                    KM Final: <strong className="text-white">{trip.endKm.toLocaleString('pt-BR')} km</strong>
                  </span>
                )}
                {trip.kmDriven !== undefined && (
                  <span>
                    Distância: <strong className="text-cyan-300">{trip.kmDriven.toLocaleString('pt-BR')} km</strong>
                  </span>
                )}
              </div>
            </div>

            <ol className="space-y-3.5">
              {timeline.stages.map((stage, idx) => {
                const isDone = stage.state === 'COMPLETED';
                const isCurrent = stage.state === 'CURRENT';
                return (
                  <li key={stage.step} className="relative flex gap-3.5">
                    {idx < timeline.stages.length - 1 && (
                      <span
                        aria-hidden="true"
                        className={`absolute left-[13px] top-7 bottom-[-16px] w-0.5 ${
                          isDone ? 'bg-cyan-400/50' : 'bg-blue-500/20'
                        }`}
                      />
                    )}
                    <div
                      className={`h-7 w-7 rounded-full flex items-center justify-center text-xs font-mono font-bold shrink-0 border ${
                        isDone
                          ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200'
                          : isCurrent
                          ? 'bg-blue-600/30 border-cyan-300 text-white animate-pulse'
                          : 'bg-[#08132B] border-blue-500/25 text-slate-500'
                      }`}
                    >
                      {isDone ? <CheckCircle2 className="h-4 w-4" /> : stage.order}
                    </div>

                    <div
                      className={`flex-1 rounded-xl p-3 border ${
                        isCurrent
                          ? 'bg-blue-600/15 border-cyan-400/45'
                          : isDone
                          ? 'bg-[#08132B]/90 border-blue-500/20'
                          : 'bg-[#040916]/60 border-blue-500/10 opacity-70'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs sm:text-sm font-bold text-white">{stage.label}</span>
                        <div className="flex items-center gap-2">
                          {stage.durationLabel && (
                            <span className="px-2 py-0.5 rounded-md bg-blue-500/15 border border-blue-400/25 text-[11px] font-mono text-cyan-200">
                              +{stage.durationLabel}
                            </span>
                          )}
                          <span
                            className={`text-xs font-mono ${
                              isDone ? 'text-slate-200' : isCurrent ? 'text-cyan-300 font-semibold' : 'text-slate-500'
                            }`}
                          >
                            {isDone
                              ? formatExactTime(stage.recordedAt)
                              : isCurrent
                              ? `Em andamento (${formatChronometer(timeline.currentStageElapsedMs)})`
                              : 'Aguardando etapa'}
                          </span>
                        </div>
                      </div>

                      {(stage.recordedByName || stage.gps || stage.correctedByAdmin) && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
                          {stage.recordedByName && <span>Registrado por: {stage.recordedByName}</span>}
                          {stage.gps && (
                            <a
                              href={`https://www.google.com/maps?q=${stage.gps.lat},${stage.gps.lng}`}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-cyan-300 hover:underline font-mono"
                            >
                              <MapPin className="h-3 w-3" />
                              {stage.gps.lat.toFixed(5)}, {stage.gps.lng.toFixed(5)}
                            </a>
                          )}
                          {stage.correctedByAdmin && (
                            <span className="text-amber-300">
                              Corrigido pelo Admin: {stage.correctionJustification}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>

          {/* Admin GPS Traceability Section */}
          {isAdmin && (
            <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4 sm:p-5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5 mb-3">
                <MapPin className="h-3.5 w-3.5" />
                Rastreabilidade GPS das Etapas (Visível Apenas para Administradores)
              </h4>
              {timeline.stages.some((s) => s.gps) ? (
                <div className="space-y-2.5">
                  {timeline.stages
                    .filter((s) => s.gps)
                    .map((stage) => (
                      <div
                        key={`gps-${stage.step}`}
                        className="rounded-lg bg-[#08132B] border border-blue-500/25 p-3 text-xs flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-white">{stage.label}</span>
                            <span className="font-mono text-[11px] text-slate-400">
                              {stage.recordedAt ? formatExactTime(stage.recordedAt) : '—'}
                            </span>
                          </div>
                          {stage.recordedByName && (
                            <p className="text-[11px] text-slate-400">Motorista: {stage.recordedByName}</p>
                          )}
                          {stage.gps && (
                            <p className="font-mono text-[11px] text-cyan-300">
                              Lat/Lng: {stage.gps.lat.toFixed(6)}, {stage.gps.lng.toFixed(6)}
                              {stage.gps.accuracy !== undefined && ` • Precisão: ${stage.gps.accuracy}m`}
                            </p>
                          )}
                        </div>
                        {stage.gps && (
                          <a
                            href={`https://www.google.com/maps?q=${stage.gps.lat},${stage.gps.lng}`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-500/20 border border-cyan-400/35 text-xs font-semibold text-cyan-200 hover:bg-blue-500/30 cursor-pointer"
                          >
                            <ExternalLink className="h-3.5 w-3.5" /> Abrir no Google Maps
                          </a>
                        )}
                      </div>
                    ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  Nenhum registro de coordenadas GPS capturado nas etapas operacionais desta viagem até o momento.
                </p>
              )}
            </div>
          )}

          {/* Occurrences */}
          <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4 sm:p-5">
            <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5 mb-3">
              <AlertTriangle className="h-3.5 w-3.5" />
              Ocorrências Vinculadas ({tripOccurrences.length})
            </h4>
            {tripOccurrences.length === 0 ? (
              <p className="text-xs text-slate-400">Nenhuma ocorrência registrada nesta viagem.</p>
            ) : (
              <div className="space-y-3">
                {tripOccurrences.map((occ) => (
                  <div
                    key={occ.id}
                    className="rounded-xl bg-amber-500/10 border border-amber-400/25 p-3 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-amber-200">{OCCURRENCE_TYPE_LABELS[occ.type]}</span>
                      <span className="font-mono text-slate-300">{formatExactTime(occ.date)}</span>
                    </div>
                    <p className="text-slate-100">{occ.description}</p>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                      <span>Por: {occ.registeredByName}</span>
                      {occ.gps && (
                        <a
                          href={`https://www.google.com/maps?q=${occ.gps.lat},${occ.gps.lng}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-cyan-300 hover:underline font-mono"
                        >
                          <Navigation className="h-3 w-3" />
                          {occ.gps.lat.toFixed(5)}, {occ.gps.lng.toFixed(5)}
                        </a>
                      )}
                    </div>
                    {occ.photoDataUrl && (
                      <img
                        src={occ.photoDataUrl}
                        alt={`Foto da ocorrência ${occ.type}`}
                        className="mt-2 max-h-44 rounded-lg border border-amber-400/30 object-contain"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Attached Scheduling & Cargo Images */}
          {(trip.agendamentoImageUrl || trip.produtosImageUrl) && (
            <div className="rounded-xl bg-[#060E23]/90 border border-blue-500/20 p-4 sm:p-5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5 mb-3">
                <FileImage className="h-3.5 w-3.5" />
                Documentação e Fotos da Carga
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {trip.agendamentoImageUrl && (
                  <div className="rounded-xl bg-[#08132B] border border-blue-500/25 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-200">Comprovante de Agendamento</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedImage({
                            url: trip.agendamentoImageUrl!,
                            title: 'Comprovante de Agendamento na Fábrica',
                          })
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-cyan-200 cursor-pointer"
                      >
                        <Maximize2 className="h-3 w-3" /> Ampliar
                      </button>
                    </div>
                    <div
                      onClick={() =>
                        setSelectedImage({
                          url: trip.agendamentoImageUrl!,
                          title: 'Comprovante de Agendamento na Fábrica',
                        })
                      }
                      className="cursor-pointer rounded-lg overflow-hidden bg-black/50 border border-white/10 hover:border-cyan-400/50 transition-colors"
                    >
                      <img
                        src={trip.agendamentoImageUrl}
                        alt="Comprovante de Agendamento"
                        className="h-40 w-full object-contain"
                      />
                    </div>
                  </div>
                )}

                {trip.produtosImageUrl && (
                  <div className="rounded-xl bg-[#08132B] border border-blue-500/25 p-3 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-200">Foto dos Produtos / Carga</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedImage({
                            url: trip.produtosImageUrl!,
                            title: 'Foto dos Produtos / Carga',
                          })
                        }
                        className="inline-flex items-center gap-1 text-[11px] text-cyan-300 hover:text-cyan-200 cursor-pointer"
                      >
                        <Maximize2 className="h-3 w-3" /> Ampliar
                      </button>
                    </div>
                    <div
                      onClick={() =>
                        setSelectedImage({
                          url: trip.produtosImageUrl!,
                          title: 'Foto dos Produtos / Carga',
                        })
                      }
                      className="cursor-pointer rounded-lg overflow-hidden bg-black/50 border border-white/10 hover:border-cyan-400/50 transition-colors"
                    >
                      <img
                        src={trip.produtosImageUrl}
                        alt="Foto dos Produtos"
                        className="h-40 w-full object-contain"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {trip.notes && (
            <div className="rounded-xl bg-[#060E23]/70 border border-blue-500/15 p-3.5 text-xs">
              <span className="text-slate-400 block mb-1 font-semibold">Observações Operacionais</span>
              <p className="text-slate-200">{trip.notes}</p>
            </div>
          )}

          {trip.correctionHistory && trip.correctionHistory.length > 0 && (
            <div className="rounded-xl bg-[#060E23]/90 border border-amber-400/25 p-4 space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                <History className="h-3.5 w-3.5" />
                Histórico de Correções Auditadas ({trip.correctionHistory.length})
              </h4>
              <div className="space-y-2">
                {trip.correctionHistory.map((corr) => (
                  <div
                    key={corr.id}
                    className="rounded-lg bg-[#08132B] border border-amber-400/20 p-2.5 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">
                        Campo: <span className="font-mono text-cyan-300">{corr.field}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">
                        {formatExactTime(corr.correctedAt)} · {corr.correctedByName}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-slate-300">
                      Original: <span className="text-amber-200">{corr.originalValue || '—'}</span> → Novo:{' '}
                      <span className="text-emerald-300">{corr.newValue || '—'}</span>
                    </p>
                    <p className="text-[11px] text-slate-400">Justificativa: {corr.justification}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Admin Justified Correction */}
          {isAdmin && (
            <div className="rounded-xl border border-blue-500/25 bg-[#07112B] p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-slate-200">
                  <ShieldAlert className="h-4 w-4 text-amber-300 shrink-0" />
                  <span>
                    <strong className="text-white">Auditoria e Correção Administrativa:</strong> motoristas não podem editar viagens finalizadas. Apenas administradores podem corrigir com justificativa registrada.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCorrectForm((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-500/15 border border-blue-400/30 text-xs font-semibold text-cyan-200 hover:bg-blue-500/25 shrink-0 cursor-pointer"
                >
                  <Edit3 className="h-3.5 w-3.5" />
                  {showCorrectForm ? 'Ocultar' : 'Corrigir Horários'}
                </button>
              </div>

              {showCorrectForm && (
                <form onSubmit={handleAdminCorrect} className="mt-4 pt-4 border-t border-blue-500/15 space-y-3">
                  {error && (
                    <div className="rounded-lg bg-rose-500/15 border border-rose-400/35 p-2.5 text-xs text-rose-200">
                      {error}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label htmlFor="corr-status" className="block text-slate-300 mb-1">
                        Status
                      </label>
                      <select
                        id="corr-status"
                        value={corrStatus}
                        onChange={(e) => setCorrStatus(e.target.value as TripStatus)}
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 text-slate-100"
                      >
                        {(Object.keys(TRIP_STATUS_META) as TripStatus[]).map((st) => (
                          <option key={st} value={st} className="bg-[#08132B]">
                            {TRIP_STATUS_META[st].label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="corr-dep" className="block text-slate-300 mb-1">
                        1. Saída da Revenda
                      </label>
                      <input
                        id="corr-dep"
                        type="datetime-local"
                        value={corrDeparture}
                        onChange={(e) => setCorrDeparture(e.target.value)}
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 font-mono text-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="corr-arr" className="block text-slate-300 mb-1">
                        2. Chegada à Fábrica
                      </label>
                      <input
                        id="corr-arr"
                        type="datetime-local"
                        value={corrArrival}
                        onChange={(e) => setCorrArrival(e.target.value)}
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 font-mono text-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="corr-load-start" className="block text-slate-300 mb-1">
                        3. Entrada no Carregamento
                      </label>
                      <input
                        id="corr-load-start"
                        type="datetime-local"
                        value={corrLoadingStart}
                        onChange={(e) => setCorrLoadingStart(e.target.value)}
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 font-mono text-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="corr-load-end" className="block text-slate-300 mb-1">
                        4. Saída da Fábrica
                      </label>
                      <input
                        id="corr-load-end"
                        type="datetime-local"
                        value={corrLoadingEnd}
                        onChange={(e) => setCorrLoadingEnd(e.target.value)}
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 font-mono text-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="corr-ret" className="block text-slate-300 mb-1">
                        5. Chegada à Revenda
                      </label>
                      <input
                        id="corr-ret"
                        type="datetime-local"
                        value={corrReturn}
                        onChange={(e) => setCorrReturn(e.target.value)}
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 font-mono text-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor="corr-km" className="block text-slate-300 mb-1">
                        KM Percorridos
                      </label>
                      <input
                        id="corr-km"
                        type="number"
                        min={0}
                        value={corrKm}
                        onChange={(e) => setCorrKm(e.target.value)}
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 font-mono text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="corr-just" className="block text-slate-300 mb-1">
                        Justificativa obrigatória da correção *
                      </label>
                      <input
                        id="corr-just"
                        type="text"
                        required
                        minLength={5}
                        value={justification}
                        onChange={(e) => setJustification(e.target.value)}
                        placeholder="Ex.: Motorista ficou sem sinal na portaria da fábrica e confirmou horário via rádio"
                        className="w-full rounded-lg bg-[#060E23] border border-blue-500/25 px-2.5 py-2 text-slate-100 placeholder-slate-500"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCorrectForm(false)}
                      className="px-3.5 py-2 rounded-lg bg-slate-800 text-xs text-slate-200 cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={saving}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] text-xs font-semibold text-white cursor-pointer"
                    >
                      <Truck className="h-3.5 w-3.5" />
                      {saving ? 'Salvando...' : 'Aplicar Correção Auditada'}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>
      </div>

      {selectedImage && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={selectedImage.title}
          onClick={() => setSelectedImage(null)}
        >
          <div
            className="relative max-w-4xl w-full max-h-[90vh] flex flex-col items-center bg-[#07112B] border border-blue-500/30 rounded-2xl p-4 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between pb-3 border-b border-blue-500/20 text-sm font-bold text-white">
              <span>{selectedImage.title}</span>
              <div className="flex items-center gap-2">
                <a
                  href={selectedImage.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="p-1.5 rounded-lg text-cyan-300 hover:bg-white/10"
                  title="Abrir em nova aba"
                >
                  <ExternalLink className="h-4 w-4" />
                </a>
                <button
                  type="button"
                  onClick={() => setSelectedImage(null)}
                  className="p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="mt-3 flex-1 flex items-center justify-center overflow-auto max-h-[75vh] w-full">
              <img
                src={selectedImage.url}
                alt={selectedImage.title}
                className="max-h-[75vh] max-w-full object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MetricPill({
  label,
  value,
  highlight = false,
}: {
  label: string;
  value: string;
  highlight?: boolean;
}) {
  return (
    <div
      className={`rounded-xl px-3 py-2.5 border ${
        highlight
          ? 'bg-blue-600/20 border-cyan-400/40'
          : 'bg-[#060E23]/90 border-blue-500/20'
      }`}
    >
      <span className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        {label}
      </span>
      <span
        className={`mt-0.5 block text-sm font-mono font-bold tabular-nums ${
          highlight ? 'text-cyan-200' : 'text-white'
        }`}
      >
        {value}
      </span>
    </div>
  );
}
