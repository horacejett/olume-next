import { createHash } from "node:crypto";

/** 公开引导页只处理 fragment；没有账户请求、统计、外部字体或页面数据库查询。 */
export function providerSharePage(
  publicBaseUrl: string,
  downloadUrl?: string,
): { html: string; csp: string } {
  if (downloadUrl) {
    const download = new URL(downloadUrl);
    if (
      download.protocol !== "https:" ||
      download.username ||
      download.password
    )
      throw Error("下载地址无效");
  }
  const config = JSON.stringify({
    base: publicBaseUrl,
    download: downloadUrl ?? null,
  }).replace(/</g, "\\u003c");
  const css = `:root{color-scheme:light dark;--bg:#f2f3ef;--surface:#fff;--ink:#1d2926;--muted:#5a6863;--accent:#246c53;--focus:#538d78}
@media(prefers-color-scheme:dark){:root{--bg:#121a17;--surface:#1c2722;--ink:#ecf2ee;--muted:#b6c4bb;--accent:#a0ddbc;--focus:#d2f4df}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{width:min(100% - 40px,520px);margin:auto;min-height:100dvh;display:flex;flex-direction:column;justify-content:center;padding:48px 0}
.brand{font-size:15px;font-weight:750;letter-spacing:.14em;margin:0 0 24px;color:var(--accent)}section{padding:36px;background:var(--surface);border-radius:24px;box-shadow:0 12px 48px #00000008}
h1{font-size:clamp(25px,5vw,31px);letter-spacing:-.035em;line-height:1.25;margin:0 0 18px}p{margin:0 0 24px;color:var(--muted)}nav{display:flex;align-items:center;gap:18px;flex-wrap:wrap;margin-top:28px}
a,button{font:inherit;color:var(--accent);text-decoration:underline;text-underline-offset:4px;cursor:pointer}button{border:0;background:none;padding:0}a:focus-visible,button:focus-visible{outline:3px solid var(--focus);outline-offset:5px;border-radius:3px}
[hidden]{display:none!important}#copy-status{font-size:14px;min-height:22px;margin:20px 0 0}footer{font-size:13px;color:var(--muted);margin-top:24px}@media(max-width:420px){section{padding:28px 24px}main{width:calc(100% - 32px)}}`;
  const script = `(() => {
"use strict";
const config=${config};
const texts={
"zh-CN":["打开供应商分享","正在尝试打开 OLUME。若未打开，请再次点击；也可复制链接，在电脑的设置 → 模型供应商 → 输入分享链接中粘贴。","请在电脑上打开这个链接","供应商分享需要电脑版 OLUME。复制链接后，在电脑上继续申请。","再次打开","复制邀请链接","下载 OLUME","邀请链接不完整","请向分享者索取完整的邀请链接。","已复制链接","未能自动复制，请从地址栏复制完整链接。","继续申请与确认将在 OLUME 中完成。"],
"zh-TW":["開啟供應商分享","正在嘗試開啟 OLUME。若未開啟，請再次點選；也可複製連結，在電腦的設定 → 模型供應商 → 輸入分享連結中貼上。","請在電腦上開啟這個連結","供應商分享需要電腦版 OLUME。複製連結後，在電腦上繼續申請。","再次開啟","複製邀請連結","下載 OLUME","邀請連結不完整","請向分享者索取完整的邀請連結。","已複製連結","無法自動複製，請從網址列複製完整連結。","後續申請與確認將在 OLUME 中完成。"],
"en":["Open a shared provider","Opening OLUME. If it does not open, try again or copy the link and paste it in Settings → Model providers → Enter share link on your computer.","Open this link on a computer","Provider sharing requires OLUME for desktop. Copy this link to continue your request on a computer.","Open again","Copy invitation link","Download OLUME","Incomplete invitation link","Ask the sender for the complete invitation link.","Link copied","Could not copy automatically. Copy the complete link from your address bar.","Your request and confirmation continue in OLUME."],
"ja":["共有プロバイダーを開く","OLUME を開いています。開かない場合は再度お試しください。リンクをコピーし、パソコンの設定 → モデルプロバイダー → 共有リンクを入力に貼り付けることもできます。","パソコンでこのリンクを開いてください","プロバイダーの共有にはパソコン版 OLUME が必要です。リンクをコピーして、パソコンで申請を続けてください。","もう一度開く","招待リンクをコピー","OLUME をダウンロード","招待リンクが不完全です","送信者に完全な招待リンクを確認してください。","リンクをコピーしました","自動コピーできません。アドレスバーから完全なリンクをコピーしてください。","申請と確認は OLUME で続けます。"],
"ko":["공유 공급자 열기","OLUME를 여는 중입니다. 열리지 않으면 다시 시도하거나 링크를 복사해 컴퓨터의 설정 → 모델 공급자 → 공유 링크 입력에 붙여넣으세요.","컴퓨터에서 이 링크를 열어 주세요","공급자 공유에는 데스크톱용 OLUME가 필요합니다. 링크를 복사한 뒤 컴퓨터에서 신청을 계속하세요.","다시 열기","초대 링크 복사","OLUME 다운로드","초대 링크가 불완전합니다","보낸 사람에게 전체 초대 링크를 요청하세요.","링크를 복사했습니다","자동으로 복사하지 못했습니다. 주소 표시줄에서 전체 링크를 복사하세요.","신청과 확인은 OLUME에서 계속됩니다."]};
const language=(navigator.language||"en").toLowerCase();
const key=language.startsWith("zh")?(/tw|hk|hant/.test(language)?"zh-TW":"zh-CN"):language.startsWith("ja")?"ja":language.startsWith("ko")?"ko":"en";
const t=texts[key];document.documentElement.lang=key;
const get=id=>document.getElementById(id),mobile=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==="MacIntel"&&navigator.maxTouchPoints>1);
function render(){
get("open").hidden=true;get("copy").hidden=true;get("copy").onclick=null;get("copy-status").textContent="";
const match=location.search?null:/^([A-Za-z0-9_-]{43})(?:\\?app=(olume|olumecn|olumedev|cindy|cindycn|cindydev))?$/.exec(location.hash.slice(1));
get("title").textContent=match?(mobile?t[2]:t[0]):t[7];get("description").textContent=match?(mobile?t[3]:t[1]):t[8];get("footer").textContent=t[11];
get("open").textContent=t[4];get("copy").textContent=t[5];get("download").textContent=t[6];
if(config.download){get("download").href=config.download;get("download").hidden=false;}
if(!match||location.search)return;
get("copy").hidden=false;
const invitation=match[1],copy=config.base+"/provider-share/join#"+location.hash.slice(1);
get("copy").onclick=async()=>{try{await navigator.clipboard.writeText(copy);get("copy-status").textContent=t[9];}catch{get("copy-status").textContent=t[10];}};
if(mobile)return;
const target="olume-next://provider-share/join?invitation="+encodeURIComponent(invitation)+"&server="+encodeURIComponent(config.base);
get("open").href=target;get("open").hidden=false;location.assign(target);
}
addEventListener("hashchange",render);render();
})();`;
  const hash = (value: string) =>
    createHash("sha256").update(value).digest("base64");
  return {
    csp: `default-src 'none'; script-src 'sha256-${hash(script)}'; style-src 'sha256-${hash(css)}'; connect-src 'none'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="referrer" content="no-referrer"><title>OLUME · Provider sharing</title><style>${css}</style></head><body><main><div class="brand">OLUME</div><section><h1 id="title">Open a shared provider</h1><p id="description">Open this invitation in OLUME on your computer.</p><nav aria-label="Invitation actions"><a id="open" hidden></a><button id="copy" type="button" hidden></button><a id="download" hidden rel="noreferrer"></a></nav><p id="copy-status" role="status" aria-live="polite"></p><noscript>JavaScript is required to open or copy the invitation. Copy the full link from your address bar and paste it in OLUME on your computer.</noscript></section><footer id="footer"></footer></main><script>${script}</script></body></html>`,
  };
}
