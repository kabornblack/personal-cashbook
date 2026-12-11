// The screen that matters most: amount, who or what, save. The keypad is our
// own, so no OS keyboard appears. With `opening`, the same screen records debts
// that already existed.
import { firstLaunchNote } from '../lib/copy.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type Amount, amountOf, EMPTY, type Key, press } from '../lib/amountPad.ts'
import { dayLabel, isoDate } from '../lib/dates.ts'
import {
  balanceChange,
  balanceIn,
  bookKindOf,
  bookOfKind,
  CHOICES,
  choiceLabel,
  type Choice,
  choiceOf,
  type Draft,
  effect,
  type NewPerson,
  newcomer,
  OPENING_SHAPES,
  type OpeningShape,
  repaymentDirection,
  SHAPES,
  SIDES,
  type Side,
  shapeFor,
  standing,
  yearOf,
} from '../lib/entry.ts'
import { currencyExponent, formatMoney } from '../lib/ledger/index.ts'
import { type Person, recentFirst, type Setup } from '../lib/reports.ts'
import { Figure } from '../ui/Figure.tsx'
import { Avatar, BackspaceIcon } from '../ui/parts.tsx'
import { Picker } from './Picker.tsx'

const KEYS: Key[] = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'back']
const lastCategory = (direction: string) => `cashbook.lastCategory.${direction}`
const LAST_SIDE = 'cashbook.lastSide'
type Selection = Choice | OpeningShape
const remembered = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** For a balance of less than, exactly, or more than nothing. */
const TONES = ['text-negative', undefined, 'text-positive']

export function AddEntry({
  setup,
  people,
  opening = false,
  initial,
  unavailable,
  unsent = 0,
  onSave,
  onAddPerson,
  presetPerson,
  edit,
  backHref = '#/',
}: {
  setup: Setup | undefined
  people: Person[] | undefined
  opening?: boolean
  /** A failed entry being tried again. */
  initial?: Draft
  /** Why the books and people could not be read, if they could not. */
  unavailable?: string
  /** Earlier entries still on their way to the server. */
  unsent?: number
  onSave: (draft: Draft) => void
  /** Opens with this person chosen, and the Someone side. */
  presetPerson?: string
  /** Correcting a recorded entry: nothing is queued, and the screen waits for the answer. */
  edit?: { busy: boolean; error?: string }
  /** Where Cancel goes. */
  backHref?: string
  /** Adds someone on their own. Not used by earlier debts: they bring their person. */
  onAddPerson: (person: NewPerson) => void
}) {
  // Opens on the side used last, so the common case stays one tap.
  const [selection, setSelection] = useState<Selection>(() => {
    if (opening) return initial ? (initial.shape as OpeningShape) : 'owed_to_you'
    if (initial) return choiceOf(initial)
    const preset = presetPerson ? people?.find((p) => p.counterpartyId === presetPerson) : undefined
    if (preset) {
      // Pay whichever way settles up; with nothing owed, the usual first choice.
      const owed = preset.balances[0]?.balanceMinor ?? 0n
      return owed > 0n ? 'paid_me' : 'paid_them'
    }
    return SIDES[remembered(LAST_SIDE) === 'business' ? 'business' : 'someone'].choices[0]!
  })
  const [amount, setAmount] = useState<Amount>(() =>
    initial ? amountOf(initial.amountMinor, currencyExponent(initial.currency)) : EMPTY,
  )
  const [personId, setPersonId] = useState(initial?.person?.id ?? presetPerson)
  const [categoryId, setCategoryId] = useState(initial?.category?.id)
  const [date, setDate] = useState(initial?.date ?? isoDate())
  const [note, setNote] = useState(initial?.note ?? '')
  const [noteOpen, setNoteOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [recorded, setRecorded] = useState('')
  // On the earlier-debts screen a new person is created together with the debt,
  // not when their name is typed, so that backing out leaves no one behind.
  const [fresh, setFresh] = useState<NewPerson | undefined>(() =>
    initial?.createsPerson
      ? {
          kind: 'person',
          requestId: initial.person!.id,
          bookId: initial.book.id,
          name: initial.person!.name,
        }
      : undefined,
  )
  // A double tap must not record the entry twice.
  const done = useRef(false)
  // One correction is one decision: every attempt to save it carries the same id.
  const editId = useRef(crypto.randomUUID())

  // The side decides the book; the book decides who can be chosen; the person's
  // balance decides what the entry is called.
  const book = setup && bookOfKind(setup.books, bookKindOf(selection))
  const currency = book?.baseCurrency ?? 'EUR'
  const exponent = currencyExponent(currency)

  const choosable = (people ?? []).filter((p) => p.bookId === book?.id)
  const person =
    choosable.find((p) => p.counterpartyId === personId) ??
    (fresh && fresh.requestId === personId ? newcomer(fresh) : undefined)
  const balance = balanceIn(person, currency)
  const shape = opening ? (selection as OpeningShape) : shapeFor(selection as Choice, balance)
  const info = SHAPES[shape]

  // One tap for whoever was dealt with lately. Someone chosen from the full list
  // takes the first place, so the choice is always in view.
  const recent = [...choosable].sort(recentFirst)
  // Two people may share a name; what they owe tells them apart.
  const detail = (p: Person) => {
    const owed = balanceIn(p, currency)
    return owed > 0n
      ? `owes you ${formatMoney(owed, currency)}`
      : owed < 0n
        ? `you owe ${formatMoney(-owed, currency)}`
        : p.lastActivity
          ? 'settled'
          : 'nothing recorded yet'
  }
  const shared = (p: Person) =>
    choosable.filter((q) => q.name.toLowerCase() === p.name.toLowerCase()).length > 1
  const latest = recent.filter((p) => p.lastActivity).slice(0, 3)
  const everyone = [
    ...latest,
    ...choosable.filter((p) => !latest.includes(p)).sort((a, b) => a.name.localeCompare(b.name)),
  ]
  const chips = person && !latest.includes(person) ? [person, ...latest.slice(0, 2)] : latest

  const direction = shape === 'in' ? 'income' : 'expense'
  const categories = (setup?.categories ?? []).filter(
    (c) => c.bookId === book?.id && c.direction === direction,
  )
  const category =
    categories.find((c) => c.id === categoryId) ??
    categories.find((c) => c.id === remembered(lastCategory(direction))) ??
    categories[0]

  // 'repaid' is only chosen while something is owed, so this is always set for it.
  const repayment = shape === 'repaid' ? (repaymentDirection(balance) ?? undefined) : undefined

  const ready = !!setup && !!people

  /** What is still missing, in the words the save button shows. */
  function missingWhat(): string {
    if (!ready) {
      if (unavailable) return unavailable
      // The keypad works at once; only Save has to wait for the books.
      return 'Setting up your books…'
    }
    if (!book) return 'No book for this kind of entry'
    if (amount.minor === 0n) return 'Enter an amount'
    if (info.needs === 'category') return category ? '' : 'No category to use'
    if (!person) return 'Choose who'
    return ''
  }
  const missing = missingWhat()

  const money = formatMoney(amount.minor, currency)
  const consequence =
    info.needs === 'category'
      ? `${money} ${shape === 'in' ? 'in' : 'out'}, ${category?.name}`
      : person &&
        standing(
          person.name,
          balance + balanceChange({ shape, amountMinor: amount.minor, repayment }),
          currency,
        )
  const saveLabel = missing || `Save — ${consequence}`

  function save() {
    if (missing || !book || done.current || edit?.busy) return
    const draft: Draft = {
      requestId: edit ? editId.current : crypto.randomUUID(),
      shape,
      book,
      amountMinor: amount.minor,
      currency,
      date,
      note,
      accountId: opening ? undefined : setup!.defaultAccounts[book.id],
      category: info.needs === 'category' ? category : undefined,
      person:
        info.needs === 'person' ? { id: person!.counterpartyId, name: person!.name } : undefined,
      repayment,
      // The database decides what to call it, from the balance it holds.
      payment:
        selection === 'paid_them' ? 'to_them' : selection === 'paid_me' ? 'from_them' : undefined,
      createsPerson: opening && !!fresh && fresh.requestId === personId,
      personPhone: opening && fresh?.requestId === personId ? fresh?.phone : undefined,
    }
    if (draft.category) {
      try {
        localStorage.setItem(lastCategory(direction), draft.category.id)
      } catch {
        // Only a convenience.
      }
    }
    if (opening && !edit) {
      // A new person arrives with the debt, in one piece.
      setFresh(undefined)
      // Stay here: people usually have more than one earlier debt.
      setRecorded(`Recorded: ${consequence}. Add another, or tap Done.`)
      setAmount(EMPTY)
      setPersonId(undefined)
      setNote('')
      setNoteOpen(false)
    } else if (!edit) {
      done.current = true
    }
    onSave(draft)
  }

  function choose(next: Selection) {
    const nextBook = setup && bookOfKind(setup.books, bookKindOf(next))
    if (currencyExponent(nextBook?.baseCurrency ?? currency) !== exponent) setAmount(EMPTY)
    setSelection(next)
  }

  function chooseSide(next: Side) {
    try {
      localStorage.setItem(LAST_SIDE, next)
    } catch {
      // Only a convenience.
    }
    choose(SIDES[next].choices[0]!)
  }

  const type = useCallback((key: Key) => setAmount((a) => press(a, key, exponent)), [exponent])

  // A physical keyboard works too, except while writing in a field.
  useEffect(() => {
    if (picking) return
    function onKey(event: KeyboardEvent) {
      if (event.target instanceof HTMLInputElement || event.ctrlKey || event.metaKey) return
      const key = event.key === 'Backspace' ? 'back' : event.key === ',' ? '.' : event.key
      if ((KEYS as string[]).includes(key)) type(key as Key)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [picking, type])

  const closePicker = useCallback(() => setPicking(false), [])

  // No waiting: they are queued like an entry, ahead of any that names them.
  function create(name: string, phone?: string) {
    const id = crypto.randomUUID()
    const added: NewPerson = { kind: 'person', requestId: id, bookId: book!.id, name, phone }
    if (opening) setFresh(added)
    else onAddPerson(added)
    setPersonId(id)
    setPicking(false)
  }

  // One line at phone width, so that Save stays in view: what saving will do.
  const where = effect({
    shape,
    name: person?.name,
    balanceMinor: balance,
    amountMinor: amount.minor,
    repayment,
    currency,
    year: yearOf(date, book?.fiscalYearStartMonth ?? 1),
  })

  const long = money.length
  const size = long > 13 ? 'text-3xl' : long > 10 ? 'text-4xl' : 'text-5xl'
  const side = 'flex min-h-11 min-w-16 items-center font-medium text-primary disabled:text-muted'

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col gap-3 px-screen pt-[max(env(safe-area-inset-top),0.5rem)] pb-[max(env(safe-area-inset-bottom),1rem)]">
      <header className="flex items-center justify-between">
        <a href={backHref} className={side}>
          {recorded ? 'Done' : 'Cancel'}
        </a>
        {/* In the header, so that it costs the keypad no height. */}
        <div className="text-center">
          <h1 className="font-display text-lg leading-6 font-semibold">
            {edit ? 'Edit entry' : opening ? 'Earlier debts' : 'Add entry'}
          </h1>
          {unsent > 0 && (
            <p role="status" className="text-xs text-muted">
              {unsent} not sent yet
            </p>
          )}
        </div>
        <button
          type="button"
          className={`${side} justify-end`}
          disabled={!!missing || edit?.busy}
          onClick={save}
        >
          Save
        </button>
      </header>

      {!opening && (
        <div role="group" aria-label="Who the money is with" className="flex rounded-full bg-tint p-1">
          {(Object.keys(SIDES) as Side[]).map((id) => {
            const on = CHOICES[selection as Choice].side === id
            return (
              <button
                key={id}
                type="button"
                aria-pressed={on}
                onClick={() => !on && chooseSide(id)}
                className={`min-h-11 flex-1 rounded-full text-sm font-semibold ${
                  on ? 'bg-primary text-surface' : 'text-deep'
                }`}
              >
                {SIDES[id].label}
              </button>
            )
          })}
        </div>
      )}
      <div role="group" aria-label="Kind of entry" className="flex gap-1.5">
        {(opening
          ? OPENING_SHAPES
          : SIDES[CHOICES[selection as Choice].side].choices
        ).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={selection === id}
            onClick={() => choose(id)}
            className={`min-h-11 flex-1 rounded-control border text-sm font-medium ${
              selection === id ? 'border-primary bg-primary text-surface' : 'border-line bg-surface'
            }`}
          >
            {opening ? SHAPES[id as OpeningShape].label : choiceLabel(id as Choice, balance)}
          </button>
        ))}
      </div>

      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <p data-testid="amount" aria-live="polite">
          <Figure
            minor={amount.minor}
            currency={currency}
            className={`font-semibold ${size}`}
            fractionClassName="text-muted"
          />
        </p>
        <p className="mt-1 text-sm text-muted">{ready ? where : firstLaunchNote(unavailable)}</p>
        {recorded && (
          <p role="status" className="mt-2 text-sm font-medium text-positive">
            {recorded}
          </p>
        )}
      </div>

      {info.needs === 'person' && chips.length > 0 ? (
        <div className="min-h-16 rounded-card border border-line bg-surface px-3 py-1.5">
          <button
            type="button"
            onClick={() => setPicking(true)}
            className="flex min-h-8 w-full items-center justify-between gap-2 text-left text-xs"
          >
            <span className="text-muted">Who: see all ›</span>
            {person && balance !== 0n && (
              <span className={balance > 0n ? 'text-positive' : 'text-negative'}>
                {balance > 0n ? 'owes you ' : 'you owe '}
                {formatMoney(balance > 0n ? balance : -balance, currency)}
              </span>
            )}
          </button>
          <div role="group" aria-label="Recent people" className="mt-1 flex gap-1.5">
            {chips.map((p) => (
              <button
                key={p.counterpartyId}
                type="button"
                aria-pressed={p === person}
                onClick={() => setPersonId(p.counterpartyId)}
                className={`min-h-11 min-w-0 flex-1 rounded-control border px-2 text-sm font-medium ${
                  p === person ? 'border-primary bg-primary text-surface' : 'border-line bg-ground'
                }`}
              >
                <span className="block truncate">{p.name}</span>
                {shared(p) && <span className="block truncate text-xs font-normal opacity-80">{detail(p)}</span>}
              </button>
            ))}
            <button
              type="button"
              aria-label="Someone else"
              onClick={() => setPicking(true)}
              data-testid="second-row"
              className="min-h-11 shrink-0 rounded-control border border-dashed border-muted px-3 text-sm text-muted"
            >
              Other
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={!setup || !people}
          onClick={() => setPicking(true)}
          data-testid="second-row"
          className="flex min-h-16 items-center gap-3 rounded-card border border-line bg-surface px-4 py-2 text-left"
        >
          {info.needs === 'person' && person && <Avatar name={person.name} />}
          <span className="min-w-0 flex-1">
            <span className="block text-xs text-muted">
              {info.needs === 'person' ? 'Who' : 'Category'}
            </span>
            <span className="block truncate font-medium">
              {!ready
                ? 'Getting ready…'
                : info.needs === 'person'
                  ? (person?.name ?? (choosable.length === 0 ? 'Add someone' : 'Choose a person'))
                  : (category?.name ?? '—')}
            </span>
          </span>
        </button>
      )}

      <div className="grid grid-cols-2 gap-2">
        <label className="relative flex min-h-11 items-center justify-center rounded-control border border-line bg-surface text-sm font-medium focus-within:border-primary">
          <span className="sr-only">Date: </span>
          {dayLabel(date)}
          {/* The native date picker, laid over the button it belongs to. */}
          <input
            type="date"
            // Reaches over the 1px border, so the tap area is the full 44px.
            className="absolute -top-px -left-px h-[calc(100%+2px)] w-[calc(100%+2px)] opacity-0"
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            onClick={(e) => {
              try {
                e.currentTarget.showPicker?.()
              } catch {
                // Older browsers open it on their own.
              }
            }}
          />
        </label>
        <button
          type="button"
          aria-expanded={noteOpen}
          onClick={() => setNoteOpen(!noteOpen)}
          className="min-h-11 truncate rounded-control border border-dashed border-muted px-2 text-sm text-muted"
        >
          {/* The text itself is shown once: here when closed, in the field when open. */}
          {noteOpen ? 'Done' : note.trim() || 'Add a note'}
        </button>
      </div>
      {noteOpen && (
        <label className="block">
          <span className="sr-only">Note</span>
          <input
            className="block min-h-11 w-full rounded-control border border-line bg-surface px-3"
            placeholder="Note"
            value={note}
            autoFocus
            enterKeyHint="done"
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && setNoteOpen(false)}
          />
        </label>
      )}

      <div role="group" aria-label="Amount keypad" className="grid grid-cols-3 gap-2">
        {KEYS.map((key) => (
          <button
            key={key}
            type="button"
            aria-label={key === 'back' ? 'Delete' : key === '.' ? 'Decimal point' : undefined}
            aria-pressed={key === '.' ? amount.decimals !== null : undefined}
            disabled={key === '.' && exponent === 0}
            onClick={() => type(key)}
            className={`flex min-h-13 items-center justify-center rounded-control text-2xl font-medium select-none active:bg-tint disabled:text-muted ${
              key === '.' && amount.decimals !== null ? 'bg-tint' : 'bg-surface'
            }`}
          >
            {key === 'back' ? <BackspaceIcon /> : key}
          </button>
        ))}
      </div>

      {edit?.error && (
        <p role="alert" className="text-sm text-negative">
          {edit.error}
        </p>
      )}
      <button
        type="button"
        disabled={!!missing || edit?.busy}
        onClick={save}
        data-testid="save"
        className="min-h-14 rounded-full bg-primary px-4 font-semibold text-balance text-surface active:bg-deep disabled:bg-tint disabled:text-muted"
      >
        {edit?.busy ? 'Saving…' : saveLabel}
      </button>

      {picking && info.needs === 'person' && (
        <Picker
          title="Who?"
          avatars
          choices={everyone.map((p) => ({
            id: p.counterpartyId,
            name: p.name,
            detail: detail(p),
            tone: TONES[Math.sign(Number(balanceIn(p, currency))) + 1],
          }))}
          // The people dealt with lately stay at the top: the common case is one tap.
          pinned={latest.length}
          onPick={(id) => {
            setPersonId(id)
            setPicking(false)
          }}
          onClose={closePicker}
          onCreate={create}
        />
      )}
      {picking && info.needs === 'category' && (
        <Picker
          title="Category"
          choices={categories}
          onPick={(id) => {
            setCategoryId(id)
            setPicking(false)
          }}
          onClose={closePicker}
        />
      )}
    </main>
  )
}
