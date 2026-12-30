import { z } from 'zod'

export const sampleAgent = z.enum(['workflow', 'thread'])
export const agent = z.enum(['investigator', ...sampleAgent.options])
export type Agent = z.infer<typeof agent>

export const agents = {
  investigator: {
    name: 'Deployment investigator',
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
