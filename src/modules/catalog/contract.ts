import { z } from 'zod'
import { civilDate, ianaTimeZone as timeZone } from '../../shared/contract'

export { ContractError, parseContract } from '../../shared/contract'

// el contrato v1 de la API pública del catálogo (GET /lms/public/catalog/…), tal como lo publica el backend.
// los objetos no son estrictos: un campo nuevo del servidor no rompe la interfaz; uno que falta o cambia de tipo, sí.

export const LEVELS = ['INICIAL', 'INTERMEDIO', 'AVANZADO'] as const
export const MODALITIES = ['ASINCRONA', 'SINCRONA', 'HIBRIDA', 'PRESENCIAL'] as const
// collection (wasichai/elearning-backend#416): por el orden de la colección, los cursos sin colección al final, y dentro de cada una como upcoming
export const SORTS = ['upcoming', 'title', 'duration', 'collection'] as const
export const OFFERING_STATUSES = ['PROGRAMADA', 'INSCRIPCION_ABIERTA', 'EN_CURSO'] as const
export const CREDIT_SYSTEMS = ['ECTS', 'SCH'] as const
// si se puede uno inscribir hoy (RF-CAT-09, ADR-0023 del backend); propio del catálogo, no del modelo
export const ENROLLMENT_STATUSES = ['OPEN', 'CLOSED', 'FULL'] as const

export type Level = (typeof LEVELS)[number]
export type Modality = (typeof MODALITIES)[number]
export type Sort = (typeof SORTS)[number]

const hours = z.number().nonnegative()
const lines = z.array(z.string())

// campos añadidos (RF-CAT-09): opcionales, así un backend anterior que no los manda sigue valiendo
const enrollmentStatus = z.enum(ENROLLMENT_STATUSES).optional()

const category = z.object({ slug: z.string(), name: z.string() })

// una clave del vocabulario de conocimientos previos (RF-CAT-08, ADR-0028 del backend). opcional como enrollmentStatus:
// un backend anterior no la manda y vale como «ninguna»
const knowledgeTag = z.object({ key: z.string(), name: z.string() })
const knowledgeTags = z.array(knowledgeTag).optional().default([])
// el valor del filtro para «sin conocimientos previos»: el backend no admite una clave con ese nombre
export const NO_KNOWLEDGE = 'none'

const summaryWorkload = z.object({ totalHours: hours, contactHours: hours, autonomousHours: hours })

const nextOffering = z.object({
  code: z.string(),
  status: z.enum(OFFERING_STATUSES),
  startDate: civilDate,
  endDate: civilDate,
  timeZone,
  enrollmentOpen: z.boolean(),
  enrollmentStatus
})

const courseBase = z.object({
  slug: z.string().min(1),
  code: z.string(),
  title: z.string(),
  summary: z.string().nullable(),
  language: z.string(),
  level: z.enum(LEVELS),
  modality: z.enum(MODALITIES),
  category: category.nullable(),
  weeks: z.number().int().nonnegative(),
  illustrative: z.boolean(),
  // destacado en la portada (ADR-0046 del backend): opcional, un backend anterior no lo manda
  featured: z.boolean().optional().default(false)
})

export const courseSummarySchema = courseBase.extend({ workload: summaryWorkload, nextOffering: nextOffering.nullable() })

export const coursePageSchema = z.object({
  content: z.array(courseSummarySchema),
  page: z.number().int().nonnegative(),
  size: z.number().int().positive(),
  totalElements: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  facets: z.object({
    // en el orden de sort=collection. count es el total de la colección con los demás filtros, no el de la página. order es el
    // de la colección (null sin orden) y opcional: un backend anterior no lo manda
    categories: z.array(category.extend({ count: z.number().int().nonnegative(), order: z.number().int().nullable().optional() })),
    prerequisiteKnowledge: z
      .array(knowledgeTag.extend({ count: z.number().int().nonnegative() }))
      .optional()
      .default([])
  })
})

const weeklyHours = z.object({ theory: hours, practice: hours, supervised: hours, autonomous: hours })

const detailWorkload = z.object({
  weeks: z.number().int().nonnegative(),
  weekly: weeklyHours,
  theoryHours: hours,
  practiceHours: hours,
  supervisedHours: hours,
  autonomousHours: hours,
  contactHours: hours,
  directedHours: hours,
  totalHours: hours
})

const creditSystem = z.enum(CREDIT_SYSTEMS)

const creditProposal = z.object({
  system: creditSystem,
  policyId: z.string(),
  policyVersion: z.string(),
  method: z.string(),
  parameters: z.record(z.string(), z.union([z.string(), z.number()])),
  source: z.string(),
  totalHours: hours,
  calculated: z.number().nonnegative(),
  proposed: z.number().nonnegative(),
  warnings: z.array(z.string()),
  status: z.string()
})

// sistema null (NINGUNO) va sin propuesta; con sistema, la propuesta es del mismo sistema
const credits = z
  .object({ system: creditSystem.nullable(), approved: z.number().nonnegative().nullable(), proposal: creditProposal.nullable() })
  .refine((value) => (value.system === null ? value.proposal === null : value.proposal?.system === value.system), {
    message: 'la propuesta de créditos no corresponde al sistema',
    path: ['proposal']
  })

const lesson = z.object({
  order: z.number().int(),
  title: z.string(),
  // tipo y rol son vocabularios abiertos del modelo: la interfaz traduce los conocidos y muestra el resto tal cual
  type: z.string(),
  durationMinutes: z.number().nonnegative().nullable(),
  summary: z.string().nullable(),
  source: z.string().nullable()
})

const unit = z.object({
  order: z.number().int(),
  title: z.string(),
  description: z.string().nullable(),
  objectives: lines,
  estimatedHours: hours.nullable(),
  lessons: z.array(lesson)
})

const offeringTeacher = z.object({ name: z.string(), professionalTitle: z.string().nullable(), role: z.string() })

const offering = z.object({
  code: z.string(),
  status: z.enum(OFFERING_STATUSES),
  startDate: civilDate,
  endDate: civilDate,
  timeZone,
  enrollmentFrom: civilDate.nullable(),
  enrollmentUntil: civilDate.nullable(),
  enrollmentOpen: z.boolean(),
  enrollmentStatus,
  // cupo agotado; sin capacity, siempre false
  full: z.boolean().optional(),
  capacity: z.number().int().positive().nullable(),
  schedule: z.string().nullable(),
  teachers: z.array(offeringTeacher)
})

const teacher = z.object({
  name: z.string(),
  professionalTitle: z.string().nullable(),
  bio: z.string().nullable(),
  specialties: z.string().nullable()
})

export const courseDetailSchema = courseBase.extend({
  prerequisiteKnowledge: z.string().nullable(),
  prerequisiteKnowledgeTags: knowledgeTags,
  version: z.object({ number: z.number().int().positive(), publishedAt: z.iso.datetime().nullable() }),
  objectives: lines,
  learningOutcomes: lines,
  requirements: z.string().nullable(),
  assessment: z.string().nullable(),
  certification: z.string().nullable(),
  sources: lines,
  workload: detailWorkload,
  credits,
  units: z.array(unit),
  offerings: z.array(offering),
  teachers: z.array(teacher)
})

export type CourseSummary = z.infer<typeof courseSummarySchema>
export type CoursePage = z.infer<typeof coursePageSchema>
export type CourseDetail = z.infer<typeof courseDetailSchema>
export type NextOffering = z.infer<typeof nextOffering>
export type Offering = z.infer<typeof offering>
export type Credits = z.infer<typeof credits>

// POST /lms/enrollments (aula del estudiante, docs/api/lms.md) devuelve la Enrollment entera, cuyo contrato valida el
// módulo classroom. a la ficha solo le hace falta su id para abrir el aula
export const createdEnrollmentSchema = z.object({ id: z.string().min(1) })

// GET /lms/classroom/enrollments, las matrículas propias: a la ficha solo le hace falta saber si la persona ya está en este curso
export const myEnrollmentsSchema = z.array(
  z.object({ id: z.string().min(1), status: z.string(), course: z.object({ slug: z.string() }), offering: z.object({ code: z.string() }) })
)
export type MyEnrollment = z.infer<typeof myEnrollmentsSchema>[number]
