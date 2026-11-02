import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

// v121 chatInvitation.ts 的 fragment 合同；公开页源码未开放，因此只适配无账号的手动转交。
// 不自动打开外部应用或调用接受接口，用户在当前账号的客户端预览后明确加入。
export const invitationPageScript = `(() => {
  const status = document.getElementById('status');
  const copy = document.getElementById('copy');
  const match = /^#([A-Za-z0-9_-]{43})(?:\\?app=(cindy|cindycn|cindydev|olume|olumecn|olumedev))?$/.exec(location.hash);
  history.replaceState(null, '', location.pathname);
  if (!match) { status.textContent = '邀请口令不完整或格式不对，请向邀请人重新获取链接。'; return; }
  const token = match[1];
  status.textContent = '请复制邀请口令，在 OLUME 伙伴列表的加号菜单选择“输入邀请链接…”。读取群名和邀请人后，再确认是否加入。';
  copy.hidden = false;
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(token); status.textContent = '已复制。请在 OLUME 中读取邀请并确认加入。'; }
    catch { status.textContent = '复制失败，请在允许剪贴板访问的浏览器中重试。'; }
  });
})();`;
const style = `:root{color-scheme:light dark;font:16px/1.65 system-ui;background:#eeeef3;color:#222338}body{margin:0;padding:8vh 24px}main{max-width:500px;margin:auto;padding:32px;background:#fff;border-radius:20px;box-shadow:0 8px 36px #17173512}h1{font-size:26px;margin:0 0 16px}p{margin:0 0 24px}button{font:inherit;font-weight:600;background:#5357ce;color:white;border:0;border-radius:12px;padding:12px 20px;cursor:pointer}button:focus-visible{outline:3px solid #9498ff;outline-offset:4px}small{display:block;margin-top:24px;color:#646579}@media(prefers-color-scheme:dark){:root{background:#171820;color:#eeeef7}main{background:#232530}small{color:#aaaabd}}`;
const digest = (value: string) =>
  createHash("sha256").update(value).digest("base64");
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OLUME 群聊邀请</title><style>${style}</style><main><h1>群聊邀请</h1><p id="status" role="status">请启用 JavaScript 读取邀请口令。</p><button id="copy" hidden>复制邀请口令</button><small>此页面不会自动加入群聊。请在应用中使用接收邀请的账号确认。</small><noscript><p>请在 OLUME 的“输入邀请链接…”中粘贴完整链接。</p></noscript></main><script>${invitationPageScript}</script></html>`;

/** 根宿主只需把这个精确路径转给 companionCloud.handleHttp；不接管设备/供应商分享。 */
export function handleInvitationPage(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) {
  if (url.pathname !== "/chat-invite/join") return false;
  const valid = (req.method === "GET" || req.method === "HEAD") && !url.search;
  res.writeHead(valid ? 200 : 400, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": `default-src 'none'; script-src 'sha256-${digest(invitationPageScript)}'; style-src 'sha256-${digest(style)}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
  });
  res.end(req.method === "HEAD" ? undefined : valid ? html : "邀请地址无效");
  return true;
}
