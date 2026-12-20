/**
 * KnowledgeView 渲染冒烟测试（happy-dom + React 18，无真实 Electron）
 *
 * 目的：在无 GUI 环境下验证知识库全屏视图的真实渲染链路——
 * Jotai atoms → 知识库边界接口 → 树懒加载 → 点击展开 → 详情面板。
 * 只跑树形模式（默认），图谱组件为 lazy 不会被加载。
 */
import { mock, afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

// ===== DOM 环境注册（必须先于任何 React/组件 import） =====
GlobalRegistrator.register()
const reactTestGlobal = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
reactTestGlobal.IS_REACT_ACT_ENVIRONMENT = true

// Radix / 布局相关 API 兜底
window.matchMedia = (query: string): MediaQueryList => ({
  matches: false, media: query, onchange: null,
  addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false },
})
globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
window.HTMLElement.prototype.scrollIntoView = () => {}
window.HTMLElement.prototype.hasPointerCapture = () => false
window.HTMLElement.prototype.setPointerCapture = () => {}
window.HTMLElement.prototype.releasePointerCapture = () => {}

// ===== IPC mock：中文物资采购域演示数据 =====
const SOURCE = {
  id: 'src-bisheng', name: '集团物资知识库（演示）', type: 'bisheng',
  baseUrl: 'http://127.0.0.1:43101', authMode: 'jwt', username: 'admin',
  encryptedCredential: 'enc', enabled: true,
  createdAt: '2026-07-19T00:00:00Z', updatedAt: '2026-07-19T00:00:00Z',
}
const BASES = [
  { id: 'kb1', sourceId: 'src-bisheng', kind: 'base', title: '物资采购知识库', hasChildren: true },
  { id: 'kb2', sourceId: 'src-bisheng', kind: 'base', title: '设备技术文档', hasChildren: true },
]
const DOCS = [
  { id: 'kb1:f1', sourceId: 'src-bisheng', kind: 'doc', parentId: 'kb1', title: '陕西煤业化工物资集团采购管理办法（2026年修订）.docx', hasChildren: true },
  { id: 'kb1:f2', sourceId: 'src-bisheng', kind: 'doc', parentId: 'kb1', title: '供应商准入与评价细则.docx', hasChildren: true },
]
let listedBaseSourceIds: string[] = []
mock.module('./knowledge', () => ({
  knowledge: {
    listSources: async () => [SOURCE],
    createSource: async () => SOURCE,
    updateSource: async () => SOURCE,
    deleteSource: async () => {},
    testSource: async () => ({ success: true, message: 'ok', timestamp: '' }),
    listBases: async (sourceId: string) => {
      listedBaseSourceIds.push(sourceId)
      return BASES
    },
    listChildren: async (_sid: string, parentId?: string) => (parentId === 'kb1' ? DOCS : []),
    getDocDetail: async () => ({
      id: 'kb1:f1', sourceId: 'src-bisheng', title: DOCS[0].title,
      attrs: [
        { key: 'secret', label: '密级', value: '内部' },
        { key: 'owner', label: '责任人', value: '采购管理部' },
      ],
      tags: ['采购制度'], status: 'parsed',
    }),
    listChunks: async () => ({
      items: [
        { id: 'c1', docId: 'kb1:f1', index: 0, text: '第一条 为规范集团物资采购管理……' },
        { id: 'c2', docId: 'kb1:f1', index: 1, text: '第二条 采购活动应遵循公开、公平、公正原则……' },
      ],
      nextCursor: undefined,
    }),
    search: async () => ({ items: [], errors: [] }),
    graphOverview: async () => ({ nodes: [], edges: [] }),
    graphExpand: async () => ({ nodes: [], edges: [] }),
    graphSearch: async () => [],
  },
  referenceText: () => '',
}))

// 预设当前知识源（atomWithStorage 持久化键）
window.localStorage.setItem('olume-knowledge-active-source-id', JSON.stringify('src-bisheng'))

let container: HTMLDivElement
let root: { unmount(): void }

beforeEach(async () => {
  listedBaseSourceIds = []
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { createStore, Provider } = await import('jotai')
  const { KnowledgeView } = await import('./components/knowledge/KnowledgeView')
  const { TooltipProvider } = await import('./components/ui/tooltip')
  const store = createStore()
  container = document.createElement('div')
  document.body.appendChild(container)
  await React.act(async () => {
    root = createRoot(container)
    root.render(
      React.createElement(
        Provider,
        { store },
        React.createElement(TooltipProvider, null, React.createElement(KnowledgeView)),
      ),
    )
  })
  await waitForText(BASES[0].title)
})

afterEach(async () => {
  const React = await import('react')
  await React.act(async () => {
    root?.unmount()
  })
  container?.remove()
})

afterAll(async () => {
  delete reactTestGlobal.IS_REACT_ACT_ENVIRONMENT
  await GlobalRegistrator.unregister()
})

function text(): string {
  return container.textContent ?? ''
}

async function waitForText(expected: string, timeoutMs = 2000): Promise<void> {
  const React = await import('react')
  const deadline = Date.now() + timeoutMs
  while (!text().includes(expected) && Date.now() < deadline) {
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
  expect(text(), `应在 ${timeoutMs}ms 内出现文本「${expected}」`).toContain(expected)
}

async function clickText(t: string) {
  const React = await import('react')
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let node: Node | null
  let el: HTMLElement | null = null
  while ((node = walker.nextNode())) {
    if (node.textContent?.includes(t)) { el = node.parentElement; break }
  }
  expect(el, `应能找到文本「${t}」`).toBeTruthy()
  await React.act(async () => {
    el!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  })
}

async function clickAriaLabel(label: string) {
  const React = await import('react')
  const el = container.querySelector<HTMLElement>(`[aria-label="${label}"]`)
  expect(el, `应能找到 aria-label="${label}"`).toBeTruthy()
  await React.act(async () => {
    el!.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  })
}

test('初始渲染：标题、知识源与树一级知识库出现', () => {
  expect(text()).toContain('知识库')
  expect(listedBaseSourceIds).toContain(SOURCE.id)
  expect(text()).toContain('物资采购知识库')
  expect(text()).toContain('设备技术文档')
})

test('懒加载展开知识库：出现文档节点', async () => {
  await clickText('物资采购知识库')
  await waitForText(DOCS[0].title)
  expect(text()).toContain('陕西煤业化工物资集团采购管理办法（2026年修订）.docx')
  expect(text()).toContain('供应商准入与评价细则.docx')
})

test('点击文档：右侧属性面板展示属性与分块', async () => {
  await clickText('物资采购知识库')
  await waitForText(DOCS[0].title)
  await clickText('陕西煤业化工物资集团采购管理办法（2026年修订）.docx')
  await waitForText('第一条 为规范集团物资采购管理')
  expect(text()).toContain('密级')
  expect(text()).toContain('内部')
  expect(text()).toContain('责任人')
  expect(text()).toContain('第一条 为规范集团物资采购管理')
})

test('浏览知识库时可多选文档，并将选择结果复制到任务', async () => {
  await clickText('物资采购知识库')
  await waitForText(DOCS[0].title)
  await clickAriaLabel('选择文档「陕西煤业化工物资集团采购管理办法（2026年修订）.docx」')
  await waitForText('已选 1 篇 · 复制任务引用')
  await clickAriaLabel('选择文档「供应商准入与评价细则.docx」')
  await waitForText('已选 2 篇 · 复制任务引用')
  expect(container.querySelectorAll('[aria-pressed="true"]').length).toBeGreaterThanOrEqual(2)

  await clickAriaLabel('取消选择文档「供应商准入与评价细则.docx」')
  await waitForText('已选 1 篇 · 复制任务引用')
})
