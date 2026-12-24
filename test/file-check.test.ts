import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attachmentLimits } from '@piteser/core'
import { AttachmentError, normalizeAttachment, validateAttachment } from '@piteser/core/file-check'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const webp = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')

test('the browser and server agree on NFC, extensions, and byte limits', () => {
  assert.deepEqual(normalizeAttachment({ name: 'café.MD', type: 'TEXT/PLAIN', size: 4 }), {
    name: 'café.MD',
    type: 'text/markdown',
    size: 4,
  })
  assert.equal(normalizeAttachment({ name: 'list.csv', type: '', size: 8 }).type, 'text/csv')
  for (const name of [
    '',
    'a',
    '../a.txt',
    'a\\b.txt',
    'a/b.txt',
    'a\n.txt',
    ' a.txt',
    'a.txt ',
    'x\u202e.txt',
    'x\u0000.txt',
    'x'.repeat(147) + '.txt',
    'a.svg',
    'a.html',
    'a.exe',
    '.txt',
  ]) {
    assert.throws(() => normalizeAttachment({ name, type: '', size: 1 }), AttachmentError)
  }
  assert.throws(() => normalizeAttachment({ name: 'x.png', type: 'image/jpeg', size: 3 }), {
    status: 415,
  })
  assert.throws(
    () => normalizeAttachment({ name: 'x.txt', type: '', size: attachmentLimits.text + 1 }),
    { status: 413 },
  )
  assert.throws(
    () => normalizeAttachment({ name: 'x.pdf', type: '', size: attachmentLimits.bytes + 1 }),
    { status: 413 },
  )
  assert.throws(() => normalizeAttachment({ name: 'x.txt', type: '', size: 0 }), { status: 400 })
})

test('byte checks reject spoofed images, malformed text, oversized dimensions and incomplete PDFs', () => {
  const validate = (name: string, bytes: Uint8Array) =>
    validateAttachment({ name, type: 'application/octet-stream', bytes })
  assert.equal(validate('small.png', png).type, 'image/png')
  assert.equal(validate('small.webp', webp).type, 'image/webp')
  assert.equal(validate('notes.txt', Buffer.from('hi\nthere\t🍎\r\n')).type, 'text/plain')
  assert.equal(validate('sample.pdf', Buffer.from('%PDF-1.5\n%%EOF\n')).type, 'application/pdf')
  const huge = Buffer.from(png)
  huge.writeUInt32BE(20000, 16)
  const invalid: [string, Uint8Array][] = [
    ['a.jpeg', png],
    ['a.jpg', Buffer.from([255, 216, 255, 217])],
    ['a.png', huge],
    ['a.png', png.subarray(0, 22)],
    ['a.png', Buffer.concat([png, Buffer.from('unexpected')])],
    ['a.webp', webp.subarray(0, 24)],
    ['a.txt', Buffer.from([0x9f])],
    ['a.csv', Buffer.from([65, 0, 66])],
    ['a.pdf', Buffer.from('%PDF-1.7\ntruncated')],
    ['a.png', Buffer.from('<svg onload="">')],
  ]
  for (const [name, bytes] of invalid) assert.throws(() => validate(name, bytes), { status: 415 })
})
