import { z } from 'zod'
import { workAgentId, workAgents } from '@piteser/core/participation'

export const sampleAgent = z.enum(['workflow', 'thread'])
export const agent = z.enum(['investigator', ...sampleAgent.options])
export type Agent = z.infer<typeof agent>
// Directory selection includes Work roles. Only operations agents can run investigations.
export const directoryAgent = agent.or(workAgentId)
export type DirectoryAgent = z.infer<typeof directoryAgent>

export const agents = {
  investigator: {
    name: workAgents.investigator.name,
    question: 'Why did the staging deployment fail?',
  },
  workflow: {
    name: 'Workflow reviewer',
    question: 'Which step failed in the latest workflow run?',
  },
  thread: {
    name: 'Thread summarizer',
    question: 'What does the design team want reviewed?',
  },
}
