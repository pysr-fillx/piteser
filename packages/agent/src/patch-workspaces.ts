import { lstatSync, readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { patchWorkspace, type PatchWorkspace } from '@piteser/core'
import { z } from 'zod'
import { supportedFile } from './isolated-check.ts'
import { git, safeSpecialistPath, type Project, type SearchResult } from './project-search.ts'

export const testFile = /(?:^|[./])(?:spec|test)\.[cm]?[jt]s$/
const observation = z.strictObject({
  service: z
    .string()
    .regex(/^[a-z][a-z0-9-]{1,62}$/)
    .refine(safeSpecialistPath),
  date: z.iso.date(),
  event: z.enum([
    'deployment verified',
    'manual delivery verified',
    'scheduled delivery verified',
    'scheduled delivery disabled',
    'schedule verified',
  ]),
  channel: z.enum(['Slack', 'Google Chat', 'Telegram']).optional(),
  nextRun: z.iso.datetime().optional(),
})
const settings = z
  .array(
    patchWorkspace.extend({
      observations: z.array(observation).max(8).default([]),
    }),
  )
  .max(12)
const relative = (folder: string, file: string) => (folder ? folder + '/' + file : file)

// These files must have been reviewed by the operator for source sharing.
// Fail closed on common credential markers even in a reviewed snapshot.
export function checkText(value: string) {
  if (
    /[\0\uFFFD]|-----BEGIN [\w ]*PRIVATE KEY-----|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:xox[a-z]-|gh[a-z]_|github_pat_|sk-)[\w-]{12,}|hooks\.slack\.com\/services\/\w+\/|chat\.googleapis\.com\/[^\s]+[?&]key=|(?:password|token|secret|api[_-]?key)\s*['"]?\s*[:=]\s*['"][^'"\s]{8,}['"]/i.test(
      value,
    )
  )
    throw new Error('Unsupported source')
}

export function loadWorkspaces(file: string, projects: Project[]) {
  const scopes = new Map<string, PatchWorkspace[]>()
  const history = new Map<string, z.infer<typeof observation>[]>()
  try {
    const info = lstatSync(file)
    if (!info.isFile() || info.size > 32768 || info.mode & 0o077 || info.uid !== process.getuid?.())
      throw new Error()
    for (const { observations, ...target } of settings.parse(
      JSON.parse(readFileSync(file, 'utf8')),
    )) {
      if (
        !projects.some((p) => p.repo === target.repo) ||
        !target.files.some((file) => testFile.test(file)) ||
        new Set(target.files).size !== target.files.length ||
        !target.files.every((file) => supportedFile(relative(target.root, file)))
      )
        throw new Error()
      const id = /^Cashmine-ai\//i.test(target.repo)
        ? 'cashmine-engineer'
        : /^FillX-io\//i.test(target.repo)
          ? 'fillx-engineer'
          : undefined
      if (!id) throw new Error()
      scopes.set(id, [...(scopes.get(id) ?? []), target])
      for (const item of observations) {
        const key = [target.repo, target.sha, item.service].join('@')
        history.set(key, [...(history.get(key) ?? []), item])
      }
    }
  } catch (e) {
    scopes.clear()
    history.clear()
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn(
        'Private patching disabled. Check specialist-workspaces.json and its permissions.',
      )
  }
  return {
    scopes,
    // Historical confirmations can supplement a matching code trace. Never
    // attach a receipt to an unrelated request or a different source revision.
    observations(git: SearchResult) {
      const records = git.traces?.flatMap(
        ({ repo, sha, service }) =>
          history
            .get([repo, sha, service].join('@'))
            ?.map((record) => ({ repo, sha, ...record })) ?? [],
      )
      return records?.length ? records : undefined
    },
    async load(this: void, id: string, target: PatchWorkspace, signal: AbortSignal) {
      if (!scopes.get(id)?.some((entry) => isDeepStrictEqual(entry, target)))
        throw new Error('Unknown workspace')
      // Pin both file selection and content. If an approved ref has moved
      // since review, refuse it instead of sending a different revision.
      for (const project of projects) {
        if (project.repo !== target.repo) continue
        const { path, ref = 'HEAD' } = project
        const commit = await git(
          path,
          ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
          signal,
        ).catch(() => '')
        signal.throwIfAborted()
        if (commit.trim() !== target.sha) continue
        const paths = target.files.map((file) => relative(target.root, file))
        const tree = await git(path, ['ls-tree', '-z', target.sha, '--', ...paths], signal)
        const entries = new Map<string, string>()
        for (const item of tree.split('\0')) {
          const match = /^100(?:644|755) blob ([a-f0-9]+)\t(.+)$/.exec(item)
          if (match) entries.set(match[2]!, match[1]!)
        }
        const files = new Map<string, string>()
        let bytes = 0
        for (const name of target.files) {
          const blob = entries.get(relative(target.root, name))
          if (!blob) throw new Error('Missing regular file')
          const source = await git(path, ['cat-file', 'blob', blob], signal, '', 128 * 1024)
          bytes += Buffer.byteLength(source)
          if (bytes > 192 * 1024) throw new Error('Source too large')
          // Test fixtures may deliberately include invalid credentials. Check
          // them before model input separately and keep those tests offline.
          if (!testFile.test(name)) checkText(source)
          files.set(name, source)
        }
        return files
      }
      throw new Error('Unavailable revision')
    },
  }
}
