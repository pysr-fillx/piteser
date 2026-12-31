import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, ChevronRight, Copy } from 'lucide-react'
import manifest from '../../../../manifest.slack-personal.json'
import { Button } from '../components/ui/button.tsx'
import { PageTitle } from '../components/page-title.tsx'
import slack from '../slack.png'
import { useSlackStatus } from './api.ts'

export function SlackConnection() {
  const connection = useSlackStatus()
  return (
    <Link to="/" search={{ source: 'slack-personal' }} className="personal-link">
      <img width="30" height="30" src={slack} alt="" />
      <div>
        <strong>Slack Personal</strong>
        <p>Read channels, DMs and threads on paired devices. Optionally save searchable history.</p>
      </div>
      <span className="personal-action">
        {connection.isPending
          ? 'Checking…'
          : connection.isError
            ? 'Check connection'
            : connection.data.status === 'ready'
              ? 'Open chats'
              : 'Set up'}
        <ChevronRight size={15} />
      </span>
    </Link>
  )
}

export function SlackSetup({ connection }: { connection: ReturnType<typeof useSlackStatus> }) {
  const [copied, setCopied] = useState(false)
  const [manual, setManual] = useState(false)
  const json = JSON.stringify(manifest, null, 2)
  async function copy() {
    try {
      await navigator.clipboard.writeText(json)
      setCopied(true)
    } catch {
      setManual(true)
    }
  }
  return (
    <div className="workspace">
      <div className="page-head">
        <PageTitle title="Slack Personal" sample={false} />
      </div>
      {connection.isPending ? (
        <p role="status">Checking the connection…</p>
      ) : (
        <section className="personal-setup">
          <img width="34" height="34" src={slack} alt="" />
          {connection.isError ? (
            <h2>Couldn’t reach Slack Personal</h2>
          ) : connection.data.status === 'unpaired' ? (
            <>
              <h2>Open the paired workspace</h2>
              <p>
                Use your private HTTPS site to read Slack Personal. The local viewer has no access
                to your Slack account.
              </p>
            </>
          ) : (
            <>
              <h2>Connect your Slack account</h2>
              <p>
                All paired devices will be able to read your channels, DMs and threads. Personal
                messages stay out of the journal, Work and agent tools.
              </p>
              <ol>
                <li>
                  Create a separate app from this manifest in{' '}
                  <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer">
                    Slack apps <ArrowUpRight size={14} />
                  </a>
                  . It requests read access only. Leave your Piteser bot installed.
                  <div className="mt-2">
                    <Button size="small" onClick={() => void copy()}>
                      <Copy size={14} /> {copied ? 'Manifest copied' : 'Copy Slack manifest'}
                    </Button>
                    {manual && (
                      <textarea
                        className="w-full font-mono text-xs"
                        aria-label="Slack manifest"
                        readOnly
                        value={json}
                      />
                    )}
                  </div>
                </li>
                <li>
                  Install it as the configured owner. Under OAuth &amp; Permissions, save the User
                  OAuth Token as <code>SLACK_USER_TOKEN</code> in the listener’s private
                  environment.
                </li>
                <li>
                  Set <code>PITESER_SLACK_PERSONAL=on</code>. Check <code>SLACK_TEAM_ID</code> and{' '}
                  <code>SLACK_OWNER_ID</code>, run <code>npm run doctor</code> and restart the
                  listener.
                </li>
              </ol>
            </>
          )}
          <Button className="mt-4" onClick={() => void connection.refetch()}>
            Check connection
          </Button>
        </section>
      )}
    </div>
  )
}
