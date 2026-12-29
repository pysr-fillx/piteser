import { createTwoFilesPatch } from 'diff'
import { z } from 'zod'
import {
  boardTakeaway,
  type BoardComment,
  type ChatContext,
  type PatchWorkspace,
} from '@piteser/core'
import type { Models } from './index.ts'
import type { isolatedCheck } from './isolated-check.ts'
import { checkText, testFile } from './patch-workspaces.ts'

export type PatchTools = {
  load: (
    id: string,
    workspace: PatchWorkspace,
    signal: AbortSignal,
  ) => Promise<ReadonlyMap<string, string>>
  check: typeof isolatedCheck
}
type Result = Awaited<ReturnType<typeof isolatedCheck>>
const response = z.strictObject({
  finding: z.string().trim().min(1).max(300),
  evidence: z.string().trim().min(1).max(1600),
  edits: z
    .array(
      z.strictObject({
        file: z.string().max(200),
        before: z.string().max(16000),
        after: z.string().max(24000),
      }),
    )
    .max(12),
})

function applyEdits(
  workspace: PatchWorkspace,
  original: ReadonlyMap<string, string>,
  edits: z.infer<typeof response>['edits'],
) {
  const files = new Map(original)
  for (const { file, before, after } of edits) {
    const text = files.get(file)
    if (text === undefined || file.endsWith('.json') || file.endsWith('.jsonc') || before === after)
      throw new Error('Invalid edit')
    if (testFile.test(file)) {
      if (before) throw new Error('Original tests are immutable')
      files.set(file, text + '\n' + after)
    } else {
      if (!before || !text.includes(before) || text.indexOf(before) !== text.lastIndexOf(before))
        throw new Error('Ambiguous edit')
      files.set(
        file,
        text.replace(before, () => after),
      )
    }
  }
  let patch = ''
  for (const [name, text] of files) {
    const source = original.get(name)!
    if (source === text) continue
    if (!text.trim() || Buffer.byteLength(text) > 128 * 1024) throw new Error('Invalid size')
    checkText(text)
    const path = workspace.root ? workspace.root + '/' + name : name
    const change = createTwoFilesPatch(
      'a/' + path,
      'b/' + path,
      source,
      text,
      undefined,
      undefined,
      { timeout: 100, maxEditLength: 2000 },
    )
    if (!change || patch.length + change.length > 64000) throw new Error('Patch too large')
    patch += change
  }
  if (edits.length && !patch) throw new Error('Empty patch')
  return { files, patch }
}

function describe({ status, passed, failed }: Result) {
  if (status === 'unavailable') return 'Tests unavailable.'
  if (status === 'failed') return (failed ?? 0) + ' failed, ' + (passed ?? 0) + ' passed offline.'
  return passed + (passed === 1 ? ' test' : ' tests') + ' passed offline.'
}

export type Report = {
  body: string
  takeaway: string
  patch?: string
  handoff?: string
  patchCheck?: BoardComment['patchCheck']
  patchSource?: BoardComment['patchSource']
}

// This is a private build, never an instruction to the host. No model output
// controls the runner, repository, revision, file selection or command.
export async function preparePatch(
  workspace: PatchWorkspace,
  input: ChatContext,
  models: Models,
  tools: PatchTools,
  signal: AbortSignal,
): Promise<Report> {
  const source = workspace.repo + '@' + workspace.sha.slice(0, 10) + ' ' + (workspace.root || '/')
  const origin = { repo: workspace.repo, sha: workspace.sha, engineer: input.bot!.id }
  const files = await tools.load(input.bot!.id, workspace, signal).catch(() => undefined)
  signal.throwIfAborted()
  if (!files) {
    const takeaway = 'Source unavailable. Review the pinned revision and files.'
    return {
      takeaway,
      patchSource: origin,
      body: takeaway + '\n\n' + source + ' · No patch or tests.',
      handoff: takeaway,
    }
  }
  const baseline = await tools.check(files, signal)
  const patchSource = { ...origin, baseline }
  const reference = source + '\n\nBaseline · ' + describe(baseline)
  const visible = new Map(files)
  const heldOutTests: string[] = []
  for (const [file, text] of files) {
    if (!testFile.test(file)) continue
    try {
      checkText(text)
    } catch {
      visible.delete(file)
      heldOutTests.push(file)
    }
  }
  let retry: { issue: string; previous?: string } | undefined
  let prior: Report | undefined
  let priorFailures: number | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted()
    const prompt = JSON.stringify({
      brief: JSON.parse(input.prompt).post,
      source,
      files: Object.fromEntries(visible),
      heldOutTests,
      baseline,
      retry,
    })
    let answer = ''
    try {
      for await (const delta of models.generate(
        { ...input, runId: input.runId + ':patch:' + attempt, patchRequest: true, prompt },
        signal,
      )) {
        signal.throwIfAborted()
        answer += delta
        if (answer.length > 60000) break
      }
    } catch (error) {
      signal.throwIfAborted()
      if (prior) return prior
      throw error
    }
    signal.throwIfAborted()
    let draft
    try {
      if (answer.length > 60000) throw new Error('Output too long')
      const { finding, evidence, edits } = response.parse(
        JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')),
      )
      checkText(finding + '\n' + evidence)
      if (edits.some((edit) => !visible.has(edit.file))) throw new Error('File not shared')
      draft = { finding, evidence, ...applyEdits(workspace, files, edits) }
    } catch {
      retry = {
        issue:
          'Invalid proposal. Use the exact JSON schema and unique original text. Never change existing tests or configuration.',
      }
      continue
    }
    const { finding, evidence, patch } = draft
    if (!patch) {
      const conclusion = prior ? 'Draft withdrawn after failed verification.' : 'No patch proposed.'
      return {
        takeaway: boardTakeaway(finding),
        patchSource,
        body: [finding, evidence, reference, conclusion].join('\n\n'),
        handoff: reference + '\n' + conclusion,
      }
    }
    const result = await tools.check(draft.files, signal)
    signal.throwIfAborted()
    const reduced =
      result.status === 'passed' &&
      (result.passed ?? 0) < (baseline.passed ?? 0) + (baseline.failed ?? 0)
    const takeaway = reduced
      ? 'Draft needs review. Fewer tests ran.'
      : (result.status === 'passed' ? 'Draft ready. ' : 'Draft needs review. ') + describe(result)
    const checks = [
      reference,
      'Draft tests · ' + describe(result),
      ...(reduced ? ['Fewer tests ran. Review coverage.'] : []),
      'Private draft only. No change published.',
    ].join('\n\n')
    const report = {
      takeaway,
      body: [finding, evidence, checks].join('\n\n'),
      handoff: checks,
      patch,
      patchSource,
      patchCheck: {
        repo: workspace.repo,
        sha: workspace.sha,
        baseline,
        draft: result,
        reduced,
        attempt: attempt + 1,
      },
    }
    if (!reduced && result.status !== 'failed') return report
    if (!prior || (result.failed ?? Infinity) < (priorFailures ?? Infinity)) {
      prior = report
      priorFailures = result.failed
    }
    retry = {
      issue: takeaway + ' Inspect your edits and correct them against the original tests.',
      previous: answer,
    }
  }
  const takeaway = 'No valid patch. Review the file selection and retry.'
  return prior ?? { takeaway, body: takeaway + '\n\n' + reference, handoff: takeaway, patchSource }
}
