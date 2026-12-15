/**
 * AskUserQuestionBubble
 * ---------------------------------------------------------------------------
 * Surfaces answered AskUserQuestion calls back into the chat stream as Q/A
 * pairs, so the original prompt and the user's answer remain visible together
 * after the agent moves on.
 *
 * 重启时仅对主进程识别的待答卡开放补答，正在进行的问题仍由输入区处理。
 *
 * Answer shapes covered:
 *   - single-select option       → plain label string
 *   - single-select custom input → plain typed string
 *   - multi-select               → JSON array string (multiple items)
 * Multiple selected items render as separate lines under the same A row.
 * Skipped/empty answers render a muted localized placeholder.
 *
 * Design reference: AskUserQuestion answered card — compact Q/A prefix style.
 */

import { useState } from 'react';
import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { visibleAskOptions } from '@cindy/maker-shared';
import { cn } from '@/lib/utils';
import { encodeMultiSelectAnswer } from '@cindy/maker-shared/interaction';
import { Button } from '@/components/ui/button';
import type { AskUserQuestionItem, ChatMessage } from '@/lib/makerChatStore';

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

interface AskUserQuestionBubbleProps {
  message: ChatMessage;
  sessionId?: string;
  readOnly?: boolean;
  autoOpenFollowUp?: boolean;
  onFollowUp?: (
    questions: AskUserQuestionItem[],
    answers: Record<string, string>,
  ) => Promise<boolean> | boolean | void;
}

interface QuestionAnswerPair {
  question: string;
  answerItems: string[];
  skipped: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Decode one stored answer into its individual selected items. Multi-select is
 * persisted as a JSON array string (selected labels + optional custom text) →
 * one item each. Everything else (single label / custom text) is a single
 * plain-string item. Empty/whitespace entries are dropped.
 */
function parseAnswerItems(answer: string, question?: NonNullable<ChatMessage['askUserQuestions']>[number]): string[] {
  const trimmed = answer.trim();
  if (!trimmed) return [];
  if (!trimmed.startsWith('[')) return [answer];
  const options = question && !question.multiSelect ? visibleAskOptions(question.options) : undefined;
  if (options?.length === 0) return [answer];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      if (options) {
        const offered = (value: unknown) => options.some(({ label }) => label === value);
        if (offered(answer) || parsed.length !== 2 || !offered(parsed[0])) return [answer];
      }
      return parsed.map(String).filter((s) => s.trim() !== '');
    }
  } catch {
    // An unparseable array-like reply is plain text.
  }
  return [answer];
}

function buildQuestionAnswerPairs(message: ChatMessage): QuestionAnswerPair[] {
  const {
    askUserQuestions: questions,
    askUserAnswers: answersMap,
    askUserReply: legacyReply,
  } = message;

  if (questions && questions.length > 0) {
    return questions.map((q) => {
      const rawAnswer = (q.id ? answersMap?.[q.id] : undefined) ?? answersMap?.[q.question] ?? '';
      const answerItems = parseAnswerItems(rawAnswer, q);
      return {
        question: q.question,
        answerItems,
        skipped: answerItems.length === 0,
      };
    });
  }

  if (legacyReply == null) return [];

  const answerItems = parseAnswerItems(legacyReply);
  return [
    {
      question: message.content.trim(),
      answerItems,
      skipped: answerItems.length === 0,
    },
  ];
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

interface FollowUpDraft {
  selected: string[];
  custom: string;
}

interface FollowUpEditorProps {
  questions: AskUserQuestionItem[];
  onFollowUp: NonNullable<AskUserQuestionBubbleProps['onFollowUp']>;
}

// 提交只携带填写过的题目，失败时保留原稿。
function FollowUpEditor({ questions, onFollowUp }: FollowUpEditorProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, FollowUpDraft>>({});
  const update = (index: number, draft: FollowUpDraft) => {
    setFailed(false);
    setDrafts((prev) => ({ ...prev, [index]: draft }));
  };

  const answers: Record<string, string> = Object.create(null);
  const answeredQuestions = questions.filter((q, index) => {
    const draft = drafts[index];
    if (!draft || (!draft.custom.trim() && !draft.selected.length)) return false;
    answers[q.id || q.question] = q.multiSelect
      ? encodeMultiSelectAnswer(visibleAskOptions(q.options), new Set(draft.selected), draft.custom)
      : draft.custom.trim() || draft.selected[0];
    return true;
  });

  const submit = async () => {
    if (submitting || !answeredQuestions.length) return;
    setSubmitting(true);
    setFailed(false);
    try {
      if (await onFollowUp(answeredQuestions, answers) === false) {
        setFailed(true);
        return;
      }
      setOpen(false);
      setDrafts({});
    } catch {
      setFailed(true);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex w-full min-w-0 select-text flex-col gap-3 rounded-xl border border-[var(--border-default)] bg-[var(--surface-elevated)] px-4 py-3.5">
      {questions.map((q, index) => {
        const draft = drafts[index] ?? { selected: [], custom: '' };
        return (
          <div key={index} className="min-w-0 space-y-2">
            <div className="whitespace-pre-wrap text-13 font-medium text-[var(--text-primary)] [overflow-wrap:anywhere]">{q.question}</div>
            {open && (
              <div data-testid={`ask-user-followup-editor-${index}`} className="flex min-w-0 flex-col gap-2">
                {visibleAskOptions(q.options).map((opt, optIdx) => {
                  const selected = draft.selected.includes(opt.label);
                  const frame = cn(
                    'flex w-full min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2 text-left',
                    selected ? 'border-[var(--border-strong)] bg-[var(--surface-chip)]'
                      : 'border-[var(--border-default)] hover:bg-[var(--ask-option-hover)]',
                  );
                  const copy = (
                    <span className="min-w-0 flex-1 text-13 text-[var(--text-primary)] [overflow-wrap:anywhere]">
                      {opt.label}
                      {opt.description && <span className="mt-0.5 block text-12 text-[var(--text-secondary)]">{opt.description}</span>}
                    </span>
                  );
                  return q.multiSelect ? (
                    <label key={optIdx} className={frame}>
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={submitting}
                        onChange={() => update(index, {
                          ...draft,
                          selected: selected ? draft.selected.filter((label) => label !== opt.label) : [...draft.selected, opt.label],
                        })}
                      />
                      {copy}
                    </label>
                  ) : (
                    <button
                      key={optIdx}
                      type="button"
                      disabled={submitting}
                      aria-pressed={selected}
                      onClick={() => update(index, { selected: [opt.label], custom: '' })}
                      className={cn(frame, 'focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]')}
                    >
                      {copy}
                      {selected && <Check size={14} aria-hidden="true" />}
                    </button>
                  );
                })}
                <input
                  type="text"
                  data-testid={`ask-user-followup-input-${index}`}
                  aria-label={q.question}
                  value={draft.custom}
                  disabled={submitting}
                  onChange={(event) => {
                    const custom = event.target.value;
                    update(index, { custom, selected: !q.multiSelect && custom.trim() ? [] : draft.selected });
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      void submit();
                    }
                  }}
                  placeholder={t('chat.askUserQuestion.answerPlaceholder')}
                  className="h-9 w-full min-w-0 rounded-lg border border-[var(--ask-input-border)] bg-[var(--ask-input-bg)] px-3 text-13 text-[var(--ask-input-text)] placeholder:text-[var(--ask-input-placeholder)] focus:border-[var(--chat-input-border-focus)]"
                />
              </div>
            )}
          </div>
        );
      })}
      {open && failed && <div role="alert" className="text-12 text-[var(--text-danger)]">{t('newChat.permissionPrompt.submissionFailed')}</div>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" data-testid="ask-user-followup-toggle"
          aria-expanded={open} disabled={submitting} onClick={() => setOpen(!open)}>
          {t(open ? 'chat.askUserQuestion.close' : 'chat.askUserQuestion.restoreAriaLabel')}
        </Button>
        {open && (
          <Button type="button" variant="primary" size="sm" data-testid="ask-user-followup-submit"
            loading={submitting} disabled={submitting || !answeredQuestions.length} onClick={() => void submit()}>
            {t('chat.askUserQuestion.sendAndContinue')}
          </Button>
        )}
      </div>
    </div>
  );
}

export function AskUserQuestionBubble({
  message, sessionId, readOnly, autoOpenFollowUp, onFollowUp,
}: AskUserQuestionBubbleProps) {
  const { t } = useTranslation();
  const { askUserStatus: status } = message;

  if (status === 'expired' && autoOpenFollowUp && !readOnly && onFollowUp) {
    const questions = message.askUserQuestions?.length ? message.askUserQuestions
      : message.content.trim() ? [{ question: message.content.trim() }] : [];
    if (!questions.length) return null;
    return <FollowUpEditor key={`${sessionId}:${message.clientId}`} questions={questions} onFollowUp={onFollowUp} />;
  }
  if (status !== 'answered') return null;

  const pairs = buildQuestionAnswerPairs(message);

  if (pairs.length === 0) return null;

  return (
    <div
      className={cn(
        'flex w-full min-w-0 flex-col gap-[8px]',
        'rounded-[12px] border border-[var(--border-default)]',
        'bg-[var(--surface-elevated)] p-[14px_16px]',
        'select-text',
      )}
    >
      {pairs.map((pair, index) => (
        <div
          key={index}
          className={cn(
            'flex min-w-0 flex-col gap-[8px]',
            index > 0 && 'border-t border-[var(--border-default)] pt-[8px]',
          )}
        >
          {pair.question && (
            <div className="flex min-w-0 items-start gap-[8px]">
              <span className="mt-[2px] w-[14px] shrink-0 select-none text-11 font-medium leading-[1.4] text-[var(--text-tertiary)]">
                Q
              </span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap text-13 font-normal leading-[1.45] text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                {pair.question}
              </span>
            </div>
          )}

          <div className="flex min-w-0 items-start gap-[8px]">
            <span className="mt-[1px] w-[14px] shrink-0 select-none text-12 font-medium leading-[1.4] text-[var(--text-primary)]">
              ✓
            </span>
            {pair.skipped ? (
              <span className="min-w-0 flex-1 whitespace-pre-wrap text-13 font-medium italic leading-[1.45] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
                {t('chat.askUserQuestion.skippedAnswer')}
              </span>
            ) : (
              <div className="flex min-w-0 flex-1 flex-col gap-[2px]">
                {pair.answerItems.map((item, itemIndex) => (
                  <span
                    key={itemIndex}
                    className="whitespace-pre-wrap text-13 font-medium leading-[1.45] text-[var(--text-primary)] [overflow-wrap:anywhere]"
                  >
                    {item}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
