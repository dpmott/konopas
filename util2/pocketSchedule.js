#!/usr/bin/env node
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const { arrangeSchedule, selectProgramItems, writeScheduleReport } = require('./scheduleConflicts');
const { checkData, printReport, readGuideData, conventionOptions } = require('./validateGuideData');
const parseArgs = () => require('yargs')
  .usage('Usage: $0 [-p path/to/program.js] [-o path/to/pocketSchedule.html] [-l locations]')
  .option('p', {
    alias: 'program',
    describe: 'Path to KonOpas program.js file',
    default: '../data/program.js',
    type: 'string'
  })
  .option('o', {
    alias: 'output',
    describe: 'Path for the generated pocket schedule',
    default: '../pocketSchedule.html',
    type: 'string'
  })
  .option('l', {
    alias: 'locations',
    describe: 'List of locations in the order they should appear on the pocket schedule',
    type: 'array'
  })
  .option('e', {
    alias: 'exclude',
    describe: 'List of locations to exclude from the pocket schedule',
    type: 'array',
  })
  .option('settings', {
    describe: 'Path to JSON with locations and exclude lists',
    type: 'string',
    requiresArg: true
  })
  .option('check', { type: 'boolean', describe: 'Report data and schedule findings without blocking generation' })
  .option('people', { type: 'string', requiresArg: true, describe: 'Optional path to people.js or JSON for data checks' })
  .options(conventionOptions)
  .argv;

const getItemHeight = item => item.mins / 15 * 20;

const getDisplayTime = (item) => {
  const [hour, minute] = item.time.split(':').map(it => +it);
  return new Date(Date.UTC(2000, 0, 1, hour, minute))
    .toLocaleTimeString('en-US', { timeZone: 'UTC' }).replace(/:00\s/, '').toLowerCase();
};

const getWeekdayName = (date) => {
  const dateObj = new Date(`${date}T00:00:00Z`);
  const weekday = dateObj.toLocaleString('en-US', { weekday: 'long', timeZone: 'UTC' });
  return `${date} ${ weekday }`;
};

const escapeText = value => value.replace(/</g, '&lt;');
// Preserve the plain italic tags used in archived titles, but not arbitrary HTML from Sheets.
const formatTitle = title => title.replace(/<(?!\/?i>)/gi, '&lt;');
const formatNestedTitle = (item) => formatTitle(item.originalTitle) + item.container.map(it =>
  `<br/><br/><div class="nested" style="min-height: ${getItemHeight(it)}px">${formatTitle(it.originalTitle || it.title)} ${getDisplayTime(it)}</div>`
).join('');

const generateHTML = (dayGrids) => {
  // DPM TODO: See if we can tell table rows to page-break-before: avoid, but tell rows with a rowspan to page-break-before: auto

  const makeTableElement = (elementName, content, attrs=[]) => `<${elementName} ${attrs.join(' ')}>${content}</${elementName}>`;
  const getTR = (content) => makeTableElement('tr', content);
  const getTD = (content, attr=[]) => makeTableElement('td', content, attr);
  const getTH = (content, attr=[]) => makeTableElement('th', content, attr);
  const getTHead = (content) => makeTableElement('thead', content);
  const getTBody = (content) => makeTableElement('tbody', content);
  const getDiv = (content, minHeight = 20, elClass = 'div') => `<div class="${elClass}" style="min-height: ${minHeight}px;">${content}</div>`;
  const getTable = (content) => makeTableElement('table', content);
  const html = {};
  Object.entries(dayGrids).forEach(([date, {grid, locCounters}]) => {
    const filteredLocations = [...locCounters.keys()].filter(location => locCounters.get(location));
    const headers = ['', ...filteredLocations].map(it => getTH(escapeText(it)));
    const headerRows = [
      getTR(getTH(`<h2>${ escapeText(getWeekdayName(date)) }</h2>`, [`colspan=${headers.length}`, `style="border: 0px; text-align: left"`])),
      getTR(`\n\t\t${headers.join('\n\t\t')}\n\t`)
    ];
    const rows = [];
    grid.forEach((_row, timeIndex) => {
      const columns = [''];
      grid[timeIndex].forEach((item, locIndex) => {
        if (locIndex === 0) columns.push(getTH(getDisplayTime(item))); // event time
        if (item.skip || !locCounters.get(item.location)) return;
        const rowSpan = item.rowSpan ? `rowspan=${item.rowSpan + 1}` : '';
        const tdClass = item.title ? '' : 'class="empty"';
        columns.push(
          getTD(
            item.title ? getDiv(item.container?.length ? item.title : formatTitle(item.title), getItemHeight(item)) : '',
            [rowSpan, tdClass],
          )
        );
      });
      rows.push(getTR(columns.join('\n\t\t')));
    });
    html[date] = getTable(
      getTHead(headerRows.join('\n\t'))
      +
      getTBody(rows.join('\n\t')));
  });

  let output = `<html>
  <head>
    <style>
      .empty {
        background-color: lightgray
      }
      .nested {
        width:80%;
        border:1px solid black;
        border-right: none;
        margin-left: auto;
        margin-right: 0;
        padding: 2px;
      }
      .tableContainer {
        page-break-after: always;
      }
      table {
        border-collapse: collapse;
      }
      tr {
        page-break-inside: avoid;
      }
      td, th {
        border: 1px solid black;
        vertical-align: top;
        padding: 2px;
        padding-right: 0px;
        page-break-inside: avoid;
      }
    </style>
  </head>
  <body>
  `;
  Object.entries(html).forEach(([date, table]) => {
    output += getDiv(table, 0, 'tableContainer');
  });
  output += '</body></html>'

  return output;
};

function parsePocketScheduleSettings(text) {
  const settings = JSON.parse(text);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      Object.entries(settings).some(([key, value]) =>
        !['locations', 'exclude'].includes(key) || !Array.isArray(value) ||
        value.some(room => typeof room !== 'string' || !room.trim()))) {
    throw new Error('Expected pocket schedule settings with optional locations and exclude arrays of room names.');
  }
  return settings;
}

function renderPocketSchedule(data, options = {}, { log = () => {}, warn = log } = {}) {
  const program = selectProgramItems(structuredClone(data), log);
  const hasExclusions = options.exclude?.length > 0;
  const layout = arrangeSchedule(program, options, hasExclusions ? () => {} : warn, formatNestedTitle);
  const { dayGrids } = layout;
  const { overlappedEvents } = hasExclusions ? arrangeSchedule(program, {}, warn) : layout;
  return { html: generateHTML(dayGrids), program, overlappedEvents };
}

function runPocketSchedule() {
  const argv = parseArgs();
  const settings = argv.settings ? parsePocketScheduleSettings(fs.readFileSync(path.resolve(argv.settings), 'utf8')) : {};
  if (argv.locations !== undefined) settings.locations = argv.locations;
  if (argv.exclude !== undefined) settings.exclude = argv.exclude;
  const code = fs.readFileSync(path.resolve(argv.program), 'utf8');
  const input = vm.runInNewContext(code + '; program');
  const checking = argv.check || argv.people !== undefined || argv.conventionStart !== undefined || argv.conventionEnd !== undefined;
  const { html, program, overlappedEvents } = renderPocketSchedule(input, settings,
    checking ? undefined : { log: console.log, warn: console.warn });
  fs.writeFileSync(path.resolve(argv.output), html);
  if (checking) {
    const diagnostics = [];
    let people;
    if (argv.people !== undefined) {
      try {
        people = readGuideData(argv.people, 'people');
      } catch (err) {
        diagnostics.push({ severity: 'error', code: 'unreadable-people', message: err.message });
      }
    }
    printReport(checkData({ program: input, people, diagnostics }, argv));
  } else {
    writeScheduleReport(program, overlappedEvents, console.log, console.warn);
  }
  console.log('\nDone!');
}

if (require.main === module) runPocketSchedule();

module.exports = { parsePocketScheduleSettings, renderPocketSchedule, runPocketSchedule };
