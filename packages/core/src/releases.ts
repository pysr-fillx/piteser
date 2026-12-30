import { z } from 'zod'
import { projectKey } from './projects.ts'

export const releaseProject = projectKey.extract(['cashmine', 'fillx'])
export type ReleaseProject = z.infer<typeof releaseProject>
export type ReleaseRef = { id: number; tag: string; sha: string }
export type ProductionRelease = ReleaseRef & { body: string }

// Each model call gets exactly one of these inputs. A review includes the
// proposed text, never the writer's conversation or the original release.
export type ReleaseCopy = { product: string; highlights: string[]; post?: string }

// Only these fields can cross from the private delivery ledger to Operations.
export const announcementReceipt = z.strictObject({
  project: releaseProject,
  releaseId: z.int().positive(),
  tag: z
    .string()
    .max(80)
    .regex(/^v\d+(?:[._]\d+)+$/),
  attemptedAt: z.int().nonnegative(),
  status: z.enum(['posted', 'rejected', 'unknown', 'skipped', 'duplicate']),
})
export type AnnouncementReceipt = z.infer<typeof announcementReceipt>
