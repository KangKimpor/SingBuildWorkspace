import { create } from 'zustand'
import type { Session } from '@supabase/supabase-js'

export interface AccountState {
  session: Session | null
  ready: boolean
  error: string
  recovering: boolean
  /** The account whose token Realtime holds; private channels join only once it matches the scope. */
  realtimeScope: string
}

export const useAccount = create<AccountState>(() => ({
  session: null,
  ready: false,
  error: '',
  recovering: false,
  realtimeScope: '',
}))
