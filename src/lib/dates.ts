/** Calendar dates are 'YYYY-MM-DD' strings in the user's own timezone. */
export function isoDate(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** "Today", "Yesterday", "3 Dec", or with the year when it is not this one. */
export function dayLabel(iso: string, now: Date = new Date()): string {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (iso === isoDate(now)) return 'Today'
  if (iso === isoDate(yesterday)) return 'Yesterday'
  const [year, month, day] = iso.split('-').map(Number)
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    year: year === now.getFullYear() ? undefined : 'numeric',
  }).format(new Date(year!, month! - 1, day))
}
