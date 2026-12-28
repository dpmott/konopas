'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createSheet, createProgramGuideSheet, runCli, writeProgramGuideConfig } = require('../create-sheet');

async function target(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'program-guide-sheet-'));
  const filename = path.join(dir, 'config.json');
  t.after(async () => {
    await fs.rm(filename, { force: true });
    await fs.rmdir(dir);
  });
  return { title: 'Test Program Guide', filename, credentials: 'desktop.json' };
}

function mockSheets(t, batchSuccess = true) {
  let properties;
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer mocked-token');
    const body = JSON.parse(options.body);
    if (url.includes('fixture-id:batchUpdate?')) {
      const { requests } = body;
      assert.equal(new URL(url).searchParams.get('fields'), 'updatedSpreadsheet(sheets(properties(sheetId,title)))');
      assert.equal(body.includeSpreadsheetInResponse, true);
      const dropdown = requests.find(request => request.setDataValidation).setDataValidation;
      assert.deepEqual(dropdown.range, {
        sheetId: properties.prog.sheetId, startRowIndex: 1, endRowIndex: 1001, startColumnIndex: 16, endColumnIndex: 24
      });
      assert.equal(dropdown.rule.condition.values[0].userEnteredValue, '=lookup!$A$2:$A$201');
      const repeats = requests.flatMap(request => request.repeatCell ? [request.repeatCell] : []);
      assert.ok(repeats.some(({ range, cell }) => range.sheetId === properties.prog.sheetId &&
        range.endRowIndex === 1001 && range.startColumnIndex === 24 && range.endColumnIndex === 32 &&
        cell.userEnteredValue?.formulaValue.includes('VLOOKUP(Q2,lookup!$A:$B')));
      assert.ok(repeats.some(({ range, cell }) => range.sheetId === properties.people.sheetId && range.endRowIndex === 201 &&
        cell.userEnteredValue?.formulaValue.includes('prog!$Q$2:$X') &&
        cell.userEnteredValue.formulaValue.includes('limit 25')));
      assert.equal(requests.filter(request => request.addProtectedRange?.protectedRange.warningOnly === false).length, 5);
      return batchSuccess
        ? Response.json({ updatedSpreadsheet: { sheets: Object.values(properties).map(properties => ({ properties })) } })
        : Response.json({ error: { message: 'Invalid request' } }, { status: 400 });
    }

    assert.match(url, /^https:\/\/sheets\.googleapis\.com\/v4\/spreadsheets\?/);
    assert.equal(body.properties.title, 'Test Program Guide');
    assert.equal(Object.hasOwn(body.properties, 'timeZone'), false);
    properties = Object.fromEntries(body.sheets.map(({ properties }) => [properties.title, properties]));
    assert.deepEqual(Object.keys(properties), ['prog', 'people', 'lookup']);
    assert.equal(properties.prog.gridProperties.rowCount, 1001);
    assert.equal(properties.people.gridProperties.rowCount, 201);
    assert.equal(properties.lookup.gridProperties.rowCount, 201);
    return Response.json({ spreadsheetId: 'fixture-id', sheets: body.sheets });
  });
}

test('provisions a blank workbook and writes the standard KonOpas config', async t => {
  const options = await target(t);
  const fetch = mockSheets(t);
  const url = await writeProgramGuideConfig(options, async (credentials, ids, action) => {
    assert.equal(credentials, 'desktop.json');
    assert.deepEqual(ids, []);
    return action('mocked-token');
  });
  assert.equal(url, 'https://docs.google.com/spreadsheets/d/fixture-id/edit');
  const config = JSON.parse(await fs.readFile(options.filename, 'utf8'));
  assert.deepEqual(config, [
    { key: 'fixture-id', gid: 0, path: '../data', name: 'program' },
    { key: 'fixture-id', gid: 1, path: '../data', name: 'people' }
  ]);
  assert.equal(fetch.mock.callCount(), 2);
  await assert.rejects(writeProgramGuideConfig(options, () => assert.fail('Unexpected authorization request')),
    /Refusing to overwrite/);
  assert.equal(fetch.mock.callCount(), 2);
});

test('reports the created workbook URL but does not write config when setup fails', async t => {
  const options = await target(t);
  const fetch = mockSheets(t, false);
  await assert.rejects(writeProgramGuideConfig(options, async () => 'mocked-token'),
    /fixture-id\/edit.*setup did not finish.*Invalid request/);
  await assert.rejects(fs.stat(options.filename), { code: 'ENOENT' });
  assert.equal(fetch.mock.callCount(), 2);
});

test('the creator API returns config without requiring Desktop credentials or an output path', async t => {
  const fetch = mockSheets(t);
  const { url, config } = await createProgramGuideSheet({ title: 'Test Program Guide', accessToken: 'mocked-token' });
  assert.equal(url, 'https://docs.google.com/spreadsheets/d/fixture-id/edit');
  assert.deepEqual(config.map(({ name, gid }) => [name, gid]), [['program', 0], ['people', 1]]);
  assert.equal(fetch.mock.callCount(), 2);
});

test('the creator CLI requires an explicit title before contacting Google', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected Google request'));
  await assert.rejects(runCli(['--output', 'unused.json', '--google-oauth-client', 'unused.json']), /--title TITLE/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('the generic CLI loads a custom JSON template and prints the final tab IDs without writing config', async t => {
  const { filename } = await target(t);
  const spreadsheet = {
    properties: { title: 'Ignored template title', locale: 'en_GB', timeZone: 'Europe/London' },
    sheets: [{ properties: { title: 'Volunteers', sheetId: 10 } }]
  };
  const requests = [{ addSheet: { properties: { title: 'Assignments', sheetId: 20 } } }];
  const template = { version: 1, spreadsheet, requests };
  await fs.writeFile(filename, JSON.stringify(template));
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer mocked-token');
    const body = JSON.parse(options.body);
    if (url.includes(':batchUpdate?')) {
      assert.deepEqual(body.requests, requests);
      assert.equal(body.includeSpreadsheetInResponse, true);
      return Response.json({ updatedSpreadsheet: { sheets: [...spreadsheet.sheets, requests[0].addSheet] } });
    }
    assert.deepEqual(body, { ...spreadsheet, properties: {
      title: 'Event Roster', locale: 'en_GB', timeZone: 'America/New_York'
    } });
    return Response.json({ spreadsheetId: 'fixture-id', sheets: spreadsheet.sheets });
  });
  const log = t.mock.method(console, 'log', () => {});
  await runCli(['--title', 'Event Roster', '--template', filename, '--google-oauth-client', 'desktop.json',
    '--time-zone', 'America/New_York'], async (credentials, ids, action) => {
    assert.equal(credentials, 'desktop.json');
    assert.deepEqual(ids, []);
    return action('mocked-token');
  });
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(log.mock.calls[0].arguments[0]), {
    url: 'https://docs.google.com/spreadsheets/d/fixture-id/edit',
    spreadsheetId: 'fixture-id',
    tabs: [{ sheetId: 10, title: 'Volunteers' }, { sheetId: 20, title: 'Assignments' }]
  });
  assert.deepEqual(await fs.readdir(path.dirname(filename)), [path.basename(filename)]);
  assert.deepEqual(JSON.parse(await fs.readFile(filename, 'utf8')), template);
});

test('the generic CLI rejects malformed templates before authorization', async t => {
  const { filename } = await target(t);
  await fs.writeFile(filename, JSON.stringify({
    version: 1, spreadsheet: { sheets: [
      { properties: { title: 'First', sheetId: 10 } },
      { properties: { title: 'Second', sheetId: 10 } }
    ] }, requests: []
  }));
  await assert.rejects(runCli(['--title', 'Roster', '--template', filename, '--google-oauth-client', 'desktop.json'],
    () => assert.fail('Unexpected authorization request')), /Invalid sheet template.*unique nonnegative sheetId/);
});

test('an unconfirmed creation reports the network cause without retrying', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }) });
  });
  await assert.rejects(createProgramGuideSheet({ title: 'Test Program Guide', accessToken: 'mocked-token' }),
    /Check My Drive.*fetch failed \(ECONNRESET\)/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('a template without setup requests needs only the create call', async t => {
  const sheets = [{ properties: { title: 'Volunteers', sheetId: 10 } }];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /\/spreadsheets\?fields=/);
    assert.deepEqual(JSON.parse(options.body), {
      properties: { title: 'Roster', timeZone: 'Europe/London' }, sheets
    });
    return Response.json({ spreadsheetId: 'fixture-id', sheets });
  });
  const result = await createSheet({
    template: { version: 1, spreadsheet: { properties: { timeZone: 'Europe/London' }, sheets }, requests: [] },
    title: 'Roster', accessToken: 'mocked-token'
  });
  assert.deepEqual(result.tabs, [{ title: 'Volunteers', sheetId: 10 }]);
  assert.equal(fetch.mock.callCount(), 1);
});
