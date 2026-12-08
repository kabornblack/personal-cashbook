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

For any other address the app says there is no account and offers to create one.
Signing up creates a profile and a Personal and an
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
  0014_entry_numbering         gapless per-book entry numbers
supabase/templates/    sign-in code email
src/lib/ledger/        the only write path to the ledger, and money helpers
src/lib/reports.ts     reads: books, people, year summaries
src/lib/account.ts     account deletion
src/lib/signIn.ts      two-step sign-in that survives a restart
src/App.tsx            smoke UI: code sign-in (SignIn.tsx) and one page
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
- Every export must include `entry_number`, entry date, `source_doc_ref`, amounts
  and description.

## Deploying (hosted Supabase and Vercel)

Not done yet, so the hosted steps below are untested.

### What you need first

- **A Supabase project slot.** The Free plan allows two projects per user; paused
  ones do not count
  ([billing](https://supabase.com/docs/guides/platform/billing-on-supabase)).
- **An SMTP provider** (Resend, Postmark, Brevo, SES and so on), or a paid plan.
  On the Free plan, projects created since 3 June 2026 cannot edit the auth email
  templates while using Supabase's built-in mailer
  ([changelog](https://supabase.com/changelog/46599-changes-to-email-template-customisation-on-free-tier)).
  That mailer also only delivers to your team's addresses, a few messages an hour
  ([SMTP docs](https://supabase.com/docs/guides/auth/auth-smtp)). Without one of
  these there is no six-digit code to send.

### Supabase

1. Create a project in an EU region. Keep the database password out of the repo.
2. Apply the schema:
   ```sh
   supabase link --project-ref <project-ref>
   supabase db push
   ```
   Do **not** run `supabase config push`: `config.toml` holds local URLs and a
   raised sign-in rate limit meant for tests.
3. Authentication, SMTP settings: enter your provider's host, port, user, password
   and sender address.
4. Authentication, email templates: set **both** *Magic Link* and *Confirm signup*
   to the content of `supabase/templates/otp.html`, so they send `{{ .Token }}`
   and no link. A new address gets *Confirm signup*, a known one *Magic Link*.
   Subject for both: `Your Cashbook code`.
5. Authentication, email provider: OTP length **6** (the app accepts exactly six),
   expiry 600 seconds.
6. Authentication, URL configuration: set the Site URL to the Vercel URL.

### Vercel

```sh
vercel link
vercel env add VITE_SUPABASE_URL production
vercel env add VITE_SUPABASE_ANON_KEY production
vercel --prod
```

| Variable | Where it goes | Value |
|---|---|---|
| `VITE_SUPABASE_URL` | Vercel | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | Vercel | the anon (publishable) key; public by design |
| `SUPABASE_SERVICE_ROLE_KEY` | local tests only | **never** set it in Vercel or commit it |
| `SUPABASE_DB_URL` | local tests only | not needed by the app |

`VITE_` values are built into the bundle, so redeploy after changing one. Check
that the URL opens without a Vercel login, or the phone cannot use it.

### iPhone test of the sign-in code

The question: can the code be read in Mail and typed into the app after it has
been added to the home screen?

1. In **Safari**, open the production URL. Do not sign in there.
2. Share, **Add to Home Screen**, Add.
3. Open Cashbook from the home screen. It should have no Safari address bar.
4. Enter your email, tap **Email me a code**. For a new address it says there is
   no account; tap **Create an account for ...**.
5. Switch to Mail. Check the message shows six digits and no link.
6. Switch back to Cashbook. **Pass:** the code field is still there. **Fail:** the
   app has restarted on the email step.
7. Type or paste the code (note whether iOS offers it above the keyboard), tap
   **Sign in**. **Pass:** the People and year page appears.
8. Swipe the app away and reopen it. **Pass:** still signed in.
9. Repeat 4 to 7 after Sign out, staying in Mail for a few minutes first, with Low
   Power Mode on. iOS is then more likely to discard the app in the background.

The app keeps the pending address and the code's expiry in `localStorage`, so it
should return to the code field even after being closed completely.

## Known gaps

- No screen yet for export, account deletion, period locking or receipt upload.
- No write path for `transfer`, or for the opening balance of cash and bank.
- A lock can be moved back or removed by the book's owner. It guards against
  accident, not tampering.
- No export yet. Do not call a future one a päevaraamat until an accountant has
  reviewed a sample.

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
