import { strict as assert } from 'node:assert'
import { readdir } from 'node:fs/promises'
import { replay, type Scenario } from './harness.ts'

process.env.TZ = 'UTC'
const names = process.argv.slice(2)
const browser = names[0] === '--browser'
if (browser) names.shift()
const folder = new URL(browser ? './browser/' : './scenarios/', import.meta.url)
const seed = Number(process.env.PITESER_SIM_SEED ?? '42')
const repeats = Number(process.env.PITESER_SIM_REPLAYS ?? '2')
assert.ok(Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff, 'Expected a 32-bit seed')
assert.ok(Number.isSafeInteger(repeats) && repeats >= 2, 'At least two replays are required')
const files = (await readdir(folder)).filter((file) => file.endsWith('.ts')).sort()
// A replay owns the process clock and transport. Partition whole scenarios by
// sorted file position so every seed and repeat stays in the same process.
let selected = files
if (names[0]?.startsWith('--shard')) {
  const shard = /^--shard=(\d+)\/(\d+)$/.exec(names.shift()!)
  const index = Number(shard?.[1])
  const count = Number(shard?.[2])
  assert.ok(
    !names.length && index >= 1 && index <= count && count <= files.length,
    'Use --shard=1/3 without scenario names. Each shard must contain a scenario.',
  )
  selected = files.filter((_, position) => position % count === index - 1)
}
const scenarios: Scenario[] = []
for (const file of selected) {
  const entry: Scenario = (await import(new URL(file, folder).href)).default
  if (!names.length || names.includes(entry.name)) scenarios.push(entry)
}
assert.ok(scenarios.length, 'No matching simulation')
for (const name of names)
  assert.ok(
    scenarios.some((s) => s.name === name),
    'Unknown simulation ' + name,
  )
for (const script of scenarios) {
  console.log('Simulate ' + script.name + ' · seed ' + seed)
  const expected = await replay(script, seed)
  for (let repetition = 1; repetition < repeats; repetition++) {
    const observed = await replay(script, seed)
    assert.deepEqual(observed, expected, script.name + ' diverged on replay ' + (repetition + 1))
  }
  console.log('  ' + expected.length + ' observations · ' + repeats + ' identical runs')
}
