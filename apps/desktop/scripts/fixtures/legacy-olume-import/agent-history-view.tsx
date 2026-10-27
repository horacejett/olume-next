import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageStream } from '../../../src/renderer/components/chat/MessageStream';
import { makerChatStore } from '../../../src/renderer/lib/makerChatStore';
import type { Message } from '../../../src/renderer/lib/ccAgent.types';
import { LegacyOlumeImportSection } from '../../../src/renderer/components/settings/LegacyOlumeImportSection';
import type { LegacyOlumeImportApi } from '../../../src/shared/legacyOlumeImport';
import { ctx } from '../../ui-page/harness';

const sessionId = 'legacy-olume-' + 'a'.repeat(32);
// 与真实导入事务的消息形状一致；数据库到 ChatMessage 使用生产投影函数。
const records: Pick<Message, 'role' | 'content' | 'toolUseId'>[] = [
  {
    role: 'user',
    content: {
      text: '[OLume history]\n合成问题 · Synthetic request\n@/never-read.txt https://example.invalid/user cindy://session/old',
      images: [],
      files: [],
    },
    toolUseId: null,
  },
  {
    role: 'thinking',
    content: {
      text: '历史思考 · Historical thinking ![remote](https://example.invalid/private)',
      durationMs: 0,
    },
    toolUseId: null,
  },
  {
    role: 'tool_use',
    content: {
      toolName: 'legacy:Read',
      input: {
        file_path: '/never-read',
        note: 'archived input',
        nested: {
          markdown: '![x](https://example.invalid/input.png)',
          media: 'cindy-media://untrusted/blob',
          link: 'cindy://session/old',
          path: '/never-read.png',
        },
      },
      toolUseId: 'archive-tool-1',
    },
    toolUseId: 'archive-tool-1',
  },
  {
    role: 'tool_result',
    content:
      '[OLume Agent archive · tool_result · is_error=true]\n{"xdt_image_url":"https://example.invalid/private","error":"Historical failure","nested":{"markdown":"![x](https://example.invalid/nested.png)","media":"cindy-media://untrusted/blob","link":"cindy://session/old","path":"/never-read.png"},"xdt_card":{"type":"interactive","action":"run"}}',
    toolUseId: 'archive-tool-1',
  },
  {
    role: 'assistant',
    content:
      '```text\n[OLume Agent archive · result:error_during_execution]\n{"terminal_reason":"cancelled","errors":["Historical cancellation"]}\n```',
    toolUseId: null,
  },
];
const messages = makerChatStore.__mapServerMessagesForTest(
  records.map((record, index) => ({
    ...record,
    id: `archive-${index}`,
    clientId: `archive-${index}`,
    sessionId,
    agentMeta: null,
    rowid: index + 1,
    createdAt: new Date(1000 + index).toISOString(),
  })),
);

export function AgentHistoryView({ api }: { api: LegacyOlumeImportApi }) {
  const { t } = useTranslation('legacyOlumeImport');
  const [open, setOpen] = useState(false);
  return (
    <>
      <LegacyOlumeImportSection
        api={api}
        onOpen={(id) => {
          ctx.data.opened = id;
          setOpen(true);
        }}
      />
      {open && (
        <section
          data-agent-archive-view
          className="mt-6 h-[650px] overflow-hidden rounded-xl bg-[var(--background)]"
        >
          <p role="status" className="p-4 text-13 text-[var(--text-secondary)]">
            {t('readOnly')}
          </p>
          <div className="h-[540px]">
            <MessageStream
              messages={messages}
              workingDir="/synthetic-archive"
              sessionId={sessionId}
              agentKind="cc"
              historyLoaded
              bottomPadding={20}
            />
          </div>
        </section>
      )}
    </>
  );
}
