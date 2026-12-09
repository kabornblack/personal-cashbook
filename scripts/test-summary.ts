// Turns Vitest's JSON report into GitHub annotations, which can be read on the
// run page and through the public API without signing in to see the logs.
// usage: node scripts/test-summary.ts <report.json>
import { readFileSync } from 'node:fs'
import { relative } from 'node:path'

interface Report {
  numTotalTests: number
  numPassedTests: number
  numFailedTests: number
  numPendingTests: number
  testResults: Array<{ name: string; assertionResults: Array<{ status: string }> }>
}

const report = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Report
const files = report.testResults.map((file) => {
  const passed = file.assertionResults.filter((t) => t.status === 'passed').length
  const name = relative(process.cwd(), file.name).replaceAll('\\', '/')
  return `${name} ${passed}/${file.assertionResults.length}`
})

console.log(
  `::notice title=Test totals::${report.numPassedTests} passed, ${report.numFailedTests} failed, ` +
    `${report.numPendingTests} skipped, of ${report.numTotalTests} in ${files.length} files`,
)
// One annotation, with line breaks as GitHub's workflow commands spell them.
console.log(`::notice title=Passed per file::${files.sort().join('%0A')}`)
