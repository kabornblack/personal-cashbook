# personal-cashbook

**Cashbook**: a personal ledger and FIE cash book, built as an installable PWA.
This repository currently holds the data foundation and a smoke-test page; the v1
screens are not built yet. The product spec, including accepted amendments, is in
[CLAUDE.md](CLAUDE.md).

## Requirements

| Tool | Version used |
|---|---|
| Node | 24.11.1 (24 or newer) |
| npm | 11.6.2 |
| Docker Desktop | 29.6.2, engine running |
| [Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started) | 2.109.1, on `PATH` |

The first `supabase start` downloads about 7.5 GB of Docker images. Check free
disk space first: a pull on a full disk can leave images silently corrupted.

## Setup

```sh
npm install
supabase start          # first run downloads images and applies supabase/migrations
npm run env:local       # writes .env.local from the running stack (see .env.example)
npm run seed            # one test user with sample data
npm run dev             # http://localhost:5173
```

Sign in with `test@cashbook.local`. The app emails a six-digit code; no real mail
is sent, so read it in the local inbox at <http://127.0.0.1:54324>.

Any other address works too: signing up creates a profile and a Personal and an
FIE book. Every new book gets its built-in accounts and starter categories.

## Everyday commands

| Command | What it does |
|---|---|
| `npm test` | Unit, API and SQL-level tests (needs `supabase start`) |
| `npm run typecheck` | TypeScript check. `npm test` does not typecheck |
| `npm run build` | Typecheck and production build, with service worker |
| `npm run preview` | Serve the build at <http://localhost:4173> (PWA install and offline) |
| `npm run db:reset` | Drop the local database and re-apply migrations. Then `npm run seed` |
| `npm run gen:types` | Regenerate `src/lib/database.types.ts` after a migration |
| `npm run db:stop` | Stop the local stack |

Restart the stack (`supabase stop`, `supabase start`) after editing
`supabase/config.toml` or an email template.

Tests create their own users and leave them behind. `npm run db:reset` clears them.

## Continuous integration

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs on every push to `main`
and every pull request: typecheck, build, then the whole test suite against a
Supabase stack built from `supabase/migrations`. Any failure fails the run.

`npm audit` reports 4 moderate findings in `glob`/`minimatch`, reached only
through `workbox-build` (build time, not shipped to users). Its latest release
still asks for the affected major, so there is no plain version bump to take.

## Layout

```
supabase/migrations/   numbered SQL; never edit one that has run
  0001_schema                  enums, tables, constraints, indexes
  0002_ledger_integrity        balance, append-only, reversal and account triggers
  0003_security                grants and row level security
  0004_views                   balances and year summary
  0005_ledger_functions        first version of the ledger functions
  0006_period_lock_and_edit_link
  0007_write_path              lockdown, the ledger RPCs, opening balance, write-off, edit
  0008_new_user_bootstrap      what a new sign-up gets
  0009_receipt_storage         private `receipts` bucket and attachment rules
  0010_account_purge           purge_my_account()
  0011_write_off_equity_and_source_documents
  0012_book_defaults           accounts and categories for every new book
  0013_year_summary_prior_periods
supabase/templates/    sign-in code email
src/lib/ledger/        the only write path to the ledger, and money helpers
src/lib/reports.ts     reads: books, people, year summaries
src/lib/account.ts     account deletion
src/App.tsx            smoke UI: code sign-in and one page
scripts/               env writer and seed
tests/                 API tests; tests/sql/ runs against Postgres directly
```

## Rules for code that comes later

- Write to the ledger only through `src/lib/ledger`. Signed-in users have no
  direct INSERT, UPDATE or DELETE on `entries` or `postings`.
- "Delete" is `reverseEntry`; "Edit" is `editEntry`. Never combine calls by hand.
- Amounts are `bigint` minor units. Use `parseAmount` and `formatMoney`. Select
  amount columns as `column::text` so they never pass through a JSON number.
- Positive posting = debit, negative = credit.
- A People list starts from `counterparties` (`fetchPeople`), not from the balance
  view, which has no row for someone with no postings. Do not "fix" the view.
- The ledger RPCs are `SECURITY DEFINER`, so RLS does not protect anything inside
  them. A new one must check ownership itself and set `search_path = ''`.
- `purgeAccount` may only be offered after the user has taken a full export, next
  to `RETENTION_WARNING`. It is safe to call again after a failure.
- Every export must include `source_doc_ref`, entry date, amounts and description.

## Before deploying to a hosted Supabase project

`supabase/config.toml` configures the **local** stack. On the hosted project:

- Set the **Magic Link** and **Confirm signup** email templates to the content of
  `supabase/templates/otp.html`, so they send `{{ .Token }}` and no link.
- Set OTP length 6 and a short expiry (600 seconds here).
- Do not carry over the raised sign-in rate limit used for tests. Do not run
  `supabase config push` without reviewing it.
- Configure a real SMTP sender.

## Known gaps

- No screen yet for export, account deletion, period locking or receipt upload.
- No write path for `transfer`, or for the opening balance of cash and bank.
- A lock can be moved back or removed by the book's owner. It guards against
  accident, not tampering.
- Entries have no sequential number yet.

## How the project was created

```sh
git init -b main
supabase init           # then edited supabase/config.toml
npm install react react-dom @supabase/supabase-js @tanstack/react-query
npm install -D vite @vitejs/plugin-react vite-plugin-pwa workbox-build workbox-window \
  tailwindcss @tailwindcss/vite typescript vitest pg @types/pg @types/react @types/react-dom @types/node@^24
supabase start
npm run gen:types
```

Local changes to `supabase/config.toml`: `project_id`, auth URLs (port 5173),
six-digit code templates, SQL seeding off (seeding is `npm run seed`), a higher
sign-in rate limit for tests, and analytics, edge runtime and pg-delta off. The
edge runtime is unused and segfaulted on the machine this was built on.
