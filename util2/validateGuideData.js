#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { getScheduleReport } = require('./scheduleConflicts');
const { MINUTE, parseDay, parseTime, parseBoundary, formatTime, dayOf, span, inferWindow } = require('./scheduleWindow');

const conventionOptions = {
  'convention-start': { type: 'string', requiresArg: true, describe: 'Convention start (YYYY-MM-DDTHH:mm, local time)' },
  'convention-end': { type: 'string', requiresArg: true, describe: 'Convention end (YYYY-MM-DDTHH:mm, local time)' }
};

const checkOptions = {
  ...conventionOptions,
  'default-duration': { type: 'number', requiresArg: true, describe: 'Minutes used to analyze timed events with no duration (default: 60)' },
  'title-limit': { type: 'number', requiresArg: true, describe: 'Optional downstream title length limit' },
  'asset-root': { type: 'string', requiresArg: true, describe: 'Local guide or deployment tree to check for photos' },
  'asset-base-url': { type: 'string', requiresArg: true, describe: 'Public directory URL corresponding to --asset-root' },
  'guide-url': { type: 'string', requiresArg: true, describe: 'Public guide directory or page URL for relative photos' }
};

const checkRequested = argv => argv.check || Object.keys(checkOptions).some(key => argv[key] !== undefined);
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

function photoChecker({ assetRoot, assetBaseUrl, guideUrl }, report) {
  if ([assetRoot, assetBaseUrl, guideUrl].every(value => value === undefined)) return;
  const invalid = message => report('error', 'invalid-asset-config', message);
  if (!text(assetRoot)) return invalid('Photo checks require a local asset root.');
  if ((assetBaseUrl === undefined) !== (guideUrl === undefined)) {
    return invalid('Specify both the asset base URL and the guide URL, or neither.');
  }
  let base, guide, root;
  try {
    base = new URL(assetBaseUrl ?? 'https://local.invalid/');
    guide = new URL(guideUrl ?? base);
    if (![base, guide].every(url => ['https:', 'http:'].includes(url.protocol) &&
      !url.username && !url.password && !url.search && !url.hash) || !base.pathname.endsWith('/') ||
      guide.origin !== base.origin || !guide.pathname.startsWith(base.pathname)) {
      return invalid('Use HTTP(S) URLs and a guide URL under the asset base directory URL (which must end in /).');
    }
    root = fs.realpathSync(assetRoot);
    if (!fs.statSync(root).isDirectory()) return invalid('The asset root must be a directory.');
  } catch (err) {
    return invalid(`Unable to configure local photo checks: ${err.message}`);
  }
  const guideDirectory = new URL('.', guide).pathname;
  const seen = new Map(), hashes = new Map();
  const inside = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  return (value, source, field, name) => {
    const warn = (code, message) => report('warning', code, `${name || source.id}: ${message}`, source, field);
    const raw = value.trim().replace(/^www\.(?=[^/?#]+\.)/i, 'http://www.');
    let url;
    try {
      url = new URL(raw, guide);
    } catch (err) {
      warn('invalid-image-link', `Cannot resolve photo URL: ${err.message}`);
      return;
    }
    url.hash = '';
    let key = url.href;
    if (url.origin === base.origin && url.pathname.startsWith(base.pathname)) {
      if (!url.pathname.startsWith(guideDirectory)) {
        warn('external-guide-photo', `Photo is outside this guide's directory: ${url.pathname}`);
      }
      let filename;
      try {
        const parts = url.pathname.slice(base.pathname.length).split('/').map(decodeURIComponent);
        if (parts.some(part => part === '..' || /[\\/:*\x00-\x1f]/.test(part))) {
          warn('invalid-image-link', `Photo path cannot be mapped safely: ${url.pathname}`);
          return;
        }
        filename = path.resolve(root, ...parts);
        if (!inside(root, filename)) {
          warn('invalid-image-link', `Photo path is outside the asset root: ${url.pathname}`);
          return;
        }
        const real = fs.realpathSync(filename);
        if (!inside(root, real)) {
          warn('invalid-image-link', `Photo points outside the asset root: ${url.pathname}`);
          return;
        }
        if (!fs.statSync(real).isFile()) {
          warn('missing-photo', `Photo target is not a file: ${filename}`);
          return;
        }
        if (!hashes.has(real)) hashes.set(real, createHash('sha256').update(fs.readFileSync(real)).digest('hex'));
        key = hashes.get(real);
      } catch (err) {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') warn('missing-photo', `Local photo not found: ${filename}`);
        else warn('unreadable-photo', `Cannot inspect photo ${filename ?? url.pathname}: ${err.message}`);
        return;
      }
    } else if (url.origin === base.origin) {
      warn('external-guide-photo', `Photo is outside the mapped deployment directory: ${url.pathname}`);
    }
    const first = seen.get(key);
    if (first && first.source.id !== source.id) {
      warn('shared-photo', `Photo is shared with ${first.name} (ID "${first.source.id}"); verify whether this is intentional.`);
      if (!first.reported) {
        report('warning', 'shared-photo', `${first.name}: Photo is shared with ${name || source.id} (ID "${source.id}"); verify whether this is intentional.`,
          first.source, first.field);
        first.reported = true;
      }
    } else if (!first) seen.set(key, { name: name || source.id, source, field });
  };
}

function personName(name) {
  return [name[2], name[0], name[1], name[3]].filter(Boolean).join(' ');
}

const comparableName = name => name.trim().replace(/\s+/g, ' ').replace(/\u2019/g, "'").toLowerCase();

function checkData({ program, people, sources = new Map(), diagnostics = [] },
  { conventionStart, conventionEnd, defaultDuration = 60, titleLimit, assetRoot, assetBaseUrl, guideUrl } = {}) {
  const issues = [...diagnostics], intervals = [], allDay = [], conflictItems = [];
  let timedEvents = 0;
  const report = (severity, code, message, source, field) => {
    issues.push(fieldIssue(severity, code, message, source, field));
  };
  const validDefault = Number.isSafeInteger(defaultDuration) && defaultDuration >= 0 && defaultDuration <= 1440;
  if (!validDefault) report('error', 'invalid-default-duration', 'Default duration must be a whole number from 0 to 1440 minutes.');
  const validTitleLimit = Number.isSafeInteger(titleLimit) && titleLimit > 0;
  if (titleLimit !== undefined && !validTitleLimit) report('error', 'invalid-title-limit', 'Title limit must be a positive whole number.');
  const checkPhoto = photoChecker({ assetRoot, assetBaseUrl, guideUrl }, report);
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
    else if (validTitleLimit && [...item.title].length > titleLimit) {
      report('warning', 'title-length', `Title exceeds the configured downstream limit of ${titleLimit} characters.`, source, 'title');
    }
    for (const field of ['loc', 'tags']) {
      if (!blank(item[field]) && !strings(item[field])) error('invalid-list', 'Expected an array of nonblank strings.', field);
      if (Array.isArray(item[field])) {
        const values = item[field].filter(text);
        const duplicates = [...new Set(values.filter((value, index) => values.indexOf(value) !== index))];
        if (duplicates.length) report('warning', 'duplicate-list-entry', `Repeated ${field} entries: ${duplicates.map(value => JSON.stringify(value)).join(', ')}.`, source, field);
      }
    }
    if (!blank(item.status) && typeof item.status !== 'string') error('invalid-status', 'Expected a status string.', 'status');
    const references = new Set(), seenCredits = new Set();
    const credits = [];
    if (!blank(item.people) && !Array.isArray(item.people)) error('invalid-credits', 'Expected an array of participant credits.', 'people');
    for (const [index, credit] of (Array.isArray(item.people) ? item.people : []).entries()) {
      const field = `people[${index + 1}]`;
      if (text(credit?.id) && credit.id !== '#N/A') {
        if (seenCredits.has(credit.id)) report('warning', 'duplicate-reference', `Participant "${credit.id}" is listed more than once.`, source, field);
        seenCredits.add(credit.id);
      }
      if (!record(credit) || !text(credit.name) || (!blank(credit.id) && !text(credit.id))) {
        error('invalid-credit', 'Credit needs a name and may have a string participant ID.', field);
        continue;
      }
      if (!text(credit.id) || credit.id === '#N/A') {
        if (Array.isArray(people)) error('unlinked-credit', `Participant "${credit.name}" has no linked ID. Re-link the credit in the source data.`, field);
        continue;
      }
      references.add(credit.id);
      if (!Array.isArray(people)) {
        credits.push(credit);
        continue;
      }
      const participant = participants.ids.get(credit.id)?.item;
      if (!participant) error('unknown-participant', `Participant "${credit.name}" (ID "${credit.id}") does not exist in the included data.`, field);
      else {
        const name = Array.isArray(participant.name) ? personName(participant.name) : '';
        credits.push({ id: credit.id, name: name || credit.name });
        if (name && comparableName(credit.name) !== comparableName(name)) {
          report('warning', 'credit-name-mismatch', `Credit name differs from the name for participant "${credit.id}".`, source, field);
        }
      }
    }
    eventLinks.set(item.id, references);
    const day = parseDay(item.date);
    let normalizedTime = item.time;
    let time = parseTime(normalizedTime);
    if (!blank(item.date) && day === null) error('invalid-date', 'Expected a real calendar date in YYYY-MM-DD format.', 'date');
    if (!blank(item.time) && time === null) error('invalid-time', 'Expected a 24-hour time in HH:mm format.', 'time');
    if (time === null && typeof item.time === 'string' && /^\d{2}:\d{2}:00$/.test(item.time)) {
      normalizedTime = item.time.slice(0, 5);
      time = parseTime(normalizedTime);
      if (time !== null) report('warning', 'normalized-time', `Analyzing "${item.time}" as "${normalizedTime}"; source time was not changed.`, source, 'time');
    }
    if (!blank(item.time) && blank(item.date)) error('time-without-date', 'An event with a start time needs a date.', 'date');
    const start = day === null || time === null ? null : day + time;
    let end = null;
    let duration;
    if (!blank(item.mins)) {
      const mins = typeof item.mins === 'number' || (typeof item.mins === 'string' && /^\d+$/.test(item.mins)) ? Number(item.mins) : NaN;
      const milliseconds = mins * MINUTE;
      if (!Number.isSafeInteger(mins) || mins < 0 || !Number.isFinite(new Date((start ?? 0) + milliseconds).getTime())) {
        error('invalid-duration', 'Expected a nonnegative whole number of minutes.', 'mins');
      } else if (start !== null) {
        duration = mins;
        end = start + milliseconds;
        if (mins > 1440) report('warning', 'long-duration', 'Event lasts more than 24 hours.', source, 'mins');
      }
    } else if (!blank(item.time) && !cancelled(item)) {
      report('warning', 'missing-duration', validDefault
        ? `Timed event has no duration; using ${defaultDuration} minutes for analysis when its start is valid.`
        : 'Timed event has no duration and no usable analysis default.', source, 'mins');
      if (start !== null && validDefault) {
        duration = defaultDuration;
        end = start + duration * MINUTE;
      }
    }
    if (cancelled(item)) continue;
    if (!blank(item.time)) timedEvents++;
    if (start !== null) {
      intervals.push({ start, end, source });
      const usableRoom = Array.isArray(item.loc) && text(item.loc[0]);
      if (!usableRoom) {
        report('warning', 'missing-room', 'Timed event has no usable room for collision checking.', source, 'loc');
      }
      if (end !== null && duration <= 1440) {
        const { id, date } = item;
        conflictItems.push({ id, title: text(item.title) ? item.title : `Event ${id}`, date,
          time: normalizedTime, mins: duration, loc: usableRoom ? [item.loc[0]] : [], people: credits });
      }
    } else if (day !== null && blank(item.time)) {
      allDay.push({ day, source });
    }
    if (!blank(item.time) && (start === null || end === null || duration > 1440)) {
      report('warning', 'collision-unchecked', 'Event excluded from collision analysis: needs a valid start and a usable duration of at most 24 hours.', source, start === null ? 'time' : 'mins');
    }
  }

  for (const { item, source } of participants.entries) {
    if (!Array.isArray(item.name) || !item.name.some(text) ||
      item.name.some(part => part != null && typeof part !== 'string')) {
      report('error', 'missing-name', 'Participant needs a name array with at least one name.', source, 'name');
    }
    const references = new Set();
    if (!strings(item.prog)) report('error', 'invalid-program-links', 'Expected an array of event IDs (an empty array is allowed).', source, 'prog');
    const emptyAssociation = Array.isArray(item.prog) && item.prog.length === 1 && item.prog[0] === '#N/A';
    for (const id of (Array.isArray(item.prog) && !emptyAssociation ? item.prog.filter(text) : [])) {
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
      const photoField = item.links.img ? 'img' : 'photo';
      if (checkPhoto && imageAllowed(item.links[photoField])) {
        checkPhoto(item.links[photoField], source, `links.${photoField}`, Array.isArray(item.name) ? personName(item.name) : item.id);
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
    notes.push(`Skipped collision checking for ${timedEvents - conflictItems.length} timed event(s) without a usable date, time, or duration of at most 24 hours.`);
  }
  return { issues, raw, declared, inferred, notes, conflicts: conflictItems.length ? getScheduleReport(conflictItems, { exactRooms: true }) : '' };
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
    .options(checkOptions)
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

module.exports = { checkData, checkHeaders, printReport, readGuideData, conventionOptions, checkOptions, checkRequested };
