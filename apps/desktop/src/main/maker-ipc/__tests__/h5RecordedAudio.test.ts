import { expect, it } from 'vitest';
import { matchesH5Recording } from '../h5RecordedAudio.js';

function mp4Box(kind: string, ...parts: Buffer[]): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + parts.reduce((total, part) => total + part.length, 0));
  header.write(kind, 4, 'ascii');
  return Buffer.concat([header, ...parts]);
}

it('requires an audio-only track in a generic ISO MP4 container', () => {
  const ftyp = mp4Box('ftyp', Buffer.from('isom0000'));
  const track = (handler: string) =>
    mp4Box('trak', mp4Box('mdia', mp4Box('hdlr', Buffer.alloc(8), Buffer.from(handler))));
  expect(
    matchesH5Recording(Buffer.concat([ftyp, mp4Box('moov', track('soun'))]), 'audio/mp4'),
  ).toBe(true);
  expect(
    matchesH5Recording(
      Buffer.concat([ftyp, mp4Box('moov', track('soun'), track('vide'))]),
      'audio/mp4',
    ),
  ).toBe(false);
});

it('requires audio track metadata in a WebM recorder container even with open Segment and Cluster', () => {
  const fixture = (type: string) =>
    Buffer.from(`1a45dfa3874282847765626d18538067ff1654ae6b85ae838381${type}1f43b675ff`, 'hex');
  expect(matchesH5Recording(fixture('02'), 'audio/webm')).toBe(true);
  expect(matchesH5Recording(fixture('01'), 'audio/webm')).toBe(false);
});
