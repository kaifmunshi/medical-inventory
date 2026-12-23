import { isAxiosError } from 'axios'

export type RequestError = Error & { code?: string, response?: { data?: { detail?: string, message?: string } } }

export function requestError(value: unknown): RequestError {
  if (isAxiosError(value) || value instanceof Error) return value
  return new Error(typeof value === 'string' ? value : '')
}
