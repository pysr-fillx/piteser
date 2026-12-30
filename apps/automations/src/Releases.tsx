import { projectNames } from '@piteser/core'
import type { AutomationDetail } from '@piteser/core/operations/automations'
import { Card, SourceIcon, WorkBadge } from '@piteser/dashboard'
import { Receipt, Receipts, Time, type Page } from './Receipts.tsx'

type Detail = Extract<AutomationDetail, { kind: 'release' }>

export function Releases({ detail, page }: { detail: Detail; page: Page }) {
  return (
    <>
      <Card className="grid gap-1 p-3">
        <h2 className="text-base font-semibold tracking-tight">
          {projectNames[detail.id]} releases on X
        </h2>
        <p className="text-sm text-muted-foreground">
          After production verification, Piteser drafts a post from release highlights and checks it
          against the notes. Only a receipt from X confirms publication.
        </p>
      </Card>
      <Receipts
        title="Release history"
        total={detail.total}
        page={page}
        empty="No releases recorded."
      >
        {detail.work.map((item) => (
          <Receipt
            key={item.id}
            marker={<SourceIcon source="release" />}
            work={{ kind: 'announcement', id: item.id }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">{item.title}</span>
              <WorkBadge status={item.status} />
            </div>
            <p>{item.detail}</p>
            <span className="text-xs text-muted-foreground">
              <Time at={item.updatedAt} />
            </span>
          </Receipt>
        ))}
      </Receipts>
    </>
  )
}
