// 由同一份平台清单和公告生成静态下载页。页面禁用脚本，无第三方资源。
import fs from 'node:fs';
import path from 'node:path';

const products = {
  'darwin-arm64': ['Mac', 'Apple 芯片', 'dmg'],
  'darwin-x64': ['Mac', 'Intel 芯片', 'dmg'],
  'win32-x64': ['Windows', 'x64', 'exe'],
  'win32-arm64': ['Windows', 'ARM64', 'exe'],
};
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function topics(notes) {
  return notes.topics.map(({title, text}) =>
    `<section><h3>${escape(title)}</h3><p>${escape(text)}</p></section>`).join('\n');
}

export function writeDownloadPage(root, manifest, notes, history) {
  const {platformKey: key, app: {version, installer}} = manifest;
  const [os, chip, ext] = products[key];
  const stem = `${version}-${key}`;
  if (notes.version !== version || !/^\d+\.\d+\.\d+$/.test(version)
    || installer.file !== `desktop/${stem}/olume-next-${stem}.${ext}`
    || !/^[a-f0-9]{64}$/.test(installer.sha256)) throw new Error('安装包与更新说明不匹配');
  const icon = fs.readFileSync(new URL('../../resources/icon.png', import.meta.url)).toString('base64');
  const previous = history.map(n =>
    `<details><summary>OLUME ${escape(n.version)}<time>${escape(n.date)}</time></summary>${topics(n)}</details>`).join('\n');
  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer">
<title>下载 OLUME ${version} · ${os}（${chip}）</title>
<link rel="icon" href="data:image/png;base64,${icon}">
<style>
:root{color-scheme:light dark;--ink:#191a21;--muted:#555866;--divider:#dedfe6;--accent:#5145cd;--bg:#fff}
@media(prefers-color-scheme:dark){:root{--ink:#f6f6fa;--muted:#b8bac8;--divider:#383944;--accent:#5748d4;--bg:#14151c}}
*{box-sizing:border-box}
body{margin:0;color:var(--ink);background:var(--bg);font:1.0625rem/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
main{width:min(100% - 44px,720px);margin:0 auto;padding:clamp(28px,6vh,70px) 0 60px}
header{display:flex;align-items:center;gap:20px}
img{width:88px;height:88px;border-radius:21%}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(1.75rem,5vw,2.5rem);letter-spacing:-.025em;line-height:1.2}
h2{font-size:1.375rem;line-height:1.35;margin-bottom:14px}
h3{font-size:1.0625rem;font-weight:600}
p{color:var(--muted);margin-top:5px;text-wrap:pretty}
.lead{margin:24px 0 16px;color:var(--ink)}
a{display:inline-flex;align-items:center;justify-content:center;min-height:48px;gap:12px;padding:10px 24px;background:var(--accent);border-radius:30px;font-weight:600;color:white;text-decoration:none}
a:hover{background:#473ab5}
a:focus-visible,summary:focus-visible{outline:3px solid #669bff;outline-offset:4px}
svg{width:20px;height:20px}
.meta,time,footer,code{font-size:.875rem;color:var(--muted)}
.meta{margin:12px 0}
aside{font-size:.9375rem;margin-top:18px;color:var(--muted)}
article{border-top:1px solid var(--divider);margin-top:27px;padding-top:25px}
section{margin:18px 0}
summary{cursor:pointer;line-height:1.5;padding:12px 0;min-height:46px;font-weight:600}
time{float:right;font-weight:400}
code{display:block;overflow-wrap:anywhere;user-select:all}
footer{border-top:1px solid var(--divider);padding-top:18px;margin-top:20px}
@media(max-width:520px){header{gap:14px}img{width:65px;height:65px}a{display:flex;width:100%}time{float:none;display:block}}
</style>
</head>
<body><main>
<header><img alt="" src="data:image/png;base64,${icon}"><div><h1>OLUME ${version}</h1><p>${os} · ${chip}</p></div></header>
<p class="lead">${escape(notes.intro)}</p>
<a href="${installer.file}" download><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>下载 ${os} 版</a>
<p class="meta">${ext.toUpperCase()} · ${(installer.size / 1e6).toFixed(1)} MB · ${os === 'Mac' ? '已通过 Apple 公证' : '已通过数字签名验证'}</p>
<aside>安装前请备份数据，并退出正在运行的 OLUME。${os === 'Mac' ? '打开 DMG 后，将 OLUME 拖入「应用程序」文件夹。' : '打开安装程序，按提示完成安装。'}</aside>
<article><h2>本次更新</h2><p class="meta">${escape(notes.date)}</p>${topics(notes)}</article>
${previous ? '<article><h2>历史版本</h2>' + previous + '</article>' : ''}
<footer><details><summary>查看文件校验值（SHA-256）</summary><code>${installer.sha256}</code></details></footer>
</main></body></html>\n`;
  fs.writeFileSync(path.join(root, key + '.html'), html, { flag: 'wx' });
}
