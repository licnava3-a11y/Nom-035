import { z } from "zod";
import { router, protectedProcedure } from "../_core/trpc";
import { getDb } from "../db";
import { requirePermission, requireDelete } from "../permissions";
import { committeeMinuteAgendaItems, committeeMinuteAgreements, committeeMinuteAttendees, committeeMinuteHistory, committeeMinutes, type InsertCommitteeMinute } from "../../drizzle/schema";
import { eq, desc, and, like } from "drizzle-orm";

const meetingType = z.enum(['ordinaria', 'extraordinaria', 'urgente', 'seguimiento']);
const sessionNumber = z.string().regex(/^\d+$/, 'El número de sesión debe ser numérico')
  .refine(value => Number.isSafeInteger(Number(value)) && Number(value) > 0 && Number(value) <= 2147483647);
const meetingDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(value => !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, 'Fecha inválida');
const attendeeInput = z.object({
  id: z.number().int().positive().optional(),
  nombre: z.string(), cargo: z.string(), rolComite: z.string(),
  asistencia: z.enum(['presente', 'ausente', 'justificado']),
  signatureUrl: z.string().optional(),
});
const agendaInput = z.object({
  id: z.number().int().positive().optional(),
  orden: z.number(), tema: z.string(), descripcion: z.string().optional(),
  presenter: z.string().optional(), duration: z.number().optional(),
});
const agreementInput = z.object({
  id: z.number().int().positive().optional(),
  numero: z.string().min(1).or(z.number()), descripcion: z.string(), responsable: z.string(),
  fechaCompromiso: meetingDate.or(z.literal('')),
  estado: z.enum(['pendiente', 'en_proceso', 'completado', 'cancelado']).default('pendiente'),
  priority: z.enum(['baja', 'media', 'alta', 'urgente']).optional(),
});
const minuteInput = z.object({
  numeroSesion: sessionNumber,
  tipoReunion: meetingType,
  fecha: meetingDate,
  hora: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  lugar: z.string().trim().min(1).max(255),
  desarrollo: z.string().optional(), observaciones: z.string().optional(),
  objective: z.string().optional(), results: z.string().optional(),
  status: z.enum(['borrador', 'finalizada', 'archivada']).default('borrador'),
  attendees: z.array(attendeeInput).default([]),
  agendaItems: z.array(agendaInput).default([]),
  agreements: z.array(agreementInput).default([]),
});

function snapshotObject(snapshot: unknown): Record<string, unknown> {
  return snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
    ? snapshot as Record<string, unknown> : {};
}

// Narrative fields have no DB columns: preserve them in the existing history snapshot.
function narrative(snapshot: unknown): { desarrollo: string; observaciones: string } {
  const value = snapshotObject(snapshot);
  return {
    desarrollo: typeof value.desarrollo === 'string' ? value.desarrollo : '',
    observaciones: typeof value.observaciones === 'string' ? value.observaciones : '',
  };
}

export const committeeMinutesRouter = router({
  // Listar todas las minutas
  list: protectedProcedure
    .input(z.object({
      status: z.enum(['borrador', 'finalizada', 'archivada', 'all']).optional().default('all'),
      limit: z.number().optional().default(50),
      offset: z.number().optional().default(0),
    }))
    .query(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      const conditions = [];
      if (input.status !== 'all') {
        conditions.push(eq(committeeMinutes.status, input.status));
      }

      const minutes = await db
        .select()
        .from(committeeMinutes)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(committeeMinutes.createdAt))
        .limit(input.limit)
        .offset(input.offset);

      return {
        minutes,
        total: minutes.length,
      };
    }),

  // Obtener una minuta por ID con todos sus detalles
  getById: protectedProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      const [minute] = await db
        .select()
        .from(committeeMinutes)
        .where(eq(committeeMinutes.id, input.id))
        .limit(1);

      if (!minute) {
        throw new Error('Minuta no encontrada');
      }

      // Obtener asistentes
      const attendees = await db
        .select()
        .from(committeeMinuteAttendees)
        .where(eq(committeeMinuteAttendees.minuteId, input.id));

      // Obtener orden del día
      const agendaItems = await db
        .select()
        .from(committeeMinuteAgendaItems)
        .where(eq(committeeMinuteAgendaItems.minuteId, input.id))
        .orderBy(committeeMinuteAgendaItems.orderIndex);

      // Obtener acuerdos
      const agreements = await db
        .select()
        .from(committeeMinuteAgreements)
        .where(eq(committeeMinuteAgreements.minuteId, input.id))
        .orderBy(committeeMinuteAgreements.agreementNumber);

      // Obtener historial
      const history = await db
        .select()
        .from(committeeMinuteHistory)
        .where(eq(committeeMinuteHistory.minuteId, input.id))
        .orderBy(desc(committeeMinuteHistory.createdAt), desc(committeeMinuteHistory.id));

      return {
        minute: { ...minute, ...narrative(history[0]?.snapshot) },
        attendees,
        agendaItems,
        agreements,
        history,
      };
    }),

  // Crear nueva minuta
  create: protectedProcedure
    .use(requirePermission('can_create'))
    .input(minuteInput)
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      // Crear minuta principal
      const [newMinute] = await db
        .insert(committeeMinutes)
        .values({
          folio: `MC-${String(input.numeroSesion).padStart(3, '0')}/${new Date().getFullYear()}`,
          sessionNumber: parseInt(input.numeroSesion),
          meetingDate: new Date(input.fecha),
          meetingTime: input.hora,
          meetingPlace: input.lugar,
          meetingType: input.tipoReunion,
          status: input.status,
          objective: input.objective,
          results: input.results,
          createdBy: ctx.user!.id,
        })
        .$returningId();

      const minuteId = newMinute.id;

      // Insertar asistentes
      if (input.attendees.length > 0) {
        await db.insert(committeeMinuteAttendees).values(
          input.attendees.map(att => ({
            minuteId,
            name: att.nombre,
            position: att.cargo,
            role: att.rolComite,
            attended: att.asistencia === 'presente',
            signatureUrl: att.signatureUrl,
          }))
        );
      }

      // Insertar orden del día
      if (input.agendaItems.length > 0) {
        await db.insert(committeeMinuteAgendaItems).values(
          input.agendaItems.map(item => ({
            minuteId,
            orderIndex: item.orden,
            topic: item.tema,
            description: item.descripcion || null,
            presenter: item.presenter,
            duration: item.duration,
          }))
        );
      }

      // Insertar acuerdos
      if (input.agreements.length > 0) {
        await db.insert(committeeMinuteAgreements).values(
          input.agreements.map(agr => ({
            minuteId,
            agreementNumber: agr.numero.toString(),
            description: agr.descripcion,
            responsibleName: agr.responsable,
            dueDate: agr.fechaCompromiso ? new Date(agr.fechaCompromiso) : null,
            status: agr.estado,
            priority: agr.priority,
          }))
        );
      }

      // Registrar en historial
      await db.insert(committeeMinuteHistory).values({
        minuteId,
        version: 1,
        changeDescription: 'Creación inicial de la minuta',
        changedBy: ctx.user!.id,
        snapshot: narrative(input),
      });

      return {
        success: true,
        minuteId,
        message: 'Minuta creada exitosamente',
      };
    }),

  // Actualizar minuta existente
  update: protectedProcedure
    .use(requirePermission('can_edit'))
    .input(minuteInput.omit({ status: true, attendees: true, agendaItems: true, agreements: true }).partial().extend({
      id: z.number(), cambios: z.string().optional(),
      status: z.enum(['borrador', 'finalizada', 'archivada']).optional(),
      attendees: z.array(attendeeInput).optional(),
      agendaItems: z.array(agendaInput).optional(),
      agreements: z.array(agreementInput).optional(),
    }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      // Verificar que la minuta existe
      const [existing] = await db
        .select()
        .from(committeeMinutes)
        .where(eq(committeeMinutes.id, input.id))
        .limit(1);

      if (!existing) {
        throw new Error('Minuta no encontrada');
      }

      // Calcular nueva versión
      const historyRecords = await db
        .select()
        .from(committeeMinuteHistory)
        .where(eq(committeeMinuteHistory.minuteId, input.id))
        .orderBy(desc(committeeMinuteHistory.createdAt), desc(committeeMinuteHistory.id));
      
      const newVersion = historyRecords.length + 1;

      // Actualizar minuta principal
      const updateData: Partial<InsertCommitteeMinute> = {};
      if (input.numeroSesion !== undefined) updateData.sessionNumber = Number(input.numeroSesion);
      if (input.tipoReunion !== undefined) updateData.meetingType = input.tipoReunion;
      if (input.fecha !== undefined) updateData.meetingDate = new Date(input.fecha);
      if (input.hora !== undefined) updateData.meetingTime = input.hora;
      if (input.lugar !== undefined) updateData.meetingPlace = input.lugar;
      if (input.objective !== undefined) updateData.objective = input.objective;
      if (input.results !== undefined) updateData.results = input.results;
      if (input.status) updateData.status = input.status;

      if (Object.keys(updateData).length > 0) {
        await db
          .update(committeeMinutes)
          .set(updateData)
          .where(eq(committeeMinutes.id, input.id));
      }

      // Keep unedited metadata (photos, signatures, user IDs, notes) when replacing rows.
      if (input.attendees !== undefined) {
        const existingRows = await db.select().from(committeeMinuteAttendees)
          .where(eq(committeeMinuteAttendees.minuteId, input.id));
        const rows = input.attendees.map(att => {
          const previous = existingRows.find(row => row.id === att.id);
          if (att.id !== undefined && !previous) throw new Error('Asistente no encontrado en esta minuta');
          return {
            ...previous, minuteId: input.id, name: att.nombre, position: att.cargo,
            role: att.rolComite, attended: att.asistencia === 'presente',
            signatureUrl: att.signatureUrl ?? previous?.signatureUrl,
          };
        });
        await db.delete(committeeMinuteAttendees).where(eq(committeeMinuteAttendees.minuteId, input.id));
        if (rows.length) await db.insert(committeeMinuteAttendees).values(rows);
      }

      if (input.agendaItems !== undefined) {
        const existingRows = await db.select().from(committeeMinuteAgendaItems)
          .where(eq(committeeMinuteAgendaItems.minuteId, input.id));
        const rows = input.agendaItems.map(item => {
          const previous = existingRows.find(row => row.id === item.id);
          if (item.id !== undefined && !previous) throw new Error('Tema no encontrado en esta minuta');
          return {
            ...previous, minuteId: input.id, orderIndex: item.orden, topic: item.tema,
            description: item.descripcion ?? null,
            presenter: item.presenter ?? previous?.presenter,
            duration: item.duration ?? previous?.duration,
          };
        });
        await db.delete(committeeMinuteAgendaItems).where(eq(committeeMinuteAgendaItems.minuteId, input.id));
        if (rows.length) await db.insert(committeeMinuteAgendaItems).values(rows);
      }

      if (input.agreements !== undefined) {
        const existingRows = await db.select().from(committeeMinuteAgreements)
          .where(eq(committeeMinuteAgreements.minuteId, input.id));
        const rows = input.agreements.map(agr => {
          const previous = existingRows.find(row => row.id === agr.id);
          if (agr.id !== undefined && !previous) throw new Error('Acuerdo no encontrado en esta minuta');
          return {
            ...previous, minuteId: input.id, agreementNumber: String(agr.numero),
            description: agr.descripcion, responsibleName: agr.responsable,
            dueDate: agr.fechaCompromiso ? new Date(agr.fechaCompromiso) : null,
            status: agr.estado, priority: agr.priority ?? previous?.priority,
          };
        });
        await db.delete(committeeMinuteAgreements).where(eq(committeeMinuteAgreements.minuteId, input.id));
        if (rows.length) await db.insert(committeeMinuteAgreements).values(rows);
      }

      // Registrar en historial
      await db.insert(committeeMinuteHistory).values({
        minuteId: input.id,
        version: newVersion,
        changeDescription: input.cambios || 'Actualización de la minuta',
        changedBy: ctx.user!.id,
        snapshot: { ...snapshotObject(historyRecords[0]?.snapshot), ...narrative({
          desarrollo: input.desarrollo ?? narrative(historyRecords[0]?.snapshot).desarrollo,
          observaciones: input.observaciones ?? narrative(historyRecords[0]?.snapshot).observaciones,
        }) },
      });

      return {
        success: true,
        message: 'Minuta actualizada exitosamente',
        version: newVersion,
      };
    }),

  // Eliminar minuta
  delete: protectedProcedure
    .use(requireDelete())
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      // Eliminar asistentes
      await db
        .delete(committeeMinuteAttendees)
        .where(eq(committeeMinuteAttendees.minuteId, input.id));

      // Eliminar orden del día
      await db
        .delete(committeeMinuteAgendaItems)
        .where(eq(committeeMinuteAgendaItems.minuteId, input.id));

      // Eliminar acuerdos
      await db
        .delete(committeeMinuteAgreements)
        .where(eq(committeeMinuteAgreements.minuteId, input.id));

      // Eliminar historial
      await db
        .delete(committeeMinuteHistory)
        .where(eq(committeeMinuteHistory.minuteId, input.id));

      // Eliminar minuta principal
      await db
        .delete(committeeMinutes)
        .where(eq(committeeMinutes.id, input.id));

      return {
        success: true,
        message: 'Minuta eliminada exitosamente',
      };
    }),

  // Publicar borrador
  publish: protectedProcedure
    .use(requirePermission('can_approve'))
    .input(z.object({ id: z.number() }))
    .mutation(async ({ input, ctx }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      await db
        .update(committeeMinutes)
        .set({ status: 'finalizada' })
        .where(eq(committeeMinutes.id, input.id));

      // Registrar en historial
      const historyRecords = await db
        .select()
        .from(committeeMinuteHistory)
        .where(eq(committeeMinuteHistory.minuteId, input.id))
        .orderBy(desc(committeeMinuteHistory.createdAt), desc(committeeMinuteHistory.id));
      
      const newVersion = historyRecords.length + 1;

      await db.insert(committeeMinuteHistory).values({
        minuteId: input.id,
        version: newVersion,
        changeDescription: 'Minuta publicada',
        changedBy: ctx.user!.id,
        snapshot: snapshotObject(historyRecords[0]?.snapshot),
      });

      return {
        success: true,
        message: 'Minuta publicada exitosamente',
      };
    }),

  // Subir firma digital a S3
  uploadSignature: protectedProcedure
    .input(z.object({
      signatureDataUrl: z.string(), // base64 data URL
      attendeeName: z.string(),
    }))
    .mutation(async ({ input }) => {
      // Convertir data URL a buffer
      const base64Data = input.signatureDataUrl.replace(/^data:image\/\w+;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');

      // Generar nombre único para la firma
      const timestamp = Date.now();
      const sanitizedName = input.attendeeName.replace(/[^a-zA-Z0-9]/g, '_');
      const fileName = `signatures/${sanitizedName}_${timestamp}.png`;

      // Subir a S3 usando storagePut
      const { storagePut } = await import('../storage.js');
      const result = await storagePut(fileName, buffer, 'image/png');

      return {
        success: true,
        signatureUrl: result.url,
        message: 'Firma subida exitosamente',
      };
    }),

  // Subir archivo (foto grupal, lista de asistencia, PDFs) a S3
  uploadFile: protectedProcedure
    .input(z.object({
      fileDataUrl: z.string(), // base64 data URL
      fileName: z.string(),
      fileType: z.string(), // mime type
    }))
    .mutation(async ({ input }) => {
      // Convertir data URL a buffer
      const base64Data = input.fileDataUrl.replace(/^data:[^;]+;base64,/, '');
      const buffer = Buffer.from(base64Data, 'base64');

      // Generar nombre único para el archivo
      const timestamp = Date.now();
      const extension = input.fileName.split('.').pop() || 'bin';
      const sanitizedName = input.fileName.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9]/g, '_');
      const fileName = `committee-minutes/${sanitizedName}_${timestamp}.${extension}`;

      // Subir a S3 usando storagePut
      const { storagePut } = await import('../storage.js');
      const result = await storagePut(fileName, buffer, input.fileType);

      return {
        success: true,
        fileUrl: result.url,
        fileKey: result.key,
        message: 'Archivo subido exitosamente',
      };
    }),

  // Obtener acuerdos con filtros
  getAgreements: protectedProcedure
    .input(z.object({
      responsible: z.string().optional(),
      priority: z.enum(["baja", "media", "alta", "urgente"]).optional(),
      status: z.enum(["pendiente", "en_proceso", "completado", "cancelado"]).optional(),
    }))
    .query(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      let query = db
        .select()
        .from(committeeMinuteAgreements);

      // Aplicar filtros
      const conditions = [];
      if (input.responsible) {
        conditions.push(like(committeeMinuteAgreements.responsibleName, `%${input.responsible}%`));
      }
      if (input.priority) {
        conditions.push(eq(committeeMinuteAgreements.priority, input.priority));
      }
      if (input.status) {
        conditions.push(eq(committeeMinuteAgreements.status, input.status));
      }

      if (conditions.length > 0) {
        query = query.where(and(...conditions)) as any;
      }

      const agreements = await query;
      return agreements;
    }),

  // Actualizar estado de acuerdo
  updateAgreementStatus: protectedProcedure
    .input(z.object({
      agreementId: z.number(),
      status: z.enum(["pendiente", "en_proceso", "completado", "cancelado"]),
    }))
    .mutation(async ({ input }) => {
      const db = await getDb();
      if (!db) throw new Error('Database not available');

      await db
        .update(committeeMinuteAgreements)
        .set({ status: input.status } as any)
        .where(eq(committeeMinuteAgreements.id, input.agreementId));

      return {
        success: true,
        message: 'Estado actualizado exitosamente',
      };
    }),
});

// Single read DTO: clients derive schema-backed fields and states from this router.
export type CommitteeMinutesRouter = typeof committeeMinutesRouter;
