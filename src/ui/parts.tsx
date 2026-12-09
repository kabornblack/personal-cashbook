// Small shared pieces: avatar, the Add button and the two icons. No icon library
// for two icons.

export function initials(name: string): string {
  const words = name.trim().split(/\s+/)
  return words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? '')
    .join('')
    .toUpperCase()
}

export function Avatar({ name, quiet = false }: { name: string; quiet?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex size-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${
        quiet ? 'border border-line text-muted' : 'bg-tint text-deep'
      }`}
    >
      {initials(name)}
    </span>
  )
}

/** Home's one large button, fixed to the bottom. */
export function AddButton({ onClick }: { onClick?: () => void }) {
  return (
    <div className="fixed inset-x-0 bottom-0 bg-ground pt-2 pb-[max(env(safe-area-inset-bottom),1rem)]">
      <div className="mx-auto max-w-md px-screen">
        <a
          href="#/add"
          onClick={onClick}
          className="flex min-h-14 w-full items-center justify-center rounded-full bg-primary font-semibold text-surface active:bg-deep"
        >
          Add entry
        </a>
      </div>
    </div>
  )
}

const icon = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.75,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
} as const

export const SettingsIcon = () => (
  <svg {...icon} className="size-6">
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </svg>
)

export const BackspaceIcon = () => (
  <svg {...icon} className="size-6">
    <path d="M9 5h11a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H9l-6-7z" />
    <path d="m12 9 6 6M18 9l-6 6" />
  </svg>
)
