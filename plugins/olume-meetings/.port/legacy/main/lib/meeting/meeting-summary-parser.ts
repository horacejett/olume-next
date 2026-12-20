import { randomUUID } from 'node:crypto'
import type {
  MeetingActionItem,
  MeetingSummary,
  MeetingSummaryTemplateId,
} from '../../../types'

export interface MeetingSummaryMetadata {
  channelId: string
  modelId: string
  templateId: MeetingSummaryTemplateId
  language: string
  generatedAt: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function parseActionItems(value: unknown): MeetingActionItem[] {
  if (!Array.isArray(value)) return []
  const actionItems: MeetingActionItem[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) {
      actionItems.push({ id: randomUUID(), text: item.trim(), completed: false })
      continue
    }
    if (!isRecord(item)) continue
    const text = optionalString(item.text)
    if (!text) continue
    actionItems.push({
      id: randomUUID(),
      text,
      assignee: optionalString(item.assignee),
      dueDate: optionalString(item.dueDate),
      completed: false,
    })
  }
  return actionItems
}

function extractJsonObject(content: string): Record<string, unknown> | null {
  const withoutFence = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
  const firstBrace = withoutFence.indexOf('{')
  const lastBrace = withoutFence.lastIndexOf('}')
  if (firstBrace < 0 || lastBrace <= firstBrace) return null
  try {
    const parsed = JSON.parse(withoutFence.slice(firstBrace, lastBrace + 1)) as unknown
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 兼容代码块 JSON 与普通文本，模型格式漂移时仍保留可读结果。 */
export function parseMeetingSummaryResponse(
  content: string,
  metadata: MeetingSummaryMetadata,
): MeetingSummary {
  const parsed = extractJsonObject(content)
  if (!parsed) {
    return {
      overview: content.trim(),
      keyPoints: [],
      decisions: [],
      actionItems: [],
      topics: [],
      ...metadata,
    }
  }

  return {
    overview: optionalString(parsed.overview) ?? content.trim(),
    keyPoints: stringArray(parsed.keyPoints),
    decisions: stringArray(parsed.decisions),
    actionItems: parseActionItems(parsed.actionItems),
    topics: stringArray(parsed.topics),
    ...metadata,
  }
}
