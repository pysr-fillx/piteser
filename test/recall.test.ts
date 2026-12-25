import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Memory } from '@piteser/core'
import { MemoryIndex } from '../packages/agent/src/recall.ts'

const note = (id: string, text: string): Memory => ({ id, text, createdAt: 1 })
const recall = (index: MemoryIndex, prompt: string, ...history: string[]) =>
  index.select(prompt, history).map((m) => m.id)

test('matches the full archive by topic before considering recency', () => {
  const subject = note('archive', 'Northstar is our app. A Vega event is an announcement to users.')
  const unrelated = Array.from({ length: 120 }, (_, i) => note('trip' + i, 'Trip itinerary ' + i))
  const recent = note('new', 'Vega is a listed exchange.')
  const generic = Array.from({ length: 44 }, (_, i) => note('meet' + i, 'Community event ' + i))
  const index = new MemoryIndex([...unrelated, ...generic, recent, subject])
  const prompt = 'can you help on vega event posting to northstar'
  assert.deepEqual(recall(index, prompt), ['archive', 'new'])
  for (let i = 0; i < 100; i++) index.upsert(note('other' + i, 'Private travel plans ' + i))
  assert.deepEqual(recall(index, prompt), ['archive', 'new'])
  assert.deepEqual(recall(index, 'Help me write a README for another project'), [])
})

test('rare matches outweigh generic vocabulary, including repeated tokens', () => {
  const common = Array.from({ length: 64 }, (_, i) =>
    note('general' + i, 'team meeting notes ' + i),
  )
  const index = new MemoryIndex([...common, note('specific', 'Borealis is managed by Jane.')])
  assert.deepEqual(recall(index, 'Borealis ' + 'team meeting '.repeat(70)), ['specific'])
})

test('resolves follow-ups from only the previous owner prompt and respects topic changes', () => {
  const index = new MemoryIndex([
    note('orchid', 'Orchid belongs to the product team.'),
    note('quartz', 'Quartz belongs to operations.'),
    note('lily', 'A private note about travel plans for Lily.'),
  ])
  const prior = ['Write to Lily', 'Prepare the Orchid announcement']
  assert.deepEqual(recall(index, 'Make it shorter', ...prior), ['orchid'])
  assert.deepEqual(recall(index, 'What about Quartz?', ...prior), ['quartz'])
  assert.deepEqual(recall(index, 'What about another project?', ...prior), [])
  assert.deepEqual(recall(index, 'Tell me about the weather', ...prior), [])
  assert.deepEqual(recall(index, 'And the weather?', ...prior), [])
  assert.deepEqual(recall(index, 'Where is the nearest station?', ...prior), [])
  assert.deepEqual(recall(index, 'Continue', 'What is the weather?'), [])
  assert.deepEqual(recall(index, 'Continue'), [])
})

test('normalizes mixed scripts and uses word boundaries for Thai without spaces', () => {
  const index = new MemoryIndex([
    note('a', 'อีเวนต์ในแอปของเราคือประกาศสำหรับผู้ใช้'),
    note('b', 'นัดประชุมทีมบัญชีทุกวันพุธ'),
    note('c', 'The ＦＬＯＷ Café is on Bravo-Road'),
    note('brand', 'Vega is our project.'),
    note('terms', 'An event means a public announcement.'),
  ])
  assert.deepEqual(recall(index, 'ช่วยเขียนประกาศให้หน่อย'), ['a'])
  assert.deepEqual(recall(index, 'ขอสั้นลง', 'เขียนประกาศในแอป'), ['a'])
  assert.deepEqual(recall(index, 'บัญชี'), ['b'])
  assert.deepEqual(recall(index, 'flow / cafe\u0301'), ['c'])
  assert.deepEqual(recall(index, 'BRAVO_road'), ['c'])
  assert.deepEqual(recall(index, 'รีวิวVegaให้หน่อย'), ['brand'])
  assert.deepEqual(recall(index, 'Vega’s events').sort(), ['brand', 'terms'])
  assert.deepEqual(recall(index, "Vega's events").sort(), ['brand', 'terms'])
  assert.deepEqual(recall(index, 'Can you help me with flowers?'), [])
})

test('keeps short response preferences across topics without filling unused space', () => {
  const index = new MemoryIndex([
    note('new', 'My brother lives in Madrid.'),
    note('topic', 'Opal launch is in April.'),
    note('mixed', 'I prefer concise replies. Harbor is our app.'),
    note('qualified', 'I prefer concise replies about private travel.'),
    note('standing', 'I prefer concise answers.'),
    note('language', 'ตอบเป็นภาษาไทย'),
  ])
  assert.deepEqual(recall(index, 'Draft Opal copy').sort(), ['language', 'standing', 'topic'])
  assert.deepEqual(recall(index, 'How late is the bookstore open?').sort(), [
    'language',
    'standing',
  ])
  assert.deepEqual(recall(new MemoryIndex([note('one', 'Private preference')]), 'hello'), ['one'])
  assert.deepEqual(recall(new MemoryIndex([]), 'hello'), [])
  const thai = new MemoryIndex([note('brevity', 'ผมชอบคำตอบสั้น ๆ')])
  assert.deepEqual(recall(thai, 'Draft an event'), ['brevity'])
  const personal = new MemoryIndex([
    note('a', 'Private travel plans'),
    note('b', 'Lunch at home'),
    note('c', 'My family’s travel preference is to stay in Madrid.'),
  ])
  assert.deepEqual(recall(personal, 'Hello!'), [])
  assert.deepEqual(recall(personal, 'What do you remember about me?'), ['a', 'b', 'c'])
  assert.deepEqual(recall(personal, 'จำอะไรเกี่ยวกับฉันได้บ้าง'), ['a', 'b', 'c'])
  personal.remove('a')
  assert.deepEqual(recall(personal, 'What do you remember?'), ['b', 'c'])
})

test('breaks ties in projection order, deduplicates and drops replaced or forgotten terms', () => {
  const index = new MemoryIndex([
    note('new', 'Release Orion.'),
    note('old', 'Orion roadmap'),
    note('same', ' RELEASE  orion  '),
  ])
  assert.deepEqual(recall(index, 'Orion Orion'), ['new', 'old'])
  index.upsert(note('old', 'Orion overview'))
  assert.deepEqual(recall(index, 'Orion'), ['old', 'new'])
  assert.deepEqual(recall(index, 'roadmap'), [])
  index.upsert(note('new', 'I prefer brief answers'))
  index.remove('same')
  assert.deepEqual(recall(index, 'Orion').sort(), ['new', 'old'])
  index.remove('new')
  index.remove('old')
  index.remove('old')
  assert.deepEqual(recall(index, 'Orion'), [])
  assert.deepEqual(recall(index, 'hello'), [])
})

test('keeps the normalized text lookup accurate for older duplicate records', () => {
  const first = note('a', 'Our café’s brand is Ａｕｒｏｒａ.')
  const second = note('b', "Our Cafe\u0301's brand is Aurora")
  const index = new MemoryIndex([first, second])
  const duplicate = "OUR CAFÉ'S  BRAND IS Aurora"
  assert.ok(index.hasText(duplicate))
  assert.deepEqual(recall(index, 'Aurora'), ['a'])
  index.upsert(note('a', 'New brand is Polaris'))
  assert.ok(index.hasText(duplicate))
  assert.ok(index.hasText('NEW BRAND IS POLARIS.'))
  assert.deepEqual(recall(index, 'Aurora'), ['b'])
  index.remove('b')
  assert.equal(index.hasText(duplicate), false)
  assert.deepEqual(recall(index, 'Aurora'), [])
  index.upsert(first)
  index.upsert(first)
  assert.equal(index.hasText('New brand is Polaris'), false)
  index.remove(first.id)
  assert.equal(index.hasText(duplicate), false)
})

test('protects manual definitions and updates the latest learned fallback on edit or forget', () => {
  const key = 'definition:launch window'
  const original = note('manual', 'By launch window, I mean our opening hours.')
  const learned = (id: string, text: string): Memory => ({
    ...note(id, text),
    learned: { source: 'web', threadId: 'thread', turnId: id, startRevision: 1, key },
  })
  const first = learned('first', 'Launch window means the release date.')
  const second = learned('second', 'Launch window means the release period.')
  const index = new MemoryIndex([second, first, original])
  assert.equal(index.definition(key), original)
  assert.deepEqual(recall(index, 'Launch window'), ['manual'])
  assert.deepEqual(recall(index, 'What do you remember?'), ['manual'])
  assert.deepEqual(recall(index, 'release'), [])
  const edited = note('manual', 'Orbit means our planning cycle.')
  index.upsert(edited)
  assert.equal(index.definition('definition:orbit'), edited)
  assert.equal(index.definition(key), second)
  assert.deepEqual(recall(index, 'release'), ['second', 'first'])
  index.remove('second')
  assert.equal(index.definition(key), first)
  index.upsert(note('first', 'Launch window means the testing period.'))
  index.upsert(second)
  assert.equal(index.definition(key)?.id, 'first')
  assert.deepEqual(recall(index, 'Launch window'), ['first'])
  index.remove('first')
  assert.equal(index.definition(key), second)
  assert.deepEqual(recall(index, 'Launch window'), ['second'])
  index.remove('second')
  assert.equal(index.definition(key), undefined)
  assert.equal(index.definition('definition:orbit'), edited)
  index.upsert(note('manual', 'คำว่าโครงการหมายถึงแผนงานของเรา'))
  assert.equal(index.definition('definition:orbit'), undefined)
  assert.equal(index.definition('definition:โครงการ')?.id, 'manual')
})

test('bounds serialized context, skips oversized notes and never truncates individual facts', () => {
  const index = new MemoryIndex([
    note('escaped', 'Vega ' + '\u0000'.repeat(1500)),
    ...Array.from({ length: 12 }, (_, i) => note('bulk' + i, 'Vega ' + 'x'.repeat(1980) + i)),
    note('small', 'Vega tip'),
  ])
  const results = index.select('Vega '.repeat(3200), [])
  assert.ok(JSON.stringify(results.map((m) => m.text)).length <= 6000)
  assert.deepEqual(
    results.map((m) => m.id),
    ['bulk0', 'bulk1', 'bulk2', 'small'],
  )
  assert.equal(results[0]?.text.length, 1986)
})

test('allows more than 25 short relevant facts within the JSON budget', () => {
  const notes = Array.from({ length: 80 }, (_, i) => note('detail' + i, 'Vega fact ' + i))
  const index = new MemoryIndex(notes)
  assert.deepEqual(index.select('Vega', []), notes)
  assert.deepEqual(index.select('List my saved memories', []), notes)
})
