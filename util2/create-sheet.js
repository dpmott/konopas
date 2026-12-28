#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { withGoogleAccess } = require('./google-desktop');
const programGuideTemplate = require('./program-guide-sheet.json');

const endpoint = 'https://sheets.googleapis.com/v4/spreadsheets';
const usage = 'Usage: konopas-create-sheet --title TITLE (--template PATH | --output PATH) --google-oauth-client PATH [--time-zone IANA_ZONE]';

async function postSheets(url, token, body) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000)
  }).catch(error => {
    // fetch reports only "fetch failed"; the useful network detail is in its cause.
    const reason = error.cause?.code || error.cause?.message;
    throw new Error(reason ? `${error.message} (${reason})` : error.message, { cause: error });
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(`Google Sheets returned HTTP ${response.status}${body?.error?.message ? `: ${body.error.message}` : ''}`);
  }
  return response.json();
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function prepareTemplate({ template, title, timeZone }) {
  if (typeof title !== 'string' || !title.trim()) throw new Error('A spreadsheet title is required.');
  if (timeZone !== undefined) new Intl.DateTimeFormat('en', { timeZone });
  if (template?.version !== 1) throw new Error('A sheet template must have version 1.');
  const { spreadsheet, requests } = template;
  if (!isObject(spreadsheet) || !Array.isArray(spreadsheet.sheets) || !spreadsheet.sheets.length ||
    (spreadsheet.properties !== undefined && !isObject(spreadsheet.properties))) {
    throw new Error('A sheet template must define spreadsheet.sheets and may include spreadsheet.properties.');
  }
  const ids = new Set();
  const titles = new Set();
  for (const sheet of spreadsheet.sheets) {
    const { sheetId, title } = sheet?.properties ?? {};
    if (!Number.isInteger(sheetId) || sheetId < 0 || sheetId > 2147483647 || ids.has(sheetId) ||
      typeof title !== 'string' || !title.trim() || titles.has(title)) {
      throw new Error('Each template tab must have a unique nonnegative sheetId and a unique title.');
    }
    ids.add(sheetId);
    titles.add(title);
  }
  if (!Array.isArray(requests) || requests.some(request => !isObject(request) ||
    Object.keys(request).length !== 1 || !isObject(Object.values(request)[0]))) {
    throw new Error('A sheet template must have a requests array of Google Sheets batchUpdate operations (or []).');
  }
  return {
    spreadsheet: {
      ...spreadsheet,
      properties: { ...spreadsheet.properties, title: title.trim(), ...(timeZone === undefined ? {} : { timeZone }) }
    },
    requests
  };
}

async function provisionSheet({ spreadsheet, requests }, accessToken) {
  if (typeof accessToken !== 'string' || !accessToken.trim()) throw new Error('A Google user access token is required.');
  const { title } = spreadsheet.properties;
  const created = await postSheets(`${endpoint}?fields=spreadsheetId,sheets(properties(sheetId,title))`, accessToken, spreadsheet)
    .catch(error => {
      throw new Error(`Could not confirm spreadsheet creation. Check My Drive for "${title}" before retrying. ${error.message}`);
    });
  const { spreadsheetId, sheets } = created ?? {};
  if (typeof spreadsheetId !== 'string' || !/^[\w-]+$/.test(spreadsheetId)) {
    throw new Error(`Google did not return a valid spreadsheet ID. Check My Drive for "${title}" before retrying.`);
  }

  const url = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
  const recover = error => {
    throw new Error(`Spreadsheet created at ${url}, but setup did not finish. ${error.message}`);
  };
  const tabProperties = sheets => Array.isArray(sheets) ? sheets.map(sheet => sheet?.properties) : [];
  const tabs = tabProperties(sheets);
  for (const { properties: expected } of spreadsheet.sheets) {
    if (!tabs.some(tab => tab?.title === expected.title && tab.sheetId === expected.sheetId)) {
      recover(new Error(`Google did not return the expected ${expected.title} tab.`));
    }
  }
  let finalTabs = tabs;
  if (requests.length) {
    const updated = await postSheets(
      `${endpoint}/${spreadsheetId}:batchUpdate?fields=updatedSpreadsheet(sheets(properties(sheetId,title)))`,
      accessToken, { requests, includeSpreadsheetInResponse: true }
    ).catch(recover);
    finalTabs = tabProperties(updated?.updatedSpreadsheet?.sheets);
  }
  if (!finalTabs.length ||
    finalTabs.some(tab => !Number.isInteger(tab?.sheetId) || typeof tab.title !== 'string')) {
    recover(new Error('Google did not return valid tab metadata.'));
  }
  return { url, spreadsheetId, tabs: finalTabs.map(({ sheetId, title }) => ({ sheetId, title })) };
}

async function createSheet({ template, title, timeZone, accessToken }) {
  return provisionSheet(prepareTemplate({ template, title, timeZone }), accessToken);
}

async function createProgramGuideSheet({ title, timeZone, accessToken }) {
  const { url, spreadsheetId, tabs } = await createSheet({ template: programGuideTemplate, title, timeZone, accessToken });
  const config = [['program', 'prog'], ['people', 'people']].map(([name, title]) => {
    const { sheetId: gid } = tabs.find(tab => tab.title === title);
    return { key: spreadsheetId, gid, path: '../data', name };
  });
  return { url, config };
}

async function writeProgramGuideConfig({ title, timeZone, filename, credentials }, authorize = withGoogleAccess) {
  const directory = await fs.stat(path.dirname(filename)).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Missing output directory: ${path.dirname(filename)}.`);
  });
  if (!directory.isDirectory()) throw new Error(`Not an output directory: ${path.dirname(filename)}`);
  const existing = await fs.lstat(filename).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) throw new Error(`Refusing to overwrite ${filename}. No spreadsheet was created.`);

  // Finish authorization and cache writes before creating a workbook; do not retry mutations on auth errors.
  const accessToken = await authorize(credentials, [], token => token);
  const { url, config } = await createProgramGuideSheet({ title, timeZone, accessToken });
  const json = `${JSON.stringify(config, null, 2)}\n`;
  await fs.writeFile(filename, json, { flag: 'wx' }).catch(error => {
    throw new Error(`Spreadsheet created at ${url}, but could not write ${filename}: ${error.message}\nSave this JSON manually:\n${json}`);
  });
  return url;
}

async function runCli(args = process.argv.slice(2), authorize = withGoogleAccess) {
  const { values, positionals } = parseArgs({
    args, allowPositionals: true, options: {
      'google-oauth-client': { type: 'string' },
      title: { type: 'string' },
      template: { type: 'string' },
      output: { type: 'string' },
      'time-zone': { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    }
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const credentials = values['google-oauth-client'] || process.env.KONOPAS_GOOGLE_DESKTOP_CREDENTIALS;
  const { title, template: templatePath, output, 'time-zone': timeZone } = values;
  if (positionals.length || !credentials?.trim() || !title?.trim() ||
    (templatePath === undefined ? !output?.trim() : !templatePath.trim() || output !== undefined)) throw new Error(usage);

  if (templatePath !== undefined) {
    const text = await fs.readFile(templatePath, 'utf8');
    let prepared;
    try {
      prepared = prepareTemplate({ template: JSON.parse(text), title, timeZone });
    } catch (error) {
      throw new Error(`Invalid sheet template ${templatePath}: ${error.message}`, { cause: error });
    }
    const accessToken = await authorize(credentials, [], token => token);
    const result = await provisionSheet(prepared, accessToken);
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const filename = path.resolve(output);
  const url = await writeProgramGuideConfig({ title, timeZone, filename, credentials }, authorize);
  console.log(`Created ${url}\nWrote ${filename}.`);
}

if (require.main === module) {
  runCli().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { createSheet, createProgramGuideSheet, runCli, writeProgramGuideConfig };
