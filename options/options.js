'use strict';

const api = globalThis.browser || globalThis.chrome;
const { DEFAULT_SETTINGS, clampSettings } = MHUtil;

let savedTimer = null;

function applyStaticText() {
  document.documentElement.lang = (api.i18n && api.i18n.getUILanguage && api.i18n.getUILanguage()) || 'en';
  for (const node of document.querySelectorAll('[data-i18n]')) {
    const key = node.getAttribute('data-i18n');
    let msg = '';
    try {
      msg = api.i18n.getMessage(key);
    } catch (e) {
      msg = '';
    }
    if (msg) node.textContent = msg;
  }
}

async function load() {
  const current = clampSettings(await api.storage.local.get(DEFAULT_SETTINGS));
  document.getElementById('showAudio').checked = current.showAudio;
  document.getElementById('minSizeKB').value = String(current.minSizeKB);
  document.getElementById('saveAs').checked = current.saveAs;
}

async function save(event) {
  event.preventDefault();
  const next = clampSettings({
    showAudio: document.getElementById('showAudio').checked,
    minSizeKB: document.getElementById('minSizeKB').value,
    saveAs: document.getElementById('saveAs').checked,
  });
  await api.storage.local.set(next);
  document.getElementById('minSizeKB').value = String(next.minSizeKB);
  const saved = document.getElementById('saved');
  saved.hidden = false;
  if (savedTimer) clearTimeout(savedTimer);
  savedTimer = setTimeout(() => {
    saved.hidden = true;
  }, 2000);
}

document.addEventListener('DOMContentLoaded', () => {
  applyStaticText();
  document.getElementById('form').addEventListener('submit', (e) => {
    save(e).catch((err) => console.error('[MediaHarbor] options save failed', err));
  });
  load().catch((err) => console.error('[MediaHarbor] options load failed', err));
});
