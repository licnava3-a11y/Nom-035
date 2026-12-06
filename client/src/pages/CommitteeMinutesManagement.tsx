import { useState } from "react";
import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { CommitteeMinutesRouter } from "../../../server/routers/committeeMinutes";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { FileText, Plus, Edit, Trash2, Download, Eye, X, UserPlus, ClipboardList, CheckSquare, PenTool, Upload } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import SignatureCanvas from "@/components/SignatureCanvas";
import FileUpload from "@/components/FileUpload";
import ProtectedButton from "@/components/ProtectedButton";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import {
  AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader,
  AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel,
} from "@/components/ui/alert-dialog";

type MinuteDTO = inferRouterOutputs<CommitteeMinutesRouter>['list']['minutes'][number];
type MinuteInput = inferRouterInputs<CommitteeMinutesRouter>['create'];
type MinuteForm = Pick<MinuteInput, 'numeroSesion' | 'tipoReunion' | 'fecha' | 'hora' | 'lugar' | 'desarrollo' | 'observaciones' | 'status'>;
const statusLabels: Record<MinuteDTO['status'], string> = {
  borrador: 'Borrador', finalizada: 'Finalizada', archivada: 'Archivada',
};
const dateInput = (date: Date | string | null) => date ? new Date(date).toISOString().slice(0, 10) : '';

function MinuteDeleteDialog({ minute, onDelete, pending }: {
  minute: MinuteDTO; onDelete: (id: number) => Promise<unknown>; pending: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <AlertDialog open={open} onOpenChange={value => { if (!pending) setOpen(value); }}>
      <AlertDialogTrigger asChild>
        <ProtectedButton size="sm" variant="destructive" requiredPermission="can_delete"
          aria-label={`Eliminar minuta ${minute.folio}`} disabled={pending}
          fallbackMessage="No tienes permisos para eliminar minutas">
          <Trash2 className="h-4 w-4" />
        </ProtectedButton>
      </AlertDialogTrigger>
      <AlertDialogContent onEscapeKeyDown={event => { if (pending) event.preventDefault(); }}>
        <AlertDialogHeader>
          <AlertDialogTitle>¿Eliminar minuta?</AlertDialogTitle>
          <AlertDialogDescription className="space-y-2">
            <span className="block">Esta acción no se puede deshacer. La minuta será eliminada permanentemente.</span>
            <span className="block">{minute.folio} — {minute.meetingPlace}</span>
            <span className="block text-destructive font-medium">Se eliminarán todos los acuerdos, asistentes y firmas asociadas</span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancelar</AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={async () => {
            try { await onDelete(minute.id); setOpen(false); } catch { /* Preserve the confirmation and context on failure. */ }
          }}>{pending ? 'Eliminando...' : 'Eliminar'}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// Tipos para secciones dinámicas
interface Attendee {
  id?: number;
  name: string;
  position: string;
  role: string;
  attended: boolean;
  signatureUrl?: string;
}

interface AgendaItem {
  id?: number;
  topic: string;
  description: string;
  presenter: string;
  duration: number;
}

interface Agreement {
  id?: number;
  number?: string;
  status?: NonNullable<MinuteInput['agreements']>[number]['estado'];
  description: string;
  responsibleName: string;
  dueDate: string;
  priority: 'baja' | 'media' | 'alta' | 'urgente';
}

export default function CommitteeMinutesManagement() {
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [filterStatus, setFilterStatus] = useState<'all' | MinuteDTO['status']>('all');
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const utils = trpc.useUtils();

  // Form state básico
  const [formData, setFormData] = useState<MinuteForm>({
    numeroSesion: "",
    tipoReunion: "ordinaria",
    fecha: "",
    hora: "",
    lugar: "",
    desarrollo: "",
    observaciones: "",
    status: "borrador" as 'borrador' | 'finalizada' | 'archivada',
  });

  // Estados para secciones dinámicas
  const [attendees, setAttendees] = useState<Attendee[]>([
    { name: "", position: "", role: "", attended: true }
  ]);

  const [agendaItems, setAgendaItems] = useState<AgendaItem[]>([
    { topic: "", description: "", presenter: "", duration: 0 }
  ]);

  const [agreements, setAgreements] = useState<Agreement[]>([
    { description: "", responsibleName: "", dueDate: "", priority: "media" }
  ]);

  // Estado para modal de firma
  const [signatureModalOpen, setSignatureModalOpen] = useState(false);
  const [currentAttendeeIndex, setCurrentAttendeeIndex] = useState<number | null>(null);

  // Estado para documentación de respaldo
  const [documentation, setDocumentation] = useState({
    objective: "",
    results: "",
    groupPhotoUrl: "",
    attendanceListUrl: "",
  });

  // Queries
  const { data: minutesData, refetch } = trpc.committeeMinutes.list.useQuery({
    status: filterStatus,
  });

  // Mutations
  const createMutation = trpc.committeeMinutes.create.useMutation({
    onSuccess: () => {
      alert('Minuta creada exitosamente');
      refetch();
      resetForm();
    },
    onError: (error) => {
      alert(`Error: ${error.message}`);
    },
  });

  const updateMutation = trpc.committeeMinutes.update.useMutation({
    onSuccess: () => {
      alert('Minuta actualizada exitosamente');
      refetch();
      resetForm();
    },
    onError: (error) => {
      alert(`Error: ${error.message}`);
    },
  });

  const deleteMutation = trpc.committeeMinutes.delete.useMutation({
    onSuccess: () => {
      alert('Minuta eliminada exitosamente');
      refetch();
    },
    onError: (error) => {
      alert(`Error: ${error.message}`);
    },
  });

  const publishMutation = trpc.committeeMinutes.publish.useMutation({
    onSuccess: () => {
      alert('Minuta publicada exitosamente');
      refetch();
    },
    onError: (error) => {
      alert(`Error: ${error.message}`);
    },
  });

  const generatePDFMutation = trpc.compliance.generateCommitteeMinutesPDF.useMutation({
    onSuccess: (data) => {
      const byteCharacters = atob(data.pdfBase64);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `Minuta_Comite_${data.data.folio}.pdf`;
      link.click();
      window.URL.revokeObjectURL(url);
      alert('PDF generado exitosamente');
    },
    onError: (error) => {
      alert(`Error al generar PDF: ${error.message}`);
    },
  });

  const uploadSignatureMutation = trpc.committeeMinutes.uploadSignature.useMutation();

  // Funciones para manejar asistentes
  const addAttendee = () => {
    setAttendees([...attendees, { name: "", position: "", role: "", attended: true }]);
  };

  const removeAttendee = (index: number) => {
    setAttendees(attendees.filter((_, i) => i !== index));
  };

  const updateAttendee = (index: number, field: keyof Attendee, value: string | boolean) => {
    const updated = [...attendees];
    updated[index] = { ...updated[index], [field]: value };
    setAttendees(updated);
  };

  const handleSignatureSave = async (signatureDataUrl: string) => {
    if (currentAttendeeIndex === null) return;

    try {
      // signatureDataUrl ya es base64
      const base64data = signatureDataUrl;
      
      // Subir firma a S3
      const result = await uploadSignatureMutation.mutateAsync({ signatureDataUrl: base64data, attendeeName: attendees[currentAttendeeIndex].name });
      
      // Actualizar asistente con URL de firma
      updateAttendee(currentAttendeeIndex, 'signatureUrl', result.signatureUrl);
      
      // Cerrar modal
      setSignatureModalOpen(false);
      setCurrentAttendeeIndex(null);
      
      alert('Firma guardada exitosamente');
    } catch (error) {
      alert('Error al guardar firma');
    }
  };

  const openSignatureModal = (index: number) => {
    setCurrentAttendeeIndex(index);
    setSignatureModalOpen(true);
  };

  // Funciones para manejar orden del día
  const addAgendaItem = () => {
    setAgendaItems([...agendaItems, { topic: "", description: "", presenter: "", duration: 0 }]);
  };

  const removeAgendaItem = (index: number) => {
    setAgendaItems(agendaItems.filter((_, i) => i !== index));
  };

  const updateAgendaItem = (index: number, field: keyof AgendaItem, value: string | number) => {
    const updated = [...agendaItems];
    updated[index] = { ...updated[index], [field]: value };
    setAgendaItems(updated);
  };

  // Funciones para manejar acuerdos
  const addAgreement = () => {
    setAgreements([...agreements, { description: "", responsibleName: "", dueDate: "", priority: "media" }]);
  };

  const removeAgreement = (index: number) => {
    setAgreements(agreements.filter((_, i) => i !== index));
  };

  const updateAgreement = (index: number, field: keyof Agreement, value: string) => {
    const updated = [...agreements];
    updated[index] = { ...updated[index], [field]: value };
    setAgreements(updated);
  };

  const resetForm = () => {
    setFormData({
      numeroSesion: "",
      tipoReunion: "ordinaria",
      fecha: "",
      hora: "",
      lugar: "",
      desarrollo: "",
      observaciones: "",
      status: "borrador",
    });
    setAttendees([{ name: "", position: "", role: "", attended: true }]);
    setAgendaItems([{ topic: "", description: "", presenter: "", duration: 0 }]);
    setAgreements([{ description: "", responsibleName: "", dueDate: "", priority: "media" }]);
    setDocumentation({ objective: "", results: "", groupPhotoUrl: "", attendanceListUrl: "" });
    setShowForm(false);
    setEditingId(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    const minuteData: MinuteInput = {
      ...formData,
      objective: documentation.objective,
      results: documentation.results,
      attendees: attendees.filter(a => a.name.trim() !== "").map(a => ({
        id: a.id,
        nombre: a.name,
        cargo: a.position,
        rolComite: a.role,
        asistencia: a.attended ? "presente" : "ausente",
        signatureUrl: a.signatureUrl,
      })),
      agendaItems: agendaItems.filter(a => a.topic.trim() !== "").map((a, index) => ({
        id: a.id,
        orden: index + 1,
        tema: a.topic,
        descripcion: a.description,
        presenter: a.presenter,
        duration: a.duration,
      })),
      agreements: agreements.filter(a => a.description.trim() !== "").map((a, index) => ({
        id: a.id,
        numero: a.number ?? index + 1,
        descripcion: a.description,
        responsable: a.responsibleName,
        fechaCompromiso: a.dueDate,
        estado: a.status ?? 'pendiente',
        priority: a.priority,
      })),
    };

    if (editingId) {
      updateMutation.mutate({ id: editingId, ...minuteData });
    } else {
      createMutation.mutate(minuteData);
    }
  };

  const handleEdit = async (selected: MinuteDTO) => {
    if (showForm) { setDiscardConfirmOpen(true); return; }
    setLoadingEdit(true);
    try {
      const { minute, attendees, agendaItems, agreements } = await utils.committeeMinutes.getById.fetch({ id: selected.id });
      setFormData({
        numeroSesion: String(minute.sessionNumber), tipoReunion: minute.meetingType,
        fecha: dateInput(minute.meetingDate), hora: minute.meetingTime, lugar: minute.meetingPlace,
        desarrollo: minute.desarrollo, observaciones: minute.observaciones, status: minute.status,
      });
      setAttendees(attendees.map(row => ({ id: row.id, name: row.name, position: row.position ?? '',
        role: row.role ?? '', attended: row.attended, signatureUrl: row.signatureUrl ?? undefined })));
      setAgendaItems(agendaItems.map(row => ({ id: row.id, topic: row.topic, description: row.description ?? '',
        presenter: row.presenter ?? '', duration: row.duration ?? 0 })));
      setAgreements(agreements.map(row => ({ id: row.id, number: row.agreementNumber, status: row.status,
        description: row.description, responsibleName: row.responsibleName ?? '', dueDate: dateInput(row.dueDate), priority: row.priority })));
      setDocumentation({ objective: minute.objective ?? '', results: minute.results ?? '',
        groupPhotoUrl: minute.groupPhotoUrl ?? '', attendanceListUrl: minute.attendanceListUrl ?? '' });
      setEditingId(minute.id);
      setShowForm(true);
    } catch (error) { alert(`Error: ${error instanceof Error ? error.message : 'No se pudo cargar la minuta'}`); }
    finally { setLoadingEdit(false); }
  };

  const handlePublish = (id: number) => {
    if (confirm('¿Está seguro de publicar esta minuta? No podrá editarla después.')) {
      publishMutation.mutate({ id });
    }
  };

  const handleGeneratePDF = (id: number) => {
    generatePDFMutation.mutate({ minuteId: id });
  };

  return (
    <div className="container mx-auto p-6 space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-bold">Gestión de Minutas de Comité</h1>
          <p className="text-muted-foreground">CRUD completo con borradores, historial y exportación PDF</p>
        </div>
        <ProtectedButton 
          onClick={() => showForm ? setDiscardConfirmOpen(true) : setShowForm(true)}
          disabled={loadingEdit}
          requiredPermission="can_create"
          fallbackMessage="Solo los administradores pueden crear minutas"
          hideIfNoPermission
        >
          {showForm ? <X className="mr-2 h-4 w-4" /> : <Plus className="mr-2 h-4 w-4" />}
          {showForm ? "Cancelar" : "Nueva Minuta"}
        </ProtectedButton>
      </div>

      {/* Filtros */}
      <Card>
        <CardHeader>
          <CardTitle>Filtros</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex gap-4">
            <Button 
              variant={filterStatus === 'all' ? 'default' : 'outline'}
              onClick={() => setFilterStatus('all')}
            >
              Todas
            </Button>
            <Button 
              variant={filterStatus === 'borrador' ? 'default' : 'outline'}
              onClick={() => setFilterStatus('borrador')}
            >
              Borradores
            </Button>
            <Button 
              variant={filterStatus === 'finalizada' ? 'default' : 'outline'}
              onClick={() => setFilterStatus('finalizada')}
            >
              Finalizadas
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Formulario */}
      {showForm && (
        <Card>
          <CardHeader>
            <CardTitle>{editingId ? "Editar Minuta" : "Nueva Minuta"}</CardTitle>
            <CardDescription>Complete los datos de la minuta del comité</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-6">
              {/* Información Básica */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="numeroSesion">Número de Sesión</Label>
                  <Input
                    id="numeroSesion"
                    type="number"
                    min="1"
                    step="1"
                    value={formData.numeroSesion}
                    onChange={(e) => setFormData({ ...formData, numeroSesion: e.target.value })}
                    placeholder="1"
                    required
                  />
                </div>
                <div>
                  <Label htmlFor="tipoReunion">Tipo de Reunión</Label>
                  <Select
                    value={formData.tipoReunion}
                    onValueChange={value => {
                      if (value === 'ordinaria' || value === 'extraordinaria' || value === 'urgente' || value === 'seguimiento') {
                        setFormData({ ...formData, tipoReunion: value });
                      }
                    }}
                  >
                    <SelectTrigger id="tipoReunion">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="ordinaria">Reunión Ordinaria</SelectItem>
                      <SelectItem value="extraordinaria">Reunión Extraordinaria</SelectItem>
                      <SelectItem value="urgente">Urgente</SelectItem>
                      <SelectItem value="seguimiento">Seguimiento</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="fecha">Fecha</Label>
                  <Input
                    id="fecha"
                    type="date"
                    value={formData.fecha}
                    onChange={(e) => setFormData({ ...formData, fecha: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <Label htmlFor="hora">Hora</Label>
                  <Input
                    id="hora"
                    type="time"
                    value={formData.hora}
                    onChange={(e) => setFormData({ ...formData, hora: e.target.value })}
                    required
                  />
                </div>
                <div className="col-span-2">
                  <Label htmlFor="lugar">Lugar</Label>
                  <Input
                    id="lugar"
                    value={formData.lugar}
                    onChange={(e) => setFormData({ ...formData, lugar: e.target.value })}
                    placeholder="Sala de Juntas Principal"
                    required
                  />
                </div>
              </div>

              {/* Sección de Asistentes */}
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <h3 className="text-lg font-semibold flex items-center gap-2">
                    <UserPlus className="h-5 w-5" />
                    Asistentes
                  </h3>
                  <ProtectedButton 
                    type="button" 
                    size="sm" 
                    onClick={addAttendee}
                    requiredPermission="can_edit"
                    fallbackMessage="No tienes permisos para agregar asistentes"
                  >
                    <Plus className="h-4 w-4 mr-1" />
                    Agregar Asistente
                  </ProtectedButton>
                </div>
                {attendees.map((attendee, index) => (
                  <Card key={index} className="p-4">
                    <div className="grid grid-cols-4 gap-4">
                      <div>
                        <Label>Nombre Completo</Label>
                        <Input
                          value={attendee.name}
                          onChange={(e) => updateAttendee(index, 'name', e.target.value)}
                          placeholder="Juan Pérez García"
                        />
                      </div>
                      <div>
                        <Label>Cargo</Label>
                        <Input
                          value={attendee.position}
                          onChange={(e) => updateAttendee(index, 'position', e.target.value)}
                          placeholder="Director General"
                        />
                      </div>
                      <div>
                        <Label>Rol en Comité</Label>
                        <Input
                          value={attendee.role}
                          onChange={(e) => updateAttendee(index, 'role', e.target.value)}
                          placeholder="Presidente"
                        />
                      </div>
                      <div className="flex flex-col gap-2">
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={attendee.attended}
                            onChange={(e) => updateAttendee(index, 'attended', e.target.checked)}
                          />
                          Asistió
                        </label>
                        <div className="flex gap-2">
                          <ProtectedButton
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => openSignatureModal(index)}
                            requiredPermission="can_edit"
                            fallbackMessage="No tienes permisos para capturar firmas"
                          >
                            <PenTool className="h-4 w-4 mr-1" />
                            {attendee.signatureUrl ? 'Ver Firma' : 'Capturar Firma'}
                          </ProtectedButton>
                          {attendees.length > 1 && (
                          <ProtectedButton
                            type="button"
                            variant="destructive"
                            size="sm"
                            onClick={() => removeAttendee(index)}
                            requiredPermission="can_edit"
                            fallbackMessage="No tienes permisos para eliminar asistentes"
                          >
                            <Trash2 className="h-4 w-4" />
                          </ProtectedButton>
                          )}
                        </div>
                        {attendee.signatureUrl && (
                          <img 
                            src={attendee.signatureUrl} 
                            alt="Firma" 
                            className="w-32 h-16 border rounded object-contain bg-white"
                          />
                        )}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>

              {/* Sección de Orden del Día */}
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <h3 className="text-lg font-semibold flex items-center gap-2">
                    <ClipboardList className="h-5 w-5" />
                    Orden del Día
                  </h3>
                  <ProtectedButton 
                    type="button" 
                    size="sm" 
                    onClick={addAgendaItem}
                    requiredPermission="can_edit"
                    fallbackMessage="No tienes permisos para agregar temas"
                  >
                    <Plus className="h-4 w-4 mr-1" />
                    Agregar Tema
                  </ProtectedButton>
                </div>
                {agendaItems.map((item, index) => (
                  <Card key={index} className="p-4">
                    <div className="grid grid-cols-4 gap-4">
                      <div>
                        <Label>Tema</Label>
                        <Input
                          value={item.topic}
                          onChange={(e) => updateAgendaItem(index, 'topic', e.target.value)}
                          placeholder="Verificación de quórum"
                        />
                      </div>
                      <div>
                        <Label>Descripción</Label>
                        <Input
                          value={item.description}
                          onChange={(e) => updateAgendaItem(index, 'description', e.target.value)}
                          placeholder="Confirmación de asistencia"
                        />
                      </div>
                      <div>
                        <Label>Presentador</Label>
                        <Input
                          value={item.presenter}
                          onChange={(e) => updateAgendaItem(index, 'presenter', e.target.value)}
                          placeholder="Juan Pérez"
                        />
                      </div>
                      <div className="flex items-end gap-2">
                        <div className="flex-1">
                          <Label>Duración (min)</Label>
                          <Input
                            type="number"
                            value={item.duration}
                            onChange={(e) => updateAgendaItem(index, 'duration', parseInt(e.target.value) || 0)}
                            placeholder="15"
                          />
                        </div>
                        {agendaItems.length > 1 && (
                          <ProtectedButton
                            type="button"
                            variant="destructive"
                            size="sm"
                            onClick={() => removeAgendaItem(index)}
                            requiredPermission="can_edit"
                            fallbackMessage="No tienes permisos para eliminar temas"
                          >
                            <Trash2 className="h-4 w-4" />
                          </ProtectedButton>
                        )}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>

              {/* Sección de Acuerdos */}
              <div className="space-y-4">
                <div className="flex justify-between items-center">
                  <h3 className="text-lg font-semibold flex items-center gap-2">
                    <CheckSquare className="h-5 w-5" />
                    Acuerdos
                  </h3>
                  <ProtectedButton 
                    type="button" 
                    size="sm" 
                    onClick={addAgreement}
                    requiredPermission="can_edit"
                    fallbackMessage="No tienes permisos para agregar acuerdos"
                  >
                    <Plus className="h-4 w-4 mr-1" />
                    Agregar Acuerdo
                  </ProtectedButton>
                </div>
                {agreements.map((agreement, index) => (
                  <Card key={index} className="p-4">
                    <div className="grid grid-cols-4 gap-4">
                      <div className="col-span-2">
                        <Label>Descripción del Acuerdo</Label>
                        <Textarea
                          value={agreement.description}
                          onChange={(e) => updateAgreement(index, 'description', e.target.value)}
                          placeholder="Implementar programa de capacitación..."
                          rows={2}
                        />
                      </div>
                      <div>
                        <Label>Responsable</Label>
                        <Input
                          value={agreement.responsibleName}
                          onChange={(e) => updateAgreement(index, 'responsibleName', e.target.value)}
                          placeholder="María López"
                        />
                      </div>
                      <div>
                        <Label>Fecha de Cumplimiento</Label>
                        <Input
                          type="date"
                          value={agreement.dueDate}
                          onChange={(e) => updateAgreement(index, 'dueDate', e.target.value)}
                        />
                      </div>
                      <div>
                        <Label>Prioridad</Label>
                        <Select
                          value={agreement.priority}
                          onValueChange={(value) => updateAgreement(index, 'priority', value)}
                        >
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="baja">Baja</SelectItem>
                            <SelectItem value="media">Media</SelectItem>
                            <SelectItem value="alta">Alta</SelectItem>
                            <SelectItem value="urgente">Urgente</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="col-span-3"></div>
                      <div className="flex justify-end">
                        {agreements.length > 1 && (
                          <ProtectedButton
                            type="button"
                            variant="destructive"
                            size="sm"
                            onClick={() => removeAgreement(index)}
                            requiredPermission="can_edit"
                            fallbackMessage="No tienes permisos para eliminar acuerdos"
                          >
                            <Trash2 className="h-4 w-4" />
                          </ProtectedButton>
                        )}
                      </div>
                    </div>
                  </Card>
                ))}
              </div>

              {/* Sección de Documentación de Respaldo */}
              <div className="space-y-4">
                <h3 className="text-lg font-semibold flex items-center gap-2">
                  <Upload className="h-5 w-5" />
                  Documentación de Respaldo
                </h3>
                <Card className="p-4">
                  <div className="grid grid-cols-2 gap-4">
                    <div className="col-span-2">
                      <Label htmlFor="objective">Objetivo de la Actividad</Label>
                      <Textarea
                        id="objective"
                        value={documentation.objective}
                        onChange={(e) => setDocumentation({ ...documentation, objective: e.target.value })}
                        placeholder="Describir el objetivo principal de la reunión..."
                        rows={2}
                      />
                    </div>
                    <div className="col-span-2">
                      <Label htmlFor="results">Resultados Obtenidos</Label>
                      <Textarea
                        id="results"
                        value={documentation.results}
                        onChange={(e) => setDocumentation({ ...documentation, results: e.target.value })}
                        placeholder="Describir los resultados alcanzados en la reunión..."
                        rows={2}
                      />
                    </div>
                    <div>
                      <Label>Foto Grupal</Label>
                      <FileUpload
                        label="Foto Grupal"
                        accept="image/*"
                        onFileSelect={(file) => {
                          // TODO: Implementar subida a S3
                        }}
                        currentFileUrl={documentation.groupPhotoUrl}
                      />
                    </div>
                    <div>
                      <Label>Lista de Asistencia (PDF)</Label>
                      <FileUpload
                        label="Lista de Asistencia"
                        accept="application/pdf"
                        onFileSelect={(file) => {
                          // TODO: Implementar subida a S3
                        }}
                        currentFileUrl={documentation.attendanceListUrl}
                      />
                    </div>
                  </div>
                </Card>
              </div>

              {/* Desarrollo y Observaciones */}
              <div className="space-y-4">
                <div>
                  <Label htmlFor="desarrollo">Desarrollo de la Reunión</Label>
                  <Textarea
                    id="desarrollo"
                    value={formData.desarrollo}
                    onChange={(e) => setFormData({ ...formData, desarrollo: e.target.value })}
                    placeholder="Descripción del desarrollo de la reunión..."
                    rows={4}
                  />
                </div>
                <div>
                  <Label htmlFor="observaciones">Observaciones</Label>
                  <Textarea
                    id="observaciones"
                    value={formData.observaciones}
                    onChange={(e) => setFormData({ ...formData, observaciones: e.target.value })}
                    placeholder="Observaciones adicionales..."
                    rows={3}
                  />
                </div>
              </div>

              {/* Botones de acción */}
              <div className="flex gap-4">
                <ProtectedButton 
                  type="submit" 
                  disabled={createMutation.isPending || updateMutation.isPending}
                  requiredPermissions={["can_create", "can_edit"]}
                  requireAll={false}
                  fallbackMessage="No tienes permisos para guardar minutas"
                >
                  {editingId ? "Actualizar" : "Guardar"} Borrador
                </ProtectedButton>
                <Button type="button" variant="outline" onClick={() => setDiscardConfirmOpen(true)}>
                  Cancelar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Lista de Minutas */}
      <Card>
        <CardHeader>
          <CardTitle>Minutas Registradas</CardTitle>
          <CardDescription>
            {minutesData?.minutes?.length || 0} minutas encontradas
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-4">
            {minutesData?.minutes && minutesData.minutes.length > 0 ? (
              minutesData.minutes.map(minute => (
                <Card key={minute.id} className="p-4">
                  <div className="flex justify-between items-start">
                    <div className="flex-1">
                      <h3 className="font-semibold text-lg">{minute.sessionNumber} - {minute.meetingType}</h3>
                      <p className="text-sm text-muted-foreground">
                        {dateInput(minute.meetingDate)} a las {minute.meetingTime} - {minute.meetingPlace}
                      </p>
                      <p className="text-sm mt-2">
                        <span className={`px-2 py-1 rounded text-xs ${
                          minute.status === 'finalizada'
                            ? 'bg-green-100 text-green-800' 
                            : 'bg-yellow-100 text-yellow-800'
                        }`}>
                          {statusLabels[minute.status]}
                        </span>
                      </p>
                    </div>
                    <div className="flex gap-2">
                      {minute.status === 'borrador' && (
                        <>
                          <ProtectedButton 
                            size="sm" 
                            variant="outline" 
                            onClick={() => handleEdit(minute)}
                            aria-label={`Editar minuta ${minute.folio}`}
                            disabled={loadingEdit}
                            requiredPermission="can_edit"
                            fallbackMessage="No tienes permisos para editar minutas"
                          >
                            <Edit className="h-4 w-4" />
                          </ProtectedButton>
                          <ProtectedButton 
                            size="sm" 
                            variant="outline" 
                            onClick={() => handlePublish(minute.id)}
                            aria-label={`Publicar minuta ${minute.folio}`}
                            requiredPermission="can_approve"
                            fallbackMessage="No tienes permisos para publicar minutas"
                          >
                            <Eye className="h-4 w-4" />
                          </ProtectedButton>
                        </>
                      )}
                      <ProtectedButton 
                        size="sm" 
                        variant="outline" 
                        onClick={() => handleGeneratePDF(minute.id)}
                        aria-label={`Descargar PDF de minuta ${minute.folio}`}
                        requiredPermission="can_export"
                        fallbackMessage="No tienes permisos para descargar PDFs"
                      >
                        <Download className="h-4 w-4" />
                      </ProtectedButton>
                      {minute.status === 'borrador' && (
                        <MinuteDeleteDialog minute={minute} pending={deleteMutation.isPending}
                          onDelete={id => deleteMutation.mutateAsync({ id })} />
                      )}
                    </div>
                  </div>
                </Card>
              ))
            ) : (
              <p className="text-center text-muted-foreground py-8">
                No hay minutas registradas. Cree una nueva minuta para comenzar.
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Cancel never discards entered data without explicit consent. */}
      <ConfirmDialog
        open={discardConfirmOpen}
        onOpenChange={setDiscardConfirmOpen}
        onConfirm={resetForm}
        title="¿Descartar cambios?"
        description="Se perderán los cambios no guardados de esta minuta. Puede cancelar para continuar editando."
        variant="destructive"
        confirmText="Descartar"
      />

      {/* Modal de Firma Digital */}
      <Dialog open={signatureModalOpen} onOpenChange={setSignatureModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Capturar Firma Digital</DialogTitle>
            <DialogDescription>
              {currentAttendeeIndex !== null && attendees[currentAttendeeIndex] && (
                <span>Firma para: <strong>{attendees[currentAttendeeIndex].name || 'Asistente'}</strong></span>
              )}
            </DialogDescription>
          </DialogHeader>
          <SignatureCanvas onSave={handleSignatureSave} onCancel={() => setSignatureModalOpen(false)} />
        </DialogContent>
      </Dialog>
    </div>
  );
}
