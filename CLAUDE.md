# Project: Cashbook — personal ledger + FIE cash book

## What this is
A phone-first installable PWA where a person records:
1. Money lent to and borrowed from specific people, with a running balance per person.
2. Non-monetary valuables lent out (items, not amounts).
3. FIE (Estonian sole proprietor) income and expenditure on a cash basis.

Goal: at year end, pull clean closing figures and an export to hand to an
accountant. The app reports the user's own figures. It never gives tax advice and
never claims to produce a legal filing or annual report. Entry speed is the
product: if logging a transaction takes more than five seconds, the app has failed.

Package name: `cashbook`. Build in the existing `personal-cashbook` folder.

## Audience
Small operators who currently track this in their head, in notes, or in WhatsApp.
First market Estonia, including immigrant and diaspora operators. Entry speed is
the product: more than five seconds to log a transaction and the app has failed.

## Core architectural rule
Double-entry inside, plain language outside. Every transaction is an `entry` with
two or more `postings` summing to zero. The user never sees "debit", "credit" or
"account" — they see "Tom owes you €50", "Paid €20 fuel", "Tom paid back €30".

Lending money is not an expense and repayment is not income. A flat list of
income/expense rows produces wrong balances and wrong tax figures. Do not
simplify this away.

## Stack
React + TypeScript + Vite; vite-plugin-pwa; Tailwind;
TanStack Query with optimistic updates for server state on the frontend;
Supabase (Postgres + Auth magic link + Storage + RLS); Node 24.
Tests: Vitest unit tests, alongside SQL-level tests for the invariant triggers and
the RLS policies.
Migrations are numbered SQL files in supabase/migrations, all checked in.
Never create schema from a GUI. Deploy target: Vercel or Netlify.

## Enums
book_kind:          'personal' | 'fie' | 'company'   -- 'company' has no UI in v1
account_kind:       'asset' | 'liability' | 'income' | 'expense' | 'equity'
category_direction: 'income' | 'expense'
entry_kind:         'money_in' | 'money_out' | 'lend' | 'borrow'
                  | 'repayment_in' | 'repayment_out' | 'transfer' | 'adjustment'
lent_item_status:   'out' | 'returned' | 'lost'

## Tables (nine)
All ids are uuid primary keys defaulting to gen_random_uuid() unless stated.
All timestamps are timestamptz. Money is bigint minor units. Currency is char(3).

```
profiles
  id             uuid PK, FK -> auth.users(id) ON DELETE CASCADE
  display_name   text        NOT NULL
  base_currency  char(3)     NOT NULL DEFAULT 'EUR'
  created_at     timestamptz NOT NULL DEFAULT now()

books
  id                      uuid PK
  owner_id                uuid        NOT NULL FK -> profiles(id) ON DELETE CASCADE
  kind                    book_kind   NOT NULL
  name                    text        NOT NULL
  base_currency           char(3)     NOT NULL
  fiscal_year_start_month smallint    NOT NULL DEFAULT 1 CHECK (between 1 and 12)
  created_at              timestamptz NOT NULL DEFAULT now()
  archived_at             timestamptz NULL
  UNIQUE (id, owner_id)   -- supports composite FKs below
  INDEX (owner_id)

counterparties
  id          uuid PK
  book_id     uuid        NOT NULL FK -> books(id) ON DELETE CASCADE
  name        text        NOT NULL
  phone       text        NULL
  note        text        NULL
  created_at  timestamptz NOT NULL DEFAULT now()
  archived_at timestamptz NULL
  -- no unique index on name: two people may share one (AN, reversed in slice 10)

accounts
  id              uuid PK
  book_id         uuid         NOT NULL FK -> books(id) ON DELETE CASCADE
  kind            account_kind NOT NULL
  name            text         NOT NULL
  system_key      text         NULL  -- 'cash'|'bank'|'opening_balance'|'owner_equity'
  counterparty_id uuid         NULL  FK -> counterparties(id) ON DELETE RESTRICT
  created_at      timestamptz  NOT NULL DEFAULT now()
  archived_at     timestamptz  NULL
  CHECK (counterparty_id IS NULL OR kind = 'asset')
  UNIQUE (id, kind)                      -- supports the categories composite FK
  UNIQUE (id, book_id)                   -- supports the postings composite FK
  UNIQUE INDEX (book_id, system_key) WHERE system_key IS NOT NULL
  UNIQUE INDEX (book_id, counterparty_id) WHERE counterparty_id IS NOT NULL

categories
  id           uuid PK
  book_id      uuid               NOT NULL FK -> books(id) ON DELETE CASCADE
  name         text               NOT NULL
  direction    category_direction NOT NULL
  account_id   uuid               NOT NULL
  account_kind account_kind       NOT NULL
  created_at   timestamptz        NOT NULL DEFAULT now()
  archived_at  timestamptz        NULL
  FK (account_id, account_kind) -> accounts(id, kind) ON DELETE RESTRICT
  CHECK ((direction = 'income'  AND account_kind = 'income')
      OR (direction = 'expense' AND account_kind = 'expense'))
  UNIQUE INDEX (book_id, lower(name), direction)

entries
  id              uuid PK
  book_id         uuid        NOT NULL FK -> books(id) ON DELETE CASCADE
  entry_date      date        NOT NULL
  description     text        NOT NULL
  kind            entry_kind  NOT NULL
  counterparty_id uuid        NULL FK -> counterparties(id) ON DELETE RESTRICT
  note            text        NULL
  created_by      uuid        NOT NULL FK -> profiles(id)
  created_at      timestamptz NOT NULL DEFAULT now()
  created_xid     xid8        NOT NULL DEFAULT pg_current_xact_id()
  reverses        uuid        NULL FK -> entries(id)
  reversed_by     uuid        NULL FK -> entries(id)
  CHECK (kind NOT IN ('lend','borrow','repayment_in','repayment_out')
         OR counterparty_id IS NOT NULL)
  UNIQUE (reverses)      -- one entry reverses at most one entry
  UNIQUE (reversed_by)   -- an entry is reversed at most once
  UNIQUE (id, book_id)   -- supports the postings composite FK
  INDEX (book_id, entry_date DESC), INDEX (counterparty_id)

postings
  id           uuid PK
  entry_id     uuid    NOT NULL
  account_id   uuid    NOT NULL
  book_id      uuid    NOT NULL   -- denormalised so cross-book postings are impossible
  amount_minor bigint  NOT NULL CHECK (amount_minor <> 0)
  currency     char(3) NOT NULL
  FK (entry_id, book_id)   -> entries(id, book_id)  ON DELETE CASCADE
  FK (account_id, book_id) -> accounts(id, book_id) ON DELETE RESTRICT
  INDEX (entry_id), INDEX (account_id)

attachments
  id           uuid PK
  entry_id     uuid        NOT NULL FK -> entries(id) ON DELETE CASCADE
  storage_path text        NOT NULL UNIQUE
  mime         text        NOT NULL
  byte_size    bigint      NULL
  uploaded_at  timestamptz NOT NULL DEFAULT now()

lent_items
  id              uuid PK
  book_id         uuid             NOT NULL FK -> books(id) ON DELETE CASCADE
  counterparty_id uuid             NOT NULL FK -> counterparties(id) ON DELETE RESTRICT
  name            text             NOT NULL
  description     text             NULL
  lent_on         date             NOT NULL
  due_on          date             NULL
  returned_on     date             NULL
  status          lent_item_status NOT NULL DEFAULT 'out'
  note            text             NULL
  created_at      timestamptz      NOT NULL DEFAULT now()
  CHECK ((status = 'returned') = (returned_on IS NOT NULL))
  -- deliberately has no amount and no postings: valuables are not money
```

## Sign convention
Positive amount_minor = DEBIT. Negative = CREDIT. Each entry sums to zero,
checked per currency.

By account kind, a positive posting means:

```
  asset      +  more cash held, or more owed TO you
  liability  +  less that you owe
  income     +  (income is credited, so income postings are negative)
  expense    +  more spent
  equity     +  (equity is credited, so equity postings are negative)
```

## One account per counterparty
Each counterparty gets exactly one account, kind 'asset'. Its balance carries the
direction: positive means they owe you, negative means you owe them. Do not create
separate receivable and payable accounts per person.

## Posting recipes
`cash` below is whichever asset account the user picked (cash or bank).
`CP` is the counterparty's asset account.

```
  money_in       €100 income        cash +100 ,  income_account  -100
  money_out      €20 expense        expense_account +20 ,  cash -20
  lend           lend Tom €50       CP +50 ,  cash -50
  borrow         borrow €50 Tom     cash +50 ,  CP -50
  repayment_in   Tom repays €30     cash +30 ,  CP -30
  repayment_out  you repay €30      CP +30 ,  cash -30
  transfer       cash->bank €100    bank +100 ,  cash -100
  adjustment     opening balance    target +/-X ,  opening_balance or owner_equity -/+X
```

Note `borrow` and `repayment_in` produce the same posting shape, as do `lend` and
`repayment_out`. The `entry_kind` column carries the semantic difference and the UI
reads it. That is intended; do not try to merge them.

## Database rules (enforce in Postgres, not only in the client)
1. BALANCE. A deferred constraint trigger, evaluated at COMMIT, requires for every
   entry: at least two postings, and SUM(amount_minor) = 0 for each currency
   present on that entry. The trigger must fire from BOTH `entries` and `postings`,
   so an entry committed with no postings at all is rejected.
2. APPEND-ONLY. No UPDATE and no DELETE on `postings`, ever. No DELETE on `entries`.
   UPDATE on `entries` is permitted only for the `reversed_by` column and only when
   its current value is NULL — write-once. Every other column update is rejected.
3. NO LATE POSTINGS. A posting may be inserted only in the same transaction that
   created its parent entry. Enforce with a BEFORE INSERT trigger on `postings`
   comparing `entries.created_xid` to `pg_current_xact_id()`. `created_xid` and
   `created_at` are not client-settable; force them in a trigger. If xid8 proves
   awkward, fall back to requiring `entries.created_at >= transaction_timestamp()`
   and say so in your report.
4. CORRECTIONS. An edit or delete in the UI is a reverse-and-repost performed in one
   transaction: insert a reversing entry whose postings are the exact negation of
   the original's, set `reverses` on it, set `reversed_by` on the original, and for
   an edit insert the replacement entry too. A reversing entry must be in the same
   book as the entry it reverses.
5. RLS. Enabled on every table, deny by default, no table readable without a policy.
   profiles: id = auth.uid(). books: owner_id = auth.uid(). Every other table scopes
   through its book_id to books.owner_id = auth.uid(); entries and postings can use
   their own book_id column directly. attachments scope through entry_id -> entries.
6. VIEWS. Created with security_invoker = true so they respect RLS.
7. TAX DATA. Rates, thresholds and jurisdiction-specific figures live in a data table
   with effective dates, never in code. v1 ships with none of them.
8. BOOK SEPARATION. Personal and FIE money never mix in one entry. Cross-book
   movement, when it exists, is two entries through a clearing account. This is
   already enforced structurally by the postings composite foreign keys
   (entry_id, book_id) and (account_id, book_id); it needs no further trigger.

## Views

```
v_account_balances(book_id, account_id, account_name, kind, currency, balance_minor)
v_counterparty_balances(book_id, counterparty_id, name, currency, balance_minor)
    positive = they owe the user; negative = the user owes them
v_cashbook_year_summary(book_id, fiscal_year, currency,
                        income_minor, expense_minor, net_minor)
    cash basis, bucketed by entry_date using books.fiscal_year_start_month
    (default 1 = calendar year)
```

Never filter reversed entries out of the views. A reversal's postings are the exact
negation of the original's, so the arithmetic already nets to the correct figure;
filtering would double-count. Never store a computed balance or total anywhere.

## Typed data layer (src/lib/ledger)
These functions are the ONLY way the app writes to the ledger. Screens must never
construct postings. Each takes plain arguments (amount in minor units, currency,
counterparty, category, date, description) and writes entry + postings in one
transaction via a Postgres RPC:
  recordMoneyIn, recordMoneyOut, recordLend, recordBorrow,
  recordRepayment, reverseEntry
Plus money helpers for parsing and formatting minor units. No floats anywhere.

## v1 screens
1. Home — "People owe you €X / you owe €Y" and "This year: in / out / net". One
   large Add button.
2. Add — sheet with five shapes: Money in, Money out, Lent, Borrowed, Repayment.
   Amount keypad opens focused; who/what second; date defaults to today.
3. People — balances list; tap for a running statement; "Remind" opens a WhatsApp
   or SMS deep link with prefilled text. No messaging API, no backend.
4. Items — lent valuables and status.
5. Year — choose a year, see closing figures, export CSV and PDF.
6. Settings — currency, categories, export all my data, delete my account.
   Both of those last two must actually work; they are GDPR obligations, not v2.

## Explicitly NOT in v1
OÜ / company books and any company UI, bank feeds or statement import, receipt OCR,
Estonian tax-line or Form E mapping, FX conversion between currencies, shared or
collaborative books, recurring entries, chat-bot entry, push notifications, budgets,
invoicing, multi-book transfers.
Do not build these and do not scaffold toward them beyond the schema above.

## Before stating any Estonian tax figure
Verify it against a current official source. Never state one from memory.

## Amendments
Accepted after the first build slice. Where an amendment conflicts with a section
above, the amendment wins.

A. WRITE PATH LOCKDOWN. Revoke INSERT, UPDATE and DELETE on entries and postings
   from the `authenticated` role. All ledger writes go through SECURITY DEFINER
   RPCs, which become the only write path. Each RPC validates that the postings it
   builds match the entry_kind it is given, so a 'lend' with income postings is
   impossible even for a user calling the API directly against their own book.
   Keep RLS on both tables for reads.

B. NEW USER BOOTSTRAP. A trigger on auth.users insert creates the profile, a
   'personal' book and a 'fie' book, the default accounts (cash, bank,
   opening_balance, owner_equity) in each, and a small starter set of categories.
   A new sign-up must land on a usable app, not an empty one.

C. OPENING BALANCES. Add recordOpeningBalance to the ledger layer: "Tom already
   owes me €200" posts CP +200 / opening_balance -200, and must not touch cash.
   Every user starts with existing debts, so this is v1, not later.

D. WRITE-OFF. Add recordWriteOff for forgiving a loan: CP -X against an expense
   account (create a system 'bad_debt' expense account in the bootstrap).

E. EDIT. Add editEntry, performing reverse-and-repost in one transaction: reverse
   the original, insert the replacement, link all three. The UI's "Edit" and
   "Delete" both route through this and reverseEntry. No screen may do it by hand.

F. SIGN-IN. Replace the magic link with a six-digit email OTP. Supabase supports
   this; magic links break on an installed iOS PWA because the link opens in Safari
   and the session never reaches the home-screen app.

G. PERIOD LOCKING. Add books.locked_through_date (date, nullable) and a trigger
   rejecting any entry whose entry_date is on or before it. A reversal normally
   takes the original's entry_date, but when that date falls in a locked period the
   reversal is dated today instead, and the entry carries the original's date in its
   note or a dedicated column so the audit trail stays readable. There is a test for
   exactly this case. The Year screen gets a "Lock this year" action after export;
   that UI can come in a later slice, the rule goes in now.

H. ACCOUNT DELETION. Append-only blocks the cascade, so deletion is a deliberate
   purge: a SECURITY DEFINER function that sets a session flag the append-only
   triggers respect, then hard-deletes one owner's books, ledger, counterparties,
   items, attachments, storage objects and profile. It must be callable only for the
   caller's own account. The UI forces a full data export before the purge runs,
   because the user's own record-retention obligations are theirs to meet and we are
   destroying their only copy. Before writing any user-facing copy about retention,
   verify the actual Estonian requirement for an FIE against an official source — do
   not state a number from memory. The code does not wait on that.

I. RECEIPT STORAGE. Create the Supabase Storage bucket and its access policies so
   an attachment row can only ever point at an object its owner may read. Upload UI
   comes later; the bucket and policies land now.

J. ZERO-BALANCE PEOPLE. The balance views correctly exclude entities with no
   postings, but the People screen must still list everyone. Query counterparties
   and left-join the view. Do NOT "fix" the view to include them.

## Slice 2 decisions
Accepted after the amendments. Where one conflicts with anything above, it wins.

K. WRITE-OFF IS EQUITY (replaces D's expense account). recordWriteOff posts CP -X
   against an EQUITY account with system_key 'write_off', created with every book.
   Under cash basis the income was never recognised, so there is no deduction to
   take, and no view filters anything. Writing off more than is owed is refused.
   System keys are now 'cash'|'bank'|'opening_balance'|'owner_equity'|'write_off'.

L. DEFAULTS BELONG TO BOOKS (replaces that part of B). A trigger on `books` insert
   creates the built-in accounts and the starter categories for the book's kind
   ('company' gets accounts only). Sign-up creates the profile and two books.

M. PRIOR-PERIOD CORRECTIONS. v_cashbook_year_summary also has
   prior_period_income_minor, prior_period_expense_minor and
   prior_period_net_minor: the parts of the year's totals that correct
   transactions belonging to an earlier fiscal year. Totals include them. The Year
   screen shows "includes EUR X of prior-year adjustments". Moving a wrongly dated
   entry while its year is still open is not a prior-period correction.

N. WHAT THE PERIOD LOCK IS FOR. The lock guards against accident, not tampering.
   The book's owner can move it back or remove it. Never describe it to users as
   proof that records are unchanged.

O. PURGE IS RESUMABLE. Receipts are removed first and the auth user is deleted
   last. Running purgeAccount again after any partial failure completes it.
   Export-first is a gate in the UI only, not enforced in the database.

P. SOURCE DOCUMENT. entries.source_doc_ref (text, nullable) names the document an
   entry rests on. Every ledger function accepts it, a reversal copies the
   original's unless given another, and EVERY export must include it, together
   with the entry date, amounts and description. Official guidance asks for the
   document's name and number, so UI copy should ask for both.

Q. RECORD RETENTION. Per Estonian Tax and Customs Board guidance (Accounting Act
   § 12): source documents, registers and contracts are kept seven years from the
   end of the financial year in which the transaction was recorded. This is the
   user's own obligation, and account-deletion copy says so (RETENTION_WARNING in
   src/lib/account.ts). Do not claim the export satisfies any legal requirement.

R. CI. Every push to main and every pull request runs typecheck, build and the
   full test suite against a Supabase stack. Any failure fails the build.

## Slice 3 decisions

S. ENTRY NUMBERS. entries.entry_number is sequential and gapless within a book,
   starting at 1. The counter is books.last_entry_number, advanced under the book's
   row lock in the same transaction as the entry. A trigger assigns it, so no
   caller can set or change it. Reversals and replacements take their own numbers.
   Numbers follow the order of recording: a backdated entry gets the next number,
   not one that fits its date. Every ledger function locks the book before locking
   anything else; a new one must do the same.

T. PÄEVARAAMAT. Any export that claims to be a päevaraamat must carry, for every
   entry: the entry number, the date, the source document reference, the amounts
   and a short explanation. We do NOT make that claim until an accountant has
   reviewed a sample.

U. SIGN-IN SURVIVES A RESTART. (See W for where it is kept.) The pending email and
   the code's expiry are restored on load. An expired code is never offered.
   OTP_TTL_SECONDS in src/lib/signIn.ts must equal the server's OTP expiry.

V. DELETED ACCOUNTS. If the server says a stored session's account is gone, say
   "This account no longer exists". Signing in afterwards follows X.

## Slice 4 decisions

W. PENDING SIGN-IN IN localStorage, not sessionStorage, which does not survive iOS
   fully closing an installed app. Cleared on successful sign-in.

X. SIGN-IN NEVER CREATES AN ACCOUNT BY ITSELF. Request the code with user creation
   disabled. For an unknown address say "No account for that address" and offer to
   create one as a deliberate second action. This covers typos and deleted
   accounts alike, so nothing about a deletion is remembered on the device.

Y. A PÄEVARAAMAT HAS EVERY NUMBERED ENTRY (adds to T). Any export that claims to be
   one includes opening balances and write-offs. Non-cash entries are real
   accounting entries, and leaving them out would create apparent gaps.

Open, for an accountant, do not act on it: whether entry numbers should restart
each year. Numbering stays continuous.

## Slice 6 decisions

Z. LEAST PRIVILEGE. anon and PUBLIC have no privilege on any application schema,
   table, view, sequence or function. authenticated has SELECT on the tables and
   views, EXECUTE on the ledger RPCs and purge_my_account, and only these direct
   writes (tests/privileges.test.ts is the exact list):
     profiles        update display_name, base_currency
     books           update base_currency, locked_through_date
     counterparties  insert; update name, phone, note, archived_at
     categories      insert; update name, archived_at
     attachments     insert, delete
     lent_items      insert, delete; update everything but id, book_id, created_at
   Nothing on entries, postings or accounts. Accounts are created and renamed by
   triggers. Default privileges give new objects nothing, so every new table or
   function is granted deliberately, in its migration, and added to that test.
   Users cannot create books or delete people or categories (they are archived).

AA. ACCEPTED TRADE-OFF: the sign-in screen reveals whether an address has an
   account (see X). The alternative, not built yet: always reply "code sent", and
   let the email say that no account exists and offer to create one. REVISIT
   BEFORE ANY PUBLIC LAUNCH.

## Slice 5 decisions

AB. HOSTED MATCHES LOCAL. Schema changes reach the hosted project only by
   migration, never through the dashboard. scripts/schema-check.ts must report no
   drift after every push. Hosted projects start with broader default grants than
   local, so a migration must state the privileges it wants, not assume them.
   service_role may not execute our functions or write through our views. "Confirm
   email" is on in both places.

## Slice 7 decisions

AC. DESIGN TOKENS. src/design/tokens.ts is the only place a colour is written;
   CSS custom properties and the manifest colours are generated from it, and
   tests/design.test.ts fails on a raw colour anywhere else. Light theme only.

```
  token          value     measured contrast where it is used as text
  ground         #F2F0E6   (background) app background
  surface        #FBFAF4   primary 6.23 · deep 10.30            cards; text on buttons
  tint           #DDE5D6   (background) quiet highlight blocks
  line           #D8D6C6   (not text) borders and dividers
  primary        #4E6350   ground 5.70 · surface 6.23 · tint 5.04    buttons, active
  deep           #2F4234   ground 9.43 · surface 10.30 · tint 8.34   pressed, on tint
  positive       #3F6B4A   ground 5.39 · surface 5.88 · tint 4.76    owed TO the user
  negative       #A8572F   ground 4.52 · surface 4.94    the user owes (clay, not red)
  negativeOnTint #8A4624   tint 5.45                     the same clay, on tint
  ink            #22291F   ground 13.08 · surface 14.29 · tint 11.57  body text
  muted          #55604F   ground 5.79 · surface 6.33 · tint 5.12    secondary text
  faint          #677060   ground 4.52 · surface 4.94                metadata

  radius card 16px, control 12px; main action button and avatars fully round
  screen padding 21px
  Fraunces 500/600: balances and screen headings
  Inter 400/500/600: everything else
```

   Fonts are self-hosted and precached. Text needs 4.5:1, so `faint` and plain
   `negative` are never set on `tint`. tests/design.test.ts recomputes every
   ratio above. Every figure uses tabular lining numerals; Fraunces has none, so
   src/ui/Figure.tsx gives each digit an equal cell.

AD. SHAPE TO BOOK (replaced by AT). Superseded: see AT.

AE. WHAT THE ADD SCREEN ASSUMES. Money moves through the book's default account.
   A repayment goes the way the debt does (see AT). The description is generated;
   a typed note goes to `note`.

AF. PEOPLE are added only through addPerson() in src/lib/ledger.

AG. EARLIER DEBTS use a variant of the Add screen, reached from the People
   header on Home (and from its empty state), which stays open so several can be
   recorded in one sitting.

## Slice 8 decisions

AH. REQUEST IDS. Every ledger RPC takes an optional p_request_id. It is UNIQUE PER
   BOOK by constraint (entries.book_id, request_id). A repeat with the same
   contents returns what was written; with other contents it is refused with
   SQLSTATE CB001, which the client never retries. The app mints the id when Save
   is tapped and sends it with every attempt of that tap, across restarts. A new
   ledger function must take it and answer repeats before checking anything else.
   An edit's id is stored on its replacement entry.

AI. LOST ANSWERS ARE RETRIED, REFUSALS ARE NOT (isTransient in src/lib/ledger).
   Unsent entries are kept on the device (the outbox in src/lib/device.ts) until
   the database answers, including across sign-out. While one is in flight, balances and totals are not
   re-read (useReadBetweenSaves), or an answer without it would undo it on screen.

AJ. ON-DEVICE CACHE. Books, accounts, categories, people and the year's totals are
   kept per user so the app opens and saves without waiting. It is only a copy:
   always refetched at once, and cleared on sign-out.

AK. DEFAULT ACCOUNT replaces "cash" everywhere: system_key 'default' (name
   "Default account"), parameter p_account_id, TypeScript accountId. Where the
   sections above say `cash` as an account, read the default account. "Cash basis"
   is unrelated and keeps its name. There is no picker.

AL. REPAYMENT DIRECTION is checked by the database: 'in' only while they owe the
   user in that currency, 'out' only while the user owes them, judged on the
   balance when it is recorded, not on the entry's date. Overpaying is allowed.
   The app sends unconfirmed entries one at a time, in the order they were saved.

AM. HOW CHANGES LAND (replaced by AR below). Superseded: see AR.

## Slice 9 decisions

AN. PEOPLE ARE QUEUED LIKE ENTRIES. A person added on the Add screen gets a
   client-generated id and is queued in the same outbox and the same one-at-a-time
   mutation as entries, so it is sent before any entry that names it. addPerson
   takes that id and is idempotent: sending it again changes nothing.
   REVERSED IN PART (slice 10): the first version let the unique name index decide
   a name clash, by treating the new person as the existing one. That forced a
   choice between silently merging two different people's ledgers and, had it
   refused instead, silently dropping an entry recorded offline. Neither is
   acceptable, and two contacts may legitimately share a name. Migration 0018
   drops the index (counterparties_book_name_key); addPerson no longer looks at
   names. See AQ.

AQ. SAME NAME, ASKED NOT ASSUMED. When a name typed in the picker matches, case
   insensitively, a person in the cached list for that book, the app asks "Is this
   the same person?": "Yes" picks the existing person and adds no one, "No" adds a
   new one. It works offline, from the cache alone. A merge is only ever the
   user's explicit choice. People who share a name are told apart by what they owe
   (owes you / you owe / settled / nothing recorded yet) wherever they are listed.
   A name added elsewhere that this device has not seen yet cannot be asked about,
   and becomes a second person of that name; that is accepted.

AO. FIRST PAINT. The Add screen paints from src/Front.tsx with only React, the
   tokens, the keypad and the people cached on the device. supabase-js, TanStack
   Query, sign-in, Home, Settings and the sender (src/App.tsx and what it imports)
   load after that paint, beside it, never above it, so the Add screen is not
   rebuilt when they arrive. A save before then goes to the inbox
   (src/lib/inbox.ts): written to the outbox at once, handed to the sender in
   order when it connects. There is no router dependency; routes are the hash.

AP. STARTUP BUDGET. scripts/check-budget.ts runs at the end of `npm run build`
   (so in CI) and fails it when the first load (page, stylesheet, scripts; gzip)
   exceeds BUDGET_BYTES, or when supabase-js, TanStack Query or any module behind
   the first paint is in it. Raise the number only on purpose.

## Slice 10 decisions

AR. SINGLE BRANCH. Commit directly to main; CI runs there. No feature branches, no
   pull requests, no merge ceremony. Do not reintroduce them. (Replaces AM.)

AS. FOR ONBOARDING LATER, NOT NOW. A brand-new user with nothing cached meets a Save
   button reading "Loading..." and a disabled Who row. That is the real first-launch
   experience and needs better copy when onboarding is built. Do not build it yet.

## Slice 11 decisions

AT. THE USER CHOOSES THE SIDE; THE SHAPE FOLLOWS (replaces AD, and the five chips).
   Add entry opens with a two-way switch, Someone | Business, remembered between
   uses, then two choices: Someone: "I paid them" / "They paid me"; Business:
   "I got paid" / "I spent". The side decides the book (Someone: personal;
   Business: FIE); nothing else does. Only src/lib/entry.ts maps the four choices
   to entry kinds (shapeFor): "I paid them" is a repayment while you owe that
   person, else a loan; "They paid me" is a repayment while they owe you, else a
   borrow. Each person has one account, so this only changes the label, never the
   balance. The screen's choice of kind is only a prediction from its cached
   balance (see AV). The screen says what will
   happen ("Tom will owe you EUR 50", "This clears what you owe Tom", "Recorded as
   business income for 2026"), never which book it goes in. Earlier debts keep
   their own two chips.

AU. EARLIER DEBTS CREATE THE PERSON WITH THE DEBT. On that screen a new person is
   held on the screen until Save, and then sent as ONE unit: the RPC
   record_opening_balance_for_new_person creates the person and the opening
   balance in a single transaction, so either both arrive or neither does (Draft
   .createsPerson in the outbox). Backing out, or a refusal, leaves no one behind.
   Save needs an amount. A person with nothing owed is shown once ("settled", or
   only "Nothing recorded yet"), never with a zero figure as well.

AV. THE SERVER DECIDES THE KIND. For Someone entries the app sends intent only:
   the person, the amount and which way the money moved, through record_payment
   (direction 'to_them' = I paid them, 'from_them' = they paid me). The database,
   which holds the true balance, picks lend / borrow / repayment_in /
   repayment_out and words the description ("Lent to Tom", "Tom paid you back"),
   so a stale balance on the device cannot make a save fail; paying or being paid
   is never impossible. The on-screen sentence is a prediction from the cache and
   is corrected on the next read. record_lend, record_borrow and record_repayment
   keep their own direction checks (AL) for callers that name a kind.

## Slice 13 decisions

AW. LISTS, AND FIXING A MISTAKE. A person's page (#/person/<id>) states the position
   in a sentence and lists every entry that touched them, newest first, with the
   running balance after each; the business book (#/business/<year>) lists a
   year's entries with the year's totals. An entry's own page (#/entry/<id>) has
   Edit and Delete. Descriptions are shown exactly as the server stored them; the
   client never re-words one. A corrected entry is never hidden: the original
   stays in the list marked "Cancelled by entry N" or "Changed: now entry N", and
   its own page says it was changed or deleted. Edit is the Add screen filled in
   from the entry and saves through editEntry; Delete goes through reverseEntry.
   Both need a connection and wait for the answer (they are not queued like new
   entries), and show the database's refusal as it is. In a locked period (N) a
   deletion is dated today by the database, and an edit starts on the first open
   day with a note naming the entry it corrects. Entries that the Add screen
   cannot express (write-offs) can be deleted but not edited.

## Slice 14 decisions

AX. CI IS THE ONLY DEPLOY PATH. vercel.json turns off Git-triggered deploys. The
   `deploy` job in .github/workflows/ci.yml needs the `test` job and runs only on a
   push to main, using the repository secret VERCEL_TOKEN. Without the secret the job
   FAILS: a warning on a green job was read as a successful deploy (slice 17).

AY. PHONE NUMBERS are optional everywhere. cleanPhone (src/lib/phone.ts) requires a
   country code (+ or 00) and stores +digits. A reminder with a phone opens that
   conversation; without one it opens the contact chooser. For a new person with an
   earlier debt the phone travels inside record_opening_balance_for_new_person
   (p_person_phone, migration 0020), so it is saved with the person and the debt or
   not at all. The RPC refuses a number that is not + and 7 to 15 digits.

AZ. THE YEAR. #/year/<yyyy> shows cash-basis closing figures and, separately, the
   prior-year adjustments. CSV and PDF exports list every numbered entry (opening
   balances and write-offs included, reversals shown, nothing filtered) with number,
   date, source document, amounts and description. They are NOT labelled
   päevaraamat (see T). "Lock this year" is offered only after an export in the
   same visit, only for a year that has ended, and its copy says it guards against
   accidents and that corrections land in the current year (see N).

## Slice 15 decisions

BA. LENT ITEMS. Valuables that are not money (#/items, #/item/new[/personId]). They
   live in lent_items only: no amount, no postings, never in a balance, year figure,
   entry or export (tests/items.test.tsx proves the snapshot is unchanged). Written
   directly with the privileges of Z, through src/lib/items.ts, not the ledger layer,
   and they need a connection (not queued). KNOWN GAP, NOT A BUG: lending a drill in
   person is exactly when there may be no signal, so an item recorded offline fails
   and is not kept on the device. Queue it like entries (AN) when this is revisited. Home shows "N items lent out" only when
   something is out. A person's page lists their open items under the statement.
   Returned sets returned_on to today; Lost asks first. Returned and lost items are
   kept but not listed.

BB. FIRST LAUNCH. With nothing cached, Save reads "Setting up your books…" (the
   keypad works meanwhile), the Who row says "Getting ready…", and a line says what
   is happening. Opened offline for the first time: "Connect once to get started"
   and why. Words are in src/lib/copy.ts. This replaces AS.

BC. REMOVING A LOCK is a second, deliberate step that says it allows changes to
   figures already exported; "Keep the lock" is the first button.

## Slice 16 decisions

BD. WHAT YOU CAN SEE AFTER RECORDING. Home lists Recent: the latest entries of both
   books in the order they were recorded, each with its own entry date; the amount
   is toned by the direction of the money for the user (in green, out clay) and an
   entry that moved no money (earlier debt, write-off) is muted with no sign. Every
   list row (Recent, statement, business book) has the entry's date and number in a
   column of their own. People rows on Home carry an arrow. The Who list opens from
   the Who label or Other: everyone, searchable, each with where they stand, the
   three most recent pinned under "Recent". The sentence under the amount never has
   a hole: with no one chosen it says "Choose who".

BE. record() lives in src/lib/record.ts, not entry.ts: only the sender needs the
   ledger write functions, and entry.ts is on the first-paint path (AO, AP). The
   budget is back at 85,000 bytes.

BF. LABELS ON ADD ENTRY (wording over AT's). The sides read "Personal" | "Business";
   Business choices "Income" | "Expenses". The two personal buttons follow the
   balance this device holds for the chosen person (choiceLabel in src/lib/entry.ts):
   settled or no one chosen "I lent them" / "They lent me"; they owe you "I lent
   them" / "They paid me back"; you owe them "I paid them back" / "They lent me".
   They are wording only. The server still decides the kind from the true balance
   (AV), so a stale label cannot change what is recorded (tests/labels.test.tsx).

## Slice 17 decisions

BG. NEVER SILENTLY STALE. The service worker installs a new version in the
   background and takes over at once (autoUpdate), so the next launch is new. A page
   already open says "A new version is ready" with Update and Later
   (src/lib/update.ts, started in main.tsx; src/ui/UpdateNotice.tsx). It asks for
   updates on load, each time the app comes back into view and hourly, because a
   home-screen app is often resumed rather than reopened. It never reloads by itself:
   that would lose a half-typed entry.

BH. BUILD IDENTIFIER. Settings shows "Version <commit>, built <time>". The same is
   served at /version.json, not precached. After deploying, CI asks production for it
   and fails unless it names the commit just pushed.

## Before any deploy
Hosted has migrations through 0020 (0020 applied 2026-12-11; scripts/schema-check.ts
clean, 430 facts). A new migration reaches it with `npm run hosted:push`, which runs the schema
check afterwards. The order of the rest of the pass is in the README, "The order,
in one pass".
