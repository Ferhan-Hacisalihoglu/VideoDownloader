'use strict';

/* Ensures every localization key used by the UI exists in both locales. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function loadLocale(lang) {
  return JSON.parse(read(path.join('_locales', lang, 'messages.json')));
}

function usedKeys() {
  const keys = new Set();
  const files = [
    'popup/popup.html',
    'popup/popup.js',
    'options/options.html',
    'options/options.js',
    'background.js',
    'manifest.json',
  ];
  for (const file of files) {
    const text = read(file);
    for (const m of text.matchAll(/data-i18n(?:-title)?="([A-Za-z0-9_]+)"/g)) keys.add(m[1]);
    for (const m of text.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
    for (const m of text.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) keys.add(m[1]);
  }
  // Keys referenced indirectly through ERROR_KEYS in popup.js
  const popup = read('popup/popup.js');
  const errBlock = /const ERROR_KEYS = \{([\s\S]*?)\};/.exec(popup);
  assert.ok(errBlock, 'ERROR_KEYS block must exist');
  for (const m of errBlock[1].matchAll(/:\s*'([A-Za-z0-9_]+)'/g)) keys.add(m[1]);
  return keys;
}

test('English and Turkish locale files have identical key sets', () => {
  const en = loadLocale('en');
  const tr = loadLocale('tr');
  assert.deepEqual(Object.keys(tr).sort(), Object.keys(en).sort());
});

test('every message has a non-empty string and valid placeholders', () => {
  for (const lang of ['en', 'tr']) {
    const locale = loadLocale(lang);
    for (const [key, entry] of Object.entries(locale)) {
      assert.equal(typeof entry.message, 'string', lang + '.' + key + ' message');
      assert.ok(entry.message.trim().length > 0, lang + '.' + key + ' must not be empty');
      const used = [...entry.message.matchAll(/\$([A-Z0-9_]+)\$/g)].map((m) => m[1]);
      const declared = Object.keys(entry.placeholders || {}).map((p) => p.toUpperCase());
      for (const ph of used) {
        if (ph === 'COUNT' && declared.includes('COUNT')) continue;
        assert.ok(declared.includes(ph), lang + '.' + key + ' uses undeclared placeholder $' + ph + '$');
      }
      for (const ph of declared) {
        assert.ok(used.includes(ph), lang + '.' + key + ' declares unused placeholder ' + ph);
      }
    }
  }
});

test('every key used in the UI exists in both locales', () => {
  const en = loadLocale('en');
  const tr = loadLocale('tr');
  const keys = usedKeys();
  assert.ok(keys.size > 30, 'expected to find the UI keys');
  for (const key of keys) {
    assert.ok(en[key], 'missing English message: ' + key);
    assert.ok(tr[key], 'missing Turkish message: ' + key);
  }
});

test('manifest referenced files exist', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const referenced = [
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    manifest.action.default_popup,
    manifest.options_ui.page,
    ...manifest.background.scripts,
    ...manifest.content_scripts.flatMap((cs) => cs.js),
  ];
  for (const rel of referenced) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), 'missing file referenced by manifest: ' + rel);
  }
});
