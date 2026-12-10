// Port of OLume ac41af3ca, office-text-extractor.ts.
/**
 * Office 文档纯文本兼容层。
 *
 * 隔离 officeparser 的大版本 API，业务代码只依赖稳定的字符串输出。
 */

import { extname } from 'node:path'
import type { OfficeParserConfig, SupportedFileType } from 'officeparser'

const OFFICE_DECOMPRESSION_LIMITS = {
  maxUncompressedBytes: 128 * 1024 * 1024,
  maxZipEntries: 10_000,
  maxTableCells: 1_000_000,
} satisfies NonNullable<OfficeParserConfig['decompressionLimits']>

const OFFICE_FILE_TYPE_BY_EXTENSION: Readonly<Record<string, SupportedFileType>> = {
  '.docx': 'docx',
  '.docm': 'docx',
  '.dotx': 'docx',
  '.dotm': 'docx',
  '.xlsx': 'xlsx',
  '.xlsm': 'xlsx',
  '.xltx': 'xlsx',
  '.xltm': 'xlsx',
  '.pptx': 'pptx',
  '.pptm': 'pptx',
  '.potx': 'pptx',
  '.potm': 'pptx',
  '.ppsx': 'pptx',
  '.ppsm': 'pptx',
  '.odt': 'odt',
  '.ods': 'ods',
  '.odp': 'odp',
}

export type OfficeTextInput = string | Buffer | ArrayBuffer | Uint8Array

const ZIP_BASED_OFFICE_TYPES = new Set<SupportedFileType>([
  'docx',
  'xlsx',
  'pptx',
  'odt',
  'ods',
  'odp',
])

function hasZipLocalFileHeader(input: Buffer | ArrayBuffer | Uint8Array): boolean {
  const bytes = input instanceof ArrayBuffer
    ? new Uint8Array(input)
    : new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  return bytes.length >= 4
    && bytes[0] === 0x50
    && bytes[1] === 0x4b
    && bytes[2] === 0x03
    && bytes[3] === 0x04
}

function assertOfficeContainer(input: OfficeTextInput, fileType?: SupportedFileType): void {
  if (
    typeof input !== 'string'
    && fileType
    && ZIP_BASED_OFFICE_TYPES.has(fileType)
    && !hasZipLocalFileHeader(input)
  ) {
    throw new Error(`文件内容不是有效的 ${fileType.toUpperCase()} 文档`)
  }
}

/**
 * 将宏、模板和放映格式映射回对应的 OOXML 基础类型。
 *
 * Buffer 没有文件名，显式提示可以避免仅依赖 magic bytes 造成格式误判。
 */
export function getOfficeParserFileType(filePath: string): SupportedFileType | undefined {
  return OFFICE_FILE_TYPE_BY_EXTENSION[extname(filePath).toLowerCase()]
}

/**
 * 使用 officeparser 7 的 AST API 提取纯文本。
 *
 * 输出设置保持接近旧版 parseOfficeAsync：保留备注，不渲染图片占位符，
 * 表格和列表使用朴素文本布局。解压限制显式锁定为当前安全默认值，避免上游
 * 将来放宽默认值时扩大本地文档解析的资源边界。
 */
export async function parseOfficeText(
  input: OfficeTextInput,
  fileType?: SupportedFileType,
): Promise<string> {
  assertOfficeContainer(input, fileType)
  const { parseOffice } = await import('officeparser')
  const ast = await parseOffice(input, {
    fileType,
    ocr: false,
    decompressionLimits: OFFICE_DECOMPRESSION_LIMITS,
  })
  const result = await ast.to('text', {
    includeImages: false,
    textConfig: {
      preserveLayout: false,
      renderNotes: true,
    },
  })
  return result.value
}
