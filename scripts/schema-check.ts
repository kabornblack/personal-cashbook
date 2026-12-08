// Compares the schema of two databases: what the migrations created and who may
// use it. Reads catalogs only; never writes.
//
//   node --env-file=.env.local --env-file=.env.hosted scripts/schema-check.ts
//
// SUPABASE_DB_URL is the reference (local); HOSTED_DB_URL is checked against it.
// Exits 1 on any difference.
import pg from 'pg'

const OURS = `('public', 'ledger_private')`

// Every query returns one text column; each row is one fact about the schema.
const QUERIES: Record<string, string> = {
  migration: `select version from supabase_migrations.schema_migrations`,
  enum: `select t.typname || ': ' || string_agg(e.enumlabel, ',' order by e.enumsortorder)
           from pg_type t join pg_enum e on e.enumtypid = t.oid
          where t.typnamespace::regnamespace::text in ${OURS} group by t.typname`,
  column: `select format('%s.%s.%s %s notnull=%s default=%s', n.nspname, c.relname, a.attname,
                         format_type(a.atttypid, a.atttypmod), a.attnotnull,
                         coalesce(pg_get_expr(d.adbin, d.adrelid), '-'))
             from pg_attribute a
             join pg_class c on c.oid = a.attrelid
             join pg_namespace n on n.oid = c.relnamespace
             left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
            where n.nspname in ${OURS} and c.relkind in ('r', 'v')
              and a.attnum > 0 and not a.attisdropped`,
  constraint: `select format('%s %s: %s', conrelid::regclass, conname, pg_get_constraintdef(oid))
                 from pg_constraint where connamespace::regnamespace::text in ${OURS}`,
  index: `select indexdef from pg_indexes where schemaname in ${OURS}`,
  trigger: `select format('%s enabled=%s', pg_get_triggerdef(t.oid), t.tgenabled)
              from pg_trigger t join pg_class c on c.oid = t.tgrelid
             where not t.tgisinternal
               and (c.relnamespace::regnamespace::text in ${OURS}
                    or t.tgrelid = 'auth.users'::regclass)`,
  function: `select pg_get_functiondef(oid) from pg_proc
              where pronamespace::regnamespace::text in ${OURS} and prokind = 'f'`,
  view: `select format('%s %s %s', c.relname, c.reloptions, pg_get_viewdef(c.oid))
           from pg_class c where c.relnamespace::regnamespace::text in ${OURS} and c.relkind = 'v'`,
  rls: `select format('%s enabled=%s forced=%s', oid::regclass, relrowsecurity, relforcerowsecurity)
          from pg_class where relnamespace::regnamespace::text in ${OURS} and relkind = 'r'`,
  policy: `select format('%s.%s %s %s %s %s using=%s check=%s', schemaname, tablename, policyname,
                         permissive, cmd, roles, coalesce(qual, '-'), coalesce(with_check, '-'))
             from pg_policies where schemaname in ('public', 'ledger_private', 'storage')`,
  'table privilege': `
    select format('%s %s %s', c.oid::regclass, r.role, p.priv)
      from pg_class c
      cross join (values ('anon'), ('authenticated')) r (role)
      cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                         ('REFERENCES'), ('TRIGGER')) p (priv)
     where c.relnamespace::regnamespace::text in ${OURS} and c.relkind in ('r', 'v')
       and has_table_privilege(r.role, c.oid, p.priv)`,
  'column privilege': `
    select format('%s.%s %s %s', table_name, column_name, grantee, privilege_type)
      from information_schema.column_privileges
     where table_schema = 'public' and grantee in ('anon', 'authenticated')`,
  'function privilege': `
    select format('%s %s', p.oid::regprocedure, r.role)
      from pg_proc p cross join (values ('anon'), ('authenticated')) r (role)
     where p.pronamespace::regnamespace::text in ${OURS}
       and has_function_privilege(r.role, p.oid, 'execute')`,
  'schema privilege': `
    select format('%s %s %s', n.nspname, r.role, p.priv)
      from pg_namespace n
      cross join (values ('anon'), ('authenticated')) r (role)
      cross join (values ('USAGE'), ('CREATE')) p (priv)
     where n.nspname in ${OURS} and has_schema_privilege(r.role, n.oid, p.priv)`,
  bucket: `select format('%s public=%s limit=%s types=%s', id, public, file_size_limit,
                         allowed_mime_types)
             from storage.buckets`,
}

async function facts(url: string): Promise<Set<string>> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    // So that names are printed schema-qualified the same way on both sides.
    await client.query(`set search_path = ''`)
    const found = new Set<string>()
    for (const [kind, sql] of Object.entries(QUERIES)) {
      const { rows } = await client.query({ text: sql, rowMode: 'array' })
      for (const [text] of rows) found.add(`${kind}: ${String(text).replace(/\r/g, '')}`)
    }
    return found
  } finally {
    await client.end()
  }
}

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

const [reference, checked] = await Promise.all([
  facts(env('SUPABASE_DB_URL')),
  facts(env('HOSTED_DB_URL')),
])
const missing = [...reference].filter((f) => !checked.has(f))
const extra = [...checked].filter((f) => !reference.has(f))
for (const f of missing) console.log(`MISSING ${f}`)
for (const f of extra) console.log(`EXTRA   ${f}`)
console.log(`${reference.size} facts compared: ${missing.length} missing, ${extra.length} extra`)
process.exit(missing.length || extra.length ? 1 : 0)
