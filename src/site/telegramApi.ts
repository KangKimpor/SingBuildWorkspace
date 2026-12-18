import { initializeSupabase } from '@/lib/supabase'
import type { TelegramMessage } from './telegramManpower'

export type { TelegramMessage }

const NO_API_MESSAGE = 'Telegram import is only available on the deployed app (no /api here)'
const SIGN_IN_MESSAGE = 'Sign in to use Telegram import'
const TIMEOUT_MS = 30_000

interface TelegramResponse {
  ok?: boolean
  chat?: unknown
  error?: string
  messages?: unknown
}

export async function fetchTelegramManpower(
  from: string,
  to: string,
): Promise<{ chat: string; messages: TelegramMessage[] }> {
  const client = await initializeSupabase()
  if (!client) throw new Error(SIGN_IN_MESSAGE)
  const { data: sessionData, error: sessionError } = await client.auth.getSession()
  if (sessionError) throw new Error(sessionError.message || SIGN_IN_MESSAGE)
  const token = sessionData.session?.access_token
  if (!token) throw new Error(SIGN_IN_MESSAGE)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const res = await fetch('/api/site-telegram', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to }),
      signal: controller.signal,
    })

    const text = await res.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = null
    }
    const body =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as TelegramResponse) : null

    if (res.status === 404) throw new Error(NO_API_MESSAGE)
    if (res.status === 503) throw new Error(body?.error || 'Telegram import is not configured yet.')
    if (!body) throw new Error(NO_API_MESSAGE)
    if (!res.ok || body.ok === false) {
      throw new Error(body.error || `Telegram import failed (HTTP ${res.status})`)
    }
    if (!Array.isArray(body.messages)) throw new Error('Telegram import returned an unexpected response.')

    const messages: TelegramMessage[] = []
    for (const raw of body.messages) {
      if (!raw || typeof raw !== 'object') continue
      const m = raw as Record<string, unknown>
      if (typeof m.id !== 'number' || typeof m.date !== 'string' || typeof m.text !== 'string') continue
      messages.push({
        id: m.id,
        date: m.date,
        sender: typeof m.sender === 'string' ? m.sender : '',
        text: m.text,
      })
    }

    return {
      chat: typeof body.chat === 'string' ? body.chat : '',
      messages,
    }
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Telegram import timed out. Try again.')
    throw err
  } finally {
    clearTimeout(timer)
  }
}
