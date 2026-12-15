import { changeConnection, isManagedSource, LEGACY_SOURCES, listKnowledgeSources, newKnowledgeSource, saveConnectionCheck,
  setConnectionEnabled, updateManagedSource } from './connection-state.js';
import { importLegacySources } from './legacy-sources.js';

export async function renderSourceManager({ container, words, providerNames, operation, onChanged }) {
  const { configured, managed, unavailable } = await listKnowledgeSources(fetch);
  const vault = await fetch('/secrets');
  if (!vault.ok) throw Error('configurationUnavailable');
  const vaultStates = await vault.json();

  const wrap = (name, control) => {
    const label = document.createElement('label');
    label.textContent = name;
    label.append(control);
    return label;
  };
  const input = (name, type, max, current) => {
    const el = document.createElement('input');
    el.name = name;
    el.type = type;
    el.maxLength = max;
    el.autocomplete = 'off';
    if (typeof current === 'string') el.value = current;
    return el;
  };
  const button = (label, type = 'button') => {
    const el = document.createElement('button');
    el.textContent = label;
    el.type = type;
    return el;
  };
  container.replaceChildren();
  const importFile = input('legacy-sources', 'file');
  importFile.accept = '.json,application/json';
  const importMessage = document.createElement('p');
  importMessage.setAttribute('role', 'status');
  importFile.addEventListener('change', async () => {
    const file = importFile.files[0];
    if (!file) return;
    importFile.disabled = true;
    try {
      const { imported, skipped } = await importLegacySources(file, fetch, navigator.locks);
      await onChanged(words.importedSources.replace('{imported}', imported).replace('{skipped}', skipped));
    } catch (error) {
      importMessage.textContent = error.message === 'invalidImport' || error instanceof SyntaxError
        ? words.invalidImport : words.operationFailed;
    } finally {
      importFile.value = '';
      importFile.disabled = false;
    }
  });
  const importer = document.createElement('div');
  importer.className = 'legacy-import';
  importer.append(wrap(words.importSources, importFile), importMessage);
  container.append(importer);
  if (unavailable.length) {
    const notice = document.createElement('p');
    notice.textContent = words.unavailableSources.replace('{count}', unavailable.length);
    container.append(notice);
  }
  if (managed) {
    const add = button(words.addSource);
    add.addEventListener('click', () => renderCard(newKnowledgeSource()).focus());
    importer.prepend(add);
  }

  const known = new Map(configured.map(config => [config.source, config]));
  for (const slot of managed ? known.keys() : LEGACY_SOURCES) renderCard(slot, known.get(slot));

  function renderCard(slot, config) {
    const managedSlot = isManagedSource(slot);
    const ready = config?.state === 'ready' ? config.generation : undefined;
    const saved = managedSlot ? config?.saved === true
      : vaultStates.some(item => item.key === `${slot}_connection` && item.saved);
    const fixed = slot === 'bisheng' || slot === 'gbrain';
    const card = document.createElement('form');
    card.className = 'source';
    const heading = document.createElement('h3');
    heading.textContent = config?.name || providerNames[slot]
      || (managedSlot ? words.newSource : slot === 'source1' ? words.additionalOne : words.additionalTwo);
    const kind = document.createElement('select');
    kind.name = 'kind';
    kind.replaceChildren(...Object.entries(providerNames).map(([id, label]) => new Option(label, id)));
    kind.value = config?.kind || (fixed ? slot : 'bisheng');
    const name = input('name', 'text', 120, config?.name);
    const address = input('url', 'url', 1024, config?.url);
    const local = document.createElement('input');
    local.type = 'checkbox';
    local.checked = config?.local ?? false;
    const user = input('username', 'text', 200, config?.username);
    const credential = input('credential', 'password', 2048);
    address.required = true;
    credential.required = !managedSlot || !saved;
    if (managedSlot && saved) credential.placeholder = words.keepCredential;
    const userField = wrap(words.username, user);
    const secretField = wrap(kind.value === 'bisheng' ? words.password : words.token, credential);
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = words.notConfigured;
    if (config?.state === 'draft') {
      status.textContent = words.importedDraft;
    } else if (config?.state === 'disabled') {
      status.textContent = words.disabled;
    } else if (saved && ready) {
      const check = config?.check;
      status.textContent = check ? words[check.ok ? 'reachable' : 'connectionFailed'] : words.saved;
    }
    const save = button(words.save, 'submit');
    const probe = button(words.check);
    const remove = button(managedSlot && !config ? words.cancel : words.remove);
    const toggle = button(config?.state === 'disabled' ? words.enable : words.disable);
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(save, probe, toggle, remove);
    card.append(heading);
    if (!fixed) card.append(wrap(words.provider, kind));
    card.append(wrap(words.sourceName, name), wrap(words.address, address), wrap(words.local, local), userField, secretField, actions, status);
    container.append(card);

    function align() {
      const isBisheng = kind.value === 'bisheng';
      userField.hidden = !isBisheng;
      user.required = isBisheng;
      secretField.firstChild.textContent = isBisheng ? words.password : words.token;
    }
    function canOperate() {
      probe.disabled = !ready;
      remove.disabled = !managedSlot && !saved && config?.state !== 'draft';
      toggle.disabled = !saved || !['ready', 'disabled'].includes(config?.state);
    }
    async function run(work) {
      if (card.ariaBusy === 'true') return;
      card.ariaBusy = 'true';
      status.textContent = words.working;
      for (const control of card.elements) control.disabled = true;
      try {
        await work();
      } catch (error) {
        status.textContent = words[error.message] || words.operationFailed;
      } finally {
        for (const control of card.elements) control.disabled = false;
        if (card.isConnected) canOperate();
        card.ariaBusy = 'false';
      }
    }
    async function check(current) {
      const result = await operation(slot, 'probe');
      if (managedSlot) await updateManagedSource(fetch, slot, current, 'PUT', { action: 'check', ok: result.ok });
      else await saveConnectionCheck({ fetcher: fetch, locks: navigator.locks, source: slot, generation: current.generation, ok: result.ok });
      return words[result.ok ? 'reachable' : result.error] || words.operationFailed;
    }
    function update(enabled, generation, method, value, profile, startDisabled) {
      return changeConnection({ fetcher: fetch, locks: navigator.locks, source: slot, generation, enabled, profile, startDisabled,
        commit: async () => {
          if (method === 'DELETE' && config?.state === 'draft' && !saved) return;
          const response = await fetch(`/secrets/${slot}_connection`, {
            method,
            ...(value ? { body: JSON.stringify({ value }) } : {}),
          });
          if (!response.ok) throw Error('credentialUnavailable');
        },
      });
    }
    align();
    canOperate();
    kind.addEventListener('change', align);
    probe.addEventListener('click', () => void run(async () => {
      status.textContent = await check(config);
    }));
    toggle.addEventListener('click', () => void run(async () => {
      const enabled = config.state === 'disabled';
      if (managedSlot) await updateManagedSource(fetch, slot, config, 'PUT', { action: 'toggle', enabled });
      else await setConnectionEnabled({ fetcher: fetch, locks: navigator.locks, source: slot,
        generation: config.generation, enabled, epoch: crypto.randomUUID(),
      });
      await onChanged(enabled ? words.saved : words.disabled);
    }));
    remove.addEventListener('click', () => void run(async () => {
      if (managedSlot) {
        if (!config) {
          card.remove();
          return;
        }
        await updateManagedSource(fetch, slot, config, 'DELETE');
      } else await update(false, crypto.randomUUID(), 'DELETE');
      await onChanged(words.removed);
    }));
    card.addEventListener('submit', event => {
      event.preventDefault();
      let endpoint;
      try {
        endpoint = new URL(address.value);
        if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
          (local.checked ? !['http:', 'https:'].includes(endpoint.protocol)
            : endpoint.protocol !== 'https:' || endpoint.port || !endpoint.hostname.includes('.'))) throw Error('invalidAddress');
      } catch {
        status.textContent = words.invalidAddress;
        return;
      }
      const generation = crypto.randomUUID();
      const startDisabled = config?.state === 'disabled' || (config?.state === 'draft' && config.startDisabled);
      const profile = { kind: kind.value, name: name.value.trim() || providerNames[kind.value],
        url: endpoint.href, local: local.checked, username: kind.value === 'bisheng' ? user.value.trim() : undefined };
      const password = credential.value.trim();
      credential.value = '';
      void run(async () => {
        if (managedSlot) {
          const current = await updateManagedSource(fetch, slot, config, 'PUT', {
            action: 'connect', profile, credential: password,
          });
          await onChanged(current.state === 'disabled' ? words.disabled : await check(current));
          return;
        }
        let privateOrigin;
        if (profile.local) {
          const approval = await operation(slot, 'approveLocalOrigin', { origin: endpoint.origin });
          if (!approval.ok || approval.value !== endpoint.origin) {
            status.textContent = words[approval.error] || words.operationFailed;
            return;
          }
          privateOrigin = approval.value;
        }
        // 旧版只读取固定槽的 v1 公网凭据，局域网授权与额外槽沿用 v2。
        const version = fixed && !profile.local ? 1 : 2;
        const value = JSON.stringify({ ...profile, version, credential: password, revision: generation, privateOrigin });
        await update(true, generation, 'PUT', value, profile, startDisabled);
        if (startDisabled) {
          await onChanged(words.disabled);
          return;
        }
        await onChanged(await check({ generation }));
      });
    });
    return name;
  }
}
