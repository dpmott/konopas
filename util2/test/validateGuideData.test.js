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
    ['duplicate-id', '7'], ['unlinked-credit', '007'], ['unknown-participant', '7'], ['invalid-date', '7'], ['invalid-time', '7'],
    ['invalid-duration', '7'], ['collision-unchecked', '7'], ['time-without-date', '7'],
    ['collision-unchecked', '7'], ['unknown-event', '001'], ['invalid-image-link', '2'],
    ['one-way-reference', '001'], ['one-way-reference', '007']
  ]);
  const partial = checkData({ program });
  assert.ok(partial.notes.some(note => note.includes('Skipped cross-dataset reference checks')));
  assert.ok(partial.notes.some(note => note.includes('Skipped collision checking for 2 timed event(s)')));
  assert.ok(!partial.issues.some(issue => issue.code === 'unknown-participant'));
  assert.ok(!partial.issues.some(issue => issue.code === 'unlinked-credit'));
});

test('distinguishes unlinked credits from an empty spreadsheet association', () => {
  const program = [event('1', '2027-11-20', '09:00', { people: [
    { name: 'Ada', id: '#N/A' }, { name: 'Bert' }, { name: 'Kit', id: 'k' }, { id: 'k' }
  ] })];
  const people = [{ id: 'a', name: ['Ada'], prog: ['#N/A'] },
    { id: 'k', name: ['Kit'], prog: ['1', '#N/A', '#VALUE!'] }];
  const { issues } = checkData({ program, people });
  assert.deepEqual(issues.map(issue => [issue.code, issue.source.id]), [
    ['unlinked-credit', '1'], ['unlinked-credit', '1'], ['duplicate-reference', '1'], ['invalid-credit', '1'],
    ['unknown-event', 'k'], ['unknown-event', 'k']
  ]);
  assert.match(issues[0].message, /Ada/);
  assert.match(issues[1].message, /Bert/);
});

test('reports field issues separately while finding exact overlaps with normalized times, defaults, and no room', () => {
  const day = '2027-11-20';
  const program = [
    event('1', day, '13:45', { title: 'Board games workshop', mins: undefined, tags: ['Gaming', 'Gaming'],
      loc: ['Hall', 'Hall'], people: [{ id: 'p', name: 'Pat' }] }),
    event('2', day, '14:00:00', { title: 'Demo', people: [{ id: 'p', name: 'P. Guest' }] }),
    event('3', day, '14:00', { title: 'Concurrent table' }),
    event('4', day, '14:00', { title: 'Offsite', loc: undefined, people: [{ id: 'p', name: 'Pat' }] }),
    event('5', day, '14:00:15', { title: 'Unclear' })
  ];
  const before = structuredClone(program);
  const { issues, conflicts } = checkData({ program }, { defaultDuration: 45, titleLimit: 19 });
  assert.deepEqual(issues.map(({ code, source }) => [code, source.id]), [
    ['title-length', '1'], ['duplicate-list-entry', '1'], ['duplicate-list-entry', '1'], ['missing-duration', '1'],
    ['invalid-time', '2'], ['normalized-time', '2'], ['missing-room', '4'], ['invalid-time', '5'], ['collision-unchecked', '5']
  ]);
  assert.match(conflicts, /Found 3 overlapped event\(s\)/);
  assert.match(conflicts, /Board games workshop +13:45-14:30/);
  assert.match(conflicts, /Pat \(p\), \[1,2\], \[1,4\], \[2,4\]/);
  assert.doesNotMatch(conflicts, /Unclear/);
  assert.deepEqual(program, before);
});

test('checks mapped local photos and distinguishes missing, shared, portable and external links', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konopas-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const year of ['2025', '2024']) {
    const dir = path.join(root, year, 'images');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'shared photo.jpg'), 'identical fixture');
  }
  const people = [
    { id: '1', name: ['Missing'], links: { img: 'images/missing.jpg' } },
    { id: '2', name: ['Cross-year'], links: { photo: 'https://example.test/guides/2024/images/shared%20photo.jpg' } },
    { id: '3', name: ['Local'], links: { img: './images/shared%20photo.jpg', photo: 'ignored.jpg' } },
    { id: '4', name: ['Remote'], links: { img: 'https://elsewhere.test/remote.jpg' } },
    { id: '5', name: ['Bad path'], links: { img: 'images/bad%2Fname.jpg' } }
  ].map(p => ({ ...p, prog: [] }));
  const options = { assetRoot: root, assetBaseUrl: 'https://example.test/guides/', guideUrl: 'https://example.test/guides/2025/index.html' };
  assert.deepEqual(checkData({ people }).issues, []);
  const { issues } = checkData({ people }, options);
  assert.deepEqual(issues.map(({ code, source }) => [code, source.id]).sort(), [
    ['external-guide-photo', '2'], ['invalid-image-link', '5'], ['missing-photo', '1'],
    ['shared-photo', '2'], ['shared-photo', '3']
  ]);
  assert.match(issues[0].message, /Missing: Local photo not found/);
  assert.equal(checkData({ people }, { assetRoot: path.join(root, 'absent') }).issues[0].code, 'invalid-asset-config');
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
    event('uses-default-duration', '2027-11-21', '00:15', { mins: undefined })
  ];
  const result = checkData({ program }, { conventionStart: '2027-11-20T23:00', conventionEnd: '2027-11-21T00:30' });
  assert.equal(result.inferred, null);
  assert.equal(formatTime(result.raw.end), '2027-11-21T01:15');
  assert.deepEqual(result.issues.filter(issue => issue.code === 'outside-convention-window').map(issue => issue.source.id),
    ['too-early', 'ends-after-close', 'starts-at-close', 'uses-default-duration']);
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
