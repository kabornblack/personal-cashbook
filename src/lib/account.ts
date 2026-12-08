/**
 * Irreversible deletion of the signed-in user's account and all their data.
 *
 * Any screen calling this MUST first make the user take a full export: keeping
 * records is their obligation and this destroys the only copy.
 */
import type { LedgerClient } from './ledger/index.ts'

const BUCKET = 'receipts'

async function listFiles(client: LedgerClient, folder: string): Promise<string[]> {
  const files: string[] = []
  const pageSize = 100
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await client.storage
      .from(BUCKET)
      .list(folder, { limit: pageSize, offset })
    if (error) throw error
    for (const item of data) {
      const path = `${folder}/${item.name}`
      // Folders are listed without an id.
      if (item.id === null) files.push(...(await listFiles(client, path)))
      else files.push(path)
    }
    if (data.length < pageSize) return files
  }
}

export async function purgeAccount(client: LedgerClient): Promise<void> {
  const { data, error } = await client.auth.getUser()
  if (error) throw error

  // Attachment rows first: a file they point at cannot be removed. Then the
  // files, through the Storage API so the stored bytes really go.
  const rows = await client.from('attachments').delete().not('id', 'is', null)
  if (rows.error) throw rows.error

  const files = await listFiles(client, data.user.id)
  for (let i = 0; i < files.length; i += 100) {
    const removed = await client.storage.from(BUCKET).remove(files.slice(i, i + 100))
    if (removed.error) throw removed.error
  }

  // Deletes everything else, including the sign-in. Refuses if a file remains.
  const purged = await client.rpc('purge_my_account')
  if (purged.error) throw purged.error

  // The server session is gone with the user; just forget it locally.
  await client.auth.signOut({ scope: 'local' })
}
