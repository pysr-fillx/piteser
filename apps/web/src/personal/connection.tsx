import { useEffect, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, ChevronRight, Send } from 'lucide-react'
import { PageTitle } from '../components/page-title.tsx'
import { Button } from '../components/ui/button.tsx'
import { personal, type Status } from './api.ts'
import './personal.css'

export function PersonalConnection({ access }: { access: boolean }) {
  const [connection, setConnection] = useState<Status>()
  useEffect(() => {
    const controller = new AbortController()
    void personal<Status>('/status', undefined, controller.signal).then(setConnection, () =>
      setConnection({ status: 'unavailable', sample: false }),
    )
    return () => controller.abort()
  }, [])
  const state = connection?.status
  return (
    <Link to="/" search={{ source: 'personal' }} className="personal-link">
      <span className="personal-mark">
        <Send size={18} />
      </span>
      <div>
        <strong>Telegram Personal</strong>
        <p>
          {access
            ? 'Approve chats for paired devices. Share selected messages per request and review every send.'
            : 'Your account · Approved chats in Ingestion'}
        </p>
      </div>
      <span className="personal-action">
        {!state
          ? 'Checking…'
          : state === 'ready'
            ? access
              ? 'Manage chats'
              : 'Open chats'
            : state === 'unavailable'
              ? 'Check connection'
              : 'Set up'}{' '}
        <ChevronRight size={15} />
      </span>
    </Link>
  )
}

export function PersonalSetup({
  status,
  refresh,
}: {
  status: Status['status'] | undefined
  refresh: () => void
}) {
  return (
    <div className="workspace">
      <div className="page-head">
        <PageTitle title="Telegram Personal" sample={false} />
      </div>
      {status ? (
        <section className="personal-setup">
          <span className="personal-mark">
            <Send size={22} />
          </span>
          <h2>
            {status === 'unavailable'
              ? 'Check the Telegram connection'
              : status === 'unpaired'
                ? 'Open the paired workspace'
                : 'Connect your Telegram account'}
          </h2>
          <p>
            Choose which chats appear in Ingestion. Share selected messages with an agent only when
            authorized. Every send needs your review.
          </p>
          {status === 'unpaired' ? (
            <p>
              Use the private HTTPS workspace on your Piteser host. This local web server cannot
              access your Telegram account.
            </p>
          ) : (
            <ol>
              <li>
                Get your API ID and hash from{' '}
                <a href="https://my.telegram.org/apps" target="_blank" rel="noreferrer">
                  Telegram API development tools <ArrowUpRight size={14} />
                </a>
                .
              </li>
              <li>
                In a private terminal on the host, run <code>npm run telegram:login</code> from the
                active release. Enter your credentials only in that terminal.
              </li>
              <li>
                Set <code>PITESER_TDLIB=1</code> in the paired listener’s environment and restart
                the listener. Stop an existing personal client before signing in again.
              </li>
            </ol>
          )}
          <Button onClick={refresh}>Check connection</Button>
        </section>
      ) : (
        <p role="status">Checking the connection…</p>
      )}
    </div>
  )
}
