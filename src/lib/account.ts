/**
 * Irreversible deletion of the signed-in user's account and all their data.
 *
 * Any screen calling this MUST first make the user take a full export and show
 * RETENTION_WARNING: this destroys what may be their only copy. Export-first is a
 * gate in the UI only; the database does not enforce it.
 */
import type { LedgerClient } from './ledger/index.ts'
import { clearDeletionStarted, noteDeletionStarted } from './signIn.ts'

const BUCKET = 'receipts'

/**
 * Shown before account deletion. Source: Estonian Tax and Customs Board guidance
 * on the Accounting Act § 12. Check it again before changing the wording.
 */
export const RETENTION_WARNING =
  'Your own record-keeping duty does not end when this account is deleted. ' +
  'Under the Estonian Accounting Act (§ 12), you must keep your source documents, ' +
  'accounting registers and contracts for seven years from the end of the financial ' +
  'year in which the transaction was recorded. Export and keep your records first.'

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

/**
 * Safe to call again after a failure part-way: each step only removes what is
 * still there. Receipts go first, so a stop in between never leaves files that
 * nobody can sign in to delete.
 */
export async function purgeAccount(client: LedgerClient): Promise<void> {
  const { data, error } = await client.auth.getUser()
  if (error) {
    // An earlier run finished on the server but its answer never arrived.
    if (error.code !== 'user_not_found') throw error
    clearDeletionStarted()
    await client.auth.signOut({ scope: 'local' })
    return
  }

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
  // Noted first: if the answer is lost, a later sign-in must be able to tell.
  if (data.user.email) noteDeletionStarted(data.user.email)
  const purged = await client.rpc('purge_my_account')
  if (purged.error) throw purged.error
  clearDeletionStarted()

  // The server session is gone with the user; just forget it locally.
  await client.auth.signOut({ scope: 'local' })
}
