import { domainPath } from '@piteser/core/operations'
import type { WorkRef } from '@piteser/core/operations/work'
import type { AutomationFocus } from '@piteser/core/operations/automations'
import { ArrowUpRight } from 'lucide-react'

type Destination =
  | { domain: 'work' | 'activity'; target: WorkRef }
  | { domain: 'automations'; target: AutomationFocus }
  | { domain: 'agents'; target: { id: string } }

// Context links leave the editor and any selected files alive. Copy only
// identity fields, even if a caller passes a larger record than the type.
export function OperationsLink({ domain, target, children }: Destination & { children: string }) {
  const params = new URLSearchParams()
  if ('kind' in target) params.set('kind', target.kind)
  if ('id' in target) params.set('id', target.id)
  return (
    <a href={domainPath(domain) + (params.size ? '?' + params : '')} className="inspect-work">
      {children}
      <ArrowUpRight aria-hidden />
    </a>
  )
}
