// 生成可交给 OLUME_KNOWLEDGE_UPSTREAM_DIR 的独立快照。只保存数据，不运行上游脚本。
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import JSZip from 'jszip'

const { sources } = JSON.parse(await readFile(new URL('upstream-surface.json', import.meta.url)))
if (!process.argv[2]) throw new Error('请指定新建的快照目录。可附加 weknora=提交号 等参数检查上游变更。')
const directory = resolve(process.argv[2])
const refs = new Map()
for (const option of process.argv.slice(3)) {
  const pair = option.match(/^([a-z]+)=(HEAD|[a-f0-9]{40}|\d+\.\d+\.\d+)$/u)
  if (!pair || !Object.hasOwn(sources, pair[1])) throw new Error('无效的上游版本')
  refs.set(pair[1], pair[2])
}
const curl = promisify(execFile)
async function fetchFile(url) {
  const { stdout } = await curl('curl', ['-q', '-fsSL', '--proto', '=https', '--max-time', '45',
    '--retry', '2', url], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 })
  return stdout
}
await mkdir(directory, { recursive: true })
const contracts = join(directory, 'contracts')
await mkdir(contracts)
await Promise.all(Object.entries(sources).map(async ([name, source]) => {
  const ref = refs.get(name) ?? source.revision
  const url = source.url.replace(source.revision, ref)
  let extract
  if (name === 'ima') {
    const bytes = await fetchFile(url)
    if (ref === source.revision && createHash('sha256').update(bytes).digest('hex') !== source.sha256) {
      throw new Error('腾讯 ima 发布包与固定摘要不符')
    }
    await writeFile(join(directory, 'ima.zip'), bytes)
    const zip = await JSZip.loadAsync(bytes)
    extract = path => zip.file(path).async('nodebuffer')
  } else {
    const snapshot = await fetchFile(url + '?recursive=1')
    const { sha, tree, truncated } = JSON.parse(snapshot)
    if (truncated !== false || !tree?.length || !/^[a-f0-9]{40}$/u.test(sha)) throw new Error(name + ' 源码树不完整')
    await writeFile(join(directory, name + '-tree.json'), snapshot)
    const repo = new URL(url).pathname.split('/').slice(2, 4).join('/')
    const blobs = new Map(tree.filter(item => item.type === 'blob').map(item => [item.path, item.sha]))
    const hash = bytes => createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
    extract = async (path, file) => {
      // 只复用和新拉取的上游 Git 对象完全一致的文件。
      const cache = process.env.OLUME_KNOWLEDGE_UPSTREAM_CACHE
      if (cache) {
        const bytes = await readFile(join(cache, file)).catch(() => undefined)
        if (bytes && hash(bytes) === blobs.get(path)) return bytes
      }
      const bytes = await fetchFile('https://raw.githubusercontent.com/' + repo + '/' + sha + '/' + path)
      if (hash(bytes) !== blobs.get(path)) throw new Error(name + ' 源码校验失败 ' + path)
      return bytes
    }
  }
  const inputs = Object.entries(source.inputs)
  while (inputs.length) {
    await Promise.all(inputs.splice(0, 2).map(async ([file, [path]]) => {
      await writeFile(join(contracts, file), await extract(path, file))
    }))
  }
  console.log(name, ref)
}))
