// Sign-in state decides between the sign-in screen and the app.
import type { Session } from '@supabase/supabase-js'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { clearCache } from './lib/device.ts'
import { ACCOUNT_GONE, dropDeletedAccount } from './lib/signIn.ts'
import { storedUserId, supabase } from './lib/supabase.ts'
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
      if (event === 'SIGNED_OUT') {
        queryClient.clear()
        clearCache()
      }
      setSession(next)
    })
    return () => data.subscription.unsubscribe()
  }, [queryClient])

  // Opening must not wait on the network. Renewing an expired sign-in can take a
  // round trip, or fail without a connection, while the session is still stored
  // on the device; a real sign-out removes it.
  const userId = session?.user.id ?? storedUserId()
  if (userId) return <Shell key={userId} client={supabase} userId={userId} />
  if (session === undefined) return <main className="p-screen text-muted">Loading…</main>
  return (
    <main className="mx-auto max-w-md p-screen">
      <SignIn key={notice} client={supabase} notice={notice} />
    </main>
  )
}
