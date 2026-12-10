// Words for the first launch, when this device has nothing cached yet. Imported by
// the Add screen, so it must stay free of anything heavy.

/** The Save label when the app is opened for the first time without a connection. */
export const OFFLINE_FIRST = 'Connect once to get started'
export const LOAD_FAILED = 'Could not load your books'

/** One sentence under the amount saying why Save is not ready, and what to do. */
export function firstLaunchNote(unavailable: string | undefined): string {
  if (unavailable === OFFLINE_FIRST) {
    return 'Cashbook needs a connection the first time. After that it works offline.'
  }
  if (unavailable) return 'Your books did not load. Check your connection and reopen.'
  return 'Getting your books ready. You can start typing.'
}
