#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getScheduleReport } = require('./scheduleConflicts');
const { MINUTE, parseDay, parseTime, parseBoundary, formatTime, dayOf, span, inferWindow } = require('./scheduleWindow');

const conventionOptions = {
  'convention-start': { type: 'string', requiresArg: true, describe: 'Convention start (YYYY-MM-DDTHH:mm, local time)' },
  'convention-end': { type: 'string', requiresArg: true, describe: 'Convention end (YYYY-MM-DDTHH:mm, local time)' }
};

const text = value => typeof value === 'string' && value.trim() !== '';
const blank = value => value == null || value === '';
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const strings = value => Array.isArray(value) && value.every(text);
const cancelled = item => typeof item.status === 'string' && /cancelled/i.test(item.status);
const fieldIssue = (severity, code, message, source, field) => ({ severity, code, message, source, field });

function checkHeaders([headers = [], ...rows], source) {
  const issues = [], seen = new Set(), layout = new Map(), unused = [];
  function report(code, message, row, column) {
    issues.push(fieldIssue('error', code, message, { ...source, row, column }));
  }
  if (!headers.includes('id')) report('missing-id-header', 'Missing the id column.', 1);
  for (const [index, header] of headers.entries()) {
    if (!text(header) || /^\d+$/.test(header) || !/^[^.]+(?:\.[^.]+(?:\.[^.]+)?)?$/.test(header)) {
      unused.push(index);
      if (text(header)) report('invalid-header', `Unusable header "${header}".`, 1, index + 1);
      continue;
    }
    if (seen.has(header)) report('duplicate-header', `Duplicate header "${header}".`, 1, index + 1);
    seen.add(header);
    const [root, slot, field] = header.split('.');
    const kind = slot === undefined ? 'scalar' : /^\d+$/.test(slot) ? (field ? 'records' : 'array') : 'object';
    const previous = layout.get(root);
    if ((field && kind !== 'records') || (previous && previous !== kind)) {
      report('conflicting-header', `Header "${header}" does not match the layout for "${root}".`, 1, index + 1);
    }
    if (!previous) layout.set(root, kind);
  }
  const idIndex = headers.indexOf('id');
  if (idIndex >= 0) rows.forEach((cells, index) => {
    if (!String(cells[idIndex] ?? '').trim()) return;
    const trailing = cells.slice(headers.length).findIndex(value => String(value ?? '').trim());
    const dropped = unused.find(i => String(cells[i] ?? '').trim()) ?? (trailing >= 0 ? headers.length + trailing : undefined);
    if (dropped !== undefined) report('ignored-cell', 'Populated cell has no usable header.', index + 2, dropped + 1);
  });
  return issues;
}

function imageAllowed(value) {
  if (!text(value)) return false;
  const img = value.trim();
  return !/[\x00-\x1f\x7f\\]/.test(img) &&
    /^(?:https?:\/\/[^/?#\s]|\/(?!\/)|[^/:?#]+(?:[/?#]|$))/i.test(img);
}

function personName(name) {
  return [name[2], name[0], name[1], name[3]].filter(Boolean).join(' ');
}

const comparableName = name => name.trim().replace(/\s+/g, ' ').replace(/\u2019/g, "'").toLowerCase();

function checkData({ program, people, sources = new Map(), diagnostics = [] },
  { conventionStart, conventionEnd } = {}) {
  const issues = [...diagnostics], intervals = [], allDay = [], conflictItems = [];
  let timedEvents = 0;
  const report = (severity, code, message, source, field) => {
    issues.push(fieldIssue(severity, code, message, source, field));
  };
  function collect(items, dataset) {
    const entries = [], ids = new Map();
    if (items === undefined) return { entries, ids };
    if (!Array.isArray(items)) {
      report('error', 'invalid-dataset', 'Expected an array of records.', { dataset });
      return { entries, ids };
    }
    items.forEach((item, index) => {
      const source = { ...(sources.get(item) || { dataset, record: index + 1 }) };
      if (!record(item)) {
        report('error', 'invalid-record', 'Expected a record object.', source);
        return;
      }
      if (blank(item.id) || (typeof item.id === 'string' && !item.id.trim())) return;
      if (!text(item.id)) {
        report('error', 'invalid-id', 'Expected a string ID; leading zeroes are significant.', source, 'id');
        return;
      }
      source.id = item.id;
      const entry = { item, source };
      if (ids.has(item.id)) report('error', 'duplicate-id', `ID already used by ${formatSource(ids.get(item.id).source)}.`, source, 'id');
      else ids.set(item.id, entry);
      if (/[,#/:?%+"'&\s]/.test(item.id)) report('warning', 'id-in-link', 'This ID may not round-trip in a permalink or shared schedule.', source, 'id');
      entries.push(entry);
    });
    return { entries, ids };
  }
  const events = collect(program, 'program'), participants = collect(people, 'people');
  const eventLinks = new Map(), participantLinks = new Map();

  for (const { item, source } of events.entries) {
    const error = (code, message, field) => report('error', code, message, source, field);
    if (!text(item.title)) error('missing-title', 'Event needs a title.', 'title');
    for (const field of ['loc', 'tags']) {
      if (!blank(item[field]) && !strings(item[field])) error('invalid-list', 'Expected an array of nonblank strings.', field);
    }
    if (!blank(item.status) && typeof item.status !== 'string') error('invalid-status', 'Expected a status string.', 'status');
    const references = new Set();
    const credits = [];
    if (!blank(item.people) && !Array.isArray(item.people)) error('invalid-credits', 'Expected an array of participant credits.', 'people');
    for (const [index, credit] of (Array.isArray(item.people) ? item.people : []).entries()) {
      const field = `people[${index + 1}]`;
      if (!record(credit) || !text(credit.name) || (!blank(credit.id) && !text(credit.id))) {
        error('invalid-credit', 'Credit needs a name and may have a string participant ID.', field);
        continue;
      }
      credits.push(credit);
      if (!text(credit.id)) continue;
      if (references.has(credit.id)) report('warning', 'duplicate-reference', `Participant "${credit.id}" is listed more than once.`, source, field);
      references.add(credit.id);
      if (!Array.isArray(people)) continue;
      const participant = participants.ids.get(credit.id)?.item;
      if (!participant) error('unknown-participant', `Participant "${credit.id}" does not exist in the included data.`, field);
      else if (Array.isArray(participant.name) && participant.name.every(part => typeof part === 'string') &&
        comparableName(credit.name) !== comparableName(personName(participant.name))) {
        report('warning', 'credit-name-mismatch', `Credit name differs from the name for participant "${credit.id}".`, source, field);
      }
    }
    eventLinks.set(item.id, references);
    const day = parseDay(item.date);
    const time = parseTime(item.time);
    if (!blank(item.date) && day === null) error('invalid-date', 'Expected a real calendar date in YYYY-MM-DD format.', 'date');
    if (!blank(item.time) && time === null) error('invalid-time', 'Expected a 24-hour time in HH:mm format.', 'time');
    if (!blank(item.time) && blank(item.date)) error('time-without-date', 'An event with a start time needs a date.', 'date');
    const start = day === null || time === null ? null : day + time;
    let end = null;
    if (!blank(item.mins)) {
      const mins = typeof item.mins === 'number' || (typeof item.mins === 'string' && /^\d+$/.test(item.mins)) ? Number(item.mins) : NaN;
      const milliseconds = mins * MINUTE;
      if (!Number.isSafeInteger(mins) || mins < 0 || !Number.isFinite(new Date((start ?? 0) + milliseconds).getTime())) {
        error('invalid-duration', 'Expected a nonnegative whole number of minutes.', 'mins');
      } else if (start !== null) {
        end = start + milliseconds;
        if (mins > 1440) report('warning', 'long-duration', 'Event lasts more than 24 hours.', source, 'mins');
      }
    }
    if (cancelled(item)) continue;
    if (!blank(item.time)) timedEvents++;
    if (start !== null) {
      intervals.push({ start, end, source });
      if (!strings(item.loc) || !item.loc.length) {
        report('warning', 'missing-room', 'Timed event has no usable room for collision checking.', source, 'loc');
      } else if (text(item.title) && end !== null && end - start <= 1440 * MINUTE) {
        const { id, title, date, time, mins, loc } = item;
        conflictItems.push({ id, title, date, time, mins, loc, people: credits });
      }
    } else if (day !== null && blank(item.time)) {
      allDay.push({ day, source });
    }
  }

  for (const { item, source } of participants.entries) {
    if (!Array.isArray(item.name) || !item.name.some(text) ||
      item.name.some(part => part != null && typeof part !== 'string')) {
      report('error', 'missing-name', 'Participant needs a name array with at least one name.', source, 'name');
    }
    const references = new Set();
    if (!strings(item.prog)) report('error', 'invalid-program-links', 'Expected an array of event IDs (an empty array is allowed).', source, 'prog');
    for (const id of (Array.isArray(item.prog) ? item.prog.filter(text) : [])) {
      if (references.has(id)) report('warning', 'duplicate-reference', `Event "${id}" is listed more than once.`, source, 'prog');
      references.add(id);
      if (Array.isArray(program) && !events.ids.has(id)) {
        report('error', 'unknown-event', `Event "${id}" does not exist in the included data.`, source, 'prog');
      }
    }
    participantLinks.set(item.id, references);
    if (!blank(item.links) && !record(item.links)) {
      report('error', 'invalid-links', 'Expected a participant links object.', source, 'links');
    } else if (item.links) {
      for (const field of ['img', 'photo']) {
        if (!blank(item.links[field]) && !imageAllowed(item.links[field])) {
          report('warning', 'invalid-image-link', 'Use an HTTP(S) URL or a path relative to the guide.', source, `links.${field}`);
        }
      }
    }
  }

  if (Array.isArray(program) && Array.isArray(people)) {
    for (const [event, ids] of eventLinks) for (const id of ids) {
      if (participantLinks.has(id) && !participantLinks.get(id).has(event)) {
        report('warning', 'one-way-reference', `Event "${event}" lists this participant, but their programme list does not include it.`,
          participants.ids.get(id).source, 'prog');
      }
    }
    for (const [id, ids] of participantLinks) for (const event of ids) {
      if (eventLinks.has(event) && !eventLinks.get(event).has(id)) {
        report('warning', 'one-way-reference', `Participant "${id}" lists this event, but its credits do not link back.`,
          events.ids.get(event).source, 'people');
      }
    }
  }

  const raw = span(intervals), notes = [];
  let declared = null, inferred = null;
  if (conventionStart !== undefined || conventionEnd !== undefined) {
    const start = parseBoundary(conventionStart), end = parseBoundary(conventionEnd);
    if (start === null || end === null || end <= start) {
      report('error', 'invalid-convention-window', 'Provide both convention bounds as YYYY-MM-DDTHH:mm, with the end later than the start.');
    } else {
      declared = { start, end };
      for (const event of intervals) {
        const reasons = [];
        if (event.start < start) reasons.push(`starts at ${formatTime(event.start)} before opening`);
        else if (event.start >= end) reasons.push(`starts at ${formatTime(event.start)} at or after closing`);
        if (event.end !== null && event.end > end) reasons.push(`ends at ${formatTime(event.end)} after closing`);
        if (reasons.length) {
          report('warning', 'outside-convention-window', `Event ${reasons.join(' and ')}.`, event.source);
        }
      }
      for (const event of allDay) {
        if (event.day < dayOf(start) || event.day > dayOf(end - 1)) {
          report('warning', 'outside-convention-window', 'All-day event is on a date outside the declared convention window.', event.source, 'date');
        }
      }
    }
  } else {
    const estimate = inferWindow(intervals);
    inferred = estimate.inferred;
    for (const { event, reason } of estimate.outliers) {
      report('warning', 'schedule-outlier', `${formatTime(event.start)} excluded from the estimate: ${reason}.`, event.source);
    }
    if (estimate.reason) notes.push(estimate.reason);
  }
  if (!Array.isArray(people) || !Array.isArray(program)) notes.push('Skipped cross-dataset reference checks: both datasets were not supplied.');
  if (events.entries.length > 0 && !raw) notes.push('No valid timed events available to estimate the schedule span.');
  if (conflictItems.length < timedEvents) {
    notes.push(`Skipped collision checking for ${timedEvents - conflictItems.length} timed event(s) without a usable date, time, room, title, or duration of at most 24 hours.`);
  }
  return { issues, raw, declared, inferred, notes, conflicts: conflictItems.length ? getScheduleReport(conflictItems) : '' };
}

function formatSource(source) {
  if (!source) return '';
  return [source.dataset, source.gid == null ? '' : `(tab gid ${source.gid})`,
    source.row == null ? '' : `row ${source.row}`, source.column == null ? '' : `column ${source.column}`,
    source.record == null ? '' : `record ${source.record}`, source.id == null ? '' : `ID "${source.id}"`].filter(Boolean).join(' ');
}

function printReport({ issues, raw, declared, inferred, notes, conflicts }, { log = console.log, warn = console.warn } = {}) {
  for (const issue of issues) {
    const location = [formatSource(issue.source), issue.field].filter(Boolean).join(', ');
    warn(`${issue.severity.toUpperCase()} [${issue.code}] ${location ? location + ': ' : ''}${issue.message}`);
  }
  for (const [label, window] of [['Observed timed span', raw], ['Declared convention window', declared], ['Inferred convention window', inferred]]) {
    if (window) log(`${label}: ${formatTime(window.start)} to ${formatTime(window.end)}${window.days ? ` (${window.days} calendar day(s))` : ''}`);
  }
  for (const note of notes) log(note);
  if (conflicts) log(conflicts);
  const errors = issues.filter(issue => issue.severity === 'error').length;
  log(`Data checks: ${errors} error(s), ${issues.length - errors} warning(s) (schedule conflicts reported separately).`);
}

function readGuideData(filename, dataset) {
  const contents = fs.readFileSync(path.resolve(filename), 'utf8').trim();
  const assignment = new RegExp(`^(?:var|let|const)\\s+${dataset}\\s*=\\s*(\\[[\\s\\S]*\\])\\s*;?$`).exec(contents);
  let data;
  try {
    data = JSON.parse(assignment ? assignment[1] : contents);
  } catch (cause) {
    throw new Error(`${filename}: expected a JSON array or a KonOpas ${dataset} data file.`, { cause });
  }
  if (!Array.isArray(data)) throw new Error(`${filename}: expected an array of ${dataset} records.`);
  return data;
}

function runCheck() {
  const argv = require('yargs')
    .option('program', { type: 'string', requiresArg: true, demandOption: true, describe: 'Path to program.js or a JSON array' })
    .option('people', { type: 'string', requiresArg: true, describe: 'Optional path to people.js or a JSON array' })
    .options(conventionOptions)
    .strict()
    .help()
    .argv;
  const program = readGuideData(argv.program, 'program');
  const people = argv.people === undefined ? undefined : readGuideData(argv.people, 'people');
  const result = checkData({ program, people }, argv);
  printReport(result);
  if (result.issues.some(issue => issue.severity === 'error')) process.exitCode = 1;
}

if (require.main === module) {
  try {
    runCheck();
  } catch (err) {
    console.error('Error:', err.message);
    process.exitCode = 1;
  }
}

module.exports = { checkData, checkHeaders, printReport, readGuideData, conventionOptions };
