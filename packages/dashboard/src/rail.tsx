import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

// Use the available space below navigation for page filters on wide screens.
// Keep one set of controls in the document, inline when the rail is collapsed.
export const RailSlot = createContext<HTMLDivElement | null>(null)

export function RailContent({ children }: { children: ReactNode }) {
  const slot = useContext(RailSlot)
  return slot ? createPortal(children, slot) : children
}
