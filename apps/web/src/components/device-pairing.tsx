import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'
import { LogOut } from 'lucide-react'
import { z } from 'zod'
import mark from '../mark.svg'
import { Button } from './ui/button.tsx'
import { SidebarMenuButton, SidebarMenuItem } from './ui/sidebar.tsx'

const status = z.object({ required: z.boolean(), paired: z.boolean() })
const session = {
  queryKey: ['session'],
  retry: false,
  async queryFn() {
    const result = await fetch('/api/session', {
      headers: { 'x-piteser': 'messages' },
      cache: 'no-store',
      redirect: 'error',
    })
    if (!result.ok) throw new Error('Connection unavailable')
    return status.parse(await result.json())
  },
}

export function DevicePairing({ children }: { children: ReactNode }) {
  const connection = useQuery(session)
  const [code, setCode] = useState('')
  const submit = useMutation({
    async mutationFn() {
      const response = await fetch('/api/session', {
        method: 'POST',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-piteser': 'messages' },
        body: JSON.stringify({ code }),
      })
      if (!response.ok) throw new Error('Pairing failed')
    },
    onSuccess() {
      setCode('')
      void connection.refetch()
    },
  })
  if (connection.isPending) return null
  if (connection.data && (!connection.data.required || connection.data.paired)) return children
  return (
    <main className="grid min-h-dvh place-items-center p-5">
      <div className="w-full max-w-xs">
        <div className="mb-6 flex items-center gap-2 font-semibold">
          <img src={mark} alt="" width="24" height="24" />
          Piteser
        </div>
        {connection.isError ? (
          <>
            <h1>Couldn’t reach Piteser</h1>
            <Button className="mt-4" onClick={() => void connection.refetch()}>
              Try again
            </Button>
          </>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              if (!submit.isPending) submit.mutate()
            }}
          >
            <h1>Pair this device</h1>
            <p className="text-sm text-muted">
              Enter the one-time code from the Piteser host. It expires after five minutes.
            </p>
            <input
              aria-label="Pairing code"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              className="rounded-md border border-line bg-panel px-3 py-2 font-mono text-base uppercase"
              placeholder="XXXX-XXXX-XXXX"
              required
              maxLength={32}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            {submit.isError && (
              <p role="alert">Couldn’t pair this device. Check the code or request a new one.</p>
            )}
            <Button type="submit" variant="solid" disabled={!code.trim() || submit.isPending}>
              Pair device
            </Button>
          </form>
        )}
      </div>
    </main>
  )
}

export function DisconnectDevice() {
  const client = useQueryClient()
  const connection = useQuery({ ...session, staleTime: Infinity })
  const disconnect = useMutation({
    async mutationFn() {
      const response = await fetch('/api/session', {
        method: 'DELETE',
        headers: { 'x-piteser': 'messages' },
        redirect: 'error',
      })
      if (!response.ok) throw new Error('Could not sign out')
    },
    onSuccess() {
      client.clear()
      window.location.reload()
    },
  })
  if (!connection.data?.required) return null
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        tooltip="Sign out"
        disabled={disconnect.isPending}
        onClick={() => disconnect.mutate()}
      >
        <LogOut size={16} />
        <span>Sign out</span>
      </SidebarMenuButton>
      {disconnect.isError && <p role="alert">Sign out failed. Try again.</p>}
    </SidebarMenuItem>
  )
}
