import {
  CalendarDays,
  Files,
  FileText,
  Image,
  Layers,
  MessagesSquare,
  MessageSquare,
} from 'lucide-react'
import {
  contentType,
  grouping,
  type ContentType,
  type Grouping,
  type Snapshot,
} from '../../contract.ts'

const groups = {
  day: { label: 'Day', icon: CalendarDays },
  content: { label: 'Content', icon: Files },
  conversation: { label: 'Conversation', icon: MessagesSquare },
}

export function GroupPicker({
  value,
  onChange,
}: {
  value: Grouping
  onChange: (value: Grouping) => void
}) {
  return (
    <div role="group" aria-label="Group by" className="group-picker">
      {grouping.options.map((id) => {
        const { label, icon: Icon } = groups[id]
        return (
          <button key={id} aria-pressed={value === id} onClick={() => onChange(id)}>
            <Icon size={14} />
            {label}
          </button>
        )
      })}
    </div>
  )
}

const types = {
  all: { label: 'All', icon: Layers },
  messages: { label: 'Messages', icon: MessageSquare },
  photos: { label: 'Photos', icon: Image },
  documents: { label: 'Documents', icon: FileText },
}

export function ContentPicker({
  value,
  totals,
  onChange,
}: {
  value: ContentType
  totals: Snapshot['totals']
  onChange: (value: ContentType) => void
}) {
  return (
    <div role="group" aria-label="Content type" className="content-picker">
      {contentType.options.map((id) => {
        const { label, icon: Icon } = types[id]
        return (
          <button key={id} aria-pressed={value === id} onClick={() => onChange(id)}>
            <Icon size={14} />
            {label}
            {totals && <span>{totals[id].toLocaleString()}</span>}
          </button>
        )
      })}
    </div>
  )
}
