'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const sources = ['app.js', 'util.js', 'stars.js'].map(file =>
  fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8'));

function storage() {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key)
  };
}

function browser({ blockLocal = false, blockSession = false } = {}) {
  const localStorage = storage();
  const alerts = [];
  const document = { getElementById: () => null, getElementsByClassName: () => [], querySelectorAll: () => [] };
  const window = {};
  const context = vm.createContext({ window, document, DOMException, alert: msg => alerts.push(msg) });
  for (const [name, store, blocked] of [
    ['localStorage', localStorage, blockLocal],
    ['sessionStorage', storage(), blockSession]
  ]) {
    const descriptor = {
      get() {
        if (blocked) throw new DOMException('Storage access denied', 'SecurityError');
        return store;
      }
    };
    Object.defineProperty(window, name, descriptor);
    Object.defineProperty(context, name, descriptor);
  }
  for (const source of sources) vm.runInContext(source, context);
  Object.assign(context.KonOpas, {
    Item: function() {},
    Info: function() {},
    Server: function(id) { this.id = id; }
  });
  context.i18n.en = {};
  return {
    localStorage,
    alerts,
    open(url, config) {
      window.location = new URL(url, 'https://guide.example');
      return new context.KonOpas(config);
    }
  };
}

test('default storage separates guide paths but keeps index aliases and hash routes together', () => {
  const { open, alerts } = browser();
  const first = open('/event-a/');
  first.stars.add(['shared-event-id']);
  first.store.set('prog', { query: 'example' });

  const alias = open('/event-a/index.html?preview=1#star');
  assert.equal(alias.stars.list().join(), 'shared-event-id');
  assert.equal(alias.store.get('prog').query, 'example');
  const second = open('/event-b/');
  assert.equal(second.stars.list().length, 0);
  assert.equal(second.store.get('prog'), null);
  assert.deepEqual(alerts, []);
});

test('explicit IDs retain existing stars and are required for server sync', () => {
  const { open, localStorage, alerts } = browser();
  localStorage.setItem('konopas.annual-guide.stars', JSON.stringify({ welcome: [1, 100] }));
  const moved = open('/new-location/', { id: 'annual-guide', use_server: true });
  assert.equal(moved.stars.list().join(), 'welcome');
  assert.equal(moved.server.id, 'annual-guide');
  assert.deepEqual(alerts, []);

  const unnamed = open('/new-location/', { use_server: true });
  assert.equal(unnamed.server, false);
  assert.deepEqual(alerts, ['no_ko_id']);
});

test('stars survive a same-tab reload when localStorage access throws', () => {
  const { open } = browser({ blockLocal: true });
  open('/event/').stars.add(['welcome']);
  assert.equal(open('/event/').stars.list().join(), 'welcome');
});

test('stars still work in memory when both browser storage getters throw', () => {
  const { open } = browser({ blockLocal: true, blockSession: true });
  const guide = open('/event/');
  guide.stars.add(['welcome']);
  assert.equal(guide.stars.list().join(), 'welcome');
  assert.equal(open('/event/').stars.list().length, 0);
});
