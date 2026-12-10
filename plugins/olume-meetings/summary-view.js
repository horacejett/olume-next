/** @typedef {import('./.types/contracts').MeetingSummary} MeetingSummary */

/** @param {HTMLElement} container @param {MeetingSummary | undefined} value
 * @param {typeof import('./locale.js').translations.en} t @param {(id: string, completed: boolean) => void} toggle */
export function renderSummary(container, value, t, toggle) {
  container.replaceChildren();
  if (!value) return;
  /** @param {string} heading @param {HTMLElement} content */
  const add = (heading, content) => {
    const title = document.createElement('h4');
    title.textContent = heading;
    container.append(title, content);
  };
  const overview = document.createElement('p');
  overview.textContent = value.overview;
  add(t.summaryOverview, overview);
  for (const [heading, texts] of [
    [t.summaryKeyPoints, value.keyPoints], [t.summaryDecisions, value.decisions], [t.summaryTopics, value.topics],
  ]) {
    if (!texts.length) continue;
    const list = document.createElement('ul');
    for (const text of texts) {
      const item = document.createElement('li');
      item.textContent = text;
      list.append(item);
    }
    add(/** @type {string} */ (heading), list);
  }
  if (!value.actionItems.length) return;
  const list = document.createElement('ul');
  for (const action of value.actionItems) {
    const item = document.createElement('li');
    const label = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = action.completed;
    checkbox.onchange = () => toggle(action.id, checkbox.checked);
    label.append(checkbox, [action.text, action.assignee, action.dueDate].filter(Boolean).join(' · '));
    item.append(label);
    list.append(item);
  }
  add(t.summaryActions, list);
}
