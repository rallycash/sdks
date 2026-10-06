import { SendorTransportError } from '../errors.js'

export type FetchLike = (
  input: string,
  init?: {
    method?: string
    headers?: Record<string, string>
    body?: string
  },
) => Promise<{
  ok: boolean
  status: number
  json: () => Promise<unknown>
  text: () => Promise<string>
}>

function readErrorMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const record = body as Record<string, unknown>
    if (typeof record.message === 'string') {
      return record.message
    }
    if (typeof record.error === 'string') {
      return record.error
    }
    if (record.error && typeof record.error === 'object') {
      const nested = record.error as Record<string, unknown>
      if (typeof nested.message === 'string') {
        return nested.message
      }
    }
  }
  return `request failed (${status})`
}

export async function jsonFetch(
  fetchImpl: FetchLike,
  source: string,
  url: string,
  init?: {
    method?: string
    headers?: Record<string, string>
    body?: unknown
  },
): Promise<unknown> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...init?.headers,
  }
  const request: {
    method?: string
    headers: Record<string, string>
    body?: string
  } = { headers }
  if (init?.method) {
    request.method = init.method
  }
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    request.body = JSON.stringify(init.body)
  }

  const response = await fetchImpl(url, request)
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    throw new SendorTransportError(source, readErrorMessage(body, response.status))
  }
  return body
}
