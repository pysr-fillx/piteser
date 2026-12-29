import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Camera, Download, FileText, Files, LoaderCircle, Paperclip, Share, X } from 'lucide-react'
import {
  attachmentLimits,
  attachmentTypes,
  type Attachment,
  type AttachmentType,
} from '@piteser/core'
import { Button, Panel, cn } from '@piteser/ui'
import { ios, standalone } from './device.ts'
import {
  checkFiles,
  formats,
  readFile,
  saveFile,
  sizeLabel,
  uploadFiles,
  type FileInfo,
  type ReviewedFile,
} from './file-transfer.ts'
import './attachments.css'

// Keep File objects in memory, scoped to a draft. They never enter ordinary
// text drafts, OTA restore, browser storage or a query cache.
export function useFiles(
  key: string,
  allowed: readonly AttachmentType[] = attachmentTypes,
  limit: number = attachmentLimits.count,
  route = '',
  onEdit?: () => void,
) {
  const [drafts, set] = useState<Record<string, File[]>>({})
  const [error, report] = useState('')
  const [busy, working] = useState(false)
  const controller = useRef<AbortController | null>(null)
  const files = drafts[key] ?? []
  const unsupported = files.some((file) => !allowed.some((type) => type === file.type))
  const pending = busy || Object.values(drafts).some((items) => items.length > 0)
  useEffect(() => {
    if (!pending) return
    const prevent = (event: Event) => event.preventDefault()
    window.addEventListener('piteser:before-update', prevent)
    return () => window.removeEventListener('piteser:before-update', prevent)
  }, [pending])
  useEffect(() => {
    working(false)
    report('')
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [key, route])
  function forget(id = key) {
    set((previous) => {
      const next = { ...previous }
      delete next[id]
      return next
    })
    if (id === key) report('')
  }
  // A room or bot may have been removed on another paired device. Release
  // orphaned File objects so a hidden draft cannot block an app update.
  const retain = useCallback((ids: Set<string>) => {
    set((previous) => {
      const removed = Object.keys(previous).filter((id) => !ids.has(id))
      if (!removed.length) return previous
      const next = { ...previous }
      for (const id of removed) delete next[id]
      return next
    })
  }, [])
  function change(selected: File[]) {
    if (busy) return
    onEdit?.()
    if (!selected.length) {
      forget()
      return
    }
    set((previous) => ({ ...previous, [key]: selected }))
    report('')
  }
  function add(batch: File[]) {
    if (!batch.length || busy) return
    try {
      change(checkFiles([...files, ...batch], allowed, limit))
    } catch (error) {
      report(error instanceof Error ? error.message : 'Could not read the selection.')
    }
  }
  async function upload() {
    if (unsupported || controller.current) return
    const operation = new AbortController()
    controller.current = operation
    working(true)
    report('')
    try {
      return await uploadFiles(files, operation.signal)
    } catch (error) {
      if (!operation.signal.aborted)
        report(error instanceof Error ? error.message : 'Upload failed.')
    } finally {
      if (controller.current === operation) {
        controller.current = null
        working(false)
      }
    }
  }
  return {
    files,
    drafts,
    allowed,
    limit,
    busy,
    unsupported,
    error,
    add,
    forget,
    move: (from: string, to: string) => {
      set((previous) => {
        const incoming = previous[from]
        if (!incoming?.length || previous[to]?.length || from === to) return previous
        const next = { ...previous, [to]: incoming }
        delete next[from]
        return next
      })
    },
    restore: () => {
      if (files.length)
        set((previous) => (previous[key]?.length ? previous : { ...previous, [key]: files }))
    },
    retain,
    upload,
    remove: (index: number) => change(files.filter((_, i) => i !== index)),
    dismiss: () => report(''),
  }
}
export type FileDraft = ReturnType<typeof useFiles>

function LocalImage({ file, large = false }: { file: File; large?: boolean }) {
  const [url, set] = useState('')
  useEffect(() => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') set(reader.result)
    }
    reader.readAsDataURL(file)
    return () => reader.abort()
  }, [file])
  return url ? (
    <img
      src={url}
      alt={large ? file.name : ''}
      className={
        large ? 'max-h-[55dvh] w-full rounded-xl object-contain' : 'size-full object-cover'
      }
    />
  ) : null
}

function PreviewButton({ file }: { file: File }) {
  const [open, show] = useState(false)
  const [text, read] = useState('')
  const image = file.type.startsWith('image/')
  useEffect(() => {
    if (!open || image) return
    let active = true
    file
      .text()
      .then((value) => {
        if (active) read(value)
      })
      .catch(() => {
        if (active) read('Preview unavailable.')
      })
    return () => {
      active = false
    }
  }, [open, file, image])
  if (!image && !file.type.startsWith('text/'))
    return <FileText className="size-5 text-muted-foreground" />
  return (
    <>
      <button
        type="button"
        className="grid size-full place-items-center"
        aria-label={'Preview ' + file.name}
        onClick={() => show(true)}
      >
        {image ? <LocalImage file={file} /> : <FileText className="size-5 text-muted-foreground" />}
      </button>
      {open && (
        <Panel
          title="File preview"
          close={() => {
            show(false)
            read('')
          }}
        >
          <p className="mb-3 break-all text-sm font-medium">{file.name}</p>
          {image ? (
            <LocalImage file={file} large />
          ) : (
            <pre
              dir="auto"
              className="max-h-[55dvh] overflow-auto rounded-xl bg-secondary p-3 text-sm whitespace-pre-wrap"
            >
              {text}
            </pre>
          )}
        </Panel>
      )}
    </>
  )
}

function FileLabel({
  file,
  children,
  exact = false,
}: {
  file: Pick<FileInfo, 'name' | 'size'> & { type: string }
  children?: ReactNode
  exact?: boolean
}) {
  return (
    <>
      <span className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-lg bg-secondary">
        {children ?? <FileText className="size-5 text-muted-foreground" />}
      </span>
      <span className="min-w-0 flex-1 text-left">
        <bdi className={cn('block text-sm font-medium', exact ? 'break-all' : 'truncate')}>
          {file.name}
        </bdi>
        <span className="block text-xs text-muted-foreground">
          {formats[file.type as AttachmentType]} ·{' '}
          {exact ? file.size + ' bytes' : sizeLabel(file.size)}
        </span>
      </span>
    </>
  )
}

export function FileButton({
  draft,
  disabled,
  expanded = false,
  switchModel,
}: {
  draft: FileDraft
  disabled?: boolean
  expanded?: boolean
  switchModel?: () => void
}) {
  const [picking, show] = useState(false)
  const { files, allowed, limit } = draft
  const label = limit === 1 ? 'Attach file' : 'Attach files'
  const choose = (photos: boolean) => (
    <label className="relative flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border px-4 text-sm font-medium hover:bg-secondary focus-within:ring">
      {photos ? <Camera className="size-5" /> : <Files className="size-5" />}
      {photos ? 'Choose photos' : 'Choose files'}
      <input
        type="file"
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        accept={
          photos
            ? 'image/*'
            : allowed
                .map((type) => (type === 'text/markdown' ? type + ',.md,.markdown' : type))
                .join(',')
        }
        multiple={limit - files.length > 1}
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? [])
          if (!selected.length) return
          draft.add(selected)
          show(false)
        }}
      />
    </label>
  )
  return (
    <>
      <Button
        type="button"
        variant={expanded ? 'outline' : 'ghost'}
        size={expanded ? 'default' : 'icon'}
        aria-label={label}
        title={label}
        className="h-11"
        disabled={disabled || draft.busy || files.length >= limit}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => show(true)}
      >
        <Paperclip className="size-[19px]" />
        {expanded && label}
      </Button>
      {picking && (
        <Panel title={label} close={() => show(false)}>
          <div className="space-y-3">
            {allowed.length ? (
              <>
                {allowed.some((type) => type.startsWith('image/')) && choose(true)}
                {choose(false)}
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {allowed.map((type) => formats[type]).join(', ')}. Up to 8 MiB each, 128 KiB for
                  text.
                  {limit > 1 && ' Up to four files and 16 MiB in total.'}
                </p>
              </>
            ) : (
              <p className="text-sm leading-relaxed">This model does not accept files.</p>
            )}
            {switchModel && (
              <Button
                variant="outline"
                className="h-11 w-full"
                onClick={() => {
                  show(false)
                  switchModel()
                }}
              >
                Choose a model
              </Button>
            )}
          </div>
        </Panel>
      )}
    </>
  )
}

export function SelectedFiles({ draft, disabled }: { draft: FileDraft; disabled?: boolean }) {
  const { files, busy, unsupported, error } = draft
  if (!files.length && !error) return null
  return (
    <section className="chosen-files min-w-0 space-y-1" aria-label="Selected files">
      {files.length > 0 && (
        <div className="flex gap-2 overflow-x-auto overscroll-contain pb-1">
          {files.map((file, i) => (
            <div
              key={file.name + i}
              className="flex w-56 max-w-full shrink-0 items-center gap-2 rounded-2xl border py-1 pr-1 pl-2"
            >
              <FileLabel file={file}>
                <PreviewButton file={file} />
              </FileLabel>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                disabled={disabled || busy}
                aria-label={'Remove ' + file.name}
                onClick={() => draft.remove(i)}
              >
                <X />
              </Button>
            </div>
          ))}
        </div>
      )}
      {busy && (
        <p role="status" className="flex items-center gap-2 px-1 text-xs">
          <LoaderCircle className="size-4 animate-spin" />
          Uploading files…
        </p>
      )}
      {unsupported && (
        <p role="alert" className="px-1 text-sm text-destructive">
          Choose a compatible model or remove unsupported files.
        </p>
      )}
      {error && (
        <div role="alert" className="flex items-center gap-1 px-2 text-sm text-destructive">
          <p className="flex-1">{error}</p>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label="Dismiss file error"
            onClick={draft.dismiss}
          >
            <X />
          </Button>
        </div>
      )}
    </section>
  )
}

export function FileReview({ file, source }: { file: ReviewedFile; source: File }) {
  return (
    <section className="space-y-2 rounded-2xl border p-3">
      <div className="flex items-center gap-3">
        <FileLabel file={file} exact>
          <PreviewButton file={source} />
        </FileLabel>
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="min-h-11 cursor-pointer py-3 font-medium">
          Verify file · SHA-256
        </summary>
        <code className="break-all">{file.sha256}</code>
      </details>
    </section>
  )
}

// Home Screen web apps can open a download in a native viewer with no way
// back. Use a separate gesture after fetching, while user activation is fresh.
export function ExportFile({ file, close }: { file: File; close: () => void }) {
  const [sharing, setSharing] = useState(false)
  const [failed, setFailed] = useState(false)
  const supported = typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] })
  async function share() {
    if (sharing || !supported) return
    setSharing(true)
    try {
      await navigator.share({ files: [file] })
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        setSharing(false)
        setFailed(true)
        return
      }
    }
    close()
  }
  return (
    <Panel title="Save file" close={close}>
      <div className="space-y-4">
        <div className="flex items-center gap-3 rounded-2xl border p-3">
          <FileLabel file={file} exact />
        </div>
        {supported ? (
          <>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {file.type.startsWith('image/') ? (
                <>
                  Choose <strong>Save Image</strong> or <strong>Save to Files</strong>. Tap{' '}
                  <strong>View More</strong> if needed.
                </>
              ) : (
                <>
                  Choose <strong>Save to Files</strong> in the share sheet to keep a copy on your
                  device.
                </>
              )}
            </p>
            {failed && (
              <p role="alert" className="text-sm text-destructive">
                Couldn’t open the share sheet. Try again or close this file.
              </p>
            )}
            <Button className="h-11 w-full" disabled={sharing} onClick={() => void share()}>
              <Share />
              Save or share…
            </Button>
          </>
        ) : (
          <p role="status" className="text-sm leading-relaxed">
            This device can’t share this file from the Home Screen. Download it in a paired browser
            instead.
          </p>
        )}
      </div>
    </Panel>
  )
}

export function DownloadFile({
  file,
  source,
  fail,
  disabled,
  preview,
}: {
  file: FileInfo
  source: string | ((signal: AbortSignal) => Promise<Response>)
  fail?: (error: unknown) => void
  disabled?: boolean
  preview?: string
}) {
  const [open, show] = useState(false)
  const [ready, prepare] = useState<File>()
  const [pending, wait] = useState(false)
  const [failed, report] = useState(false)
  const active = useRef<AbortController | undefined>(undefined)
  const home = ios && standalone()
  useEffect(() => () => active.current?.abort(), [])
  async function download() {
    if (active.current || disabled) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    wait(true)
    report(false)
    try {
      const response =
        typeof source === 'string'
          ? await fetch(source, {
              cache: 'no-store',
              credentials: 'same-origin',
              referrerPolicy: 'no-referrer',
              redirect: 'error',
              signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
            })
          : await source(signal)
      const data = await readFile(response, file, signal)
      if (home) prepare(data)
      else saveFile(data)
    } catch (error) {
      if (signal.aborted) return
      if (fail) fail(error)
      else report(true)
    } finally {
      active.current = undefined
      if (!signal.aborted) wait(false)
    }
  }
  const label = 'Download ' + file.name
  const icon = <Download className="size-[18px]" />
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-2xl border px-2 py-1.5">
      <FileLabel file={file}>
        {preview ? (
          <button
            type="button"
            className="size-full"
            aria-label={'Preview ' + file.name}
            onClick={() => show(true)}
          >
            <img alt="" className="size-full object-cover" src={preview} />
          </button>
        ) : null}
      </FileLabel>
      {typeof source === 'string' && !home ? (
        <a
          className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-secondary"
          href={source}
          aria-label={label}
          download={file.name}
        >
          {icon}
        </a>
      ) : (
        <Button
          size="icon"
          variant="ghost"
          aria-label={label}
          aria-busy={pending}
          disabled={pending || disabled}
          onClick={() => void download()}
        >
          {pending ? <LoaderCircle className="animate-spin" /> : icon}
        </Button>
      )}
      {ready && <ExportFile file={ready} close={() => prepare(undefined)} />}
      {failed && (
        <Panel title="Save file" close={() => report(false)}>
          <p role="alert" className="text-sm">
            File unavailable. Check your connection and access, then try again.
          </p>
        </Panel>
      )}
      {open && preview && (
        <Panel title="Image preview" close={() => show(false)}>
          <img
            className="max-h-[55dvh] w-full rounded-xl object-contain"
            alt={file.name}
            src={preview}
          />
          <p className="mt-3 break-all text-sm">{file.name}</p>
        </Panel>
      )}
    </div>
  )
}

export function Attachments({ items }: { items: Attachment[] | undefined }) {
  if (!items?.length) return null
  return (
    <div className="grid min-w-0 gap-2">
      {items.map((file) => {
        const url = '/api/attachments/' + encodeURIComponent(file.id)
        return (
          <DownloadFile
            key={file.id}
            file={file}
            source={url}
            {...(file.type.startsWith('image/') ? { preview: url + '?inline=1' } : {})}
          />
        )
      })}
    </div>
  )
}
