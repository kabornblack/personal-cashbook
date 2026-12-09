// The signed-in app as main.tsx puts it together, with the test's own client.
import { Front, type Rest } from '../src/Front.tsx'
import type { LedgerClient } from '../src/lib/ledger/index.ts'
import { Shell } from '../src/Shell.tsx'

/**
 * `when` stands in for the time the rest of the app takes to arrive: nothing
 * behind the first paint runs until it resolves.
 */
export function app(client: LedgerClient, userId: string, when?: Promise<unknown>) {
  const Behind: Rest = ({ desk }) => <Shell client={client} desk={desk} />
  const load = async () => {
    await when
    return { default: Behind }
  }
  return <Front initialUser={userId} load={load} />
}
