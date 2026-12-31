'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Wreck = require('@hapi/wreck');
const { generateData, runCli } = require('../generateData');

const config = [
  { key: 'spreadsheet', gid: 0, path: '../data', name: 'people' },
  { key: 'spreadsheet', gid: 1, path: '../data', name: 'program' }
];

test('CSV and Sheets produce identical files from the same rows', async t => {
  const people = [
    ['id', 'name.1', 'name.0', 'role.4.title', 'bio'],
    ['01', 'Smith', ' Alex ', 'Lead', 'Hello,\nworld'],
    ['', 'skip']
  ];
  const program = [['id', 'title'], ['07', 'Setup']];
  let metadataRequests = 0;
  const get = t.mock.method(Wreck, 'get', async (uri, options) => {
    const url = new URL(uri);
    if (url.hostname === 'docs.google.com') {
      assert.equal(options.headers?.authorization, undefined);
      const text = url.searchParams.get('gid') === '0'
        ? 'id,name.1,name.0,role.4.title,bio\r\n01,Smith, Alex ,Lead,"Hello,\nworld"\r\n,skip\r\n'
        : 'id,title\r\n07,Setup\r\n';
      return { res: { headers: { 'content-type': 'text/csv' } }, payload: Buffer.from(text) };
    }
    assert.equal(url.hostname, 'sheets.googleapis.com');
    assert.equal(options.headers.authorization, 'Bearer test-token');
    if (url.searchParams.has('fields')) {
      metadataRequests++;
      return { payload: { sheets: [
        { properties: { sheetId: 0, title: "Crew's Roster" } },
        { properties: { sheetId: 1, title: 'Program' } }
      ] } };
    }
    assert.equal(url.searchParams.get('valueRenderOption'), 'FORMATTED_VALUE');
    const title = decodeURIComponent(url.pathname).split('/').at(-1);
    assert.ok(["'Crew''s Roster'", "'Program'"].includes(title));
    return { payload: { values: title === "'Program'" ? program : people } };
  });

  let csvReport, apiReport;
  const csvFiles = await generateData(config, { source: 'csv', titleLimit: 4, onCheck: report => { csvReport = report; } });
  const apiFiles = await generateData(config, { source: 'sheets', accessToken: 'test-token', titleLimit: 4, onCheck: report => { apiReport = report; } });
  assert.deepEqual(apiFiles, csvFiles);
  assert.deepEqual(csvFiles, [
    { name: 'people.js', path: '../data', content: 'var people = [{"id":"01","bio":"Hello,\\nworld","name":["Alex","Smith"],"role":[{"title":"Lead"}]}];' },
    { name: 'program.js', path: '../data', content: 'var program = [{"id":"07","title":"Setup"}];' }
  ]);
  assert.equal(metadataRequests, 1);
  assert.equal(get.mock.callCount(), 5);
  assert.deepEqual(apiReport, csvReport);
  assert.deepEqual(csvReport.issues.map(({ code, source }) => [code, source.dataset, source.gid, source.row]),
    [['title-length', 'program', 1, 2], ['invalid-program-links', 'people', 0, 2]]);
});

test('anonymous CSV reports an inaccessible sheet instead of parsing a login page', async t => {
  t.mock.method(Wreck, 'get', async () => ({
    res: { headers: { 'content-type': 'text/html' } },
    payload: Buffer.from('<html>Sign in</html>')
  }));
  await assert.rejects(generateData(config.slice(0, 1), { source: 'csv' }), /not anonymously accessible/);
});

test('authenticated Sheets fails without a token or on API denial and never tries CSV', async t => {
  const denied = new Error('Sheets API denied access');
  const get = t.mock.method(Wreck, 'get', async uri => {
    assert.equal(new URL(uri).hostname, 'sheets.googleapis.com');
    throw denied;
  });
  await assert.rejects(generateData(config, { source: 'sheets' }), /requires a user access token/);
  assert.equal(get.mock.callCount(), 0);
  await assert.rejects(generateData(config, { source: 'sheets', accessToken: 'test-token' }), denied);
  assert.equal(get.mock.callCount(), 1);
});

test('CLI opts into Sheets with a Desktop JSON and reuses the cached authorization', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konopas-cli-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const homeEnv = process.platform === 'win32' ? 'LOCALAPPDATA'
    : process.platform === 'darwin' ? 'HOME' : 'XDG_CONFIG_HOME';
  const previousHome = process.env[homeEnv];
  process.env[homeEnv] = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env[homeEnv];
    else process.env[homeEnv] = previousHome;
  });
  const configDir = path.join(root, ...(process.platform === 'darwin' ? ['Library', 'Application Support'] : []), 'konopas');
  fs.mkdirSync(configDir, { recursive: true });
  const id = 'fixture-client';
  const suffix = createHash('sha256').update(id).digest('hex').slice(0, 20);
  fs.writeFileSync(path.join(configDir, `google-token-${suffix}.json`), JSON.stringify({ refresh_token: 'fixture-refresh' }));
  const clientFile = path.join(root, 'desktop client.json');
  const configFile = path.join(root, 'config.json');
  const manifest = path.join(root, 'konopas.appcache');
  fs.writeFileSync(clientFile, JSON.stringify({ installed: { client_id: id, client_secret: 'fixture-secret' } }));
  fs.writeFileSync(configFile, JSON.stringify([{ ...config[0], path: '.' }]));
  fs.writeFileSync(manifest, 'CACHE MANIFEST\n# old\n');
  const { OAuth2Client } = require('google-auth-library');
  const refresh = t.mock.method(OAuth2Client.prototype, 'getAccessToken', async function () {
    assert.equal(this.credentials.refresh_token, 'fixture-refresh');
    return { token: 'fixture-access' };
  });
  t.mock.method(Wreck, 'get', async (uri, options) => {
    const url = new URL(uri);
    assert.equal(url.hostname, 'sheets.googleapis.com');
    assert.equal(options.headers.authorization, 'Bearer fixture-access');
    return url.searchParams.has('fields')
      ? { payload: { sheets: [{ properties: { sheetId: 0, title: 'People' } }] } }
      : { payload: { values: [['id'], ['01']] } };
  });
  const argv = process.argv;
  process.argv = [argv[0], require.resolve('../generateData'), '--config', configFile, '--google-oauth-client', clientFile,
    '--check', '--app-cache', manifest];
  t.after(() => { process.argv = argv; });
  const warning = t.mock.method(console, 'warn', () => {});
  await runCli();
  assert.equal(refresh.mock.callCount(), 1);
  const outputFile = path.join(root, 'people.js');
  assert.equal(fs.readFileSync(outputFile, 'utf8'), 'var people = [{"id":"01"}];');
  assert.match(fs.readFileSync(manifest, 'utf8'), /# \d{4}-\d{2}-\d{2}/);
  assert.ok(warning.mock.calls.some(call => call.arguments[0].includes('[missing-name]')));
  fs.unlinkSync(outputFile);

  const invalid = spawnSync(argv[0], [require.resolve('../index'), '--config', configFile,
    '--google-oauth-client', path.join(root, 'missing.json')], { encoding: 'utf8', timeout: 5000 });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Desktop OAuth client JSON not found/);
  assert.equal(fs.existsSync(outputFile), false);
});
