import assert from 'node:assert/strict'

export const settings = { ownerId: 7, botToken: '8:fixture' }

export function update(id: number, fields: object) {
  return {
    update_id: id,
    message: {
      from: { id: 7, is_bot: false },
      chat: { id: 7, type: 'private' },
      date: 1731000000,
      message_id: id + 100,
      ...fields,
    },
  }
}

// Returning no response leaves the long poll open until the connector stops.
export function telegramApi(poll: (offset: number, attempt: number) => Response | undefined) {
  const calls: string[] = []
  const offsets: number[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const method = url.pathname.split('/').at(-1)!
    calls.push(method)
    assert.equal(url.origin, 'https://api.telegram.org')
    if (method === 'getMe')
      return Response.json({
        ok: true,
        result: { id: 8, is_bot: true, first_name: 'Piteser', username: 'piteser_bot' },
      })
    assert.equal(method, 'getUpdates')
    if (typeof init?.body !== 'string') throw new Error('Expected a JSON body')
    const { offset, allowed_updates } = JSON.parse(init.body)
    assert.deepEqual(allowed_updates, ['message'])
    offsets.push(offset)
    const response = poll(offset, offsets.length)
    if (response) return response
    return new Promise((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('shutdown')), { once: true })
    })
  }
  return { fetchImpl, calls, offsets }
}
