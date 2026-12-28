import { slackDisplayText, slackUserTag, type SlackRequest } from '@piteser/core'
import { mentionParts } from './mention.ts'

export function MentionBody({ request }: { request: SlackRequest }) {
  const { recipients, body } = mentionParts(request.text)
  const chip = (tag: string, index: number) => (
    <bdi
      key={index}
      className="inline-block max-w-full rounded-md bg-indigo-500/10 px-1 py-0.5 text-sm leading-4 font-medium text-indigo-700 dark:text-indigo-300"
    >
      {slackDisplayText(tag, request.userLabels)}
    </bdi>
  )
  const content = []
  let end = 0
  for (const tag of body.matchAll(slackUserTag)) {
    content.push(body.slice(end, tag.index), chip(tag[0], tag.index))
    end = tag.index + tag[0].length
  }
  content.push(body.slice(end))
  return (
    <>
      {!!recipients.length && (
        <div className="mb-2 flex flex-wrap gap-1">{recipients.map(chip)}</div>
      )}
      <p className="whitespace-pre-wrap" dir="auto">
        {body ? content : 'Mention without text'}
      </p>
    </>
  )
}
