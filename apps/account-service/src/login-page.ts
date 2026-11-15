const escape = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );

/** 页面不运行脚本，密码仅随同源 POST 提交，不回填、不写浏览器存储。 */
export function loginPage(
  id: string,
  csrf: string,
  error: string,
  restartUrl?: string | null,
  options: { gatewayConfigured: boolean; modelGatewayAvailable?: boolean } = { gatewayConfigured: true },
): string {
  const fields = (method: string) =>
    `<input type="hidden" name="authorization" value="${escape(id)}"><input type="hidden" name="csrf" value="${escape(csrf)}"><input type="hidden" name="method" value="${method}">`;
  const credentials = (prefix: string, label: string) =>
    `<label for="${prefix}-username">${label}</label><input id="${prefix}-username" name="username" autocomplete="username" maxlength="128" required><label for="${prefix}-password">密码</label><input id="${prefix}-password" name="password" type="password" autocomplete="current-password" maxlength="1024" required>`;
  const passwordForm = `<form method="post" action="/api/auth/account/submit">${fields("password")}${credentials("local", "OLUME 账号")}<button type="submit">登录 OLUME</button></form>`;
  const forms = options.gatewayConfigured ? `
    ${options.modelGatewayAvailable === false ? "" : "<p>登录后可在设置中连接模型通道。</p>"}<form method="post" action="/api/auth/account/submit">${fields("gateway")}${credentials("gateway", "通道账号")}<button type="submit">使用通道账号登录</button></form>
    <details${error ? " open" : ""}><summary>使用 OLUME 账号登录</summary>${passwordForm}</details>
    <details${error ? " open" : ""}><summary>设置 OLUME 账号和密码</summary><p>验证通道账号后可设置 OLUME 登录名和密码。设置后需在其他设备重新登录。</p>
    <form method="post" action="/api/auth/account/submit">${fields("enroll")}${credentials("enroll", "原登录通道账户")}
    <label for="login">新的 OLUME 登录名</label><input id="login" name="login" autocomplete="off" pattern="[A-Za-z0-9][A-Za-z0-9._-]{2,63}" maxlength="64" required>
    <p>3–64 个英文字母、数字、点、下划线或短横线，不区分大小写。</p>
    <label for="new-password">新的独立密码</label><input id="new-password" name="newPassword" type="password" autocomplete="new-password" maxlength="256" required>
    <label for="confirm-password">再次输入新密码</label><input id="confirm-password" name="confirmPassword" type="password" autocomplete="new-password" maxlength="256" required>
    <p>请输入 15–128 个字符。可在桌面端的「账户安全」中修改密码。</p><button type="submit">验证并设置密码</button></form></details>
` : passwordForm;
  const recovery = restartUrl
    ? `<p><a href="${escape(restartUrl)}">重新登录</a></p>`
    : "<p>请返回 OLUME 重新登录。</p>";
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OLUME 登录</title><style>
    :root{color-scheme:light dark;--page:#f4f1fb;--surface:#fff;--text:#24202e;--muted:#61596e;--input:#d7d1df;--accent:#6a45b6;--error:#a12634}
    @media(prefers-color-scheme:dark){:root{--page:#18151e;--surface:#26212e;--text:#f4effa;--muted:#c6bdd1;--input:#61556f;--accent:#9870df;--error:#ffadb7}}
    body{font:16px system-ui;background:var(--page);color:var(--text);max-width:460px;margin:8vh auto;padding:24px}main{background:var(--surface);border-radius:24px;padding:32px;box-shadow:0 16px 60px #563c8020}h1{letter-spacing:.05em}label{display:block;margin:20px 0 8px}input,button{box-sizing:border-box;width:100%;padding:12px;border-radius:10px;border:1px solid var(--input);font:inherit}button{background:var(--accent);color:#fff;border:0;margin-top:24px;cursor:pointer}p{line-height:1.6;color:var(--muted)}details{margin-top:24px}summary{cursor:pointer}.error{color:var(--error)}
    </style><main><h1>OLUME</h1>${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}
    ${restartUrl === undefined ? forms : recovery}</main></html>`;
}
