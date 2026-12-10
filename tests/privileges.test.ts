// The privilege matrix, read from the database as it ends up. It lists every
// relation and function that exists, so a new object or a widened grant fails
// here until someone changes this file on purpose.
import { afterAll, describe, expect, it } from 'vitest'
import { anonClient, createUser, pool, transaction } from './helpers.ts'

afterAll(() => pool.end())

const SCHEMAS = `('public'::regnamespace, 'ledger_private'::regnamespace)`

/** Table-level privilege, or 'PRIVILEGE(columns)' when only some columns have it. */
const AUTHENTICATED: Record<string, string[]> = {
  accounts: ['SELECT'],
  attachments: ['DELETE', 'INSERT', 'SELECT'],
  books: ['SELECT', 'UPDATE(base_currency,locked_through_date)'],
  categories: ['INSERT', 'SELECT', 'UPDATE(archived_at,name)'],
  counterparties: ['INSERT', 'SELECT', 'UPDATE(archived_at,name,note,phone)'],
  entries: ['SELECT'],
  lent_items: [
    'DELETE',
    'INSERT',
    'SELECT',
    'UPDATE(counterparty_id,description,due_on,lent_on,name,note,returned_on,status)',
  ],
  postings: ['SELECT'],
  profiles: ['SELECT', 'UPDATE(base_currency,display_name)'],
  v_account_balances: ['SELECT'],
  v_cashbook_year_summary: ['SELECT'],
  v_counterparty_balances: ['SELECT'],
}

const RPCS = [
  'edit_entry',
  'purge_my_account',
  'record_borrow',
  'record_lend',
  'record_money_in',
  'record_money_out',
  'record_opening_balance',
  'record_opening_balance_for_new_person',
  'record_payment',
  'record_repayment',
  'record_write_off',
  'reverse_entry',
]

async function relationPrivileges(role: string): Promise<Record<string, string[]>> {
  const { rows } = await pool.query(
    `with rel as (
       select oid, relname from pg_class
        where relnamespace in ${SCHEMAS} and relkind in ('r', 'v', 'm', 'f', 'p')
     ),
     whole as (
       select r.relname, p.priv
         from rel r, unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE',
                                  'REFERENCES','TRIGGER']) as p (priv)
        where has_table_privilege($1, r.oid, p.priv)
     ),
     partial as (
       select r.relname,
              p.priv || '(' || string_agg(a.attname, ',' order by a.attname) || ')' as priv
         from rel r
         join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
        cross join unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) as p (priv)
        where has_column_privilege($1, r.oid, a.attnum, p.priv)
          and not has_table_privilege($1, r.oid, p.priv)
        group by r.relname, p.priv
     )
     select r.relname,
            coalesce(array_agg(x.priv order by x.priv) filter (where x.priv is not null), '{}')
              as privs
       from rel r
       left join (select * from whole union all select * from partial) x using (relname)
      group by r.relname`,
    [role],
  )
  return Object.fromEntries(rows.map((r) => [r.relname, r.privs]))
}

const executable = async (role: string): Promise<string[]> =>
  (
    await pool.query(
      `select proname from pg_proc
        where pronamespace in ${SCHEMAS} and has_function_privilege($1, oid, 'execute')
        order by proname`,
      [role],
    )
  ).rows.map((r) => r.proname)

const schemaPrivileges = async (role: string): Promise<string[]> =>
  (
    await pool.query(
      `select n || ' ' || p as x
         from unnest(array['public','ledger_private']) n, unnest(array['USAGE','CREATE']) p
        where has_schema_privilege($1, n, p) order by 1`,
      [role],
    )
  ).rows.map((r) => r.x)

const nothing = Object.fromEntries(Object.keys(AUTHENTICATED).map((name) => [name, []]))

describe.each(['anon', 'public'])('%s', (role) => {
  it('has no privilege on any table, view or column', async () => {
    expect(await relationPrivileges(role)).toEqual(nothing)
  })
  it('can execute no function and use neither schema', async () => {
    expect(await executable(role)).toEqual([])
    expect(await schemaPrivileges(role)).toEqual([])
  })
})

describe('authenticated', () => {
  it('has exactly the listed table, view and column privileges', async () => {
    expect(await relationPrivileges('authenticated')).toEqual(AUTHENTICATED)
  })
  it('can execute exactly the ledger and account RPCs', async () => {
    expect(await executable('authenticated')).toEqual(RPCS)
  })
  it('can use the public schema and nothing more', async () => {
    expect(await schemaPrivileges('authenticated')).toEqual(['public USAGE'])
  })
})

// Hosted projects start out granting service_role much more (see 0016).
describe('service_role', () => {
  it('can execute none of our functions', async () => {
    expect(await executable('service_role')).toEqual([])
  })
  it('can read the views but not write through them', async () => {
    const privileges = await relationPrivileges('service_role')
    for (const view of Object.keys(AUTHENTICATED).filter((n) => n.startsWith('v_'))) {
      expect(privileges[view], view).toEqual(['REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE'])
    }
  })
})

it('has no sequence any signed-in or signed-out role can touch', async () => {
  const { rows } = await pool.query(
    `select c.relname, r.role from pg_class c, unnest(array['anon','authenticated','public']) r (role)
      where c.relkind = 'S' and c.relnamespace in ${SCHEMAS}
        and has_sequence_privilege(r.role, c.oid, 'USAGE, SELECT, UPDATE')`,
  )
  expect(rows).toEqual([])
})

// Default privileges of other roles could grant more, so none may own our objects.
it('has every application object owned by postgres', async () => {
  const { rows } = await pool.query(
    `select relname as name from pg_class
      where relnamespace in ${SCHEMAS} and pg_get_userbyid(relowner) <> 'postgres'
     union all
     select proname from pg_proc
      where pronamespace in ${SCHEMAS} and pg_get_userbyid(proowner) <> 'postgres'`,
  )
  expect(rows).toEqual([])
})

// Behaviour, not catalogs. Schema access is handed back inside a transaction that
// is rolled back, so each refusal comes from the object's own grants, before RLS.
describe('anon is refused by the object itself', () => {
  class Rollback extends Error {}

  async function refusal(sql: string): Promise<string> {
    let message = 'ALLOWED'
    await transaction(async (q) => {
      await q('grant usage on schema public to anon')
      await q('set local role anon')
      try {
        await q(sql)
      } catch (error) {
        message = (error as Error).message
      }
      throw new Rollback()
    }).catch((error) => {
      if (!(error instanceof Rollback)) throw error
    })
    return message
  }

  it.each(Object.keys(AUTHENTICATED))('every statement on %s', async (name) => {
    const { rows } = await pool.query(
      `select attname from pg_attribute where attrelid = $1::regclass and attnum = 1`,
      [`public.${name}`],
    )
    const column = rows[0].attname as string
    const kind = name.startsWith('v_') ? 'view' : 'table'
    for (const sql of [
      `select * from public.${name}`,
      `insert into public.${name} default values`,
      `update public.${name} set ${column} = ${column}`,
      `delete from public.${name}`,
    ]) {
      // Some views cannot be written to at all, which is refused even earlier.
      expect(await refusal(sql), sql).toMatch(
        new RegExp(`permission denied for ${kind} ${name}|cannot (insert|update|delete)`),
      )
    }
  })

  it.each(RPCS)('calling %s', async (rpc) => {
    const { rows } = await pool.query(
      `select coalesce(string_agg('null::' || format_type(t, null), ', ' order by o), '') as args
         from pg_proc p left join unnest(p.proargtypes) with ordinality u (t, o) on true
        where p.proname = $1 and p.pronamespace = 'public'::regnamespace`,
      [rpc],
    )
    expect(await refusal(`select public.${rpc}(${rows[0].args})`)).toBe(
      `permission denied for function ${rpc}`,
    )
  })

  it('leaves the schema closed afterwards', async () => {
    expect(await schemaPrivileges('anon')).toEqual([])
  })
})

describe('through the API', () => {
  it('refuses a signed-out visitor every relation and RPC', async () => {
    const anon = anonClient()
    for (const name of Object.keys(AUTHENTICATED)) {
      const { data, error } = await anon.from(name as 'books').select('*')
      expect(error?.code, name).toBe('42501')
      expect(data).toBeNull()
    }
    for (const rpc of RPCS) {
      const { error } = await anon.rpc(rpc as 'purge_my_account')
      expect(error, rpc).not.toBeNull()
    }
  })

  it('refuses a signed-in user the writes that were taken away', async () => {
    const user = await createUser()
    const { data: books } = await user.client.from('books').select('id').limit(1)
    const book = books![0]!.id
    const attempts = {
      'insert accounts': await user.client
        .from('accounts')
        .insert({ book_id: book, kind: 'asset', name: 'x' }),
      'update accounts': await user.client.from('accounts').update({ name: 'x' }).eq('book_id', book),
      'delete accounts': await user.client.from('accounts').delete().eq('book_id', book),
      'insert books': await user.client
        .from('books')
        .insert({ owner_id: user.id, kind: 'fie', name: 'x', base_currency: 'EUR' }),
      'rename book': await user.client.from('books').update({ name: 'x' }).eq('id', book),
      'insert profiles': await user.client.from('profiles').insert({ id: user.id, display_name: 'x' }),
      'delete counterparties': await user.client.from('counterparties').delete().eq('book_id', book),
      'delete categories': await user.client.from('categories').delete().eq('book_id', book),
    }
    for (const [what, { error }] of Object.entries(attempts)) {
      expect(error?.code, what).toBe('42501')
    }
  })

  it('still lets a user add a person and a category, each with its account', async () => {
    const user = await createUser()
    const { data: books } = await user.client.from('books').select('id').eq('kind', 'fie')
    const book = books![0]!.id
    const accountNames = async () =>
      (await user.client.from('accounts').select('name').eq('book_id', book)).data!.map(
        (a) => a.name,
      )

    const person = await user.client.from('counterparties').insert({ book_id: book, name: 'Ann' })
    expect(person.error).toBeNull()
    // The generated types ask for account_id, which the database fills in.
    const category = await user.client
      .from('categories')
      .insert({ book_id: book, name: 'Tools', direction: 'expense' } as never)
      .select('id, account_kind')
      .single()
    expect(category.data).toMatchObject({ account_kind: 'expense' })
    expect(await accountNames()).toEqual(expect.arrayContaining(['Ann', 'Tools']))

    await user.client.from('categories').update({ name: 'Equipment' }).eq('id', category.data!['id'])
    expect(await accountNames()).toContain('Equipment')
    expect(await accountNames()).not.toContain('Tools')
  })

  it("cannot add a category, or leave an account, in another user's book", async () => {
    const [user, other] = [await createUser(), await createUser()]
    const { data } = await other.client.from('books').select('id').eq('kind', 'fie').single()
    const count = async () =>
      (await pool.query('select count(*)::int n from accounts where book_id = $1', [data!.id]))
        .rows[0].n
    const before = await count()
    const { error } = await user.client
      .from('categories')
      .insert({ book_id: data!.id, name: 'Planted', direction: 'expense' } as never)
    expect(error?.code).toBe('42501')
    expect(await count()).toBe(before)
  })
})

describe('objects created later', () => {
  it('start with nothing for anon, authenticated and PUBLIC', async () => {
    const found: string[] = []
    await transaction(async (q) => {
      await q('create table public.later_table (id serial primary key)')
      await q('create view public.later_view as select 1 as x')
      await q(`create function public.later_function() returns int language sql as 'select 1'`)
      for (const role of ['anon', 'authenticated', 'public']) {
        const { rows } = await q(
          `select concat_ws(',',
             case when has_table_privilege($1, 'public.later_table',
               'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') then 'table' end,
             case when has_table_privilege($1, 'public.later_view',
               'SELECT,INSERT,UPDATE,DELETE') then 'view' end,
             case when has_sequence_privilege($1, 'public.later_table_id_seq',
               'USAGE,SELECT,UPDATE') then 'sequence' end,
             case when has_function_privilege($1, 'public.later_function()', 'execute')
               then 'function' end) as got`,
          [role],
        )
        if (rows[0].got) found.push(`${role}: ${rows[0].got}`)
      }
      throw new Error('rollback')
    }).catch((error) => {
      if (error.message !== 'rollback') throw error
    })
    expect(found).toEqual([])
  })
})
