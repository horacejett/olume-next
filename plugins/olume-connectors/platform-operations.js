const byId = (id) => document.getElementById(id);

export function createOperationsView(port) {
  const dialog = byId('action-dialog');
  const controls = byId('action-controls');
  const account = byId('action-account');
  const editor = byId('action-input');
  const schema = byId('action-schema');
  const parameterList = byId('action-parameters');
  const example = byId('action-example');
  const actionStatus = byId('action-status');
  const output = byId('action-result');
  let actionId;
  let operation = 0;

  function clearAction() {
    operation += 1;
    actionId = undefined;
    account.replaceChildren();
    editor.value = '';
    schema.textContent = '';
    example.textContent = '';
    parameterList.replaceChildren();
    output.textContent = '';
    output.hidden = true;
    controls.disabled = true;
  }

  function addAccount(value, label) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    account.append(option);
  }

  byId('action-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', clearAction);
  byId('action-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!event.isTrusted || !actionId || controls.disabled || !account.value) return;
    const current = operation;
    let input;
    try {
      input = JSON.parse(editor.value);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error();
    } catch {
      actionStatus.textContent = '请输入 JSON 对象。';
      return;
    }
    output.hidden = true;
    output.textContent = '';
    controls.disabled = true;
    actionStatus.textContent = '正在执行…';
    try {
      const result = await port.call('manual-run', {
        action: actionId, input, connection: account.value === '::public::' ? null : account.value,
      });
      if (operation !== current) return;
      output.textContent = JSON.stringify(result.output, null, 2);
      output.hidden = false;
      actionStatus.textContent = '执行成功';
    } catch {
      if (operation === current) actionStatus.textContent = '未能获得执行结果。请查看执行记录。';
    } finally {
      if (operation === current) controls.disabled = false;
      if (!history.hidden) void loadHistory();
    }
  });

  const toggle = byId('history-toggle');
  const history = byId('run-history');
  const rows = byId('history-rows');
  const historyStatus = byId('history-status');
  const more = byId('history-more');
  let cursor;
  let historyRequest = 0;

  async function loadHistory(paginate = false) {
    const current = ++historyRequest;
    more.disabled = true;
    historyStatus.textContent = '正在读取执行记录…';
    try {
      const result = await port.call('history', paginate && cursor ? { cursor } : {});
      if (historyRequest !== current) return;
      if (!paginate) rows.replaceChildren();
      for (const run of result.items) {
        const row = document.createElement('li');
        const timestamp = new Date(run.startedAt).toLocaleString();
        row.textContent = [run.actionId, run.ok ? '成功' : '失败', timestamp, run.durationMs + ' ms'].join(' · ');
        rows.append(row);
      }
      cursor = result.nextCursor;
      more.hidden = !cursor;
      historyStatus.textContent = rows.children.length ? '' : '暂无执行记录。';
    } catch {
      if (historyRequest === current) historyStatus.textContent = '未能读取执行记录。';
    } finally {
      if (historyRequest === current) more.disabled = false;
    }
  }

  toggle.addEventListener('click', () => {
    history.hidden = !history.hidden;
    toggle.setAttribute('aria-expanded', String(!history.hidden));
    if (!history.hidden) void loadHistory();
  });
  more.addEventListener('click', () => { void loadHistory(true); });

  return {
    enable() { toggle.disabled = false; },
    async open(id, provider, connections) {
      if (dialog.open) return;
      clearAction();
      const current = operation;
      byId('action-title').textContent = id;
      byId('action-description').textContent = '';
      actionStatus.textContent = '正在获取操作说明…';
      byId('action-schema-details').open = false;
      byId('action-example-details').open = false;
      dialog.showModal();
      try {
        const [definition, platform] = await Promise.all([
          port.call('schema', { action: id, preview: true }),
          Array.isArray(provider.authTypes) ? provider : port.call('provider', { provider: provider.service }),
        ]);
        if (operation !== current || !dialog.open) return;
        actionId = id;
        const type = definition.operationType === 'read' ? '读取数据' : '可能修改平台数据';
        byId('action-description').textContent = [type, definition.description].filter(Boolean).join(' · ');
        addAccount('', '请选择连接账号');
        if (platform.authTypes?.length === 1 && platform.authTypes[0] === 'no_auth') {
          addAccount('::public::', '公开接口');
        } else {
          for (const row of connections) {
            if (row.service === platform.service && !row.virtual && row.configured && row.status !== 'reauth_required') {
              addAccount(row.id, row.connectionName || '默认账号');
            }
          }
        }
        editor.value = JSON.stringify(definition.exampleInput, null, 2);
        example.textContent = 'run_action\n' + JSON.stringify({ action: id, input: definition.exampleInput }, null, 2);
        for (const field of definition.parameters) {
          const name = document.createElement('dt');
          name.textContent = field.name + ' · ' + (field.required ? '必填' : '选填');
          const detail = document.createElement('dd');
          detail.textContent = [field.type, field.description].filter(Boolean).join(' · ');
          parameterList.append(name, detail);
        }
        schema.textContent = JSON.stringify({ input: definition.inputSchema, output: definition.outputSchema }, null, 2);
        controls.disabled = account.options.length <= 1;
        actionStatus.textContent = controls.disabled ? '请先连接平台账号。' : '';
      } catch {
        if (operation === current) actionStatus.textContent = '未能读取操作说明。';
      }
    },
  };
}
