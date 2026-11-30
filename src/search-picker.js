'use strict';

function createSearchPicker(root, { onSelect, invalidMessage = '' }) {
  const input = root.querySelector('input');
  const toggle = root.querySelector('.search-toggle');
  const popup = root.querySelector('.search-popup');
  const results = root.querySelector('.search-results');
  const empty = root.querySelector('.search-empty');
  const key = (text) => text.normalize('NFKC').replace(/\s+/g, '').toLocaleLowerCase('ko-KR');
  let entries = [];
  let selected = null;
  let label = '';
  let active = -1;

  function highlight(index) {
    results.children[active]?.removeAttribute('data-active');
    active = index;
    const row = results.children[index];
    if (!row) { input.removeAttribute('aria-activedescendant'); return; }
    row.dataset.active = '';
    input.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
  }

  function open(query = input.value === label ? '' : input.value) {
    const search = key(query);
    const matches = entries.filter(([, name]) => key(name).includes(search));
    results.replaceChildren(...matches.map(([id, name]) => {
      const row = document.createElement('div');
      row.id = `${input.id}-result-${encodeURIComponent(id)}`;
      row.dataset.value = id;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(id === selected));
      row.textContent = name;
      return row;
    }));
    empty.hidden = matches.length > 0;
    popup.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    active = -1;
    results.scrollTop = 0;
    highlight(matches.length ? Math.max(0, query ? 0 : matches.findIndex(([id]) => id === selected)) : -1);
  }

  function validate() {
    input.setCustomValidity(input.value === label ? '' : invalidMessage);
  }

  function close(restore = !invalidMessage) {
    popup.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (restore) input.value = label;
    validate();
  }

  function choose(row) {
    const id = row.dataset.value;
    const changed = selected !== id;
    selected = id;
    label = row.textContent;
    close(true);
    if (changed) onSelect(id);
  }

  function cancelSearch() {
    if (popup.hidden && input.value === label) return false;
    close(true);
    return true;
  }

  input.onfocus = () => { input.select(); open(); };
  input.onmousedown = (event) => {
    if (event.button !== 0 || !popup.hidden || input.value !== label) return;
    event.preventDefault();
    input.focus();
    input.select();
    if (popup.hidden) open();
  };
  input.onclick = () => { if (popup.hidden) { input.select(); open(); } };
  input.oninput = () => { validate(); open(input.value); };
  input.onblur = () => close();
  toggle.onmousedown = (event) => event.preventDefault();
  toggle.onclick = () => {
    if (!popup.hidden) close();
    else {
      input.focus();
      if (popup.hidden) open();
    }
  };
  results.onmousedown = (event) => { if (event.target.closest('[role="option"]')) event.preventDefault(); };
  results.onclick = (event) => {
    const row = event.target.closest('[role="option"]');
    if (row) choose(row);
  };
  input.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (popup.hidden) open();
      else if (results.children.length) {
        const step = event.key === 'ArrowDown' ? 1 : -1;
        highlight(Math.max(0, Math.min(results.children.length - 1, active + step)));
      }
    } else if (event.key === 'Enter' && !popup.hidden) {
      event.preventDefault();
      const row = results.children[active];
      if (row) choose(row);
    }
  };

  return { cancelSearch, setOptions(options, id) {
    entries = options;
    selected = id;
    label = entries.find(([value]) => value === id)?.[1] ?? '';
    close(true);
    input.disabled = toggle.disabled = !entries.length;
  } };
}
