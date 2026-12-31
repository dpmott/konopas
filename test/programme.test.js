'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

test('programme timing uses the guide duration for missing values but preserves explicit zero', () => {
  const context = vm.createContext({ _el: id => id === 'prog_filters' ? { getElementsByClassName: () => [] } : null });
  for (const file of ['app.js', 'prog.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8'), context);
  }
  const { KonOpas } = context;
  KonOpas.Prog.prototype.init_filters = () => {};
  const events = [undefined, '', 0, '15'].map(mins => ({ date: '2027-11-20', time: '10:00', mins }));
  const durations = () => events.map(event => (event.t1 - event.t0) / 60000);
  KonOpas.prototype.set_program.call({ default_duration: 60 }, events);
  assert.deepEqual(durations(), [60, 60, 0, 15]);
  KonOpas.prototype.set_program.call({ default_duration: 0 }, events);
  assert.deepEqual(durations(), [0, 0, 0, 15]);
});

test('only credits that resolve to a participant profile become links', () => {
  const context = vm.createContext({
    _el: () => null,
    _new_elem: () => ({}),
    KonOpas: { hash_encode: encodeURIComponent },
    i18n: { txt: key => key },
    konopas: {
      people: { list: [{ id: '01' }] },
      program: { list: [{ id: '1', people: [
        { id: '01', name: 'Linked' }, { id: '1', name: 'Unknown' },
        { name: 'Missing' }, { id: '#N/A', name: 'Unlinked' }
      ] }] }
    }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'item.js'), 'utf8'), context);
  let html;
  context.KonOpas.Item.show_extra({ appendChild: extra => { html = extra.innerHTML; } }, '1');
  assert.match(html, /<a href="#part\/01">Linked<\/a>, Unknown, Missing, Unlinked/);
  assert.equal((html.match(/#part\//g) || []).length, 1);
});
