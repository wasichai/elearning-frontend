import { hashKey, keepPreviousData, useMutation, useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query'
import { useApiClient, type ApiClient } from '@wasichai/core'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { retryNetwork } from '../../shared/retry'
import {
  coursePageSchema,
  courseDetailSchema,
  createdEnrollmentSchema,
  myEnrollmentsSchema,
  parseContract,
  type CourseDetail,
  type CoursePage,
  type MyEnrollment,
  type Sort
} from './contract'

// rutas de la API pública, relativas a apiBaseUrl (el cliente de @wasichai/core las completa)
const COURSES_PATH = '/lms/public/catalog/courses'
export const PAGE_SIZE = 12

// el orden si la URL no dice otro: el catálogo entero va por colecciones; dentro de una colección, por la próxima edición
export function defaultSort(category: string): Sort {
  return category === '' ? 'collection' : 'upcoming'
}

// los filtros del catálogo tal como viven en la URL. los valores se pasan tal cual al servidor:
// una URL editada a mano con un nivel que no existe recibe el 400 del backend, que es quien valida.
export interface CatalogFilters {
  q: string
  category: string
  level: string
  modality: string
  startsFrom: string
  // RF-CAT-08: duración en semanas (rango), inscripción abierta hoy ('true' | 'false') y mínimo de horas totales por tipo
  minWeeks: string
  maxWeeks: string
  enrollmentOpen: string
  minTheoryHours: string
  minPracticeHours: string
  minAutonomousHours: string
  // una clave de conocimientos previos o NO_KNOWLEDGE ('none'): sin ninguna declarada
  prerequisiteKnowledge: string
  sort: string
  // 1 = primera página; la API cuenta desde 0
  page: number
}

const FILTER_KEYS = [
  'q',
  'category',
  'level',
  'modality',
  'startsFrom',
  'minWeeks',
  'maxWeeks',
  'enrollmentOpen',
  'minTheoryHours',
  'minPracticeHours',
  'minAutonomousHours',
  'prerequisiteKnowledge',
  'sort'
] as const

export function filtersFromSearch(params: URLSearchParams): CatalogFilters {
  const page = Number(params.get('page'))
  return {
    q: params.get('q')?.trim() ?? '',
    category: params.get('category') ?? '',
    level: params.get('level') ?? '',
    modality: params.get('modality') ?? '',
    startsFrom: params.get('startsFrom') ?? '',
    minWeeks: params.get('minWeeks') ?? '',
    maxWeeks: params.get('maxWeeks') ?? '',
    enrollmentOpen: params.get('enrollmentOpen') ?? '',
    minTheoryHours: params.get('minTheoryHours') ?? '',
    minPracticeHours: params.get('minPracticeHours') ?? '',
    minAutonomousHours: params.get('minAutonomousHours') ?? '',
    prerequisiteKnowledge: params.get('prerequisiteKnowledge') ?? '',
    sort: params.get('sort') ?? defaultSort(params.get('category') ?? ''),
    page: Number.isInteger(page) && page > 1 ? page : 1
  }
}

// la URL corta: sin vacíos, sin el orden por defecto ni la página 1
export function filtersToSearch(filters: CatalogFilters): Record<string, string> {
  const search: Record<string, string> = {}
  for (const key of FILTER_KEYS) {
    const value = filters[key]
    if (value !== '' && !(key === 'sort' && value === defaultSort(filters.category))) search[key] = value
  }
  if (filters.page > 1) search.page = String(filters.page)
  return search
}

export function hasActiveFilters(filters: CatalogFilters): boolean {
  return FILTER_KEYS.some((key) => key !== 'sort' && filters[key] !== '')
}

export function coursesPath(filters: CatalogFilters): string {
  const params = new URLSearchParams()
  for (const key of FILTER_KEYS) if (filters[key] !== '') params.set(key, filters[key])
  params.set('page', String(filters.page - 1))
  params.set('size', String(PAGE_SIZE))
  return `${COURSES_PATH}?${params}`
}

export function coursePath(slug: string): string {
  return `${COURSES_PATH}/${encodeURIComponent(slug)}`
}

export async function fetchCourses(client: ApiClient, filters: CatalogFilters, signal?: AbortSignal): Promise<CoursePage> {
  const body = await client.request<unknown>(coursesPath(filters), { signal })
  return parseContract(coursePageSchema, 'GET courses', body)
}

export async function fetchCourse(client: ApiClient, slug: string, signal?: AbortSignal): Promise<CourseDetail> {
  const body = await client.request<unknown>(coursePath(slug), { signal })
  return parseContract(courseDetailSchema, `GET courses/${slug}`, body)
}

// una consulta que se quedó sin respuesta: el cliente de @wasichai/core, ante un 401, cierra la sesión y vacía la caché
// de React Query con la consulta en vuelo; la cancelación es silenciosa y la página se quedaría «cargando» para siempre.
// la API pública no debería responder 401, pero si lo hace, la página lo dice y deja reintentar.
export class InterruptedRequestError extends Error {
  constructor() {
    super('la consulta se canceló sin respuesta')
    this.name = 'InterruptedRequestError'
  }
}

// el último fallo de cada consulta: el 401 que la cancelación silenciosa se traga sigue explicándose con su estado
const lastFailure = new Map<string, unknown>()

async function remembering<T>(queryKey: QueryKey, run: () => Promise<T>): Promise<T> {
  const hash = hashKey(queryKey)
  try {
    const result = await run()
    lastFailure.delete(hash)
    return result
  } catch (error) {
    lastFailure.set(hash, error)
    throw error
  }
}

interface ObservedQuery {
  isError: boolean
  error: unknown
  data: unknown
  isPlaceholderData?: boolean
  refetch: () => Promise<unknown>
}

// el error que la página debe explicar (o null) y cómo reintentar
export function useQueryProblem(query: ObservedQuery, queryKey: QueryKey): { problem: unknown; retry: () => void } {
  const client = useQueryClient()
  const hash = hashKey(queryKey)
  const [removed, setRemoved] = useState<string | null>(null)
  useEffect(
    () =>
      client.getQueryCache().subscribe((event) => {
        if (event.type === 'removed' && event.query.queryHash === hash) setRemoved(hash)
      }),
    [client, hash]
  )
  // con datos reales a la vista no hay nada que explicar; los de la página anterior (placeholder) no cuentan
  const interrupted = removed === hash && (query.data === undefined || query.isPlaceholderData === true)
  return {
    problem: query.isError ? query.error : interrupted ? (lastFailure.get(hash) ?? new InterruptedRequestError()) : null,
    retry: () => {
      setRemoved(null)
      void query.refetch()
    }
  }
}

// lo que pide la portada: el banner (featured), las cifras y áreas (todo el catálogo) y una fila por área
export interface LandingQuery {
  featured?: boolean
  category?: string
  size: number
}

export function landingPath(query: LandingQuery): string {
  const params = new URLSearchParams()
  if (query.featured) params.set('featured', 'true')
  if (query.category) params.set('category', query.category)
  params.set('size', String(query.size))
  return `${COURSES_PATH}?${params}`
}

export const catalogKeys = {
  all: ['catalog'] as const,
  landing: (query: LandingQuery) => ['catalog', 'landing', query] as const,
  courses: (filters: CatalogFilters) => ['catalog', 'courses', filters] as const,
  course: (slug: string) => ['catalog', 'course', slug] as const,
  myEnrollments: ['catalog', 'my-enrollments'] as const
}

export function useCourses(filters: CatalogFilters) {
  const client = useApiClient()
  return useQuery({
    queryKey: catalogKeys.courses(filters),
    queryFn: ({ queryKey, signal }) => remembering(queryKey, () => fetchCourses(client, filters, signal)),
    // al cambiar de filtro o página se queda la lista anterior a la vista (atenuada) en vez de un parpadeo de carga
    placeholderData: keepPreviousData,
    retry: retryNetwork
  })
}

export function useLandingCourses(query: LandingQuery) {
  const client = useApiClient()
  return useQuery({
    queryKey: catalogKeys.landing(query),
    queryFn: ({ queryKey, signal }) =>
      remembering(queryKey, async () => parseContract(coursePageSchema, 'GET courses', await client.request<unknown>(landingPath(query), { signal }))),
    retry: retryNetwork
  })
}

export function useCourse(slug: string) {
  const client = useApiClient()
  return useQuery({
    queryKey: catalogKeys.course(slug),
    queryFn: ({ queryKey, signal }) => remembering(queryKey, () => fetchCourse(client, slug, signal)),
    retry: retryNetwork
  })
}

// los filtros en la URL (el router de WasichaiApp): se comparten con el enlace y el botón atrás los deshace.
// cambiar cualquier filtro vuelve a la página 1; cambiar solo la página la conserva.
export function useCatalogFilters(): [CatalogFilters, (patch: Partial<CatalogFilters>) => void, () => void] {
  const [params, setParams] = useSearchParams()
  const filters = useMemo(() => filtersFromSearch(params), [params])
  const update = useCallback(
    (patch: Partial<CatalogFilters>) => {
      const onlyPage = Object.keys(patch).every((key) => key === 'page')
      const next = { ...filters, ...patch, page: onlyPage ? (patch.page ?? filters.page) : 1 }
      // el orden por defecto sigue a la colección elegida; uno que eligió la persona se queda
      if (patch.sort === undefined && filters.sort === defaultSort(filters.category)) next.sort = defaultSort(next.category)
      setParams(filtersToSearch(next))
    },
    [filters, setParams]
  )
  // limpiar vuelve al catálogo entero, orden incluido: también saca de un 400 por un parámetro de la URL
  const clear = useCallback(() => setParams({}), [setParams])
  return [filters, update, clear]
}

// matricularse en una edición (con sesión). Idempotency-Key: si la red repite el envío, el servidor no matricula dos
// veces; y si ya estaba matriculada, devuelve la misma matrícula (200)
const ENROLLMENTS_PATH = '/lms/enrollments'
const MY_ENROLLMENTS_PATH = '/lms/classroom/enrollments'

export async function enroll(client: ApiClient, offering: string, idempotencyKey: string): Promise<{ id: string }> {
  const body = await client.request<unknown>(ENROLLMENTS_PATH, {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ offering })
  })
  return parseContract(createdEnrollmentSchema, 'POST enrollments', body)
}

// las matrículas de la persona en un curso, para ofrecerle «Ir al curso». es una cortesía: si la consulta falla no se
// explica nada, se ofrece matricularse y el servidor devuelve la matrícula que ya había (POST idempotente)
export function useMyEnrollments(slug: string, enabled: boolean): MyEnrollment[] {
  const client = useApiClient()
  const query = useQuery({
    queryKey: catalogKeys.myEnrollments,
    queryFn: async ({ signal }) =>
      parseContract(myEnrollmentsSchema, 'GET classroom/enrollments', await client.request<unknown>(MY_ENROLLMENTS_PATH, { signal })),
    enabled,
    retry: false
  })
  return enabled ? (query.data ?? []).filter((enrollment) => enrollment.course.slug === slug) : []
}

export function useEnroll() {
  const client = useApiClient()
  return useMutation({ mutationFn: (offering: string) => enroll(client, offering, crypto.randomUUID()) })
}
