import { Buffer } from 'node:buffer'
import { TextDecoder } from 'node:util'
import { AttachmentError, normalizeAttachment } from '../src/file-info.ts'
import type { Attachment } from '../src/attachments.ts'

export { AttachmentError, normalizeAttachment }
type Description = Omit<Attachment, 'id'>
type Named = { name: string; type: string }

function dimensions(width: number, height: number) {
  return (
    width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 32_000_000
  )
}

function jpeg(bytes: Buffer) {
  if (
    bytes.length < 16 ||
    bytes.readUInt16BE() !== 0xffd8 ||
    bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
  )
    return false
  // Read segment lengths to the first scan. Never decode image pixels.
  let sized = false
  for (let i = 2; i + 4 < bytes.length;) {
    if (bytes[i++] !== 0xff) return false
    while (bytes[i] === 0xff) i++
    if (i + 3 >= bytes.length) return false
    const tag = bytes[i++]!
    const length = bytes.readUInt16BE(i)
    if (length < 2 || i + length > bytes.length - 2) return false
    if (tag === 0xda) return sized
    if (tag >= 0xc0 && tag <= 0xc3) {
      if (length < 8 || !dimensions(bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3)))
        return false
      sized = true
    }
    i += length
  }
  return false
}

function png(bytes: Buffer) {
  if (
    bytes.length < 57 ||
    bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
    !dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
  )
    return false
  let pixels = false
  for (let i = 33; i + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(i)
    const chunk = bytes.toString('latin1', i + 4, i + 8)
    i += length + 12
    if (chunk === 'IDAT' && length > 0) pixels = true
    if (chunk === 'IEND') return pixels && length === 0 && i === bytes.length
  }
  return false
}

function webp(bytes: Buffer) {
  if (
    bytes.length < 26 ||
    bytes.toString('latin1', 0, 4) !== 'RIFF' ||
    bytes.readUInt32LE(4) !== bytes.length - 8 ||
    bytes.toString('latin1', 8, 12) !== 'WEBP'
  )
    return false
  for (let i = 12; i + 8 <= bytes.length;) {
    const length = bytes.readUInt32LE(i + 4)
    const chunk = bytes.toString('latin1', i, i + 4)
    i += 8
    if (i + length > bytes.length) return false
    if (
      chunk === 'VP8X' &&
      (length < 10 || !dimensions(1 + bytes.readUIntLE(i + 4, 3), 1 + bytes.readUIntLE(i + 7, 3)))
    )
      return false
    if (chunk === 'VP8 ')
      return (
        length >= 10 &&
        bytes.readUIntBE(i + 3, 3) === 0x9d012a &&
        dimensions(bytes.readUInt16LE(i + 6) & 0x3fff, bytes.readUInt16LE(i + 8) & 0x3fff)
      )
    if (chunk === 'VP8L') {
      if (length < 5 || bytes[i] !== 0x2f) return false
      const bits = bytes.readUInt32LE(i + 1)
      return dimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
    }
    i += length + (length % 2)
  }
  return false
}

export function validateAttachment(input: Named & { bytes: Uint8Array }): Description {
  const metadata = normalizeAttachment({ ...input, size: input.bytes.byteLength })
  const bytes = Buffer.from(input.bytes.buffer, input.bytes.byteOffset, input.bytes.byteLength)
  let valid = false
  switch (metadata.type) {
    case 'image/png':
      valid = png(bytes)
      break
    case 'image/jpeg':
      valid = jpeg(bytes)
      break
    case 'image/webp':
      valid = webp(bytes)
      break
    case 'application/pdf':
      valid =
        /^%PDF-[12]\.\d/.test(bytes.toString('latin1', 0, 8)) &&
        /%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'))
      break
    default:
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
        valid = !/\p{Cc}/u.test(text.replace(/[\t\r\n]/g, ''))
      } catch {
        valid = false
      }
  }
  if (!valid)
    throw new AttachmentError('This file is damaged or does not match its file type.', 415)
  return metadata
}
