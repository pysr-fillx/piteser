import { useEffect } from 'react'
import { FlaskConical } from 'lucide-react'
import { SidebarTrigger, useSidebar } from './ui/sidebar.tsx'

export function PageTitle({ title, sample }: { title: string; sample: boolean }) {
  const { isMobile } = useSidebar()
  useEffect(() => {
    document.title = title + ' · Piteser'
  }, [title])
  return (
    <div className="page-title">
      {isMobile && <SidebarTrigger />}
      <h1>{title}</h1>
      {sample && (
        <span className="sample" title="Sample data">
          <FlaskConical size={14} />
          <span>Sample data</span>
        </span>
      )}
    </div>
  )
}
