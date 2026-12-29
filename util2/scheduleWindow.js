'use strict';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function parseDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const day = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(day) && new Date(day).toISOString().slice(0, 10) === value ? day : null;
}

function parseTime(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return (Number(value.slice(0, 2)) * 60 + Number(value.slice(3))) * MINUTE;
}

function parseBoundary(value) {
  if (typeof value !== 'string' || value.length !== 16 || value[10] !== 'T') return null;
  const day = parseDay(value.slice(0, 10));
  const time = parseTime(value.slice(11));
  return day === null || time === null ? null : day + time;
}

const dayOf = value => Math.floor(value / DAY) * DAY;
// UTC is only used for calendar arithmetic; these values are convention-local wall times.
const formatTime = value => new Date(value).toISOString().replace(/:\d{2}\.\d{3}Z$/, '');

function span(intervals) {
  if (!intervals.length) return null;
  let start = Infinity, end = -Infinity, lastStart = -Infinity;
  for (const event of intervals) {
    start = Math.min(start, event.start);
    end = Math.max(end, event.end ?? event.start);
    lastStart = Math.max(lastStart, event.start);
  }
  return { start, end, days: 1 + (dayOf(Math.max(lastStart, end - 1)) - dayOf(start)) / DAY };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mergeBlocks(events) {
  const blocks = [];
  for (const event of events) {
    const end = event.end ?? event.start;
    const last = blocks.at(-1);
    if (last && (last.end > event.start || last.start === event.start)) {
      last.end = Math.max(last.end, end);
      last.events.push(event);
      last.unknownEnd ||= event.end === null;
    } else {
      blocks.push({ start: event.start, end, events: [event], unknownEnd: event.end === null });
    }
  }
  return blocks;
}

function inferWindow(intervals) {
  if (!intervals.length) return { inferred: null, outliers: [] };
  const byDay = new Map(), runs = [], outliers = [];
  for (const event of [...intervals].sort((a, b) => a.start - b.start)) {
    const day = dayOf(event.start);
    if (!byDay.has(day)) {
      const last = runs.at(-1);
      if (last && day - last.at(-1) === DAY) last.push(day);
      else runs.push([day]);
      byDay.set(day, []);
    }
    byDay.get(day).push(event);
  }
  const ranked = [...runs].sort((a, b) => b.length - a.length);
  if (ranked.length > 1 && ranked[0].length === ranked[1].length) {
    return { inferred: null, outliers, reason: 'No single run of active dates stands out.' };
  }

  const main = ranked[0];
  if (main.length > 1 && main.some(day => mergeBlocks(byDay.get(day)).length > 1)) {
    for (const run of runs) {
      if (run.length !== 1 || run === main) continue;
      const events = byDay.get(run[0]);
      if (events.length !== 1) continue;
      outliers.push({ event: events[0], reason: 'the only event on a date separated from the main run by empty days' });
      byDay.delete(run[0]);
    }
  }

  const blocksByDay = Array.from(byDay.values(), mergeBlocks);
  const first = blocksByDay[0], last = blocksByDay.at(-1);
  const edges = [];
  if (first.length >= 2 && first[0].events.length === 1) {
    edges.push({ event: first[0].events[0], blocks: first, index: 1, position: 'before the next event starts' });
  }
  if (last.length >= 2 && last.at(-1).events.length === 1 && (first !== last || last.length > 2)) {
    edges.push({ event: last.at(-1).events[0], blocks: last, index: last.length - 1, position: 'after the previous event ends' });
  }
  const gaps = [];
  for (const blocks of blocksByDay) {
    for (let i = 1; i < blocks.length; i++) {
      if (!blocks[i - 1].unknownEnd && !edges.some(edge => edge.blocks === blocks && edge.index === i)) {
        gaps.push(blocks[i].start - blocks[i - 1].end);
      }
    }
  }
  if (gaps.length >= 3) {
    const typical = median(gaps);
    const deviation = median(gaps.map(gap => Math.abs(gap - typical)));
    for (const edge of edges) {
      const gap = edge.blocks[edge.index].start - edge.blocks[edge.index - 1].end;
      if (!edge.blocks[edge.index - 1].unknownEnd && gap >= 120 * MINUTE && gap > typical + 6 * deviation) {
        outliers.push({ event: edge.event, reason: `${gap / MINUTE} minutes of idle time ${edge.position}` });
      }
    }
  }
  const excluded = new Set(outliers.map(({ event }) => event));
  const reason = gaps.length < 3 && !outliers.length ? 'Too few ordinary within-day gaps to trim boundary times.' : undefined;
  return { inferred: span(intervals.filter(event => !excluded.has(event))), outliers, reason };
}

module.exports = { MINUTE, parseDay, parseTime, parseBoundary, formatTime, dayOf, span, inferWindow };
