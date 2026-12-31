import { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { runCheck, runResult } from '@piteser/core/runs'

// Only the launcher chooses the paths. Even on a later attempt never follow
// links, load an unbounded file or accept new paths from the model.
export function editableFile(path: string, limit = 32_768) {
  const stat = lstatSync(path)
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > limit ||
    realpathSync(path) !== resolve(path)
  )
    throw new Error('Choose a regular checkout file.')
  return readFileSync(path)
}

export type Selection = {
  path: string
  text: string
  create?: boolean
  section?: { prefix: string; suffix: string }
}

export function newFile(path: string) {
  const parent = dirname(resolve(path))
  if (realpathSync(parent) !== parent || lstatSync(path, { throwIfNoEntry: false }))
    throw new Error('Choose an absent file in a real directory.')
  return { path, text: '', create: true }
}

const patch = z.strictObject({
  summary: runResult.shape.summary,
  edits: z
    .array(
      z.strictObject({
        path: z.string(),
        before: z.string(),
        after: z.string(),
      }),
    )
    .max(24),
})

export function applyEdits(files: Selection[], answer: string) {
  const { summary, edits } = patch.parse(JSON.parse(answer))
  const updated = new Map<string, string>()
  for (const { path, before, after } of edits) {
    const file = files.find((f) => f.path === path)
    const source = updated.get(path) ?? file?.text
    const start = source?.indexOf(before) ?? -1
    if (
      source === undefined ||
      (!before && (!file?.create || source !== '' || !after)) ||
      start < 0 ||
      start !== source.lastIndexOf(before) ||
      after.includes('\0')
    )
      throw new Error('Invalid or ambiguous edit.')
    const next = source.slice(0, start) + after + source.slice(start + before.length)
    if (Buffer.byteLength(next) > 32768) throw new Error('Edit exceeds file limit.')
    updated.set(path, next)
  }
  // Validate the entire proposal before changing the first file. A rename
  // replaces an entry within the private checkout without writing through it.
  for (const file of files) {
    if (!updated.has(file.path)) continue
    if (file.create) {
      newFile(file.path)
      continue
    }
    const { prefix, suffix } = file.section ?? { prefix: '', suffix: '' }
    const next = prefix + updated.get(file.path)! + suffix
    if (
      Buffer.byteLength(next) > 256 * 1024 ||
      !editableFile(file.path, 256 * 1024).equals(Buffer.from(prefix + file.text + suffix))
    )
      throw new Error('The file changed during execution.')
    updated.set(file.path, next)
  }
  for (const [path, text] of updated) {
    if (files.find((f) => f.path === path)?.create) {
      writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
      continue
    }
    const temp = path + '.' + randomUUID()
    writeFileSync(temp, text, { flag: 'wx', mode: lstatSync(path).mode & 0o777 })
    renameSync(temp, path)
  }
  return summary
}

// Static checks can only attest to the selected files. Require a real,
// unambiguous location for every finding and keep source text out of Work.
const findings = z.strictObject({
  status: z.literal('passed'),
  evidence: z
    .array(
      z.strictObject({
        path: z.string(),
        excerpt: z.string().trim().min(1).max(500),
        reason: z.string().trim().min(1).max(100),
      }),
    )
    .min(1)
    .max(12),
})

export function verifyFiles(files: Selection[], answer: string, criteria: number) {
  const data: unknown = JSON.parse(answer)
  const issue = runCheck.safeParse(data)
  if (issue.success && issue.data.status !== 'passed') return issue.data
  const { evidence } = findings.parse(data)
  if (evidence.length !== criteria) throw new Error('Missing file evidence.')
  return runCheck.parse({
    status: 'passed',
    evidence: evidence.map(({ path, excerpt, reason }) => {
      const file = files.find((file) => file.path === path)
      const index = file?.text.indexOf(excerpt) ?? -1
      if (!file || index < 0 || index !== file.text.lastIndexOf(excerpt))
        throw new Error('Unverified location.')
      const line = ((file.section?.prefix ?? '') + file.text.slice(0, index)).split('\n').length
      return path + ':' + line + ' · ' + reason
    }),
  })
}
