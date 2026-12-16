import { request } from './client.js';

const form = document.querySelector('form');
const modes = document.querySelector('fieldset');
const editor = document.querySelector('section');
const modeGroup = /** @type {RadioNodeList} */ (form.elements.namedItem('mode'));
const command = document.querySelector('textarea');
const note = document.getElementById('note');
const description = document.getElementById('description');
const controls = document.getElementById('controls');
const engine = /** @type {HTMLSelectElement} */ (document.getElementById('engine'));
const model = /** @type {HTMLSelectElement} */ (document.getElementById('model'));
const selection = document.getElementById('selection');
const chooseModel = /** @type {HTMLButtonElement} */ (document.getElementById('choose-model'));
const modelHint = document.getElementById('model-hint');
const activeModel = document.getElementById('active-model');
const disclosure = document.getElementById('disclosure');
const live = document.getElementById('live');
const voiceTip = document.getElementById('voice-tip');
const demoTip = document.getElementById('demo-tip');
const demo = /** @type {HTMLButtonElement} */ (document.getElementById('demo'));
const voiceLimit = document.getElementById('voice-limit');
const limit = document.getElementById('limit');
const examples = document.getElementById('examples');
const exampleButton = /** @type {HTMLButtonElement} */ (document.getElementById('example'));
const feedback = document.getElementById('feedback');
const statusText = document.getElementById('status');
const voice = /** @type {HTMLButtonElement} */ (document.getElementById('voice'));
const send = /** @type {HTMLButtonElement} */ (document.getElementById('send'));
const stop = /** @type {HTMLButtonElement} */ (document.getElementById('stop'));
const retry = /** @type {HTMLButtonElement} */ (document.getElementById('retry'));

const options = {
  guide: {
    hint: '说出要找的控件，助手会圈出它的位置，不会点击。',
    textHint: '输入要找的控件，助手会圈出它的位置，不会点击。',
    demo: '指出搜索按钮',
    sample: '指出搜索按钮',
    examples: ['指出搜索按钮', '设置在哪儿', '指出返回按钮'],
  },
  assist: {
    hint: '切到要操作的应用，直接说出指令。点击、滚动和输入可连续进行，高风险操作才需要确认。',
    textHint: '输入指令并选择目标应用。低风险操作直接执行，高风险操作才需要确认。',
    demo: '先点击搜索，然后输入上海',
    sample: '先点击搜索，然后输入「上海」',
    examples: ['点击搜索', '向下滚动', '输入「你好」', '先点击搜索，然后输入「上海」'],
  },
};

let snapshot;
let pending = '';
let failure = '';
let exampleMessage = '';
let poll;
let revision = 0;
let loadingModels = false;

async function listModels(event) {
  if (!event.isTrusted || document.hidden || chooseModel.disabled) return;
  loadingModels = true;
  modelHint.textContent = '正在读取可用模型…';
  render();
  try {
    const result = await request('models');
    if (!result.models?.length) {
      modelHint.textContent = result.error || '暂无可用模型，请检查 OLUME 的模型设置。';
      return;
    }
    const rows = result.models.map(({ key, label }) => new Option(label, key));
    model.replaceChildren(new Option('跟随 OLUME 任务模型', ''), ...rows);
    chooseModel.textContent = '刷新模型';
    modelHint.textContent = '请选择支持图片的模型。任务使用本次选定的来源。';
  } catch {
    modelHint.textContent = '无法读取模型列表，请稍后重试。';
  } finally {
    loadingModels = false;
    render();
    if (!model.disabled) model.focus();
  }
}

function describeMode() {
  const selected = options[modeGroup.value];
  const textOnly = snapshot?.voiceSupported === false;
  const local = engine.value === 'local';
  selection.hidden = local;
  modelHint.hidden = local || !modelHint.textContent;
  disclosure.hidden = local;
  const target =
    engine.value === 'background'
      ? '选择目标应用后，切到其他应用仍会继续。'
      : '在 Mac 助手中选择应用。视觉模式会跟随该应用的新窗口。';
  const action =
    modeGroup.value === 'guide'
      ? '助手会指出控件位置，不会点击。'
      : '普通操作直接执行，高风险操作会暂停确认。';
  let hint = target + action;
  if (engine.value === 'preview') hint = '选择应用，查看建议步骤。仅预演不会点击或输入。';
  if (local) hint = textOnly ? selected.textHint : selected.hint;
  if (description.textContent !== hint) description.textContent = hint;
}

function showMode() {
  const selected = options[modeGroup.value];
  describeMode();
  demoTip.textContent = '在《城市手册》里试说“' + selected.demo + '”。';
  examples.replaceChildren();
  for (const text of selected.examples) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.addEventListener('click', () => {
      command.value = text;
      updateDraft();
      command.focus();
    });
    examples.append(button);
  }
}

function updateDraft() {
  // 不用 maxlength，避免粘贴长指令时静默截断后执行。
  const text = command.value;
  let warning = '';
  if (text.length > 320) warning = '指令过长，请缩短到 320 个字符以内。';
  else if (/[\p{Control}\p{Format}\p{Surrogate}\u2028\u2029]/u.test(text)) {
    warning = '请移除换行或特殊字符，多步指令可以用“然后”连接。';
  }
  if (limit.textContent !== warning) limit.textContent = warning;
  command.setAttribute('aria-invalid', String(Boolean(warning)));
  send.disabled = command.disabled || Boolean(warning) || !text.trim();
}

function active() {
  return ['waiting', 'ready', 'listening', 'working', 'confirming', 'paused'].includes(
    snapshot?.phase,
  );
}

function statusMessage() {
  if (failure) return failure;
  if (pending === 'demo') return '正在打开《城市手册》和实时语音…';
  if (pending === 'example') return '正在打开「城市手册」…';
  if (pending === 'start') return '正在打开 Mac 助手…';
  if (pending === 'stop') return '正在停止…';
  if (pending === 'status') return '正在刷新状态…';
  if (!snapshot) return '正在连接 Mac 助手…';
  return exampleMessage || snapshot.message;
}

function render() {
  const running = active();
  const ready = snapshot?.supported && !running && !pending && !failure && !loadingModels;
  const unavailable = snapshot?.supported === false;
  if (running && snapshot.mode && modeGroup.value !== snapshot.mode) {
    modeGroup.value = snapshot.mode;
    showMode();
  }
  describeMode();
  modes.disabled = !ready;
  modes.hidden = unavailable;
  controls.hidden = unavailable || running;
  const label = running && snapshot.modelLabel ? '任务模型 · ' + snapshot.modelLabel : '';
  if (activeModel.textContent !== label) activeModel.textContent = label;
  activeModel.hidden = !label;
  engine.disabled = !ready;
  model.disabled = !ready || selection.hidden || model.options.length === 1;
  chooseModel.disabled = !ready || selection.hidden || Boolean(model.value);
  editor.hidden = unavailable || running;
  note.hidden = editor.hidden || Boolean(exampleMessage);
  command.disabled = !ready;
  voiceLimit.hidden = editor.hidden || snapshot?.voiceSupported !== false;
  live.hidden = editor.hidden || !snapshot || !voiceLimit.hidden;
  voice.disabled = demo.disabled = !ready || live.hidden;
  const listening =
    snapshot?.phase === 'listening' ||
    (snapshot?.source === 'voice' && ['working', 'confirming'].includes(snapshot.phase));
  voiceTip.hidden = live.hidden && !listening;
  examples.hidden = !ready;
  exampleButton.disabled = !ready;
  exampleButton.hidden = editor.hidden || !snapshot || Boolean(failure);
  updateDraft();

  const message = statusMessage();
  if (statusText.textContent !== message) statusText.textContent = message;
  const showError = !pending && !exampleMessage && snapshot?.phase === 'error';
  feedback.classList.toggle('active', running);
  feedback.classList.toggle('error', Boolean(failure) || showError);
  stop.hidden = !running || !snapshot.id;
  stop.disabled = pending === 'stop';
  retry.hidden = !failure;
  feedback.hidden = !message && stop.hidden;
}

async function call(method, params = {}) {
  // 状态查询可能晚于停止操作返回，旧响应不得恢复已结束的会话。
  if (pending && !(method === 'stop' && pending === 'status')) return;
  const current = ++revision;
  clearTimeout(poll);
  if (method !== 'status') exampleMessage = '';
  if (method !== 'status' || failure) {
    pending = method;
    failure = '';
    render();
  }
  try {
    const result = await request(method, params);
    if (current !== revision) return;
    snapshot = result;
    // 切回时 status 可能仍是上一轮的结束状态，保留示例提示，直到下一次操作。
    if (!result.supported || active()) exampleMessage = '';
    if (method === 'example' && result.supported && result.phase === 'idle') {
      if (!command.value) command.value = options[modeGroup.value].sample;
      exampleMessage = result.message || '已打开「城市手册」。发送指令后，助手会自动选中它。';
    }
    if (method === 'start' && params.source === 'text' && active()) command.value = '';
  } catch (error) {
    if (current !== revision) return;
    failure = error instanceof Error ? error.message : '无法连接 Mac 助手，请刷新状态。';
  }
  pending = '';
  render();
  if (active() && !failure && !document.hidden) {
    poll = setTimeout(() => call('status'), 1000);
  }
}

// 仅信任可见主视图中的真实手势。加载、恢复、脚本派发事件和合成点击均不得开麦或执行。
function start(event, source) {
  if (!event.isTrusted || document.hidden) return;
  const settings = {
    mode: modeGroup.value,
    engine: engine.value,
    ...(engine.value !== 'local' && model.value ? { choice: model.value } : {}),
  };
  if (source === 'demo') {
    if (!demo.disabled) call('demo', settings);
  } else if (source === 'example') {
    if (!exampleButton.disabled) call('example');
  } else if (source === 'voice') {
    if (!voice.disabled) call('start', { ...settings, source, text: '' });
  } else if (!send.disabled) {
    call('start', { ...settings, source: 'text', text: command.value.trim() });
  }
}

modes.addEventListener('change', showMode);
engine.addEventListener('change', render);
model.addEventListener('change', () => {
  modelHint.textContent = model.value ? model.selectedOptions[0].text : '请选择支持图片的模型。';
  render();
});
chooseModel.addEventListener('click', listModels);
command.addEventListener('input', updateDraft);
command.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat) start(event, 'text');
});
form.addEventListener('submit', (event) => event.preventDefault());
send.addEventListener('click', (event) => start(event, 'text'));
voice.addEventListener('click', (event) => start(event, 'voice'));
exampleButton.addEventListener('click', (event) => start(event, 'example'));
demo.addEventListener('click', (event) => start(event, 'demo'));
stop.addEventListener('click', () => call('stop', { id: snapshot.id }));
retry.addEventListener('click', () => call('status'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(poll);
  else call('status');
});

showMode();
render();
call('status');
