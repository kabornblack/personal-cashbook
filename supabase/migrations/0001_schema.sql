-- Enums, tables, constraints and indexes.
--
-- Two things go beyond the written data model, neither adding a column:
--   1. Every reference between book-scoped tables is a composite FK including
--      book_id. Foreign key checks bypass RLS, so a single-column FK would let
--      one user point their row at another user's counterparty, account or entry.
--   2. Currency columns are checked to be three upper-case letters, so that
--      'eur' and 'EUR' cannot become two separate balances.

create type public.book_kind as enum ('personal', 'fie', 'company');
create type public.account_kind as enum ('asset', 'liability', 'income', 'expense', 'equity');
create type public.category_direction as enum ('income', 'expense');
create type public.entry_kind as enum (
  'money_in', 'money_out', 'lend', 'borrow',
  'repayment_in', 'repayment_out', 'transfer', 'adjustment'
);
create type public.lent_item_status as enum ('out', 'returned', 'lost');

create table public.profiles (
  id            uuid        primary key references auth.users (id) on delete cascade,
  display_name  text        not null,
  base_currency char(3)     not null default 'EUR' check (base_currency ~ '^[A-Z]{3}$'),
  created_at    timestamptz not null default now()
);

create table public.books (
  id                      uuid             primary key default gen_random_uuid(),
  owner_id                uuid             not null references public.profiles (id) on delete cascade,
  kind                    public.book_kind not null,
  name                    text             not null,
  base_currency           char(3)          not null check (base_currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month smallint         not null default 1
                                           check (fiscal_year_start_month between 1 and 12),
  created_at              timestamptz      not null default now(),
  archived_at             timestamptz,
  unique (id, owner_id)
);
create index books_owner_id_idx on public.books (owner_id);

create table public.counterparties (
  id          uuid        primary key default gen_random_uuid(),
  book_id     uuid        not null references public.books (id) on delete cascade,
  name        text        not null,
  phone       text,
  note        text,
  created_at  timestamptz not null default now(),
  archived_at timestamptz,
  unique (id, book_id)
);
create unique index counterparties_book_name_key on public.counterparties (book_id, lower(name));

create table public.accounts (
  id              uuid                primary key default gen_random_uuid(),
  book_id         uuid                not null references public.books (id) on delete cascade,
  kind            public.account_kind not null,
  name            text                not null,
  system_key      text,
  counterparty_id uuid,
  created_at      timestamptz         not null default now(),
  archived_at     timestamptz,
  foreign key (counterparty_id, book_id)
    references public.counterparties (id, book_id) on delete restrict,
  check (counterparty_id is null or kind = 'asset'),
  unique (id, kind),
  unique (id, book_id)
);
create unique index accounts_book_system_key_key
  on public.accounts (book_id, system_key) where system_key is not null;
create unique index accounts_book_counterparty_key
  on public.accounts (book_id, counterparty_id) where counterparty_id is not null;

create table public.categories (
  id           uuid                      primary key default gen_random_uuid(),
  book_id      uuid                      not null references public.books (id) on delete cascade,
  name         text                      not null,
  direction    public.category_direction not null,
  account_id   uuid                      not null,
  account_kind public.account_kind       not null,
  created_at   timestamptz               not null default now(),
  archived_at  timestamptz,
  foreign key (account_id, account_kind)
    references public.accounts (id, kind) on delete restrict,
  foreign key (account_id, book_id)
    references public.accounts (id, book_id) on delete restrict,
  check (
    (direction = 'income' and account_kind = 'income')
    or (direction = 'expense' and account_kind = 'expense')
  )
);
create unique index categories_book_name_direction_key
  on public.categories (book_id, lower(name), direction);

create table public.entries (
  id              uuid              primary key default gen_random_uuid(),
  book_id         uuid              not null references public.books (id) on delete cascade,
  entry_date      date              not null,
  description     text              not null,
  kind            public.entry_kind not null,
  counterparty_id uuid,
  note            text,
  created_by      uuid              not null references public.profiles (id),
  created_at      timestamptz       not null default now(),
  created_xid     xid8              not null default pg_current_xact_id(),
  reverses        uuid,
  reversed_by     uuid,
  unique (reverses),
  unique (reversed_by),
  unique (id, book_id),
  foreign key (counterparty_id, book_id)
    references public.counterparties (id, book_id) on delete restrict,
  foreign key (reverses, book_id) references public.entries (id, book_id),
  foreign key (reversed_by, book_id) references public.entries (id, book_id),
  check (
    kind not in ('lend', 'borrow', 'repayment_in', 'repayment_out')
    or counterparty_id is not null
  )
);
create index entries_book_date_idx on public.entries (book_id, entry_date desc);
create index entries_counterparty_idx on public.entries (counterparty_id);

create table public.postings (
  id           uuid    primary key default gen_random_uuid(),
  entry_id     uuid    not null,
  account_id   uuid    not null,
  book_id      uuid    not null,
  amount_minor bigint  not null check (amount_minor <> 0),
  currency     char(3) not null check (currency ~ '^[A-Z]{3}$'),
  foreign key (entry_id, book_id)
    references public.entries (id, book_id) on delete cascade,
  foreign key (account_id, book_id)
    references public.accounts (id, book_id) on delete restrict
);
create index postings_entry_idx on public.postings (entry_id);
create index postings_account_idx on public.postings (account_id);

create table public.attachments (
  id           uuid        primary key default gen_random_uuid(),
  entry_id     uuid        not null references public.entries (id) on delete cascade,
  storage_path text        not null unique,
  mime         text        not null,
  byte_size    bigint,
  uploaded_at  timestamptz not null default now()
);

create table public.lent_items (
  id              uuid                    primary key default gen_random_uuid(),
  book_id         uuid                    not null references public.books (id) on delete cascade,
  counterparty_id uuid                    not null,
  name            text                    not null,
  description     text,
  lent_on         date                    not null,
  due_on          date,
  returned_on     date,
  status          public.lent_item_status not null default 'out',
  note            text,
  created_at      timestamptz             not null default now(),
  foreign key (counterparty_id, book_id)
    references public.counterparties (id, book_id) on delete restrict,
  check ((status = 'returned') = (returned_on is not null))
);
