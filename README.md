# personal-cashbook

**Cashbook**: a personal ledger and FIE cash book, built as an installable PWA.
Built so far: the data foundation, sign-in, **Add entry** and **Home**. The other
v1 screens are not built yet. The product spec, including accepted amendments, is in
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
| `npm run build` | Typecheck, production build with service worker, then the startup budget (`scripts/check-budget.ts`) |
| `npm run preview` | Serve the build at <http://localhost:4173> (PWA install and offline) |
| `npm run db:reset` | Drop the local database and re-apply migrations. Then `npm run seed` |
| `npm run gen:types` | Regenerate `src/lib/database.types.ts` after a migration |
| `npm run db:stop` | Stop the local stack |

Restart the stack (`supabase stop`, `supabase start`) after editing
`supabase/config.toml` or an email template.

Tests create their own users and leave them behind. `npm run db:reset` clears them.

## Continuous integration

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs on every push to `main`
and every pull request: typecheck, build (which includes the startup budget:
see below), then the whole test suite against a Supabase stack built from
`supabase/migrations`. Any failure fails the run.

## Startup budget

The Add screen is what people open the app for, so its first paint carries only
what it needs: React, the keypad, the design tokens and the people already on the
device. Everything else (supabase-js, TanStack Query, sign-in, Home, Settings, the
sender) loads after that paint, in a second script. `scripts/check-budget.ts` runs
at the end of `npm run build` and fails it if the first load is over
`BUDGET_BYTES`, or if any of those has found its way into it. It also prints what
is in each script. A tap made before the second script arrives is written to the
device's outbox and handed over when it does (`src/lib/inbox.ts`).

Raise `BUDGET_BYTES` only on purpose, in a pull request that says why.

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
  0015_least_privilege         what anon and authenticated may attempt at all
  0016_align_service_role      same privileges hosted as local
  0017_request_ids_and_default_account
  0018_people_may_share_names
  0019_payment_intent_and_person_with_debt   record_payment, new person + debt as one
supabase/templates/    sign-in code email
src/lib/ledger/        the only write path to the ledger, and money helpers
src/lib/reports.ts     reads: books, people, year summaries
src/lib/account.ts     account deletion
src/lib/signIn.ts      two-step sign-in that survives a restart
src/lib/device.ts      on-device cache, and people and entries not yet confirmed sent
src/lib/inbox.ts       where screens put what was saved, before the sender has loaded
src/lib/session.ts     whose session is stored, readable before supabase-js has loaded
src/Front.tsx          what paints first: the Add screen, from the device's cache
src/design/            colour, radius and font tokens (the only place for colours)
src/lib/entry.ts       the one shape-to-book mapping; drafts and optimistic figures
src/App.tsx            loaded after the first paint: sign-in (SignIn.tsx) or the app (Shell.tsx)
src/screens/           Add entry, Home, the picker, Settings, a person's statement,
                       the business book, and an entry's page with Edit and Delete
src/lib/history.ts     reads that list entries; statement.ts words and orders them
scripts/               env writer, seed, hosted schema and service checks
tests/                 API tests; tests/sql/ runs against Postgres directly.
                       retry.test.tsx and design.test.ts need no database
```

## Rules for code that comes later

- A new table or function gets no access by default. Grant it in its migration
  and add it to `tests/privileges.test.ts`.
- Write to the ledger only through `src/lib/ledger`. Signed-in users have no
  direct INSERT, UPDATE or DELETE on `entries` or `postings`.
- "Delete" is `reverseEntry`; "Edit" is `editEntry`. Never combine calls by hand.
- Pass a `requestId` with every write made for a user, minted once per decision
  (one tap), and reuse it for every attempt. A new ledger function must accept it.
- Amounts are `bigint` minor units. Use `parseAmount` and `formatMoney`. Select
  amount columns as `column::text` so they never pass through a JSON number.
- Colours come only from `src/design/tokens.ts`; use the Tailwind names. Large
  money figures use `<Figure>`. A test fails on a raw colour anywhere else.
- Screens record entries through `src/lib/entry.ts`. People are added by queueing a
  `NewPerson` (client-generated id, sent by `addPerson` ahead of any entry that
  names them). They never build postings or name a book id.
- `src/Front.tsx` and everything it imports must stay free of supabase-js and
  TanStack Query. The budget check enforces it.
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

The hosted project is **personal cashbook** (ref `nqxpijlaxrqpkxkklmht`,
`eu-west-1`). Migrations through 0019 are applied (0019 on 2026-12-10; 0017 and 0018 on
2026-12-09; after 0019 `schema-check` reported 429 facts compared, 0 missing, 0 extra,
0 forbidden). **The web app is deployed (2026-12-09)** to Vercel project `cashbook` (personal account) at https://cashbook-blue-sigma.vercel.app. The GitHub repo is connected, so a push to main redeploys; the two `VITE_` variables are set for Production only.

### The order, in one pass

Step 1 is done. The CLI is logged in and the project is linked.

| # | Step | Who | Needs |
|---|---|---|---|
| 1 | **Done 2026-12-09.** `npm run hosted:push`: applies pending migrations, then the schema check, which must exit 0. Run it again after any new migration | Claude | local stack running (`supabase start`); the CLI login |
| 2 | Fill `HOSTED_ANON_KEY` and `HOSTED_SERVICE_ROLE_KEY` in `.env.hosted` (dashboard, **Project Settings**, **API Keys**) | you | nothing from me; do not paste them anywhere else |
| 3 | `node --env-file=.env.hosted scripts/hosted-check.ts`: sign-in, refusals, receipts, deletion, end to end | Claude | step 2 |
| 4 | Resend API key into the dashboard's SMTP settings; the two email templates; OTP length 6 and expiry 600; Confirm email on (sections 2 and 3 below) | you, in the dashboard | a Resend account |
| 5 | `vercel login`, then `vercel link` (new project `cashbook`), set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` from `.env.hosted` without printing them, `vercel --prod` | you log in; Claude does the rest | your Vercel account and which team; step 2 |
| 6 | Site URL in the dashboard = the Vercel production URL | you | step 5 |
| 7 | On a phone: sign in with the emailed code, install, add an entry with no signal | you | steps 1 to 6 |

Step 1 may run before any key is supplied. A failure in step 1 or 3 stops the
pass; nothing after it is attempted.

### 1. Link and schema

```sh
supabase link --project-ref nqxpijlaxrqpkxkklmht
supabase db push
```

Both work with your CLI login; no database password is needed. Do **not** run
`supabase config push`: `config.toml` holds local URLs and a raised sign-in rate
limit meant for tests.

**After every `supabase link`**, delete the version pins it writes, or the local
stack tries to start the hosted service versions, fails, and can leave the local
database unusable until `supabase stop --no-backup`:

```sh
rm -f supabase/.temp/{gotrue,postgres,rest,storage}-version supabase/.temp/storage-migration
```

Check the hosted schema against local (local stack started):

```sh
node --env-file=.env.local scripts/schema-check.ts --linked
```

It compares columns, constraints, indexes, triggers, functions, views, RLS,
policies, privileges, default privileges, the receipts bucket and the applied
migrations.

Then check the hosted services end to end: sign-in, refusals, receipt upload and
account deletion. It makes two throwaway users, removes them, and sends no mail.

```sh
node --env-file=.env.hosted scripts/hosted-check.ts
```

`.env.hosted` (gitignored, and excluded from Vercel uploads by `.vercelignore`)
needs these, from the dashboard under **Project Settings**, **API Keys**:

| Line | Value |
|---|---|
| `HOSTED_SUPABASE_URL` | `https://nqxpijlaxrqpkxkklmht.supabase.co` |
| `HOSTED_ANON_KEY` | the publishable (or legacy `anon`) key |
| `HOSTED_SERVICE_ROLE_KEY` | a secret (or legacy `service_role`) key. Only this check uses it; delete the line afterwards if you like |

### 2. Email through Resend

Needed because a Free project cannot edit auth email templates while it uses
Supabase's own mailer
([changelog](https://supabase.com/changelog/46599-changes-to-email-template-customisation-on-free-tier)).

In Resend, create an API key. **Type it only into the Supabase dashboard**, never
into this repository or a chat. In the project dashboard, **Authentication**,
then **Email** under *Notifications*, then **SMTP Settings**
(`https://supabase.com/dashboard/project/<project-ref>/auth/smtp`), enable custom
SMTP and fill in:

| Field | Value |
|---|---|
| Sender email | `onboarding@resend.dev` |
| Sender name | `Cashbook` |
| Host | `smtp.resend.com` |
| Port | `465` |
| Username | `resend` |
| Password | your Resend API key |

Source: [Resend's Supabase guide](https://resend.com/docs/send-with-supabase-smtp).

**Without a verified domain, mail reaches only your own address**: the one your
Resend account is registered with
([why](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain)).
Sending to anyone else will require verifying a domain in Resend and changing the
sender email to an address on it.

### 3. The six-digit code

- **Templates** (`.../auth/templates`): set **both** *Magic Link* and *Confirm
  signup*. Subject `Your Cashbook code`; body, the content of
  `supabase/templates/otp.html`. It uses `{{ .Token }}` and has no link. A new
  address gets *Confirm signup*, a known one *Magic Link*.
- **Email provider** (*Sign In / Providers*, *Email*): OTP length **6** (the app
  accepts exactly six), expiry **600** seconds (the app assumes this), sign-ups on,
  *Confirm email* on.
- **URL configuration**: Site URL = the Vercel production URL.

### 4. Vercel

```sh
vercel link                 # new project: cashbook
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
that the URL opens in a private window without a Vercel login.

## If the live URL stops working: paused project

A free Supabase project is
[paused after about a week of low activity](https://supabase.com/docs/guides/platform/free-project-pausing).
The page still loads from Vercel (or the installed app's cache), but sign-in and
data fail. That is not a bug. A warning email arrives before the pause.

To resume: open <https://supabase.com/dashboard/organizations>, choose the
organisation, then the project, then **Resume project**. Wait until it shows as
healthy. A paused project can be restored for up to a year. Resuming needs a free
slot, so it can be refused while two other free projects are active.

## iPhone test of the sign-in code

Needs the deployed URL, and your Resend account's email address.

1. In **Safari**, open the URL. Do not sign in there.
2. Tap **Share**, **Add to Home Screen**, **Add**.
3. Open Cashbook from the home screen. **Pass:** no Safari address bar.
4. Type your email, tap **Email me a code**. The first time it says *No account
   for that address*: tap **Create an account for ...**.
   **Pass:** a *Six-digit code* field and *It works until* a time.
5. Switch to Mail (swipe up, do not close Cashbook). **Pass:** the message shows
   six digits and no link. Memorise or copy them.
6. Switch back to Cashbook.
   **Pass:** the code field is there with your address above it.
   **Fail:** it is on the email step, blank, or open in Safari.
7. Enter the code, tap **Sign in**. **Pass:** Cashbook's Home screen.
   Note whether iOS offered the code above the keyboard (nice, not required).
8. Swipe Cashbook away and reopen. **Pass:** still signed in.
9. Tap the settings icon, then **Sign out**. Ask for a new code. Now **swipe Cashbook away completely**,
   open Mail, then reopen Cashbook from the home screen.
   **Pass:** it opens on the code field and that code works.
   **Fail:** it opens on the email step.
10. Ask for another code, wait more than 10 minutes, reopen. **Pass:** the email
    step with your address and *That code has expired*.
11. Type a misspelled address. **Pass:** *No account for that address*, and nothing
    happens unless you tap the create button.

**What passing proves:** on your phone and iOS version, in an installed app, a
code read in Mail can be entered and gives a session that persists, including
after the app is closed completely.

**What it does not prove:** other iPhones, iOS versions or Android; delivery to
any address but yours, or whether mail lands in spam for others; staying signed in
after days or weeks unused; anything offline; behaviour with Private Relay or
other mail apps you did not try.

## Known gaps

- No person statement, Year, lent items or Settings screen yet. Settings holds
  only Sign out.
- Adding a new person needs a connection; only entries are retried.
- The home-screen shortcut to Add entry is expected to work on Android and
  desktop, not iOS. Not tried on a device.
- An entry cannot be edited or deleted from the screens yet.
- The app icons predate the colour tokens.
- No screen yet for export, account deletion, period locking or receipt upload.
- No write path for `transfer`, or for the opening balance of the default and bank
  accounts.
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

## Deploying

Vercel's own Git deploys are off (`vercel.json`). The `deploy` job in CI deploys to production after the tests pass, using the GitHub Actions secret `VERCEL_TOKEN`. Until it is set the job only warns "Not deployed".
