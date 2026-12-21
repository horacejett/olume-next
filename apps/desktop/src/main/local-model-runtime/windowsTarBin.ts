// Copyright 2026 XD Inc. Apache-2.0. OLUME 适配 makecindy/cindy v0.1.198 windowsTarBin.ts。
export function windowsTarBin(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.windir || 'C:\\Windows';
  return `${root}\\System32\\tar.exe`;
}
