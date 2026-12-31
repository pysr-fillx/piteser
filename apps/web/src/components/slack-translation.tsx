import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Languages } from 'lucide-react'
import { z } from 'zod'
import { checkResponse } from '../data.ts'
import { translationText, type Part } from './message-format.ts'

const result = z.object({ english: z.string().nullable() })

export function SlackTranslation({ access, parts }: { access: string; parts: Part[] }) {
  const row = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(false)
  // A page of history can contain hundreds of messages. Only translate rows
  // the reader reaches. Refreshes, replies and details share the same result.
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true)
        observer.disconnect()
      }
    })
    if (row.current) observer.observe(row.current)
    return () => observer.disconnect()
  }, [])

  const source = translationText(parts)
  const translation = useQuery({
    queryKey: ['slack-translation', access],
    enabled: visible,
    staleTime: Infinity,
    gcTime: 120000,
    retry: false,
    async queryFn({ signal }) {
      const response = await fetch('/api/slack/translate', {
        method: 'POST',
        headers: { 'x-piteser': 'messages', 'content-type': 'application/json' },
        body: JSON.stringify({ key: access, text: source.text }),
        redirect: 'error',
        cache: 'no-store',
        signal,
      })
      checkResponse(response, 'Translation unavailable')
      return result.parse(await response.json()).english
    },
  })
  if (translation.data === null) return null
  const english = translation.data && source.restore(translation.data)
  return (
    <span className="message-translation" ref={row} lang="en" dir="ltr">
      <span className="translation-label">
        <Languages aria-hidden="true" size={13} />
        {english ? 'English' : translation.isPending ? 'Translating…' : 'Translation unavailable'}
      </span>
      {english && <span>{english}</span>}
    </span>
  )
}
