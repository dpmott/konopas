#!/usr/bin/env node
'use strict';

const Fs = require('fs');
const path = require('path');
const Wreck = require('@hapi/wreck');
const { parse } = require('csv-parse/sync');
const { checkData, checkHeaders, printReport, conventionOptions } = require('./validateGuideData');

async function readCsv({ key, gid }) {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(key)}/export?format=csv&gid=${gid}`;
  const unavailable = 'Spreadsheet CSV is not anonymously accessible. Check the spreadsheet and tab IDs, or use the web publisher for private sheets.';
  const { res, payload } = await Wreck.get(url, { redirects: 1, timeout: 10000 }).catch(err => {
    if ([401, 403, 404].includes(err.data?.res?.statusCode)) throw new Error(unavailable, { cause: err });
    throw err;
  });
  if (/text\/html/i.test(res.headers['content-type'] || '') ||
      /^\s*(?:<!doctype\s+html|<html[\s>])/i.test(payload.toString('utf8'))) {
    throw new Error(unavailable);
  }
  return parse(payload, { bom: true, relax_column_count: true });
}

async function getSheetsJson(uri, accessToken) {
  const { payload } = await Wreck.get(uri, {
    headers: { authorization: `Bearer ${accessToken}` },
    json: 'force',
    timeout: 10000
  });
  return payload;
}

async function readSheet({ key, gid }, accessToken, spreadsheets) {
  const uri = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(key)}`;
  if (!spreadsheets.has(key)) {
    spreadsheets.set(key, getSheetsJson(`${uri}?fields=sheets(properties(sheetId,title))`, accessToken));
  }
  const { sheets = [] } = await spreadsheets.get(key);
  const tab = sheets.find(({ properties }) => properties.sheetId === gid);
  if (!tab) throw new Error(`Spreadsheet ${key} has no tab with gid ${gid}`);
  const range = `'${tab.properties.title.replace(/'/g, "''")}'`;
  const { values = [] } = await getSheetsJson(
    `${uri}/values/${encodeURIComponent(range)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`,
    accessToken
  );
  return values;
}

function processRows([headers = [], ...rows], onRow) {
  return rows.map((cells, index) => {
    const row = Object.create(null);
    headers.forEach((header, index) => {
      if (header != null && !/^\d+$/.test(header)) {
        row[header] = String(cells[index] ?? '');
      }
    });
    const indices = Object.create(null);
    Object.entries(row).forEach(([header, text]) => {
      const value = text.trim();
      if (!header.includes('.')) {
        if (value) row[header] = value;
        else delete row[header];
        return;
      }
      delete row[header];
      const match = header.match(/^([^.]+)\.([^.]+)(?:\.([^.]+))?$/);
      if (!match || !value) return;
      const [, column, slot, field] = match;
      const indexed = /^\d+$/.test(slot);
      const item = row[column] || (row[column] = indexed ? [] : Object.create(null));
      if (field) {
        const slots = indices[column] || (indices[column] = new Map());
        if (!slots.has(slot)) slots.set(slot, item.length);
        const i = slots.get(slot);
        const record = item[i] || (item[i] = Object.create(null));
        record[field] = value;
      } else if (indexed && column !== 'name') {
        item.push(value);
      } else {
        item[slot] = value;
      }
    });
    if (onRow) onRow(row, index + 2);
    return row;
  }).filter(row => Object.hasOwn(row, 'id'));
}

async function generateData(config, { source, accessToken, onCheck, conventionStart, conventionEnd }) {
  let read;
  if (source === 'csv') {
    read = readCsv;
  } else if (source === 'sheets') {
    if (typeof accessToken !== 'string' || !accessToken.trim()) {
      throw new Error('Google Sheets requires a user access token.');
    }
    const spreadsheets = new Map();
    read = item => readSheet(item, accessToken, spreadsheets);
  } else {
    throw new Error('Expected a spreadsheet source of csv or sheets.');
  }
  const sources = new Map();
  const batches = await Promise.all(config.map(async item => {
    const rows = await read(item);
    const tab = { dataset: item.name, gid: item.gid };
    const diagnostics = onCheck ? checkHeaders(rows, tab) : [];
    const data = processRows(rows, onCheck ? (row, number) => {
      if (Object.hasOwn(row, 'id')) sources.set(row, { ...tab, row: number });
    } : undefined);
    return {
      tab, data, diagnostics,
      file: {
        name: `${item.name}.js`,
        path: item.path,
        content: `var ${item.name} = ${JSON.stringify(data, (_key, value) => value == null ? '' : value)};`
      }
    };
  }));
  if (onCheck) {
    const input = { sources, diagnostics: batches.flatMap(batch => batch.diagnostics) };
    for (const dataset of ['program', 'people']) {
      const matches = batches.filter(batch => batch.tab.dataset === dataset);
      if (matches.length === 1) input[dataset] = matches[0].data;
      else if (matches.length > 1) input.diagnostics.push({
        severity: 'error', code: 'ambiguous-dataset', source: { dataset },
        message: 'Supply only one tab of this kind per check; multiple outputs were still generated.'
      });
    }
    onCheck(checkData(input, { conventionStart, conventionEnd }));
  }
  return batches.map(batch => batch.file);
}

async function main() {
  const argv = require('yargs')
    .option('config', {
      describe: 'Path to spreadsheet settings JSON',
      default: 'config.json',
      type: 'string'
    })
    .option('app-cache', {
      describe: 'Optional path to a KonOpas app-cache manifest to refresh',
      type: 'string'
    })
    .option('google-oauth-client', {
      describe: 'Use the Google Sheets API with this Desktop OAuth client JSON',
      type: 'string',
      requiresArg: true
    })
    .option('check', { type: 'boolean', describe: 'Report data and schedule findings without blocking generation' })
    .options(conventionOptions)
    .strict()
    .help()
    .argv;
  const configFile = path.resolve(argv.config);
  const config = JSON.parse(Fs.readFileSync(configFile, 'utf8'));
  if (!Array.isArray(config) || config.length === 0 || config.some(item =>
    !item || typeof item.key !== 'string' || !/^[\w-]+$/.test(item.key) ||
    !Number.isSafeInteger(item.gid) || item.gid < 0 ||
    typeof item.path !== 'string' || !item.path.trim() ||
    !['program', 'people'].includes(item.name))) {
    throw new Error(`Invalid spreadsheet settings: ${configFile}. See config.example.json.`);
  }
  let files, report;
  const { conventionStart, conventionEnd } = argv;
  const options = { conventionStart, conventionEnd };
  if (argv.check || conventionStart !== undefined || conventionEnd !== undefined) options.onCheck = result => { report = result; };
  if (argv.googleOauthClient === undefined) {
    files = await generateData(config, { ...options, source: 'csv' });
  } else {
    if (typeof argv.googleOauthClient !== 'string' || !argv.googleOauthClient.trim()) {
      throw new Error('--google-oauth-client requires one JSON file path.');
    }
    const { withGoogleAccess } = require('./google-desktop');
    files = await withGoogleAccess(path.resolve(argv.googleOauthClient), config.map(item => item.key),
      accessToken => generateData(config, { ...options, source: 'sheets', accessToken }));
  }
  await Promise.all(files.map(file => Fs.promises.writeFile(
    path.resolve(path.dirname(configFile), file.path, file.name), file.content)));
  if (argv.appCache) {
    const filename = path.resolve(argv.appCache);
    const content = Fs.readFileSync(filename, 'utf8');
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    Fs.writeFileSync(filename, content.replace(/[\n\r]+#.*/, `\n# ${now}`));
  }
  if (report) printReport(report);
  console.log('Done!');
}

function runCli() {
  return main().catch(err => {
    console.error('Error:', err.message || err);
    process.exitCode = 1;
  });
}

if (require.main === module) runCli();

module.exports = { generateData, runCli };
