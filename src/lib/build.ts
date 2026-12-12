// Which version this is. The values are put in at build time (vite.config.ts).
declare const __BUILD__: { sha: string; builtAt: string } | undefined

export const BUILD = typeof __BUILD__ === 'undefined' ? { sha: 'dev', builtAt: '' } : __BUILD__

/** "abc1234, built 12 Dec 2026 14:05 UTC" */
export function buildLabel({ sha, builtAt }: { sha: string; builtAt: string } = BUILD): string {
  if (!builtAt) return sha
  const when = new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(builtAt))
  return `${sha}, built ${when} UTC`
}
