// Compares the schema of two databases: what the migrations created and who may
// use it. Reads catalogs only; never writes.
//
//   node --env-file=.env.local scripts/schema-check.ts --linked
//
// SUPABASE_DB_URL is the reference (local). With --linked the checked side is the
// linked hosted project, read through the Supabase CLI's own login, so no database
// password is needed. Without it, HOSTED_DB_URL is checked.
// Each role is compared with the same role on the other side. The roles are meant
// to differ from each other: authenticated has some privileges, while anon and
// PUBLIC must have none, and that is checked on BOTH databases, so a mistake they
// share is still reported. Exits 1 on any difference or forbidden privilege.
import { execSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'

const OURS = `('public', 'ledger_private')`
const ROLES = `(values ('anon'), ('public'), ('authenticated'), ('service_role')) r (role)`
// Privilege facts are written "<kind>: <role> <the rest>".
const FORBIDDEN = /privilege: (anon|public) /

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
    select format('%s %s %s', r.role, c.oid::regclass, p.priv)
      from pg_class c
      cross join ${ROLES}
      cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'),
                         ('REFERENCES'), ('TRIGGER')) p (priv)
     where c.relnamespace::regnamespace::text in ${OURS} and c.relkind in ('r', 'v')
       and has_table_privilege(r.role, c.oid, p.priv)`,
  'column privilege': `
    select format('%s %s.%s %s', r.role, c.oid::regclass, a.attname, p.priv)
      from pg_class c
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      cross join ${ROLES}
      cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('REFERENCES')) p (priv)
     where c.relnamespace::regnamespace::text in ${OURS} and c.relkind in ('r', 'v')
       and has_column_privilege(r.role, c.oid, a.attnum, p.priv)
       and not has_table_privilege(r.role, c.oid, p.priv)`,
  'sequence privilege': `
    select format('%s %s', r.role, c.oid::regclass)
      from pg_class c cross join ${ROLES}
     where c.relnamespace::regnamespace::text in ${OURS} and c.relkind = 'S'
       and has_sequence_privilege(r.role, c.oid, 'USAGE, SELECT, UPDATE')`,
  'function privilege': `
    select format('%s %s', r.role, p.oid::regprocedure)
      from pg_proc p cross join ${ROLES}
     where p.pronamespace::regnamespace::text in ${OURS}
       and has_function_privilege(r.role, p.oid, 'execute')`,
  'schema privilege': `
    select format('%s %s %s', r.role, n.nspname, p.priv)
      from pg_namespace n
      cross join ${ROLES}
      cross join (values ('USAGE'), ('CREATE')) p (priv)
     where n.nspname in ${OURS} and has_schema_privilege(r.role, n.oid, p.priv)`,
  'default acl': `
    select format('%s %s %s', coalesce(n.nspname, '(all)'), d.defaclobjtype,
                  (select string_agg(x::text, ',' order by x::text) from unnest(d.defaclacl) x))
      from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace
     where pg_get_userbyid(d.defaclrole) = 'postgres'
       and (d.defaclnamespace = 0 or n.nspname in ${OURS})`,
  bucket: `select format('%s public=%s limit=%s types=%s', id, public, file_size_limit,
                         allowed_mime_types)
             from storage.buckets`,
}

// All queries as one statement, so both ways of connecting run the same text. The
// empty search_path makes names print schema-qualified the same way on both sides.
const SQL =
  `set search_path = '';\n` +
  Object.entries(QUERIES)
    .map(([kind, sql]) => `select '${kind}' as kind, q.fact::text as fact from (${sql}) q (fact)`)
    .join('\nunion all\n')

type Row = { kind: string; fact: string }
const toFacts = (rows: Row[]) =>
  new Set(rows.map((r) => `${r.kind}: ${r.fact.replace(/\r/g, '')}`))

async function facts(url: string): Promise<Set<string>> {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    // Several statements give several results; the last is the one wanted.
    const result = (await client.query(SQL)) as unknown as { rows: Row[] }[]
    return toFacts(result.at(-1)!.rows)
  } finally {
    await client.end()
  }
}

function linkedFacts(): Set<string> {
  const folder = mkdtempSync(join(tmpdir(), 'schema-check-'))
  try {
    const file = join(folder, 'facts.sql')
    writeFileSync(file, SQL)
    const output = execSync(`npx supabase db query --linked -o json -f "${file}"`, {
      encoding: 'utf8',
      maxBuffer: 20 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return toFacts((JSON.parse(output.slice(output.indexOf('{'))) as { rows: Row[] }).rows)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

function env(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing ${name}`)
  return value
}

// Comparing the hosted project with itself would report no drift, so insist.
const referenceUrl = env('SUPABASE_DB_URL')
if (!['127.0.0.1', 'localhost'].includes(new URL(referenceUrl).hostname)) {
  throw new Error('SUPABASE_DB_URL must be the local stack; it is the reference side')
}
const reference = await facts(referenceUrl)
const checked = process.argv.includes('--linked')
  ? linkedFacts()
  : await facts(env('HOSTED_DB_URL'))
const missing = [...reference].filter((f) => !checked.has(f))
const extra = [...checked].filter((f) => !reference.has(f))
for (const f of missing) console.log(`MISSING ${f}`)
for (const f of extra) console.log(`EXTRA   ${f}`)
const forbidden = [
  ...[...reference].filter((f) => FORBIDDEN.test(f)).map((f) => `reference ${f}`),
  ...[...checked].filter((f) => FORBIDDEN.test(f)).map((f) => `checked ${f}`),
]
for (const f of forbidden) console.log(`FORBIDDEN ${f}`)
console.log(
  `${reference.size} facts compared: ${missing.length} missing, ${extra.length} extra, ` +
    `${forbidden.length} forbidden`,
)
process.exit(missing.length || extra.length || forbidden.length ? 1 : 0)
