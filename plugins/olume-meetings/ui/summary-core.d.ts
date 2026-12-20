type Summary = import('../.types/contracts').MeetingSummary;
  export function parseMeetingSummaryResponse(content: string, metadata: Pick<Summary, 'model' | 'language' | 'template' | 'generatedAt'>): Summary;
export function renameSummarySpeaker(summary: Summary, previous: string, next: string): Summary;
export { MEETING_DOUBAO_RESOURCES } from '../.port/legacy/types/meeting';
export { summaryInstructions, TEMPLATE_INSTRUCTIONS } from '../.port/legacy/main/lib/meeting/meeting-summary';
