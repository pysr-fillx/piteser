/// <reference types="@prebuilt-tdlib/types" />
import { randomUUID } from 'node:crypto'
import type { Client } from 'tdl'
import type * as Td from 'tdlib-types'
import { normalizeAttachment } from '@piteser/core/file-check'
import { ScribeError, type TelegramFile } from './types.ts'

export function media(message: Td.message) {
  if (!message.can_be_saved) return
  const content = message.content
  let file: Td.file | undefined
  let name: string
  let type: string
  if (content._ === 'messagePhoto' && !content.has_spoiler && !content.is_secret) {
    file = content.photo?.sizes.toSorted((a, b) => b.photo.size - a.photo.size)[0]?.photo
    name = 'photo.jpg'
    type = 'image/jpeg'
  } else if (content._ === 'messageDocument') {
    file = content.document.document
    name = content.document.file_name
    type = content.document.mime_type
  } else return
  if (!file || file.id <= 0 || !file.size) return
  try {
    return {
      id: file.id,
      metadata: normalizeAttachment({ name, type, size: file.size }),
      caption: content.caption.text,
    }
  } catch {
    return
  }
}

const unavailable = () => new ScribeError('This Telegram attachment could not be downloaded.', 409)
type Bound = <T>(request: Promise<T>, timeout?: number) => Promise<T>

// Never read a path taken from an update. TDLib owns its local cache and
// receives approved uploads as generated data, with no user-supplied paths.
export class TelegramFiles {
  private readonly client: Client
  private readonly bounded: Bound
  private readonly sources = new Map<string, TelegramFile>()
  private readonly active = new Set<string>()
  private readonly downloading = new Set<number>()

  constructor(client: Client, bounded: Bound) {
    this.client = client
    this.bounded = bounded
  }

  async download(message: Td.message) {
    const asset = media(message)
    if (!asset || this.downloading.has(asset.id)) throw unavailable()
    const {
      id: file_id,
      metadata: { size },
    } = asset
    this.downloading.add(file_id)
    try {
      const file = await this.bounded(
        this.client.invoke({
          _: 'downloadFile',
          file_id,
          priority: 10,
          offset: 0,
          limit: size,
          synchronous: true,
        }),
        30000,
      )
      if (file.id !== file_id || file.size !== size || !file.local.is_downloading_completed)
        throw unavailable()
      const { data } = await this.bounded(
        this.client.invoke({ _: 'readFilePart', file_id, offset: 0, count: size }),
      )
      const bytes = Buffer.from(data, 'base64')
      if (bytes.length !== size) throw unavailable()
      return bytes
    } catch {
      await this.bounded(
        this.client.invoke({ _: 'cancelDownloadFile', file_id, only_if_pending: false }),
        3000,
      ).catch(() => {})
      throw unavailable()
    } finally {
      this.downloading.delete(file_id)
      await this.bounded(this.client.invoke({ _: 'deleteFile', file_id }), 3000).catch(() => {})
    }
  }

  prepare(file: TelegramFile) {
    const conversion = randomUUID()
    this.sources.set(conversion, file)
    const document: Td.inputDocument$Input = {
      _: 'inputDocument',
      disable_content_type_detection: true,
      document: {
        _: 'inputFileGenerated',
        original_path: file.name,
        expected_size: file.bytes.byteLength,
        conversion,
      },
    }
    return { document, clear: () => this.sources.delete(conversion) }
  }

  interrupt() {
    this.sources.clear()
    this.active.clear()
  }

  stop(id: string) {
    this.active.delete(id)
  }

  async generate({ conversion, generation_id, original_path }: Td.updateFileGenerationStart) {
    const source = this.sources.get(conversion)
    this.active.add(generation_id)
    try {
      // An unsolicited generation (including TDLib's URL conversion) never
      // causes a fetch or a filesystem operation in the process.
      if (!source || original_path !== source.name) throw unavailable()
      const bytes = Buffer.from(
        source.bytes.buffer,
        source.bytes.byteOffset,
        source.bytes.byteLength,
      )
      for (let offset = 0; offset < bytes.length; offset += 524288) {
        if (!this.active.has(generation_id) || this.sources.get(conversion) !== source)
          throw unavailable()
        await this.bounded(
          this.client.invoke({
            _: 'writeGeneratedFilePart',
            generation_id,
            offset,
            data: bytes.subarray(offset, offset + 524288).toString('base64'),
          }),
        )
      }
      if (!this.active.has(generation_id) || this.sources.get(conversion) !== source)
        throw unavailable()
      await this.bounded(this.client.invoke({ _: 'finishFileGeneration', generation_id }))
    } catch {
      if (this.active.has(generation_id))
        await this.bounded(
          this.client.invoke({
            _: 'finishFileGeneration',
            generation_id,
            error: { _: 'error', code: 400, message: 'File unavailable.' },
          }),
          3000,
        ).catch(() => {})
    } finally {
      this.active.delete(generation_id)
    }
  }
}
