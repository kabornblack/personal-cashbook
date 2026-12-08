// Writes .env.local from the running local Supabase stack, without printing keys.
import { execSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'

if (existsSync('.env.local') && !process.argv.includes('--force')) {
  console.error('.env.local already exists. Pass --force to overwrite it.')
  process.exit(1)
}

const output = execSync('supabase status -o env', {
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'ignore'],
})
const status = new Map(
  [...output.matchAll(/^(\w+)="?(.*?)"?\r?$/gm)].map((m) => [m[1]!, m[2]!]),
)

function need(name: string): string {
  const value = status.get(name)
  if (!value) throw new Error(`supabase status did not report ${name}. Is the stack running?`)
  return value
}

writeFileSync(
  '.env.local',
  [
    `VITE_SUPABASE_URL=${need('API_URL')}`,
    `VITE_SUPABASE_ANON_KEY=${need('ANON_KEY')}`,
    `SUPABASE_SERVICE_ROLE_KEY=${need('SERVICE_ROLE_KEY')}`,
    `SUPABASE_DB_URL=${need('DB_URL')}`,
    '',
  ].join('\n'),
)
console.log('Wrote .env.local')
