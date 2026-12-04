import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

import { formatImPdfReference, normalizeImPdfReferences } from '../pdfReferences.js';
import { collectXdtFileLinks, stripXdtFileLinks } from '../xdtRefs.js';

const workspace = path.resolve('fixture-workspace');
const report = path.join(workspace, '成果 100% (终稿).PDF');

describe('normalizeImPdfReferences', () => {
  it('converges desktop links, local file URLs and Markdown destinations into the existing file protocol', () => {
    const desktopLink = `[结果 PDF](xdt-file://local/?path=${encodeURIComponent(report)}&v=3)`;
    const relativeLink = '[下载](成果%20100%25%20%28终稿%29.PDF)';
    const fileUrl = pathToFileURL(report).href.replace(/[()]/gu, (char) => char === '(' ? '%28' : '%29');
    const text = `已生成报告。\n${desktopLink}\n${relativeLink}\n[第三次引用](${fileUrl})`;
    const normalized = normalizeImPdfReferences(text, workspace);

    expect(collectXdtFileLinks(normalized)).toEqual([{ alt: '结果 PDF', absPath: report }]);
    expect(stripXdtFileLinks(normalized).trim()).toBe('已生成报告。');
    expect(normalizeImPdfReferences(normalized, workspace)).toBe(normalized);
  });

  it('recognizes standalone names, list entries and backticked paths with spaces', () => {
    const text = '1. report.pdf\n- `成果 100% (终稿).PDF`\n[相对链接](<output/我的 文件.pdf>)';
    const files = collectXdtFileLinks(normalizeImPdfReferences(text, workspace));
    expect(files.map(({ absPath }) => absPath)).toEqual([
      path.join(workspace, 'report.pdf'),
      report,
      path.join(workspace, 'output', '我的 文件.pdf'),
    ]);
  });

  it('keeps externally hosted files, fenced examples, prose, images and other types out of the conversion', () => {
    const text = [
      '请阅读 report.pdf 的第三页。',
      '[远程](https://example.test/report.pdf)',
      '[远程](file://other-host/report.pdf)',
      '[文档](report.docx)',
      '![示例](report.pdf)',
      '示例 `[文件](report.pdf)`',
      '```sh',
      'report.pdf',
      '[示例](report.pdf)',
      '```',
    ].join('\n');
    expect(normalizeImPdfReferences(text, workspace)).toBe(text);
    expect(normalizeImPdfReferences('report.pdf', undefined)).toBe('report.pdf');
  });

  it('keeps invalid device query paths and oversized replies out of normalization', () => {
    const invalid = [
      '[重复参数](xdt-file://local/?path=%2Freport.pdf&path=%2Fother.pdf)',
      '[相对目录](xdt-file://local/?path=report.pdf)',
      '[嵌入控制字符](invalid%00.pdf)',
      'x'.repeat(4096) + '.pdf',
    ].join('\n');
    expect(normalizeImPdfReferences(invalid, workspace)).toBe(invalid);
    const many = Array.from({ length: 18 }, (_, i) => `doc-${i}.pdf`).join('\n');
    expect(collectXdtFileLinks(normalizeImPdfReferences(many, workspace))).toHaveLength(16);
  });

  it('preserves the exact local filename through a generated attachment reference', () => {
    expect(collectXdtFileLinks(formatImPdfReference(report))).toEqual([
      { alt: '成果 100% (终稿).PDF', absPath: report },
    ]);
  });
});
