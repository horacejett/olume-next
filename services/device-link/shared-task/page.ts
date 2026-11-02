import { createHash } from "node:crypto";
import { sharedTaskInvitationServer } from "../../../packages/device-link/src/sharedTaskInvitation.ts";

/** 只在浏览器处理fragment；不读取账户、任务详情或向服务提交邀请。 */
export function sharedTaskPage(publicBaseUrl: string) {
  const base = sharedTaskInvitationServer(publicBaseUrl);
  if (!base || new URL(base).pathname !== "/")
    throw Error("共享任务公开地址须为固定origin");
  const script = `(() => {
"use strict";
const base=${JSON.stringify(base).replace(/</g, "\\u003c")}, open=document.getElementById("open"), copy=document.getElementById("copy"), status=document.getElementById("status");
function render(){
open.hidden=true;copy.hidden=true;copy.onclick=null;
const match=location.search?null:/^([A-Za-z0-9_-]{43})(?:\\?app=(cindy|cindycn|cindydev|olume|olumecn|olumedev))?$/.exec(location.hash.slice(1));
status.textContent=match?"在 OLUME 中登录后加入共享任务。也可以复制链接，在客户端的「加入共享任务」中粘贴。":"邀请链接不完整，请向分享者索取完整链接。";
if(!match)return;
open.href="olume-next://shared-task/join?invitation="+encodeURIComponent(match[1])+"&server="+encodeURIComponent(base);open.hidden=false;copy.hidden=false;
copy.onclick=async()=>{try{await navigator.clipboard.writeText(base+"/shared-task/join#"+location.hash.slice(1));status.textContent="邀请链接已复制。";}catch{status.textContent="请从地址栏复制完整链接。";}};
}
addEventListener("hashchange",render);render();
})();`;
  const css = `:root{color-scheme:light dark;font:16px/1.6 system-ui;color:#24372f;background:#edf2ed}body{margin:0}main{max-width:480px;margin:15vh auto;padding:36px;background:#fff;border-radius:24px;box-shadow:0 12px 48px #1232}h1{line-height:1.3}nav{display:flex;gap:24px;flex-wrap:wrap}a,button{font:inherit;color:#246c53}button{border:0;background:transparent;text-decoration:underline;cursor:pointer}a:focus-visible,button:focus-visible{outline:3px solid #538d78;outline-offset:4px}[hidden]{display:none!important}@media(max-width:560px){main{margin:8vh 20px;padding:28px}}@media(prefers-color-scheme:dark){:root{color:#ecf2ee;background:#121a17}main{background:#1c2722}a,button{color:#a0ddbc}}`;
  const hash = (value: string) =>
    createHash("sha256").update(value).digest("base64");
  return {
    csp: `default-src 'none'; script-src 'sha256-${hash(script)}'; style-src 'sha256-${hash(css)}'; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    html: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>OLUME · 共享任务</title><style>${css}</style><main><p>OLUME</p><h1>加入共享任务</h1><p id="status">请在 OLUME 中打开此邀请。</p><nav aria-label="邀请操作"><a id="open" hidden>打开 OLUME</a><button id="copy" hidden>复制邀请链接</button></nav><noscript>请从地址栏复制完整链接，在 OLUME 中粘贴。</noscript></main><script>${script}</script></html>`,
  };
}
