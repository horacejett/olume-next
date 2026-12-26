import { classifyModel } from '@cindy/model-providers';
import type { TFunction } from 'i18next';

/** Editorial display copy only: never use a description to infer routing or capabilities.
 * Families intentionally accept future versions; new families remain visible without a blurb.
 * Raw catalog descriptions are retained in the catalog, but never used as UI fallback.
 */
const families: ReadonlyArray<readonly [RegExp, string]> = [
  [/^gpt-.*\[1m\]$/, 'longContext'],
  [/^gpt-.*-cyber(?:-|$)/, 'security'],
  [/^gpt-.*-astra(?:-|$)/, 'research'],
  [/^gpt-.*(?:-luna|-mini|-nano|-spark)(?:-|$)/, 'quickCoding'],
  [/^(?:gpt-.*-pro(?:-|$)|o[134](?:-|$))/, 'reasoning'],
  [/^gpt-/, 'coding'],
  [/^claude-fable-/, 'sustainedWork'],
  [/^claude-opus-/, 'complexWork'],
  [/^claude-sonnet-/, 'everydayWork'],
  [/^claude-haiku-/, 'quickAnswers'],
  [/^claude-/, 'everydayWork'],
  [/^gemini-.*flash-lite/, 'shortTasks'],
  [/^gemini-.*flash/, 'everydayWork'],
  [/^gemini-/, 'research'],
  [/^deepseek-.*(?:-vision|-vl)/, 'everydayWork'],
  [/^deepseek-.*-flash(?:-|$)/, 'everydayWork'],
  [/^deepseek-/, 'reasoning'],
  [/^qwen(?:\d|[-/])/, 'writingAndCoding'],
  [/^kimi-.*-code(?:-|$)/, 'coding'],
  [/^k3(?:\.\d+)?(?:-|$)/, 'coding'],
  [/^kimi-/, 'readingAndWriting'],
  [/^glm-/, 'writingAndCoding'],
  [/^(?:doubao-)?seed-\d/, 'everydayWork'],
  [/^(?:hy\d|hunyuan(?:-|\d))/, 'readingAndWriting'],
  [/^minimax-/, 'coding'],
  [/^mimo-.*-flash(?:-|$)/, 'everydayWork'],
  [/^mimo-/, 'reasoning'],
  [/^(?:spark-x|xing|seed-oss-)\d/, 'everydayWork'],
  [/^ling-.*flash(?:-|$)/, 'quickAnswers'],
  [/^longcat-/, 'reasoning'],
  [/^paddleocr-vl(?:-|$)/, 'readingAndWriting'],
  [/^gui-plus(?:-|$)/, 'reasoning'],
  [/^step-.*-flash(?:-|$)/, 'quickAnswers'],
  [/^step-\d/, 'reasoning'],
  [/^stepaudio-\d+(?:\.\d+)*-realtime$/, 'realtime'],
  [/^(?:stepaudio-\d+(?:\.\d+)*-chat|step-audio-(?:\d|r\d))/, 'everydayWork'],
  [/^macaron-.*-coding(?:-|$)/, 'coding'],
  [/^(?:macaron-v\d|gemma[-:]?\d|ling-\d|xsparkx\d)/, 'everydayWork'],
  [/^xopkimi.*code$/, 'coding'],
  [/^xopkimi/, 'readingAndWriting'],
  [/^(?:xopglm|x(?:op\d*|s)?qwen)/, 'writingAndCoding'],
  [/^(?:xophunyuan|xoppaddleocr|xopdeepseekocr)/, 'readingAndWriting'],
  [/^xopdeepseek.*flash/, 'everydayWork'],
  [/^(?:xopdeepseek|xdeepseekr|nemotron-\d|mistral-large-\d)/, 'reasoning'],
  [/^xminimaxm\d/, 'coding'],
  [/^(?:beam|ergo|inkling-2-small)$/, 'everydayWork'],
  [/^tongyi-(?:intent-detect|xiaomi-analysis)(?:-|$)/, 'reasoning'],
  [/^unisound-u\d/, 'everydayWork'],
  [/^muse-spark-/, 'everydayWork'],
  [/^muse-wonder-/, 'complexWork'],
  [/^grok-(?:build|code)-/, 'coding'],
  [/^grok-/, 'reasoning'],
  [/^agnes-video-\d/, 'video'],
  [/^agnes-.*-flash(?:-|$)/, 'everydayWork'],
  [/^agnes-/, 'reasoning'],
];

const categoryKeys: Readonly<Record<string, string>> = {
  image: 'image', video: 'video', tts: 'speech', stt: 'transcription',
  realtime: 'realtime', embedding: 'embedding', compression: 'compression',
};

export function modelDescriptionKey(model: { id: string; group?: string; mode?: string }): string | undefined {
  if ((model.id === 'auto' || model.id === 'xd/auto') &&
      (model.mode === undefined || model.mode === 'chat' || model.mode === 'responses')) {
    return 'automaticRouting';
  }
  // A vendor grouping like "gpt" must not turn GPT Image into a coding model.
  const inferredCategory = classifyModel({ id: model.id, mode: model.mode });
  const category = model.mode !== undefined || Object.hasOwn(categoryKeys, inferredCategory)
    ? inferredCategory : classifyModel(model);
  if (Object.hasOwn(categoryKeys, category)) return categoryKeys[category];
  // An explicitly non-chat/unknown mode must not inherit a chat-family blurb.
  if (category === 'other' || category === 'audio' || category === 'decision' || category === 'rerank') return undefined;
  let id = model.id.toLowerCase().split('/').at(-1) ?? '';
  // Registry internal XD IDs have flattened route prefixes. Wire IDs usually don't.
  if (model.id.startsWith('xd/')) {
    id = id.replace(/^(?:codex|z-ai|moonshotai|deepseek|tencent|meta)-(?=gpt-|glm-|kimi-|deepseek-|hy\d|muse-)/, '');
  }
  return families.find(([pattern]) => pattern.test(id))?.[1];
}

export function localizedModelDescription(
  model: { id: string; group?: string; mode?: string },
  t: TFunction,
): string | undefined {
  const key = modelDescriptionKey(model);
  if (!key) return undefined;
  return t(`modelDescriptions.${key}`, { defaultValue: '' }) || undefined;
}
