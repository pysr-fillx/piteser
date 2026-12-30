import { z } from 'zod'

export const awsRegion = z.string().regex(/^[a-z]{2,}(?:-[a-z0-9]+)+-\d+$/)
export const awsAccount = z.string().regex(/^\d{12}$/)
export const awsProfile = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_+=.@-]{0,127}$/)
export const awsKind = z.enum(['aws_api', 'aws_insight', 'aws_session', 'aws_alarm', 'aws_ecs'])
export type AwsKind = z.infer<typeof awsKind>
export const awsStreams = {
  management: 'CloudTrail',
  insight: 'CloudTrail Insights',
  active: 'Active sessions',
  history: 'Session history',
  alarms: 'CloudWatch alarms',
  ecs: 'ECS services',
} as const
export type AwsStream = keyof typeof awsStreams
export const awsDetails = z.object({
  service: z.string().min(1),
  action: z.string().min(1),
  status: z.string().optional(),
  resources: z.array(z.string()),
  readOnly: z.boolean().optional(),
  errorCode: z.string().optional(),
})
export type AwsDetails = z.infer<typeof awsDetails>
export const awsScope = z.string().regex(/^\d{12}@[a-z]{2,}(?:-[a-z0-9]+)+-\d+$/)
export const awsProgress = z.object({
  at: z.int().nonnegative(),
  status: z.enum(['polling', 'ok', 'denied', 'failed']),
  checked: z.int().nonnegative(),
})
