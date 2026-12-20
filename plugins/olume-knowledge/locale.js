const en = {
  wikiConfirmation: 'Allow the plugin to read the Microsoft LLM Wiki in {directory}? Enabled sources can be searched and cited by tasks.',
  invalidWikiDirectory: 'Enter the absolute path to a local project or .wiki directory.',
  confirmWikiWrite: 'Create “{name}” in Microsoft LLM Wiki “{target}” and add it to index.md? Existing pages will not be overwritten.',
  confirmWebImport: 'Allow “{target}” to fetch the supplied web address and save “{name}”?',
  documentChanged: 'The document changed. Reload the latest version before editing.',
  unsupportedAction: 'This service or connection does not support this action.',
  writeDenied: 'Check write access to this knowledge base and its publishing tools.',
  writeUncertain: 'Could not verify the result. Check the destination before uploading again.',
  documentExists: 'This document already exists. Choose another title.',
  indexingFailed: 'The document was saved, but indexing could not be confirmed. Check the index before trying again.',
  wikiPageTooLong: 'A Wiki page cannot exceed one million characters.',
  uploadTooLarge: 'The document exceeds the size limit for this format.',
  invalidWebUrl: 'Enter a public HTTP or HTTPS URL without sign-in information.',
  textOnly: 'This connection supports text only. Paste your content or configure original file upload.',
  imaOriginalUnavailable: 'Open the original file in ima.',
  addSource: 'Add source', newSource: 'New knowledge source', cancel: 'Cancel',
  searchAll: 'Search all', searchIncomplete: 'Could not search {sources}. Select a source to search it separately.',
  unavailableSources: 'Could not read {count} knowledge sources.',
  directoryIncomplete: 'Only part of this directory is available. Search this source by document title.',
  directoryChanged: 'This directory changed. Reopen it to see the latest list.',
  importSources: 'Import legacy knowledge sources', importedDraft: 'Enter the credentials to connect.',
  importedSources: 'Imported {imported}. Skipped {skipped}.', invalidImport: 'Choose a valid legacy knowledge configuration file.',
  preview: 'Open original', previewCopied: 'Local preview link copied.', previewUnavailable: 'Could not open the original document.',
  local: 'Local network (confirm address)', enable: 'Enable', disable: 'Disable', disabled: 'Disabled', manage: 'Manage sources', provider: 'Provider', sourceName: 'Source name',
  additionalOne: 'Additional source 1', additionalTwo: 'Additional source 2',
  selectDocument: 'Choose a document to view it here.',
  root: 'Root', path: 'Path', graph: 'Knowledge graph', graphTruncated: 'Showing part of the graph.',
  graphSearch: 'Search graph entities', graphZoomIn: 'Zoom in', graphZoomOut: 'Zoom out', graphFit: 'Fit graph',
  graphMatches: '{count} matching entities', graphNoMatches: 'No matching entities.',
  graphKeyboard: 'Use the arrow keys to pan, plus and minus to zoom, and Home to fit. Select a document from the list.',
  expand: 'Expand', more: 'Load more', reference: 'Copy task reference', referenceCopied: 'Reference copied',
  upload: 'Add document', target: 'Destination', documentName: 'Document title', file: 'File', add: 'Add',
  confirmUpload: 'Add “{name}” to “{target}”?', indexing: 'Uploaded. Indexing is in progress.',
  documentAdded: 'Document added', cancelled: 'Cancelled',
  uploadBusy: 'A document is being uploaded. Try again after it finishes.',
  formatUnsupported: 'Choose a supported file or paste the text.',

  title: 'Knowledge Bases', sources: 'Knowledge Sources', source: 'Knowledge Source', search: 'Search',
  browse: 'Browse', back: 'Back', partial: 'This is an excerpt from the document.',
  address: 'Service URL', username: 'Username', password: 'Password', token: 'Access Token',
  save: 'Save Connection', check: 'Check Connection', remove: 'Disconnect', working: 'Working…',
  reachable: 'Knowledge base is reachable', saved: 'Connection saved', removed: 'Knowledge base disconnected',
  notConfigured: 'Connect this knowledge base to get started.',
  connectionFailed: 'Could not connect. Check the address, credentials, and access.',
  operationFailed: 'The request could not be completed. Try again.',
  invalidRequest: 'Check the search or document and try again.',
  invalidAddress: 'Check the service URL and network selection.',
  invalidGraphAddress: 'Public GBrain connections require HTTPS on the default port.',
  confirmationUnavailable: 'Could not ask for confirmation. Wait a few seconds, then try again.',
  empty: 'No results. Try a different search or folder.', query: 'Search documents',
  desktopSettings: 'Manage connections in Knowledge Bases on the desktop.', bisheng: 'bisheng',
  localConfirmation: 'Connect to the local knowledge base at {origin}?',
  httpConfirmation: 'Allow {origin}? HTTP cannot verify the server. Tokens and documents may be intercepted. Login requires an RSA-encrypted password.',
  portConfirmation: 'Allow connections to {origin} on this custom port?',
  configurationUnavailable: 'Could not load the sources. Reopen Knowledge Bases and try again.',
  configurationChanged: 'This source changed. Reopen it and try again.',
  credentialUnavailable: 'Could not save the connection. Try again.',
  credentialRequired: 'Enter the credentials for the new address or account.',
  keepCredential: 'Leave blank to keep the current credentials.',
  invalidSource: 'Choose an existing knowledge source.',
  listingFailed: 'Could not list the knowledge sources.',
  invalidReference: 'The selected knowledge reference is invalid.',
  unavailableReference: 'The selected document is unavailable.',
};
const translations = {
  en,
  'zh-CN': {
    invalidToken: '访问令牌或 API 密钥只能包含不带空格的英文、数字及半角符号。',
    invalidClientId: '请填写 ima 授权页提供的客户端 ID。',
    httpsRequired: '公网连接请使用 HTTPS，以免泄露访问令牌或 API 密钥。',
    invalidWikiDirectory: '请填写本机项目目录或 .wiki 目录的完整路径。',
    wikiConfirmation: '允许读取「{directory}」中的 Microsoft LLM Wiki 吗？任务可检索和引用，手动新建页面时会另外确认。',
    confirmWikiWrite: '允许在本机 Microsoft LLM Wiki「{target}」新建「{name}」并更新索引 index.md 吗？不会覆盖已有页面。',
    confirmWebImport: '允许「{target}」抓取填写的网页，并保存为「{name}」吗？完整网址会发送给该服务。',
    documentChanged: '资料或权限已变化，请保留输入内容，重新打开后核对最新版本。',
    unsupportedAction: '当前服务或此类文档未开放该操作。',
    writeDenied: '当前连接没有写入权限，请检查目标知识库的编辑权限、密钥或 MCP 写入工具授权。',
    writeUncertain: '未能确认写入结果。请先到目标知识库检查，避免重复提交。',
    documentExists: '目标位置已有同名或相同内容的文档。请检查已有文档或更换标题。',
    indexingFailed: '文档已保存，索引更新尚未确认。请到目标知识库检查解析或索引状态，无需重新上传。',
    wikiPageTooLong: '单个 Wiki 页面不能超过 100 万字符，请分成多篇保存。',
    uploadTooLarge: '内容超过传输或格式上限，请缩小文件或分批处理。',
    invalidWebUrl: '请填写不含登录信息的公网 HTTP 或 HTTPS 网址，使用默认端口。',
    textOnly: '当前连接只能导入正文。请粘贴文字，或在知识源设置中配置原件上传密钥。',
    imaOriginalUnavailable: '暂时无法读取这份附件，请在 ima 中查看原文。',
    vaultMismatch: '本机密钥缺失或已变更。已保留原有连接，请恢复原密钥后重试。',
    legacyConflict: '检测到旧验收版知识源。为保留原有连接，已暂停修改，请在原验收版中导出配置。',
    addSource: '添加来源', newSource: '新知识来源', cancel: '取消',
    searchAll: '搜索全部', searchIncomplete: '未能搜索这些来源：{sources}。可选择该来源单独搜索。',
    unavailableSources: '有 {count} 个知识来源暂时无法读取。',
    directoryIncomplete: '当前只显示部分目录。可在此来源内按文档名称搜索。',
    directoryChanged: '目录内容有变化。请重新打开目录。',
    importSources: '导入旧版知识来源', importedDraft: '填写凭据后保存连接。',
    importedSources: '已导入 {imported} 个，跳过 {skipped} 个。', invalidImport: '请选择有效的旧版知识来源配置文件。',
    preview: '打开原件', previewCopied: '已复制局域网预览链接。', previewUnavailable: '无法打开原件。',
    local: '局域网连接（确认地址）', enable: '启用', disable: '停用', disabled: '已停用', manage: '管理知识源', provider: '服务商', sourceName: '来源名称',
    additionalOne: '自定义来源一', additionalTwo: '自定义来源二',
    selectDocument: '选择一份文档以查看详情。', root: '根目录', path: '路径',
    graph: '知识图谱', graphTruncated: '当前显示部分图谱。', expand: '展开关系',
    graphSearch: '搜索图谱实体', graphZoomIn: '放大', graphZoomOut: '缩小', graphFit: '适配视图',
    graphMatches: '找到 {count} 个实体', graphNoMatches: '没有匹配的实体。',
    graphKeyboard: '按方向键平移，加号和减号缩放，Home 键适配视图。可从下方列表选择文档。',
    more: '加载更多', reference: '复制任务引用', referenceCopied: '已复制引用',
    upload: '新增文档', target: '目标位置', documentName: '文档标题', file: '文件', add: '新增',
    confirmUpload: '将「{name}」新增到「{target}」？', indexing: '已上传，正在建立索引。',
    documentAdded: '已新增文档', cancelled: '已取消', uploadBusy: '正在上传文档，完成后可继续。',
    formatUnsupported: '无法导入此文件。请检查格式和正文是否可读取，或选择「写入文字」直接粘贴。',

    title: '知识库', sources: '知识来源', source: '知识来源', search: '搜索', browse: '浏览目录', back: '返回',
    partial: '当前显示文档节选。', address: '服务地址', username: '用户名', password: '密码', token: '访问令牌',
    save: '保存连接', check: '检查连接', remove: '断开连接', working: '正在处理…',
    reachable: '知识库可访问', saved: '已保存连接', removed: '已断开知识库', notConfigured: '请先连接知识库。',
    connectionFailed: '无法连接。请检查地址、凭据和访问权限。', operationFailed: '无法完成请求，请重试。',
    invalidRequest: '请检查搜索词或文档，然后重试。', invalidAddress: '请检查服务地址和局域网选项。',
    invalidGraphAddress: '公网 GBrain 需要使用 HTTPS 和默认端口。',
    confirmationUnavailable: '暂时无法显示确认窗口，请稍等几秒再试。',
    empty: '没有找到结果，请换个关键词或目录。', query: '搜索文档', desktopSettings: '请在桌面端的「知识库」中管理连接。', bisheng: 'bisheng',
    localConfirmation: '连接到 {origin} 上的局域网知识库？',
    httpConfirmation: '允许此知识源通过公网 HTTP 连接到 {origin} 吗？\n无法验证服务器身份和公钥来源，会话令牌和文档内容可能被截取。取不到有效的 RSA 公钥或加密失败时将停止登录，绝不发送明文密码。',
    portConfirmation: '允许此知识源通过自定义端口连接到 {origin} 吗？',
    configurationUnavailable: '无法读取知识来源。请重新打开「知识库」后重试。',
    configurationChanged: '来源配置已更新。请重新打开该来源后重试。',
    credentialUnavailable: '无法保存连接，请重试。',
    credentialRequired: '地址或账号已变更，请填写对应的凭据。',
    keepCredential: '留空可保留现有凭据',
    invalidSource: '请选择已添加的知识来源。',
    listingFailed: '无法读取知识来源。',
    invalidReference: '所选知识库引用无效。',
    unavailableReference: '所选文档暂不可用。',
  },
  'zh-TW': {
    importSources: '匯入舊版知識來源', importedDraft: '填寫憑證後儲存連線。',
    importedSources: '已匯入 {imported} 個，略過 {skipped} 個。', invalidImport: '請選取有效的舊版知識來源設定檔。',
    preview: '開啟原件', previewCopied: '已複製區域網路預覽連結。', previewUnavailable: '無法開啟原件。',
    local: '區域網路連線（確認地址）', enable: '啟用', disable: '停用', disabled: '已停用', manage: '管理知識來源', provider: '服務商', sourceName: '來源名稱',
    additionalOne: '自訂來源一', additionalTwo: '自訂來源二',
    selectDocument: '選取一份文件以查看詳情。', root: '根目錄', path: '路徑',
    graph: '知識圖譜', graphTruncated: '目前顯示部分圖譜。', expand: '展開關係',
    graphSearch: '搜尋圖譜實體', graphZoomIn: '放大', graphZoomOut: '縮小', graphFit: '調整檢視',
    graphMatches: '找到 {count} 個實體', graphNoMatches: '找不到符合的實體。',
    graphKeyboard: '按方向鍵平移、加號與減號縮放，Home 鍵調整檢視。可從下方清單選取文件。',
    more: '載入更多', reference: '複製任務引用', referenceCopied: '已複製引用',
    upload: '新增文件', target: '目標位置', documentName: '文件標題', file: '檔案', add: '新增',
    confirmWikiWrite: '允許在本機 Microsoft LLM Wiki「{target}」新增「{name}」並更新 index.md 嗎？不會覆寫已有頁面。',
    confirmWebImport: '允許「{target}」擷取網頁並儲存為「{name}」嗎？完整網址會傳送給該服務。',
    confirmUpload: '將「{name}」新增到「{target}」？', indexing: '已上傳，正在建立索引。',
    documentAdded: '已新增文件', cancelled: '已取消', uploadBusy: '正在上傳文件，完成後可繼續。',
    formatUnsupported: '請選擇支援的文件格式，或貼上文字。',

    title: '知識庫', sources: '知識來源', source: '知識來源', search: '搜尋', browse: '瀏覽目錄', back: '返回',
    partial: '目前顯示文件節錄。', address: '服務網址', username: '使用者名稱', password: '密碼', token: '存取權杖',
    save: '儲存連線', check: '檢查連線', remove: '中斷連線', working: '正在處理…',
    reachable: '知識庫可存取', saved: '已儲存連線', removed: '已中斷知識庫連線', notConfigured: '請先連線至知識庫。',
    connectionFailed: '無法連線。請檢查網址、憑證和存取權限。', operationFailed: '無法完成要求，請重試。',
    invalidRequest: '請檢查搜尋字詞或文件後再試。', invalidAddress: '請檢查服務網址和區域網路選項。',
    httpConfirmation: '允許此知識來源透過公用網路 HTTP 連線至 {origin} 嗎？\n無法驗證伺服器身分，登入權杖和文件可能遭攔截。如果沒有有效的 RSA 公開金鑰或加密失敗，將停止登入，絕不傳送明文密碼。',
    portConfirmation: '允許此知識來源透過自訂連接埠連線至 {origin} 嗎？',
    empty: '找不到結果，請改用其他關鍵字或目錄。', query: '搜尋文件', desktopSettings: '請在桌面版的「知識庫」中管理連線。', bisheng: '畢昇',
  },
  ja: {
    graphSearch: 'グラフの項目を検索', graphZoomIn: '拡大', graphZoomOut: '縮小', graphFit: '全体を表示',
    graphMatches: '{count} 件の項目', graphNoMatches: '該当する項目がありません。',
    graphKeyboard: '矢印キーで移動、プラスとマイナスで拡大縮小、Home キーで全体表示。文書は下の一覧から選べます。',
    title: 'ナレッジベース', sources: 'ナレッジソース', source: 'ナレッジソース', search: '検索', browse: 'フォルダーを表示', back: '戻る',
    partial: 'ドキュメントの抜粋です。', address: 'サービス URL', username: 'ユーザー名', password: 'パスワード', token: 'アクセストークン',
    save: '接続を保存', check: '接続を確認', remove: '接続を解除', working: '処理中…',
    reachable: 'ナレッジベースに接続できます', saved: '接続を保存しました', removed: 'ナレッジベースの接続を解除しました',
    notConfigured: '最初にナレッジベースを接続してください。', connectionFailed: '接続できませんでした。URL、認証情報、アクセス権を確認してください。',
    operationFailed: '処理できませんでした。もう一度お試しください。', invalidRequest: '検索語やドキュメントを確認して、もう一度お試しください。',
    invalidAddress: 'サービス URL とローカルネットワークの設定を確認してください。', empty: '結果がありません。別の検索語やフォルダーをお試しください。',
    httpConfirmation: '{origin} に HTTP で接続しますか？ サーバーの身元を確認できず、トークンや文書が傍受される可能性があります。RSA 暗号化に失敗するとログインを中止し、パスワードを平文では送信しません。',
    portConfirmation: 'カスタムポートで {origin} への接続を許可しますか？',
    query: 'ドキュメントを検索', desktopSettings: 'デスクトップ版の「ナレッジベース」で接続を管理できます。', bisheng: 'bisheng',
  },
  ko: {
    graphSearch: '그래프 항목 검색', graphZoomIn: '확대', graphZoomOut: '축소', graphFit: '전체 보기',
    graphMatches: '일치하는 항목 {count}개', graphNoMatches: '일치하는 항목이 없습니다.',
    graphKeyboard: '방향키로 이동하고, 더하기와 빼기로 확대 및 축소하며, Home 키로 전체를 봅니다. 아래 목록에서 문서를 선택하세요.',
    title: '지식 베이스', sources: '지식 소스', source: '지식 소스', search: '검색', browse: '폴더 탐색', back: '뒤로',
    partial: '문서의 일부입니다.', address: '서비스 URL', username: '사용자 이름', password: '비밀번호', token: '액세스 토큰',
    save: '연결 저장', check: '연결 확인', remove: '연결 해제', working: '처리 중…',
    reachable: '지식 베이스에 연결할 수 있습니다', saved: '연결이 저장되었습니다', removed: '지식 베이스 연결이 해제되었습니다',
    notConfigured: '먼저 지식 베이스를 연결하세요.', connectionFailed: '연결할 수 없습니다. 주소, 인증 정보, 접근 권한을 확인하세요.',
    operationFailed: '요청을 완료할 수 없습니다. 다시 시도하세요.', invalidRequest: '검색어나 문서를 확인하고 다시 시도하세요.',
    invalidAddress: '서비스 URL과 로컬 네트워크 설정을 확인하세요.', empty: '검색 결과가 없습니다. 다른 검색어나 폴더를 선택하세요.',
    httpConfirmation: '{origin}에 HTTP로 연결할까요? 서버의 신원을 확인할 수 없어 토큰과 문서가 가로채질 수 있습니다. RSA 암호화가 실패하면 로그인을 중지하고 평문 비밀번호를 전송하지 않습니다.',
    portConfirmation: '사용자 지정 포트로 {origin} 연결을 허용할까요?',
    query: '문서 검색', desktopSettings: '데스크톱의 지식 베이스에서 연결을 관리하세요.', bisheng: 'bisheng',
  },
};

function supportedLocale(locale) {
  if (typeof locale !== 'string') return;
  if (Object.hasOwn(translations, locale) || locale === 'en') return locale;
  const language = locale.toLowerCase().split('-')[0];
  if (language === 'zh') return 'zh-CN';
  if (language === 'en' || language === 'ja' || language === 'ko') return language;
}

async function readLocale(fetcher) {
  const fallback = 'zh-CN';
  try {
    const response = await fetcher('/app-context');
    if (response.ok) return supportedLocale((await response.json()).context?.locale) ?? fallback;
  } catch {
    // 宿主没有提供有效语言时，使用中文清单的默认语言。
  }
  return fallback;
}

export function wordsForLocale(locale) {
  return { ...en, ...translations[supportedLocale(locale)] };
}

export async function readWords(fetcher) {
  return wordsForLocale(await readLocale(fetcher));
}

export async function loadWords() {
  const locale = await readLocale(fetch);
  const words = wordsForLocale(locale);
  document.documentElement.lang = locale;
  document.title = words.title;
  return words;
}
