import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { motion } from 'motion/react';
import {
  AlertTriangle,
  Building2,
  Calendar,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Clipboard,
  FileImage,
  Gauge,
  ImagePlus,
  Package,
  Plus,
  Search,
  Trash2,
  Truck,
  UploadCloud,
  User,
  X,
} from 'lucide-react';
import { api } from '../services/api.ts';
import { mirrorTripCreateToFirestore, mirrorTripUpdateToFirestore } from '../services/firestoreSync.ts';
import { uploadTripImage } from '../services/storage.ts';
import type { Driver, Factory, Trip, TripRequiredFieldKey, TripStatus, Vehicle } from '../types.ts';
import { TRIP_STATUS_META } from '../utils/analytics.ts';
import { isTripActive } from '../utils/liveOperations.ts';
import {
  formatDateBrShort,
  formatScheduleWindowLabel,
  resolveTripSchedule,
  validateEndOdometer,
  validateScheduleTimeWindow,
  validateStartOdometer,
} from '../utils/scheduling.ts';

interface TripModalProps {
  open: boolean;
  editingTrip: Trip | null;
  drivers: Driver[];
  factories: Factory[];
  vehicles: Vehicle[];
  existingTripCount: number;
  allTrips?: Trip[];
  requiredTripFields?: TripRequiredFieldKey[];
  onClose: () => void;
  onSaved: (trip: Trip, isEdit: boolean) => void;
}

interface ImageUploadZoneProps {
  id: string;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  previewUrl: string | null;
  fileName?: string;
  onFileSelected: (file: File) => void;
  onRemove: () => void;
}

function ImageUploadZone({
  id,
  title,
  description,
  icon: Icon,
  previewUrl,
  fileName,
  onFileSelected,
  onRemove,
}: ImageUploadZoneProps) {
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleFile(file: File) {
    if (!file.type.startsWith('image/')) {
      alert('Por favor, selecione um arquivo de imagem válido (PNG, JPG, JPEG, WebP).');
      return;
    }
    onFileSelected(file);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) handleFile(file);
  }

  function handlePaste(e: React.ClipboardEvent) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type.startsWith('image/')) {
        const file = items[i].getAsFile();
        if (file) {
          e.preventDefault();
          handleFile(file);
          break;
        }
      }
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
          <Icon className="h-3.5 w-3.5 text-cyan-400" />
          <span>{title}</span>
        </label>
        {previewUrl && (
          <span className="text-[10px] font-mono text-cyan-300 bg-cyan-500/10 border border-cyan-400/30 px-2 py-0.5 rounded-full">
            Imagem Anexada
          </span>
        )}
      </div>

      <input
        ref={fileInputRef}
        id={id}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/jpg"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleFile(file);
          e.target.value = '';
        }}
        className="hidden"
      />

      {previewUrl ? (
        <div className="relative rounded-2xl bg-[#060E23] border border-cyan-500/30 p-3 space-y-3 overflow-hidden group">
          <div className="relative max-h-48 rounded-xl bg-black/60 flex items-center justify-center overflow-hidden border border-white/10">
            <img
              src={previewUrl}
              alt={title}
              className="max-h-48 w-full object-contain"
            />
          </div>
          <div className="flex items-center justify-between gap-2 pt-1 border-t border-blue-500/15">
            <span className="text-[11px] font-mono text-slate-400 truncate max-w-[180px]">
              {fileName || 'Anexo carregado'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="px-2.5 py-1 text-[11px] font-semibold text-cyan-200 bg-blue-600/25 hover:bg-blue-600/40 border border-cyan-400/30 rounded-lg transition-colors cursor-pointer"
              >
                Substituir
              </button>
              <button
                type="button"
                onClick={onRemove}
                title="Remover anexo"
                className="p-1 rounded-lg text-rose-300 bg-rose-500/15 hover:bg-rose-500/30 transition-colors cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div
          tabIndex={0}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          onPaste={handlePaste}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          className={`rounded-2xl border-2 border-dashed p-4 text-center cursor-pointer transition-all focus:outline-none focus:ring-2 focus:ring-cyan-400/30 ${
            isDragOver
              ? 'border-cyan-400 bg-cyan-500/10 scale-[1.01]'
              : 'border-blue-500/30 hover:border-cyan-400/60 bg-[#060E23]/60 hover:bg-[#060E23]'
          }`}
        >
          <div className="h-10 w-10 mx-auto rounded-xl bg-blue-600/15 border border-cyan-400/25 flex items-center justify-center text-cyan-300 mb-2">
            <Clipboard className="h-5 w-5" />
          </div>
          <p className="text-xs font-semibold text-slate-200">
            Passe o mouse aqui e pressione Ctrl + V
          </p>
          <p className="text-[11px] text-cyan-300 font-medium mt-1">
            Cole sua imagem aqui (prints, WhatsApp Web, navegadores)
          </p>
          <p className="text-[10px] text-slate-400 mt-0.5">{description}</p>
        </div>
      )}
    </div>
  );
}

export function TripModal({
  open,
  editingTrip,
  drivers,
  factories,
  vehicles,
  existingTripCount,
  allTrips = [],
  requiredTripFields = [],
  onClose,
  onSaved,
}: TripModalProps) {
  const activeDrivers = drivers.filter(
    (d) => d.status === 'ATIVO' || (editingTrip && d.id === editingTrip.driverId)
  );
  const activeFactories = factories.filter(
    (f) => f.status === 'ATIVO' || (editingTrip && f.id === editingTrip.factoryId)
  );
  const activeVehicles = vehicles.filter(
    (v) => v.status === 'ATIVO' || (editingTrip && v.id === editingTrip.vehicleId)
  );

  const isFieldRequired = (field: TripRequiredFieldKey) => requiredTripFields.includes(field);

  // SEÇÃO 1: Identificação (Pedidos & Status)
  const [orderNumbers, setOrderNumbers] = useState<string[]>([]);
  const [orderInput, setOrderInput] = useState('');
  const [orderError, setOrderError] = useState<string | null>(null);
  const [status, setStatus] = useState<TripStatus>('PROGRAMADA');

  // SEÇÃO 2: Operação (Motorista, Fábrica, Veículo)
  const [driverId, setDriverId] = useState('');
  const [driverQuery, setDriverQuery] = useState('');
  const [driverDropdownOpen, setDriverDropdownOpen] = useState(false);
  const [factoryId, setFactoryId] = useState('');
  const [factoryQuery, setFactoryQuery] = useState('');
  const [factoryDropdownOpen, setFactoryDropdownOpen] = useState(false);
  const [vehicleId, setVehicleId] = useState('');

  // SEÇÃO 3: Programação (Data do agendamento + janela de horário)
  const [scheduledDate, setScheduledDate] = useState('');
  const [agendamentoStartTime, setAgendamentoStartTime] = useState('');
  const [agendamentoEndTime, setAgendamentoEndTime] = useState('');
  const [departureDate, setDepartureDate] = useState('');
  const [arrivalDate, setArrivalDate] = useState('');

  // SEÇÃO 4: Documentação e Carga (Imagens)
  const [agendamentoPreview, setAgendamentoPreview] = useState<string | null>(null);
  const [agendamentoFile, setAgendamentoFile] = useState<File | null>(null);
  const [agendamentoStoragePath, setAgendamentoStoragePath] = useState<string | undefined>(undefined);

  const [produtosPreview, setProdutosPreview] = useState<string | null>(null);
  const [produtosFile, setProdutosFile] = useState<File | null>(null);
  const [produtosStoragePath, setProdutosStoragePath] = useState<string | undefined>(undefined);

  // Eventos complementares (opcionais para KPIs)
  const [showComplementary, setShowComplementary] = useState(false);
  const [waitStartDate, setWaitStartDate] = useState('');
  const [unloadingStartDate, setUnloadingStartDate] = useState('');
  const [unloadingEndDate, setUnloadingEndDate] = useState('');
  const [factoryDepartureDate, setFactoryDepartureDate] = useState('');
  const [returnDate, setReturnDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [startKm, setStartKm] = useState('');
  const [endKm, setEndKm] = useState('');
  const [kmDriven, setKmDriven] = useState('');
  const [totalDurationHours, setTotalDurationHours] = useState('');
  const [notes, setNotes] = useState('');
  const [occurrenceSummary, setOccurrenceSummary] = useState('');

  const [saving, setSaving] = useState(false);
  const [savingStep, setSavingStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const driverBoxRef = useRef<HTMLDivElement>(null);
  const factoryBoxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setOrderError(null);
    setDriverDropdownOpen(false);
    setFactoryDropdownOpen(false);
    setSavingStep(null);

    if (editingTrip) {
      const orders = Array.isArray(editingTrip.orderNumbers) && editingTrip.orderNumbers.length > 0
        ? editingTrip.orderNumbers
        : editingTrip.tripNumber
        ? editingTrip.tripNumber.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
      setOrderNumbers(orders);
      setOrderInput('');
      setStatus(editingTrip.status);

      setDriverId(editingTrip.driverId);
      setDriverQuery(`${editingTrip.driverCode} — ${editingTrip.driverName}`);

      setFactoryId(editingTrip.factoryId);
      setFactoryQuery(`${editingTrip.factoryCode} — ${editingTrip.factoryName} (${editingTrip.factoryUf})`);

      setVehicleId(editingTrip.vehicleId);

      const resolvedSchedule = resolveTripSchedule(editingTrip);
      setScheduledDate(resolvedSchedule.dateKey);
      setAgendamentoStartTime(resolvedSchedule.startTime);
      setAgendamentoEndTime(resolvedSchedule.endTime);
      setDepartureDate(
        editingTrip.status !== 'PROGRAMADA' && editingTrip.departureDate ? editingTrip.departureDate : ''
      );
      setArrivalDate(editingTrip.arrivalDate ?? '');

      setAgendamentoPreview(editingTrip.agendamentoImageUrl || null);
      setAgendamentoFile(null);
      setAgendamentoStoragePath(editingTrip.agendamentoStoragePath);

      setProdutosPreview(editingTrip.produtosImageUrl || null);
      setProdutosFile(null);
      setProdutosStoragePath(editingTrip.produtosStoragePath);

      setWaitStartDate(editingTrip.waitStartDate ?? '');
      setUnloadingStartDate(editingTrip.unloadingStartDate ?? editingTrip.unloadingDate ?? '');
      setUnloadingEndDate(editingTrip.unloadingEndDate ?? '');
      setFactoryDepartureDate(editingTrip.factoryDepartureDate ?? '');
      setReturnDate(editingTrip.returnDate ?? '');
      setEndDate(editingTrip.endDate ?? '');
      setStartKm(editingTrip.startKm !== undefined ? String(editingTrip.startKm) : '');
      setEndKm(editingTrip.endKm !== undefined ? String(editingTrip.endKm) : '');
      setKmDriven(editingTrip.kmDriven !== undefined ? String(editingTrip.kmDriven) : '');
      setTotalDurationHours(
        editingTrip.totalDurationHours !== undefined ? String(editingTrip.totalDurationHours) : ''
      );
      setNotes(editingTrip.notes ?? '');
      setOccurrenceSummary(editingTrip.occurrenceSummary ?? '');
      setShowComplementary(
        requiredTripFields.length > 0 ||
          Boolean(
            editingTrip.waitStartDate ||
              editingTrip.unloadingStartDate ||
              editingTrip.unloadingEndDate ||
              editingTrip.factoryDepartureDate ||
              editingTrip.unloadingDate ||
              editingTrip.returnDate ||
              editingTrip.endDate ||
              editingTrip.startKm !== undefined ||
              editingTrip.endKm !== undefined ||
              editingTrip.kmDriven !== undefined ||
              editingTrip.notes ||
              editingTrip.occurrenceSummary
          )
      );
    } else {
      setOrderNumbers([]);
      setOrderInput('');
      setStatus('PROGRAMADA');

      setDriverId('');
      setDriverQuery('');
      setFactoryId('');
      setFactoryQuery('');
      setVehicleId('');

      setScheduledDate('');
      setAgendamentoStartTime('');
      setAgendamentoEndTime('');
      setDepartureDate('');
      setArrivalDate('');

      setAgendamentoPreview(null);
      setAgendamentoFile(null);
      setAgendamentoStoragePath(undefined);

      setProdutosPreview(null);
      setProdutosFile(null);
      setProdutosStoragePath(undefined);

      setWaitStartDate('');
      setUnloadingStartDate('');
      setUnloadingEndDate('');
      setFactoryDepartureDate('');
      setReturnDate('');
      setEndDate('');
      setStartKm('');
      setEndKm('');
      setKmDriven('');
      setTotalDurationHours('');
      setNotes('');
      setOccurrenceSummary('');
      setShowComplementary(requiredTripFields.length > 0);
    }
  }, [open, editingTrip, requiredTripFields.length]);

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (driverBoxRef.current && !driverBoxRef.current.contains(e.target as Node)) {
        setDriverDropdownOpen(false);
      }
      if (factoryBoxRef.current && !factoryBoxRef.current.contains(e.target as Node)) {
        setFactoryDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  function handleAddOrder() {
    const clean = orderInput.trim().toUpperCase();
    if (!clean) {
      setOrderError('Informe o número do pedido antes de adicionar.');
      return;
    }
    if (orderNumbers.includes(clean)) {
      setOrderError(`O pedido "${clean}" já foi adicionado a esta viagem.`);
      return;
    }
    setOrderNumbers((prev) => [...prev, clean]);
    setOrderInput('');
    setOrderError(null);
  }

  function handleRemoveOrder(orderToRemove: string) {
    setOrderNumbers((prev) => prev.filter((o) => o !== orderToRemove));
  }

  const computedKm =
    startKm !== '' && endKm !== '' && Number(endKm) >= Number(startKm)
      ? Math.round(Number(endKm) - Number(startKm))
      : null;

  if (!open) return null;

  const selectedDriver = activeDrivers.find((d) => d.id === driverId);
  const selectedFactory = activeFactories.find((f) => f.id === factoryId);

  const filteredDrivers = activeDrivers.filter((d) => {
    const q = driverQuery.trim().toLowerCase();
    const full = `${d.code} — ${d.name}`.toLowerCase();
    if (!q || (selectedDriver && full === q)) return true;
    return d.name.toLowerCase().includes(q) || d.code.toLowerCase().includes(q);
  });

  const filteredFactories = activeFactories.filter((f) => {
    const q = factoryQuery.trim().toLowerCase();
    const full = `${f.code} — ${f.name} (${f.uf})`.toLowerCase();
    if (!q || (selectedFactory && full === q)) return true;
    return (
      f.name.toLowerCase().includes(q) ||
      f.code.toLowerCase().includes(q) ||
      f.uf.toLowerCase().includes(q)
    );
  });

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (orderNumbers.length === 0) {
      setError('Adicione ao menos um Número de Pedido para a viagem.');
      return;
    }
    if (!driverId || !factoryId || !vehicleId) {
      setError('Selecione motorista, fábrica de destino e veículo válidos.');
      return;
    }
    if (!scheduledDate) {
      setError('Informe a data do agendamento.');
      return;
    }

    const windowCheck = validateScheduleTimeWindow(agendamentoStartTime, agendamentoEndTime);
    if (!windowCheck.valid) {
      setError(windowCheck.error || 'Intervalo de horário do agendamento inválido.');
      return;
    }

    if (status === 'CONCLUIDA' && !arrivalDate) {
      setShowComplementary(true);
      setError('Para viagens concluídas, informe a data e hora real de chegada à fábrica.');
      return;
    }

    let parsedStartKm: number | undefined;
    if (startKm !== '') {
      const startCheck = validateStartOdometer(startKm);
      if (!startCheck.valid || startCheck.value === undefined) {
        setShowComplementary(true);
        setError(startCheck.error || 'Quilometragem inicial inválida.');
        return;
      }
      parsedStartKm = startCheck.value;
    }

    let parsedEndKm: number | undefined;
    if (endKm !== '') {
      const endCheck = validateEndOdometer(parsedStartKm, endKm);
      if (!endCheck.valid || endCheck.value === undefined) {
        setShowComplementary(true);
        setError(endCheck.error || 'Quilometragem final inválida.');
        return;
      }
      parsedEndKm = endCheck.value;
    }

    const resolvedKm = kmDriven !== '' ? Number(kmDriven) : computedKm;
    if (isFieldRequired('kmDriven') && (resolvedKm === null || Number.isNaN(resolvedKm))) {
      setShowComplementary(true);
      setError('Informe a quilometragem inicial/final ou os quilômetros percorridos (campo obrigatório).');
      return;
    }

    setError(null);
    setSaving(true);

    try {
      // 1. Upload Imagem do Agendamento se houver novo arquivo
      let finalAgendamentoUrl = agendamentoPreview || undefined;
      let finalAgendamentoPath = agendamentoStoragePath;
      if (agendamentoFile) {
        setSavingStep('Enviando imagem do agendamento para o Storage...');
        const res = await uploadTripImage(agendamentoFile, 'agendamentos');
        finalAgendamentoUrl = res.url;
        finalAgendamentoPath = res.storagePath;
      }

      // 2. Upload Imagem dos Produtos se houver novo arquivo
      let finalProdutosUrl = produtosPreview || undefined;
      let finalProdutosPath = produtosStoragePath;
      if (produtosFile) {
        setSavingStep('Enviando imagem dos produtos para o Storage...');
        const res = await uploadTripImage(produtosFile, 'produtos');
        finalProdutosUrl = res.url;
        finalProdutosPath = res.storagePath;
      }

      setSavingStep('Salvando dados da viagem no sistema e Firestore...');

      const tripNumberFormatted = orderNumbers.join(', ').slice(0, 80);
      const startTimeClean = agendamentoStartTime.trim() || undefined;
      const endTimeClean = agendamentoEndTime.trim() || undefined;
      const agendamentoDateTime = startTimeClean ? `${scheduledDate}T${startTimeClean}` : undefined;

      const payload = {
        tripNumber: tripNumberFormatted,
        orderNumbers,
        scheduledDate,
        scheduledTime: startTimeClean,
        agendamentoStartTime: startTimeClean,
        agendamentoEndTime: endTimeClean,
        agendamentoDateTime,
        agendamentoImageUrl: finalAgendamentoUrl,
        agendamentoStoragePath: finalAgendamentoPath,
        produtosImageUrl: finalProdutosUrl,
        produtosStoragePath: finalProdutosPath,
        driverId,
        factoryId,
        vehicleId,
        departureDate: departureDate || undefined,
        arrivalDate: arrivalDate || undefined,
        status,
        waitStartDate: waitStartDate || undefined,
        unloadingStartDate: unloadingStartDate || undefined,
        unloadingEndDate: unloadingEndDate || undefined,
        factoryDepartureDate: factoryDepartureDate || undefined,
        unloadingDate: unloadingStartDate || undefined,
        returnDate: returnDate || undefined,
        endDate: endDate || undefined,
        startKm: parsedStartKm,
        endKm: parsedEndKm,
        kmDriven: resolvedKm ?? undefined,
        totalDurationHours: totalDurationHours !== '' ? Number(totalDurationHours) : undefined,
        notes: notes.trim() || undefined,
        occurrenceSummary: occurrenceSummary.trim() || undefined,
      };

      const saved = editingTrip
        ? await api.updateTrip(editingTrip.id, payload)
        : await api.createTrip(payload);

      // Sincronização em tempo real com o Firestore (armazenando referências de imagens e dados)
      if (editingTrip) {
        mirrorTripUpdateToFirestore(saved).catch(() => undefined);
      } else {
        mirrorTripCreateToFirestore(saved).catch(() => undefined);
      }

      onSaved(saved, Boolean(editingTrip));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar viagem e anexos.');
    } finally {
      setSaving(false);
      setSavingStep(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#020612]/80 backdrop-blur-xs p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="trip-modal-title"
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.97, y: 8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
        className="w-full max-w-3xl rounded-2xl surface-card shadow-2xl my-auto overflow-hidden border border-blue-500/25"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-blue-500/20 bg-gradient-to-r from-[#091533] via-[#0F2352] to-[#0A193D] text-white">
          <div>
            <h2 id="trip-modal-title" className="text-lg font-bold text-white flex items-center gap-2">
              <Package className="h-5 w-5 text-cyan-400" />
              {editingTrip ? 'Editar Registro de Viagem' : 'Registrar Nova Viagem'}
            </h2>
            <p className="text-xs text-cyan-200/80 mt-0.5">
              Defina os números do pedido, operação, programação e documentação visual da carga.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar formulário de viagem"
            className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-6 max-h-[82vh] overflow-y-auto">
          {error && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/15 border border-rose-400/35 px-4 py-3 text-sm text-rose-200 flex items-start gap-2"
            >
              <AlertTriangle className="h-5 w-5 shrink-0 text-rose-400 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* ============================================================== */}
          {/* SEÇÃO 1 — IDENTIFICAÇÃO DA VIAGEM                             */}
          {/* ============================================================== */}
          <section className="space-y-4">
            <div className="flex items-center gap-2 border-b border-blue-500/20 pb-2">
              <span className="flex items-center justify-center h-5 w-5 rounded-full bg-cyan-500/20 text-cyan-300 font-mono text-xs font-bold">
                1
              </span>
              <h3 className="text-sm font-bold uppercase tracking-wider text-cyan-300">
                Identificação da Viagem
              </h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* NÚMERO DO PEDIDO (Campo dinâmico com inserção individual) */}
              <div className="md:col-span-2 space-y-2">
                <label className="block text-xs font-semibold text-slate-200">
                  Número(s) do Pedido *
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Package className="h-4 w-4 text-cyan-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={orderInput}
                      onChange={(e) => {
                        setOrderInput(e.target.value);
                        setOrderError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddOrder();
                        }
                      }}
                      placeholder="Ex.: PED-1029 ou 450912"
                      className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleAddOrder}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600/30 hover:bg-blue-600/50 border border-cyan-400/35 text-xs font-bold text-cyan-200 transition-colors cursor-pointer"
                  >
                    <Plus className="h-4 w-4" />
                    Adicionar
                  </button>
                </div>

                {orderError && (
                  <p className="text-xs text-rose-300">{orderError}</p>
                )}

                {/* Lista de Pedidos Vinculados */}
                <div className="rounded-xl bg-[#060E23] border border-blue-500/20 p-2.5 min-h-12 flex flex-wrap items-center gap-1.5">
                  {orderNumbers.length === 0 ? (
                    <span className="text-xs text-slate-400 italic">
                      Nenhum pedido adicionado. Digite o número acima e clique em Adicionar.
                    </span>
                  ) : (
                    orderNumbers.map((ord) => (
                      <span
                        key={ord}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-600/25 border border-cyan-400/40 text-xs font-mono font-bold text-cyan-100 shadow-sm"
                      >
                        <Package className="h-3 w-3 text-cyan-300" />
                        <span>{ord}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveOrder(ord)}
                          title={`Remover pedido ${ord}`}
                          className="hover:text-rose-300 text-slate-400 transition-colors ml-0.5 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </span>
                    ))
                  )}
                </div>
              </div>

              {/* STATUS DA VIAGEM */}
              <div>
                <label htmlFor="trip-status" className="block text-xs font-semibold text-slate-200 mb-2">
                  Status da Viagem *
                </label>
                <select
                  id="trip-status"
                  required
                  value={status}
                  onChange={(e) => setStatus(e.target.value as TripStatus)}
                  className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2.5 text-sm text-slate-100 focus:border-cyan-400 focus:outline-none"
                >
                  {(Object.keys(TRIP_STATUS_META) as TripStatus[]).map((st) => (
                    <option key={st} value={st} className="bg-[#08132B] text-slate-100">
                      {TRIP_STATUS_META[st].label}
                    </option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1.5">
                  Mantém o fluxo oficial de etapas e KPIs da plataforma.
                </p>
              </div>
            </div>
          </section>

          {/* ============================================================== */}
          {/* SEÇÃO 2 — OPERAÇÃO (Motorista, Fábrica, Veículo)              */}
          {/* ============================================================== */}
          <section className="space-y-4">
            <div className="flex items-center gap-2 border-b border-blue-500/20 pb-2">
              <span className="flex items-center justify-center h-5 w-5 rounded-full bg-cyan-500/20 text-cyan-300 font-mono text-xs font-bold">
                2
              </span>
              <h3 className="text-sm font-bold uppercase tracking-wider text-cyan-300">
                Operação e Recursos
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* MOTORISTA */}
              <div ref={driverBoxRef} className="relative">
                <label htmlFor="trip-driver-search" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Motorista *
                </label>
                <div className="relative">
                  <User className="h-4 w-4 text-cyan-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="trip-driver-search"
                    type="text"
                    required
                    value={driverQuery}
                    onFocus={() => setDriverDropdownOpen(true)}
                    onChange={(e) => {
                      setDriverQuery(e.target.value);
                      setDriverDropdownOpen(true);
                    }}
                    placeholder="Pesquise por nome ou matrícula/código..."
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-9 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {driverDropdownOpen && (
                  <div className="absolute z-20 mt-1.5 w-full max-h-48 overflow-y-auto rounded-xl bg-[#08132B] border border-blue-500/30 shadow-2xl p-1.5 space-y-0.5">
                    {filteredDrivers.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-slate-400">Nenhum motorista encontrado.</p>
                    ) : (
                      filteredDrivers.map((d) => {
                        const active = d.id === driverId;
                        return (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() => {
                              setDriverId(d.id);
                              setDriverQuery(`${d.code} — ${d.name}`);
                              setDriverDropdownOpen(false);
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                              active
                                ? 'bg-blue-600/25 text-white font-semibold border border-cyan-400/30'
                                : 'text-slate-200 hover:bg-blue-500/15'
                            }`}
                          >
                            <span className="truncate">
                              <span className="font-mono text-cyan-300 font-semibold mr-2">{d.code}</span>
                              {d.name}
                            </span>
                            {active && <Check className="h-3.5 w-3.5 text-cyan-300 shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              {/* FÁBRICA / DESTINO */}
              <div ref={factoryBoxRef} className="relative">
                <label htmlFor="trip-factory-search" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Fábrica de Destino *
                </label>
                <div className="relative">
                  <Building2 className="h-4 w-4 text-cyan-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="trip-factory-search"
                    type="text"
                    required
                    value={factoryQuery}
                    onFocus={() => setFactoryDropdownOpen(true)}
                    onChange={(e) => {
                      setFactoryQuery(e.target.value);
                      setFactoryDropdownOpen(true);
                    }}
                    placeholder="Pesquise por código, nome ou UF..."
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-9 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                  <Search className="h-3.5 w-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                </div>

                {factoryDropdownOpen && (
                  <div className="absolute z-20 mt-1.5 w-full max-h-48 overflow-y-auto rounded-xl bg-[#08132B] border border-blue-500/30 shadow-2xl p-1.5 space-y-0.5">
                    {filteredFactories.length === 0 ? (
                      <p className="px-3 py-2 text-xs text-slate-400">Nenhuma fábrica encontrada.</p>
                    ) : (
                      filteredFactories.map((f) => {
                        const active = f.id === factoryId;
                        return (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => {
                              setFactoryId(f.id);
                              setFactoryQuery(`${f.code} — ${f.name} (${f.uf})`);
                              setFactoryDropdownOpen(false);
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                              active
                                ? 'bg-blue-600/25 text-white font-semibold border border-cyan-400/30'
                                : 'text-slate-200 hover:bg-blue-500/15'
                            }`}
                          >
                            <span>
                              <span className="font-mono text-cyan-300 font-semibold mr-2">{f.code}</span>
                              {f.name} <span className="text-slate-400">({f.uf})</span>
                            </span>
                            {active && <Check className="h-3.5 w-3.5 text-cyan-300 shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* SELEÇÃO DO VEÍCULO (com verificação de disponibilidade) */}
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <span className="block text-xs font-semibold text-slate-200">
                  Selecionar Veículo / Carreta *
                </span>
                {!vehicleId && editingTrip && (
                  <span className="text-[11px] font-medium text-amber-300">
                    Veículo pendente de associação — selecione uma carreta cadastrada
                  </span>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {activeVehicles.map((v) => {
                  const selected = v.id === vehicleId;
                  const activeInOtherTrip = allTrips.find(
                    (t) => t.id !== editingTrip?.id && t.vehicleId === v.id && isTripActive(t)
                  );

                  return (
                    <button
                      key={v.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setVehicleId(v.id)}
                      className={`flex items-center justify-between gap-2 rounded-xl p-3 text-left border transition-all cursor-pointer ${
                        selected
                          ? 'bg-gradient-to-br from-blue-600/35 to-cyan-500/20 border-cyan-400 text-white shadow-md shadow-blue-950/40 ring-1 ring-cyan-400/50'
                          : activeInOtherTrip
                          ? 'bg-[#060E23]/70 border-amber-500/30 text-slate-300 hover:border-amber-400/50'
                          : 'bg-[#060E23] border-blue-500/20 text-slate-300 hover:border-blue-400/45 hover:bg-[#0A1636]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <Truck className={`h-3.5 w-3.5 ${selected ? 'text-cyan-300' : 'text-slate-400'}`} />
                          <span className="font-mono font-bold text-sm">{v.plate}</span>
                        </div>
                        <p className="text-[11px] text-slate-400 truncate mt-0.5">
                          {v.model || 'Carreta'}
                        </p>
                        {activeInOtherTrip && (
                          <span className="inline-block mt-1 text-[10px] text-amber-300">
                            Em viagem #{activeInOtherTrip.tripNumber}
                          </span>
                        )}
                      </div>
                      {selected && <Check className="h-4 w-4 text-cyan-300 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* ============================================================== */}
          {/* SEÇÃO 3 — PROGRAMAÇÃO (Data do agendamento unificada)          */}
          {/* ============================================================== */}
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-blue-500/20 pb-2">
              <div className="flex items-center gap-2">
                <span className="flex items-center justify-center h-5 w-5 rounded-full bg-cyan-500/20 text-cyan-300 font-mono text-xs font-bold">
                  3
                </span>
                <h3 className="text-sm font-bold uppercase tracking-wider text-cyan-300">
                  Data do Agendamento
                </h3>
              </div>
              {scheduledDate && (
                <span className="text-xs font-mono font-bold text-cyan-200 bg-cyan-500/15 border border-cyan-400/35 px-2.5 py-1 rounded-lg">
                  {formatDateBrShort(scheduledDate)}
                  {formatScheduleWindowLabel(agendamentoStartTime, agendamentoEndTime)
                    ? ` — ${formatScheduleWindowLabel(agendamentoStartTime, agendamentoEndTime)}`
                    : ''}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {/* DATA DO AGENDAMENTO */}
              <div>
                <label htmlFor="trip-agendamento-date" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Data do agendamento *
                </label>
                <div className="relative">
                  <Calendar className="h-4 w-4 text-cyan-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="trip-agendamento-date"
                    type="date"
                    required
                    value={scheduledDate}
                    onChange={(e) => setScheduledDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-3 py-2.5 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              {/* HORÁRIO INICIAL */}
              <div>
                <label htmlFor="trip-agendamento-start" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Horário inicial
                </label>
                <div className="relative">
                  <CalendarClock className="h-4 w-4 text-cyan-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="trip-agendamento-start"
                    type="time"
                    value={agendamentoStartTime}
                    onChange={(e) => setAgendamentoStartTime(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-3 py-2.5 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>

              {/* HORÁRIO FINAL */}
              <div>
                <label htmlFor="trip-agendamento-end" className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Horário final
                </label>
                <div className="relative">
                  <CalendarClock className="h-4 w-4 text-cyan-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="trip-agendamento-end"
                    type="time"
                    value={agendamentoEndTime}
                    onChange={(e) => setAgendamentoEndTime(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-3 py-2.5 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-400">
              Referência programada da puxada e janela de agendamento na fábrica (não altera os horários reais registrados pelo motorista).
            </p>
          </section>

          {/* ============================================================== */}
          {/* SEÇÃO 4 — DOCUMENTAÇÃO E CARGA (Imagens)                       */}
          {/* ============================================================== */}
          <section className="space-y-4">
            <div className="flex items-center gap-2 border-b border-blue-500/20 pb-2">
              <span className="flex items-center justify-center h-5 w-5 rounded-full bg-cyan-500/20 text-cyan-300 font-mono text-xs font-bold">
                4
              </span>
              <h3 className="text-sm font-bold uppercase tracking-wider text-cyan-300">
                Documentação e Carga (Anexos Visuais)
              </h3>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* IMAGEM DO AGENDAMENTO */}
              <ImageUploadZone
                id="file-agendamento"
                title="Imagem do Agendamento"
                description="Comprovante de agendamento na fábrica"
                icon={CalendarClock}
                previewUrl={agendamentoPreview}
                fileName={agendamentoFile?.name}
                onFileSelected={(file) => {
                  setAgendamentoFile(file);
                  setAgendamentoPreview(URL.createObjectURL(file));
                }}
                onRemove={() => {
                  setAgendamentoFile(null);
                  setAgendamentoPreview(null);
                  setAgendamentoStoragePath(undefined);
                }}
              />

              {/* IMAGEM DOS PRODUTOS */}
              <ImageUploadZone
                id="file-produtos"
                title="Imagem dos Produtos / Carga"
                description="Foto dos produtos, notas ou mapa de carga"
                icon={Package}
                previewUrl={produtosPreview}
                fileName={produtosFile?.name}
                onFileSelected={(file) => {
                  setProdutosFile(file);
                  setProdutosPreview(URL.createObjectURL(file));
                }}
                onRemove={() => {
                  setProdutosFile(null);
                  setProdutosPreview(null);
                  setProdutosStoragePath(undefined);
                }}
              />
            </div>
          </section>

          {/* ============================================================== */}
          {/* CAMPOS COMPLEMENTARES (KM e Eventos para KPIs)                */}
          {/* ============================================================== */}
          <div className="border-t border-blue-500/15 pt-4">
            <button
              type="button"
              onClick={() => setShowComplementary((v) => !v)}
              className="flex items-center justify-between w-full text-left text-xs font-semibold text-cyan-300 hover:text-cyan-200 transition-colors cursor-pointer"
            >
              <span>
                Horários detalhados de descarga, KM e observações{' '}
                {requiredTripFields.length > 0 ? '(campos de KPI configurados)' : '(opcionais)'}
              </span>
              {showComplementary ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>

            {showComplementary && (
              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="trip-departure" className="block text-xs font-semibold text-slate-200 mb-1">
                    Saída da Revenda
                  </label>
                  <input
                    id="trip-departure"
                    type="datetime-local"
                    value={departureDate}
                    onChange={(e) => setDepartureDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-arrival" className="block text-xs font-semibold text-slate-200 mb-1">
                    Chegada à Fábrica
                  </label>
                  <input
                    id="trip-arrival"
                    type="datetime-local"
                    value={arrivalDate}
                    onChange={(e) => setArrivalDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-wait-start" className="block text-xs font-semibold text-slate-200 mb-1">
                    Início da espera {isFieldRequired('waitStartDate') ? '*' : ''}
                  </label>
                  <input
                    id="trip-wait-start"
                    type="datetime-local"
                    required={isFieldRequired('waitStartDate')}
                    value={waitStartDate}
                    onChange={(e) => setWaitStartDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-unloading" className="block text-xs font-semibold text-slate-200 mb-1">
                    Início da descarga {isFieldRequired('unloadingStartDate') ? '*' : ''}
                  </label>
                  <input
                    id="trip-unloading"
                    type="datetime-local"
                    required={isFieldRequired('unloadingStartDate')}
                    value={unloadingStartDate}
                    onChange={(e) => setUnloadingStartDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-unloading-end" className="block text-xs font-semibold text-slate-200 mb-1">
                    Fim da descarga {isFieldRequired('unloadingEndDate') ? '*' : ''}
                  </label>
                  <input
                    id="trip-unloading-end"
                    type="datetime-local"
                    required={isFieldRequired('unloadingEndDate')}
                    value={unloadingEndDate}
                    onChange={(e) => setUnloadingEndDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-factory-departure" className="block text-xs font-semibold text-slate-200 mb-1">
                    Saída da fábrica {isFieldRequired('factoryDepartureDate') ? '*' : ''}
                  </label>
                  <input
                    id="trip-factory-departure"
                    type="datetime-local"
                    required={isFieldRequired('factoryDepartureDate')}
                    value={factoryDepartureDate}
                    onChange={(e) => setFactoryDepartureDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-return" className="block text-xs font-semibold text-slate-200 mb-1">
                    Retorno à base {isFieldRequired('returnDate') ? '*' : ''}
                  </label>
                  <input
                    id="trip-return"
                    type="datetime-local"
                    required={isFieldRequired('returnDate')}
                    value={returnDate}
                    onChange={(e) => setReturnDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-end" className="block text-xs font-semibold text-slate-200 mb-1">
                    Encerramento da viagem
                  </label>
                  <input
                    id="trip-end"
                    type="datetime-local"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-start-km" className="block text-xs font-semibold text-slate-200 mb-1">
                    Quilometragem inicial {isFieldRequired('kmDriven') ? '*' : ''}
                  </label>
                  <div className="relative">
                    <Gauge className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="trip-start-km"
                      type="number"
                      min="0"
                      value={startKm}
                      onChange={(e) => setStartKm(e.target.value)}
                      placeholder="Ex.: 142500"
                      className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="trip-end-km" className="block text-xs font-semibold text-slate-200 mb-1">
                    Quilometragem final {isFieldRequired('kmDriven') ? '*' : ''}
                  </label>
                  <div className="relative">
                    <Gauge className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="trip-end-km"
                      type="number"
                      min="0"
                      value={endKm}
                      onChange={(e) => setEndKm(e.target.value)}
                      placeholder="Ex.: 142880"
                      className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 pl-9 pr-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="trip-km-driven" className="block text-xs font-semibold text-slate-200 mb-1">
                    KM percorridos {isFieldRequired('kmDriven') ? '*' : ''}{' '}
                    {computedKm !== null ? `(Auto: ${computedKm} km)` : ''}
                  </label>
                  <input
                    id="trip-km-driven"
                    type="number"
                    min="0"
                    value={kmDriven}
                    onChange={(e) => setKmDriven(e.target.value)}
                    placeholder={
                      computedKm !== null
                        ? String(computedKm)
                        : 'Informe se não preencheu KM inicial/final'
                    }
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="trip-duration" className="block text-xs font-semibold text-slate-200 mb-1">
                    Tempo total da viagem (horas)
                  </label>
                  <input
                    id="trip-duration"
                    type="number"
                    step="0.1"
                    min="0"
                    value={totalDurationHours}
                    onChange={(e) => setTotalDurationHours(e.target.value)}
                    placeholder="Calculado automaticamente se vazio"
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm font-mono text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="trip-notes" className="block text-xs font-semibold text-slate-200 mb-1">
                    Observações
                  </label>
                  <textarea
                    id="trip-notes"
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Detalhes operacionais relevantes sobre a viagem..."
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="trip-occ-summary" className="block text-xs font-semibold text-slate-200 mb-1">
                    Resumo de ocorrências (opcional)
                  </label>
                  <input
                    id="trip-occ-summary"
                    type="text"
                    value={occurrenceSummary}
                    onChange={(e) => setOccurrenceSummary(e.target.value)}
                    placeholder="Ex.: Atraso na portaria da fábrica"
                    className="w-full rounded-xl bg-[#060E23] border border-blue-500/25 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Rodapé com Ações */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-4 border-t border-blue-500/15">
            <div className="text-xs text-cyan-300">
              {savingStep && <span className="animate-pulse">{savingStep}</span>}
            </div>
            <div className="flex items-center gap-3 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={onClose}
                disabled={saving}
                className="px-4 py-2.5 text-sm font-medium text-slate-200 bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-6 py-2.5 text-sm font-semibold text-white bg-gradient-to-r from-[#1D4ED8] to-[#06B6D4] hover:from-[#2563EB] hover:to-[#22D3EE] disabled:opacity-50 rounded-xl shadow-lg shadow-blue-950/40 transition-all whitespace-nowrap cursor-pointer flex items-center gap-2"
              >
                {saving ? (
                  <>
                    <span className="h-4 w-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                    <span>Salvando...</span>
                  </>
                ) : editingTrip ? (
                  'Salvar Alterações'
                ) : (
                  'Salvar Viagem'
                )}
              </button>
            </div>
          </div>
        </form>
      </motion.div>
    </div>
  );
}
