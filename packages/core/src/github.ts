import { z } from 'zod'

export const repositoryName = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/)
export const githubKind = z.enum([
  'pull_request',
  'issue',
  'review',
  'comment',
  'commit',
  'workflow',
  'deployment',
  'release',
  'branch',
  'tag',
])
export type GitHubKind = z.infer<typeof githubKind>

// Shared by the journal writer and the browser. Only normalized fields cross
// this boundary. Links are built from repository names and IDs, never API URLs.
export const githubDetails = z.object({
  action: z.string().min(1),
  number: z.int().positive().optional(),
  sha: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .optional(),
  ref: z.string().optional(),
  base: z.string().optional(),
  labels: z.array(z.string()).optional(),
  assignees: z.array(z.string()).optional(),
  environment: z.string().optional(),
  attempt: z.int().positive().optional(),
  path: z.string().optional(),
})
export type GitHubDetails = z.infer<typeof githubDetails>
