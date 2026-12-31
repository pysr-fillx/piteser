import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArrowLeft, Columns2, Plus, RefreshCw } from 'lucide-react'
import type { RequestFilter, WorkFilter } from '../../work-contract.ts'
import { Button } from '../components/ui/button.tsx'
import { useSidebar } from '../components/ui/sidebar.tsx'
import { PageTitle } from '../components/page-title.tsx'
import { useWorkItem, useWorkList, useRequestItem, useRequestList } from './data.ts'
import { Intake } from './intake.tsx'
import { WorkForm } from './forms.tsx'
import { WorkInspector } from './inspector.tsx'
import { WorkSidebar } from './sidebar.tsx'
import { RequestForm } from './request-forms.tsx'
import { RequestInspector } from './request-inspector.tsx'

export function WorkDashboard() {
  const { view } = useSearch({ from: '/work' })
  if (view === 'intake') return <Intake />
  return <Workspace key={view ?? 'work'} />
}

function Workspace() {
  const { view, id, section } = useSearch({ from: '/work' })
  const { isMobile } = useSidebar()
  const navigate = useNavigate()
  const client = useQueryClient()
  const [create, setCreate] = useState(false)
  const [text, setText] = useState('')
  const requestMode = view === 'requests'
  const title = requestMode ? 'Requests' : 'Work'
  const name = requestMode ? 'request' : 'work'
  const [filter, setFilter] = useState<WorkFilter>('all')
  const [requestFilter, setRequestFilter] = useState<RequestFilter>('all')
  const work = useWorkList(filter, requestMode ? '' : text.trim())
  const requests = useRequestList(requestFilter, requestMode ? text.trim() : '')
  const list = requestMode ? requests : work
  const page = list.data?.pages[0]
  const current = id ?? (isMobile ? undefined : page?.rows[0]?.id)
  const workItem = useWorkItem(
    requestMode ? undefined : current,
    section === 'discussion' || section === 'runs',
  )
  const requestItem = useRequestItem(requestMode ? current : undefined)
  const detail = requestMode ? requestItem : workItem
  const choose = (next?: number) =>
    void navigate({ to: '/work', search: { view, id: next, section }, replace: !!id })
  function change(q: string) {
    setText(q)
    if (id) choose()
  }
  const CreateForm = requestMode ? RequestForm : WorkForm
  function refresh() {
    void client.invalidateQueries({ queryKey: ['work'] })
  }
  const sidebar = (
    <WorkSidebar
      mobile={isMobile}
      text={text}
      work={work}
      requests={requests}
      requestMode={requestMode}
      filter={filter}
      requestFilter={requestFilter}
      onFilter={setFilter}
      onRequestFilter={setRequestFilter}
      current={current}
      onChange={change}
      onSelect={choose}
      onCreate={() => setCreate(true)}
    />
  )
  return (
    <div className={isMobile ? 'work-mobile' : 'source-layout work-layout'}>
      {!isMobile && sidebar}
      <div className="source-main">
        <div className="workspace work-page">
          <div className="page-head">
            <PageTitle title={title} sample={!!page?.sample} />
            <div className="tools">
              <Button
                size="icon"
                title={'Refresh ' + title.toLowerCase()}
                aria-label={'Refresh ' + title.toLowerCase()}
                disabled={list.isFetching}
                onClick={refresh}
              >
                <RefreshCw size={15} />
              </Button>
              <Button variant="solid" onClick={() => setCreate(true)}>
                <Plus size={16} />
                New {name}
              </Button>
            </div>
          </div>
          {list.isError && (
            <div className="notice" role="alert">
              Couldn’t load {title.toLowerCase()}.
              <Button size="small" onClick={refresh}>
                Try again
              </Button>
            </div>
          )}
          {isMobile && sidebar}
          {(!isMobile || id !== undefined) && (
            <section
              key={current}
              aria-label={requestMode ? 'Request details' : 'Work details'}
              className="work-inspector"
            >
              {isMobile && (
                <Button className="work-back" size="small" variant="ghost" onClick={() => choose()}>
                  <ArrowLeft size={15} />
                  Back to {title.toLowerCase()}
                </Button>
              )}
              {requestItem.data ? (
                <RequestInspector data={requestItem.data} />
              ) : workItem.data ? (
                <WorkInspector data={workItem.data} />
              ) : detail.isError ? (
                <div className="notice" role="alert">
                  Couldn’t load this item.
                  <Button size="small" onClick={() => choose()}>
                    Return to list
                  </Button>
                </div>
              ) : current || list.isPending ? (
                <p className="empty-list" role="status">
                  Loading {title.toLowerCase()}…
                </p>
              ) : (
                <div className="empty-list">
                  <Columns2 size={23} />
                  {list.isSuccess && !page?.rows.length
                    ? 'Create ' +
                      (requestMode ? 'a request' : 'work') +
                      ' or change the current view.'
                    : requestMode
                      ? 'Select a request to see its history.'
                      : 'Select work to see requests and history.'}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      {create && (
        <CreateForm
          onClose={() => setCreate(false)}
          onSaved={(newId) => {
            setCreate(false)
            setFilter('all')
            setRequestFilter('all')
            setText('')
            choose(newId)
          }}
        />
      )}
    </div>
  )
}
