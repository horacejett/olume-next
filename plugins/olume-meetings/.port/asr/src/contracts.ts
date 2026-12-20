import type { Transcript } from '../../../.types/contracts.js';

export type GhostAudioTranscript = Transcript;
export type StreamingPostInit = RequestInit & { method: 'POST'; redirect: 'error'; duplex: 'half' };
