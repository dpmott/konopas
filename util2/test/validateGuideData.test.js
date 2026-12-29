'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { checkData, checkHeaders } = require('../validateGuideData');
const { formatTime } = require('../scheduleWindow');

const event = (id, date, time, details) => ({
  id, title: id, date, time, mins: '30', loc: ['Hall'], ...details
});

test('header checks flag overwritten data without reporting intentionally excluded rows', () => {
  const issues = checkHeaders([
    ['id', 'title', 'title', 'people.0.id', 'people.0', ''],
    ['', 'Excluded', '', '', '', 'Not published'],
    ['007', 'Workshop', 'Overwrite', '', '', 'Dropped']
  ], { dataset: 'program', gid: 17 });
  assert.deepEqual(issues.map(({ code, source }) => [code, source.row, source.column]), [
    ['duplicate-header', 1, 3], ['conflicting-header', 1, 5], ['ignored-cell', 3, 6]
  ]);
  assert.equal(issues[0].source.gid, 17);
  assert.equal(checkHeaders([['title']], { dataset: 'program' })[0].code, 'missing-id-header');
});

test('validates each included dataset and reports broken and one-way links without losing leading zeroes', () => {
  const program = [
    event('007', '2028-02-29', '10:00', { people: [{ id: '001', name: 'Ada Li' }, { name: 'Guest' }] }),
    event('7', '2027-02-29', '25:00', { mins: '-5', people: [{ id: '1', name: 'Unresolved' }] }),
    event('7', '', '14:00'),
    event('', 'invalid', 'bad', { people: { id: 'missing' } }),
    { id: 'all-day', title: 'All-day exhibition', date: '2028-02-29' }
  ];
  const people = [
    { id: '001', name: ['Ada', 'Li'], prog: ['missing'], links: { img: 'images/ada.jpg' } },
    { id: '2', name: ['Kit'], prog: ['007'], links: { photo: 'ftp://example.org/kit.jpg' } },
    { name: ['Excluded'], prog: ['not-published'] }
  ];
  const result = checkData({ program, people });
  assert.deepEqual(result.issues.map(({ code, source }) => [code, source.id]), [
    ['duplicate-id', '7'], ['unknown-participant', '7'], ['invalid-date', '7'], ['invalid-time', '7'],
    ['invalid-duration', '7'], ['time-without-date', '7'], ['unknown-event', '001'], ['invalid-image-link', '2'],
    ['one-way-reference', '001'], ['one-way-reference', '007']
  ]);
  const partial = checkData({ program });
  assert.ok(partial.notes.some(note => note.includes('Skipped cross-dataset reference checks')));
  assert.ok(partial.notes.some(note => note.includes('Skipped collision checking for 2 timed event(s)')));
  assert.ok(!partial.issues.some(issue => issue.code === 'unknown-participant'));
});

test('reports the raw span separately from isolated dates and a late Sunday event', () => {
  const program = [
    event('friday-open', '2027-11-19', '10:00'), event('friday-2', '2027-11-19', '11:00'),
    event('friday-3', '2027-11-19', '12:00'),
    event('saturday-open', '2027-11-20', '09:00'), event('saturday-2', '2027-11-20', '09:30'),
    event('saturday-3', '2027-11-20', '10:00'), event('saturday-4', '2027-11-20', '10:30'),
    event('sunday-open', '2027-11-21', '10:00'),
    event('sunday-close', '2027-11-21', '15:30'),
    event('late-sunday', '2027-11-21', '22:00'),
    event('wrong-date', '2027-12-01', '09:00'),
    event('cancelled', '2027-12-15', '09:00', { status: 'Cancelled' })
  ];
  const before = structuredClone(program);
  const result = checkData({ program });
  assert.equal(formatTime(result.raw.end), '2027-12-01T09:30');
  assert.equal(formatTime(result.inferred.start), '2027-11-19T10:00');
  assert.equal(formatTime(result.inferred.end), '2027-11-21T16:00');
  assert.equal(result.inferred.days, 3);
  assert.deepEqual(result.issues.filter(issue => issue.code === 'schedule-outlier').map(issue => issue.source.id), ['wrong-date', 'late-sunday']);
  assert.deepEqual(program, before);
});

test('keeps sparse or equally plausible schedules from being trimmed', () => {
  const first = event('early', '2027-11-19', '09:00');
  const late = event('late', '2027-11-19', '20:00');
  const sparse = checkData({ program: [first, late] });
  assert.deepEqual(sparse.inferred, sparse.raw);
  assert.ok(sparse.notes.some(note => note.includes('Too few')));
  const split = checkData({ program: [first, event('other-day', '2027-11-21', '09:00')] });
  assert.equal(split.inferred, null);
  assert.ok(split.notes.some(note => note.includes('No single run')));
});

test('explicit bounds override inference and correctly handle closing time and midnight', () => {
  const program = [
    event('too-early', '2027-11-20', '22:00'),
    event('ends-at-close', '2027-11-20', '23:45', { mins: '45' }),
    event('ends-after-close', '2027-11-20', '23:45', { mins: '60', loc: ['Other'] }),
    event('starts-at-close', '2027-11-21', '00:30', { mins: '0' }),
    event('finishes-unknown', '2027-11-21', '00:15', { mins: undefined })
  ];
  const result = checkData({ program }, { conventionStart: '2027-11-20T23:00', conventionEnd: '2027-11-21T00:30' });
  assert.equal(result.inferred, null);
  assert.equal(formatTime(result.raw.end), '2027-11-21T00:45');
  assert.deepEqual(result.issues.filter(issue => issue.code === 'outside-convention-window').map(issue => issue.source.id),
    ['too-early', 'ends-after-close', 'starts-at-close']);
  for (const options of [{ conventionStart: '2027-11-20T23:00' }, {
    conventionStart: '2027-02-29T23:00', conventionEnd: '2027-11-21T00:30'
  }]) {
    const invalid = checkData({ program }, options);
    assert.equal(invalid.inferred, null);
    assert.ok(invalid.issues.some(issue => issue.severity === 'error' && issue.code === 'invalid-convention-window'));
  }
});

test('standalone errors are nonzero but the pocket check keeps output and reports excluded-room conflicts once', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konopas-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'program.js'), people = path.join(dir, 'people.js'), output = path.join(dir, 'pocket.html');
  const contents = `var program = ${JSON.stringify([
    event('1', '2027-11-21', '10:00', { people: [{ name: 'Guest', id: 'missing' }] }),
    event('1', '2027-11-21', '10:15', { title: 'Overlap' }),
    event('2', '2027-11-21', '12:00', { loc: ['Other'] })
  ])};`;
  fs.writeFileSync(input, contents);
  fs.writeFileSync(people, 'var people = [];');
  const run = (tool, args) => spawnSync(process.execPath, [require.resolve(`../${tool}`), ...args], { encoding: 'utf8' });
  const check = run('validateGuideData', ['--program', input, '--people', people]);
  assert.equal(check.status, 1, check.stderr);
  assert.match(check.stderr, /\[duplicate-id\]/);
  assert.match(check.stderr, /\[unknown-participant\]/);
  assert.equal(fs.readFileSync(input, 'utf8'), contents);

  const args = ['--program', input, '--output', output, '--exclude', 'Hall'];
  assert.equal(run('pocketSchedule', args).status, 0);
  const html = fs.readFileSync(output, 'utf8');
  const pocket = run('pocketSchedule', [...args, '--check', '--people', people]);
  assert.equal(pocket.status, 0, pocket.stderr);
  assert.match(pocket.stderr, /\[duplicate-id\]/);
  assert.equal(pocket.stdout.match(/Found 1 overlapped event/g)?.length, 1);
  assert.equal(fs.readFileSync(output, 'utf8'), html);

  fs.writeFileSync(input, 'var program = []; throw new Error("not data");');
  const script = run('validateGuideData', ['--program', input]);
  assert.equal(script.status, 1);
  assert.match(script.stderr, /expected a JSON array/);
});
