import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import { KnowledgeView } from './components/knowledge/KnowledgeView'
import { KnowledgeDocumentCreateDialog } from './components/knowledge/KnowledgeDocumentCreateDialog'
import { KnowledgeSourceList } from './components/knowledge/KnowledgeSourceList'
import { TooltipProvider } from './components/ui/tooltip'
import { Button } from './components/ui/button'

const colors = window.matchMedia('(prefers-color-scheme: dark)')
const syncTheme = () => document.documentElement.classList.toggle('dark', colors.matches)
colors.addEventListener('change', syncTheme)
syncTheme()

function Settings(): React.ReactElement {
  const [open, setOpen] = React.useState(false)
  return (
    <section className="flex flex-col items-start gap-3 p-4">
      <h1 className="text-base font-semibold">知识库设置</h1>
      <p className="text-sm text-muted-foreground">连接在线知识库或本地 Wiki，管理访问权限，也可以导入旧版知识源配置。</p>
      <Button size="sm" onClick={() => setOpen(true)}>管理知识源</Button>
      <KnowledgeSourceList open={open} onOpenChange={setOpen} onSourcesChanged={() => {}} />
    </section>
  )
}

createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    {document.body.dataset.view === 'settings'
      ? <Settings />
      : <><KnowledgeView /><KnowledgeDocumentCreateDialog /></>}
    <Toaster theme="system" position="bottom-center" />
  </TooltipProvider>,
)
