/**
 * feishu/cards.ts
 * ---------------------------------------------------------------------------
 * Feishu interactive-card JSON shape templates.
 *
 * 飞书有两套 schema：
 *   - v1: {config, header, elements:[{tag:'div'|'action', ...}]} — supports
 *     button actions (interactive). 我们用这个。
 *   - v2: {schema:'2.0', body:{elements:[...]}} — 弃用了 action tag (实测
 *     2026-04 长连接模式下 v2+action 会报 230099/200861 "no longer support
 *     this capability"). 不用。
 *
 * 流式纯文本卡片（无按钮）走 v2 markdown 元素效率更高 (纯渲染) — 见
 * `streamingText.ts` 里的 `buildStreamingTextCard`.
 */

import type { InteractiveCardSpec, StreamingPlanSnapshot, StreamingProcessRecord } from '../types.js';
import { collectXdtImageRefs } from '../xdtRefs.js';
import { messages as transportMessages } from './messages.js';

function escapeFeishuHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeFeishuPlanLine(text: string): string {
  return stripSegmentInlineCode(text.replace(/`{3,}/g, "'''")).replace(/`/g, "'");
}

function escapeFeishuBoldText(text: string): string {
  return escapeFeishuHtmlText(sanitizeFeishuPlanLine(text)).replace(/\*/g, '∗');
}

export function formatFeishuPlanMarkdown(plan: StreamingPlanSnapshot): string {
  const lines: string[] = [];
  if (plan.omittedBefore && plan.omittedBefore > 0 && plan.omittedBeforeLabel) {
    lines.push(
      `<font color='grey'>${escapeFeishuHtmlText(sanitizeFeishuPlanLine(plan.omittedBeforeLabel))}</font>`,
    );
  }
  for (const item of plan.items) {
    if (item.status === 'completed') {
      lines.push(
        `<font color='grey'>✓ ${escapeFeishuHtmlText(sanitizeFeishuPlanLine(item.content))}</font>`,
      );
    } else if (item.status === 'in_progress') {
      lines.push(`◉ **${escapeFeishuBoldText(item.content)}**`);
    } else {
      lines.push(`○ ${escapeFeishuHtmlText(sanitizeFeishuPlanLine(item.content))}`);
    }
  }
  if (plan.omittedAfter && plan.omittedAfter > 0 && plan.omittedAfterLabel) {
    lines.push(
      `<font color='grey'>${escapeFeishuHtmlText(sanitizeFeishuPlanLine(plan.omittedAfterLabel))}</font>`,
    );
  }
  return lines.join('\n');
}

function planPanelElement(plan: StreamingPlanSnapshot, expanded: boolean): unknown {
  return {
    tag: 'collapsible_panel',
    expanded,
    header: {
      title: { tag: 'plain_text', content: plan.title },
      background_color: 'grey',
      vertical_align: 'center',
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
      icon_position: 'right',
      icon_expanded_angle: -180,
    },
    border: { color: 'grey', corner_radius: '5px' },
    vertical_spacing: '8px',
    padding: '8px 12px 8px 12px',
    elements: [
      {
        tag: 'markdown',
        content: formatFeishuPlanMarkdown(plan),
      },
    ],
  };
}

/**
 * 去掉 markdown inline code 的反引号，保留 fenced code block（```）不动。
 * 飞书深色主题下 inline code 渲染为高对比黑底色块，大量使用时视觉噪音很重。
 */
function stripInlineCode(text: string): string {
  const parts: string[] = [];
  // 按 fenced code block 切分，奇数段是代码块内容（保持原样）
  const segments = text.split(/(```[\s\S]*?```)/g);
  for (let i = 0; i < segments.length; i++) {
    if (i % 2 === 1) {
      parts.push(segments[i]);
    } else {
      // 非代码块区域：去掉 inline code 反引号（支持 `` `code` `` 和 ``` ``code`` ```）
      parts.push(stripSegmentInlineCode(segments[i]));
    }
  }
  return parts.join('');
}

/**
 * `seg.replace(/`+([^`]+)`+/g, '$1')` 的线性扫描等价实现：
 * 「反引号串 + 非反引号内容 + 反引号串」只留内容。原正则在长反引号串上
 * 会 O(n²) 回溯（CodeQL js/polynomial-redos）。
 */
function stripSegmentInlineCode(seg: string): string {
  let out = '';
  let i = 0;
  while (i < seg.length) {
    const open = seg.indexOf('`', i);
    if (open === -1) {
      out += seg.slice(i);
      break;
    }
    out += seg.slice(i, open);
    let openEnd = open + 1;
    while (openEnd < seg.length && seg.charCodeAt(openEnd) === 0x60) openEnd += 1;
    const close = seg.indexOf('`', openEnd);
    if (close === -1) {
      // 后面再无反引号，闭合不了，剩余部分原样保留
      out += seg.slice(open);
      break;
    }
    out += seg.slice(openEnd, close);
    let closeEnd = close + 1;
    while (closeEnd < seg.length && seg.charCodeAt(closeEnd) === 0x60) closeEnd += 1;
    i = closeEnd;
  }
  return out;
}

// ── interactive (with buttons) — schema v1 ─────────────────────────────────────

interface ButtonValueWrapper {
  /** Business-defined button id, mapped from InteractiveCardButton.id. */
  id: string;
  /** Remaining payload, mapped from InteractiveCardButton.payload. */
  [key: string]: unknown;
}

function buttonElement(text: string, type: 'primary' | 'default' | 'danger', value: ButtonValueWrapper): unknown {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: text },
    type,
    value,
  };
}

/**
 * 飞书 v1 单个 action 模块最多 5 个交互组件。超出时拆成多个 action 模块,
 * 否则 sendInteractiveCard 会被拒绝, 调用方按空 answers 继续。
 */
export const FEISHU_V1_ACTION_MAX_COMPONENTS = 5;

function chunkButtons<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size) as T[]);
  return out;
}

/**
 * Build a feishu v1 interactive card JSON from an InteractiveCardSpec.
 * Buttons are split across action modules of FEISHU_V1_ACTION_MAX_COMPONENTS
 * (同一模块内飞书会自动换行, 但单模块不能超过 5 个).
 */
export function buildInteractiveCardV1(spec: InteractiveCardSpec): unknown {
  const elements: unknown[] = [];

  if (spec.title) {
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: `**${spec.title}**` },
    });
  }
  if (spec.body) {
    elements.push({
      tag: 'div',
      text: { tag: 'lark_md', content: stripInlineCode(spec.body) },
    });
  }
  if (spec.buttons.length > 0) {
    for (const group of chunkButtons(spec.buttons, FEISHU_V1_ACTION_MAX_COMPONENTS)) {
      elements.push({
        tag: 'action',
        actions: group.map((b) =>
          buttonElement(b.label, b.type ?? 'default', {
            id: b.id,
            ...(b.payload ?? {}),
          }),
        ),
      });
    }
  }

  return {
    // update_multi: true 把卡片标记为"共享卡片", 让 im.v1.message.patch 的更新
    // 持久化到消息历史 — 否则飞书按"独立卡片"处理, patch 只对当下操作的人临时
    // 生效, 历史里 content 还是原卡, 换设备/重新拉取会 revert 回最初样子。
    config: { wide_screen_mode: true, update_multi: true },
    elements,
  };
}

// ── plain markdown (no buttons) — schema v2 ───────────────────────────────────

/**
 * Build a feishu v2 markdown-only card. Used by streamingText for high-frequency
 * patches (v2 is more efficient for pure-text rendering).
 */
export function buildMarkdownCardV2(
  text: string,
  footerNote?: string,
  plan?: StreamingPlanSnapshot | null,
): unknown {
  const elements: unknown[] = [];
  if (plan && plan.items.length > 0) {
    elements.push(planPanelElement(plan, true));
  }
  if (text.trim().length > 0 || elements.length === 0) {
    elements.push({
      tag: 'markdown',
      content: stripInlineCode(text),
    });
  }
  if (footerNote) {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${escapeFeishuHtmlText(footerNote)}</font>`,
      text_size: 'notation',
    });
  }
  return {
    schema: '2.0',
    config: { update_multi: true },
    body: {
      elements,
    },
  };
}

function mixedBodyElements(
  text: string,
  imageMap: Map<string, string>,
  appendImageKeys?: ReadonlyArray<string>,
): unknown[] {
  const elements: unknown[] = [];
  let lastIdx = 0;
  for (const ref of collectXdtImageRefs(text)) {
    const before = text.slice(lastIdx, ref.start);
    if (before) elements.push({ tag: 'markdown', content: stripInlineCode(before) });
    const { alt, url } = ref;
    const key = imageMap.get(url);
    if (key) {
      elements.push({
        tag: 'img',
        img_key: key,
        alt: { tag: 'plain_text', content: alt },
      });
    } else {
      elements.push({
        tag: 'markdown',
        content: transportMessages.card.imageLoadFailed(alt || url),
      });
    }
    lastIdx = ref.end;
  }
  const tail = text.slice(lastIdx);
  if (tail) elements.push({ tag: 'markdown', content: stripInlineCode(tail) });
  if (appendImageKeys && appendImageKeys.length > 0) {
    for (const key of appendImageKeys) {
      elements.push({
        tag: 'img',
        img_key: key,
        alt: { tag: 'plain_text', content: '' },
      });
    }
  }
  return elements;
}

function processPanelElement(process: StreamingProcessRecord): unknown {
  const elements: unknown[] = [];
  const hasPlan = Boolean(process.plan && process.plan.items.length > 0);
  const hasLines = process.lines.length > 0;
  if (hasPlan && process.plan) {
    elements.push({
      tag: 'markdown',
      content: formatFeishuPlanMarkdown(process.plan),
      text_size: 'notation',
    });
    if (hasLines) {
      elements.push({ tag: 'hr' });
    }
  }
  if (hasLines || !hasPlan) {
    elements.push({
      tag: 'markdown',
      content: stripInlineCode(process.lines.join('\n')),
      text_size: 'notation',
    });
  }
  return {
    tag: 'collapsible_panel',
    expanded: false,
    header: {
      title: { tag: 'plain_text', content: process.title },
      vertical_align: 'center',
      icon: { tag: 'standard_icon', token: 'down-small-ccm_outlined', size: '16px 16px' },
      icon_position: 'right',
      icon_expanded_angle: -180,
    },
    border: { color: 'grey', corner_radius: '5px' },
    vertical_spacing: '8px',
    padding: '8px 8px 8px 8px',
    elements,
  };
}

export interface ReplyCardSpec {
  text: string;
  imageMap: Map<string, string> | null;
  appendImageKeys?: ReadonlyArray<string>;
  process?: StreamingProcessRecord;
  plan?: StreamingPlanSnapshot;
  partNote?: string;
  footerNote?: string;
}

export function buildReplyCardV2(spec: ReplyCardSpec): unknown {
  const text = spec.text;
  const hasImages = spec.imageMap !== null || Boolean(spec.appendImageKeys?.length);
  const body =
    !hasImages
      ? text.trim().length > 0
        ? [{ tag: 'markdown', content: stripInlineCode(text) }]
        : []
      : mixedBodyElements(text, spec.imageMap ?? new Map(), spec.appendImageKeys);
  const elements: unknown[] = [];
  const plan = spec.process ? spec.process.plan : spec.plan;
  const hasPlan = !!plan?.items.length;
  if (spec.process) elements.push(processPanelElement(spec.process));
  else if (plan && hasPlan) elements.push(planPanelElement(plan, true));
  if (body.length === 0 && !hasPlan) {
    body.push({ tag: 'markdown', content: transportMessages.streaming.emptyReply });
  }
  elements.push(...body);
  if (spec.partNote) {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${spec.partNote}</font>`,
      text_size: 'notation',
    });
  }
  if (spec.footerNote) {
    elements.push({
      tag: 'markdown',
      content: `<font color='grey'>${escapeFeishuHtmlText(spec.footerNote)}</font>`,
      text_size: 'notation',
    });
  }
  return { schema: '2.0', config: { update_multi: true }, body: { elements } };
}
