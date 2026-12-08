// Sign-in state decides between the sign-in screen and the app.
import type { Session } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { ACCOUNT_GONE, dropDeletedAccount } from './lib/signIn.ts'
import { supabase } from './lib/supabase.ts'
import { Shell } from './Shell.tsx'
import { SignIn } from './SignIn.tsx'

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [notice, setNotice] = useState('')
  const queryClient = useQueryClient()

  useEffect(() => {
    void dropDeletedAccount(supabase).then((gone) => gone && setNotice(ACCOUNT_GONE))
  }, [])

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      // Never show one user's cached figures to the next.
      if (event === 'SIGNED_OUT') queryClient.clear()
      setSession(next)
    })
    return () => data.subscription.unsubscribe()
  }, [queryClient])

  if (session === undefined) return <main className="p-screen text-muted">Loading…</main>
  if (session) return <Shell client={supabase} />
  return (
    <main className="mx-auto max-w-md p-screen">
      <SignIn key={notice} client={supabase} notice={notice} />
    </main>
  )
}
