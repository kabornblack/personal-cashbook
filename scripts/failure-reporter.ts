// Writes every failed test, in full, to test-failures/<time>.txt. Unlike the
// terminal, the file is never overwritten by the next (passing) run, so a failure
// that will not repeat can still be read afterwards.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface Err {
  message?: string
  stack?: string
  diff?: string
  expected?: string
  actual?: string
}
interface FailedTest {
  fullName: string
  module: { moduleId: string }
  diagnostic(): { duration: number; retryCount: number } | undefined
  result(): { state: string; errors?: Err[] }
}
interface Module {
  children: { allTests(state?: string): Iterable<FailedTest> }
}

export default class FailureReporter {
  onTestRunEnd(modules: readonly Module[], unhandled: readonly Err[]) {
    const out: string[] = []
    for (const module of modules) {
      for (const test of module.children.allTests('failed')) {
        const info = test.diagnostic()
        out.push(
          `=== ${test.module.moduleId}\n=== ${test.fullName}\n` +
            `=== took ${Math.round(info?.duration ?? 0)} ms, retries ${info?.retryCount ?? 0}\n`,
        )
        for (const error of test.result().errors ?? []) {
          out.push(error.message ?? '(no message)')
          if (error.diff) out.push(`\n--- diff ---\n${error.diff}`)
          if (error.stack) out.push(`\n--- stack ---\n${error.stack}`)
          out.push('')
        }
      }
    }
    for (const error of unhandled) {
      out.push(`=== unhandled error\n${error.message ?? ''}\n${error.stack ?? ''}\n`)
    }
    if (!out.length) return
    mkdirSync('test-failures', { recursive: true })
    const file = join('test-failures', `${new Date().toISOString().replace(/[:.]/g, '-')}.txt`)
    writeFileSync(file, out.join('\n'))
    console.log(`\nFailure details written to ${file}`)
  }
}
