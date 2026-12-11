import { equal, match, rejects } from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { extractDocumentText } from '../node/document-text.js';

test('GBrain imports Office, RTF and text documents as plain text', async () => {
  const docx = new JSZip();
  docx.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  docx.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Pump inspection notes</w:t></w:r></w:p></w:body></w:document>');
  match(await extractDocumentText('equipment.docx', await docx.generateAsync({ type: 'nodebuffer' })), /Pump inspection notes/u);
  equal(await extractDocumentText('equipment.rtf', Buffer.from('{\\rtf1\\ansi Check the valve.}')), 'Check the valve.');
  equal(await extractDocumentText('equipment.md', Buffer.from('泵站说明')), '泵站说明');
  await rejects(extractDocumentText('fake.docx', Buffer.from('Not a ZIP document')));
});

test('GBrain extracts the text layer of a PDF without an OCR service', async () => {
  const stream = 'BT /F1 12 Tf 72 720 Td (Inspect the pump seal.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, '0');
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${offset} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  match(await extractDocumentText('inspection.pdf', Buffer.from(pdf)), /Inspect the pump seal\./u);
});
