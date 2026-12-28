'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { getScheduleReport } = require('../scheduleConflicts');
const { parsePocketScheduleSettings, renderPocketSchedule } = require('../pocketSchedule');

test('JSON room settings produce the same HTML in the CLI and renderer, with CLI overrides', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konopas-pocket-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const input = path.join(dir, 'program.js');
  const output = path.join(dir, 'pocket.html');
  const settingsPath = path.join(dir, 'pocketSchedule.json');
  const details = { date: '2026-11-27', mins: '60', time: '10:00' };
  const program = [
    { ...details, id: '1', loc: ['Alpha'], title: '<i>Star Trek</i> <detail>' },
    { ...details, id: '2', loc: ['Beta'], title: 'Other event' },
    { ...details, id: '3', loc: ['Gamma'], title: 'Excluded event' }
  ];
  const settings = '{"locations":["Beta","Alpha"],"exclude":["Gamma"]}';
  fs.writeFileSync(settingsPath, settings);
  fs.writeFileSync(input, `var program = ${JSON.stringify(program)};`);
  const render = renderPocketSchedule(program, parsePocketScheduleSettings(settings));
  assert.ok(render.html.indexOf('>Beta</th>') < render.html.indexOf('>Alpha</th>'));
  assert.match(render.html, /<i>Star Trek<\/i> &lt;detail>/);
  assert.doesNotMatch(render.html, /Gamma|Excluded event/);
  const args = [require.resolve('../pocketSchedule'), '--settings', settingsPath,
    '--program', input, '--output', output];
  execFileSync(process.execPath, args);
  assert.equal(fs.readFileSync(output, 'utf8'), render.html);

  execFileSync(process.execPath, [...args, '--locations', 'Alpha', 'Gamma', '--exclude', 'Beta']);
  const overridden = fs.readFileSync(output, 'utf8');
  assert.match(overridden, />Alpha<\/th>[\s\S]*>Gamma<\/th>/);
  assert.doesNotMatch(overridden, />Beta<\/th>/);
  assert.throws(() => parsePocketScheduleSettings('{"exclude":"Gamma"}'), /exclude arrays of room names/);
});

test('room overlap guidance appears in the shared report and the CLI, but not for participant-only conflicts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konopas-schedule-'));
  const input = path.join(dir, 'program.js');
  const output = path.join(dir, 'pocket.html');
  t.after(() => {
    fs.rmSync(input, { force: true });
    fs.rmSync(output, { force: true });
    fs.rmdirSync(dir);
  });
  const details = { date: '2026-11-27', mins: '60', people: [{ id: '1', name: 'Host' }] };
  const program = [
    { ...details, id: '1', title: 'Open Gaming', loc: ['Room.a'], time: '10:00' },
    { ...details, id: '2', title: 'Miniatures', loc: ['Room.a'], time: '10:15', mins: '30' }
  ];
  const original = JSON.stringify(program);
  const report = getScheduleReport(program);
  assert.equal(JSON.stringify(program), original);
  assert.match(report, /Found 1 overlapped event/);
  assert.match(report, /Room\.a and Room\.b.*umbrella event.*still produce overlap warnings/);
  assert.match(report, /1 participant\(s\) with scheduling conflicts/);

  fs.writeFileSync(input, `var program = ${original};`);
  const stdout = execFileSync(process.execPath, [require.resolve('../pocketSchedule'),
    '--program', input, '--output', output], { encoding: 'utf8' });
  assert.ok(stdout.includes(report));
  assert.match(fs.readFileSync(output, 'utf8'), /class="nested"[^>]*>Miniatures/);

  program[1].loc = ['Room.b'];
  const separated = getScheduleReport(program);
  assert.match(separated, /No overlapped events found/);
  assert.match(separated, /1 participant\(s\) with scheduling conflicts/);
  assert.doesNotMatch(separated, /umbrella event/);
});

test('pocket-schedule exclusions hide rooms in HTML but not in CLI or hosted conflict reports', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'konopas-conflicts-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const input = path.join(dir, 'program.js');
  const output = path.join(dir, 'pocket.html');
  const args = [require.resolve('../pocketSchedule'), '--program', input, '--output', output];
  const details = { date: '2026-11-27', time: '10:00', mins: '60' };
  const people = [{ id: '1', name: 'Host' }];
  const program = [
    { ...details, id: '1', title: 'Board Games', loc: ['Gaming'], people },
    { ...details, id: '2', title: 'Miniatures', loc: ['Gaming'], mins: '30' },
    { ...details, id: '3', title: 'Panel', loc: ['Stage'], time: '10:15', people }
  ];
  fs.writeFileSync(input, `var program = ${JSON.stringify(program)};`);

  const report = getScheduleReport(program);
  assert.match(report, /Found 1 overlapped event/);
  assert.match(report, /Event 1: "Board Games"\r?\n/);
  const cli = execFileSync(process.execPath, args, { encoding: 'utf8' });
  assert.ok(cli.includes(report));
  assert.match(fs.readFileSync(output, 'utf8'), /class="nested"[^>]*>Miniatures/);

  assert.match(report, /1 participant\(s\) with scheduling conflicts/);
  const excludedCli = execFileSync(process.execPath, [...args, '--exclude', 'Gaming'], { encoding: 'utf8' });
  assert.ok(excludedCli.includes(report));
  const excludedHtml = fs.readFileSync(output, 'utf8');
  assert.doesNotMatch(excludedHtml, /Gaming|Board Games|Miniatures/);
  assert.match(excludedHtml, />Stage<\/th>/);
});

test('room overlap warnings distinguish the original and extended end times', () => {
  const details = { date: '2026-11-27', loc: ['Gaming'], mins: '60' };
  const report = getScheduleReport([
    { ...details, id: '1', title: 'Board Games', time: '10:00' },
    { ...details, id: '2', title: 'Miniatures', time: '10:15' }
  ]);
  assert.match(report, /Board Games +10:00-11:00/);
  assert.match(report, /time extended by 15 minutes; new end time: 11:15/);
});

test('the renderer keeps numeric room names in the configured order', () => {
  const details = { date: '2026-11-27', time: '10:00', mins: '60' };
  const program = [
    { ...details, id: '1', title: 'Panel', loc: ['101'] },
    { ...details, id: '2', title: 'Workshop', loc: ['201'] },
    { ...details, id: '3', title: 'Meetup', loc: ['150'] }
  ];
  const settings = parsePocketScheduleSettings('{"locations":["201","101"]}');
  const { html } = renderPocketSchedule(program, settings);
  assert.match(html, />201<\/th>[\s\S]*>101<\/th>[\s\S]*>150<\/th>/);
});
