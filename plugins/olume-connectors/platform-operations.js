import { accountLabel, actionDisplay, parameterDisplay } from './platform-locale.js';

const byId = (id) => document.getElementById(id);

export function createOperationsView(port) {
  const dialog = byId('action-dialog');
  const controls = byId('action-controls');
  const runButton = byId('action-run');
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
    byId('action-original-description').textContent = '';
    example.textContent = '';
    parameterList.replaceChildren();
    output.textContent = '';
    output.hidden = true;
    controls.disabled = true;
    runButton.disabled = true;
  }

  function addAccount(value, label) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    account.append(option);
  }

  account.addEventListener('change', () => { runButton.disabled = !account.value; });
  byId('action-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', clearAction);
  byId('action-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!event.isTrusted || !actionId || controls.disabled || runButton.disabled || !account.value) return;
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
        const timestamp = new Date(run.startedAt).toLocaleString('zh-CN');
        const { title } = actionDisplay({ id: run.actionId });
        const identifier = document.createElement('small');
        identifier.textContent = run.actionId;
        row.textContent = [title, run.ok ? '成功' : '失败', timestamp, run.durationMs + ' 毫秒'].join(' · ') + ' · ';
        row.append(identifier);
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
      byId('action-title').textContent = '试运行';
      byId('action-id').textContent = id;
      byId('action-description').textContent = '';
      actionStatus.textContent = '正在获取操作说明…';
      byId('action-schema-details').open = false;
      byId('action-example-details').open = false;
      byId('action-original-details').open = false;
      dialog.showModal();
      try {
        const [definition, platform] = await Promise.all([
          port.call('schema', { action: id, preview: true }),
          Array.isArray(provider.authTypes) ? provider : port.call('provider', { provider: provider.service }),
        ]);
        if (operation !== current || !dialog.open) return;
        actionId = id;
        const display = actionDisplay(definition);
        byId('action-title').textContent = display.title;
        byId('action-description').textContent = [...new Set([display.effect, display.description].filter(Boolean))].join(' · ');
        byId('action-original-description').textContent = display.original || '';
        addAccount('', '请选择连接账号');
        if (platform.authTypes?.length === 1 && platform.authTypes[0] === 'no_auth') {
          addAccount('::public::', '公开接口');
        } else {
          for (const row of connections) {
            if (row.service === platform.service && !row.virtual && row.configured && row.status !== 'reauth_required') {
              addAccount(row.id, accountLabel(row.connectionName));
            }
          }
        }
        editor.value = JSON.stringify(definition.exampleInput, null, 2);
        example.textContent = 'run_action\n' + JSON.stringify({ action: id, input: definition.exampleInput }, null, 2);
        for (const field of definition.parameters) {
          const name = document.createElement('dt');
          const localized = parameterDisplay(field);
          name.textContent = localized.name + ' · ' + (field.required ? '必填' : '选填');
          const detail = document.createElement('dd');
          detail.textContent = [localized.type, localized.description].filter(Boolean).join(' · ');
          parameterList.append(name, detail);
        }
        schema.textContent = JSON.stringify({ input: definition.inputSchema, output: definition.outputSchema }, null, 2);
        controls.disabled = false;
        actionStatus.textContent = account.options.length <= 1 ? '连接平台账号后即可执行。' : '';
      } catch {
        if (operation === current) actionStatus.textContent = '未能读取操作说明。';
      }
    },
  };
}
