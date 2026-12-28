// A programming item looks like this:
// {
//   id: '94',
//   title: 'Kerbal Space Program',
//   status?: 'NEW',
//   date: '2021-11-28',
//   time: '12:00',
//   mins: '120',
//   desc: 'Full Description',
//   loc: [ 'Salon 8' ],
//   tags: [ 'Gaming' ],
//   people: [ { name: "Full Name", id:"3" } ]
// }
//
// Items need to span to their end time.  If nothing else starts at the end time, then a placeholder item must be added.
// It's okay for items to overlap - this can happen in an activity room where planned and general events take place.
// - For this reason, a location has two columns, and most entries will colspan=2, except for overlapping events.

const roomOverlapGuidance = 'For intentional concurrent programming, use different first locations (loc.0), such as Room.a and Room.b, for separate columns. Or add an umbrella event in the same location that starts before the first activity and covers all of them. Use a descriptive title for the pocket schedule and put more detail in the description for the online guide. Umbrella events still produce overlap warnings.';

const timeDiff = (time1, time2 = time1) => {
  const [date1, date2] = [time1, time2].map(it => new Date( 0, 0, 1, ...it.split(':', 2)))
  return (date2 - date1) / 60000; // milliseconds to minutes
};

const getEndTime = (item, warn) => {
  if (isNaN(+item.mins)) {
    warn(`WARNING: ${item.date} ${item.loc[0]}: ${item.originalTitle || item.title}: invalid/missing duration (mins)`);
    return item.time;
  }

  if (!item.time) {
    warn(`WARNING: ${item.date} ${item.loc[0]}: ${item.originalTitle || item.title}: invalid/missing start time`);
    return '00:00';
  }

  const [hour, minute] = item.time.split(':').map(it => +it);
  const timeOfDay = new Date(0, 0, 1, hour, minute + +item.mins);
  const midnightOffset = (timeOfDay.getDate() - 1) * 24;
  return [timeOfDay.getHours() + midnightOffset, timeOfDay.getMinutes()].map(it => it.toString().padStart(2, '0')).join(':');
};

const overlapItems = (existingItem, newItem, overlappedEvents, warn, formatNestedTitle) => {
  // Sometimes overlap is okay.
  // Represent this by "nesting" the later entry into the earlier entry.

  // Keep track of nested items, and bring sub-nested items up
  existingItem.originalTitle ||= existingItem.title;
  existingItem.container ||= [];
  existingItem.container.push(newItem, ...(newItem.container || []));
  newItem.container = [];
  newItem.skip = true;

  // Record this overlap for later reporting
  const endTimeDiff = timeDiff(getEndTime(existingItem, warn), getEndTime(newItem, warn));
  overlappedEvents.push({
    existingItem: {
      date: existingItem.date,
      location: existingItem.loc[0],
      title: existingItem.originalTitle || existingItem.title,
      time: existingItem.time,
      endTime: getEndTime(existingItem, warn),
      status: existingItem.status || ''
    },
    newItem: {
      title: newItem.originalTitle || newItem.title,
      time: newItem.time,
      endTime: getEndTime(newItem, warn),
      status: newItem.status || ''
    },
    timeExtension: endTimeDiff > 0 ? endTimeDiff : null
  });

  if (formatNestedTitle) existingItem.title = formatNestedTitle(existingItem);

  if (endTimeDiff > 0) {
    // Existing item ends BEFORE new item end time: extend existing end time
    existingItem.mins = +existingItem.mins + endTimeDiff;
  }
}

const arrangeSchedule = (program, { locations = [], exclude = [] }, warn, formatNestedTitle) => {
  const overlappedEvents = [];
  const locationsInOrder = new Set(locations.filter(Boolean));
  program.forEach(it => it.loc.forEach(loc => locationsInOrder.add(loc)));
  exclude.forEach(loc => locationsInOrder.delete(loc));
  const allLocations = [...locationsInOrder];


  // Arrange data per: date => time => location
  // { date: { location: {time: entry} } }
  // Layout can merge events and rewrite titles; reports need the original records.
  const nestedDateLocTimeData = structuredClone(program).reduce((acc, it) => {
    const { date, time } = it;
    const location = it.loc[0];

    // If the item location is excluded, don't make an entry for it
    if (!locationsInOrder.has(location)) return acc;

    acc[date] ||= {};
    acc[date][time] ||= Object.create(null);

    // Also insert a placeholder event for the end date, which can be overwritten by actual events
    const endTime = getEndTime(it, warn);
    acc[date][endTime] ||= Object.create(null);
    acc[date][endTime][location] ||= {};

    let item = acc[date][time][location];
    if (item && item.title) {
      if (+it.mins < +item.mins) [it, item] = [item, it]; // swap items
      overlapItems(it, item, overlappedEvents, warn, formatNestedTitle);
    }

    acc[date][time][location] = it;
    return acc;
  }, {});

  // Arrange data into a 2d array per day, with each axis sorted
  // { date: Array.from(Array(#locations), () => new Array(#timeslots)) }
  const dayGrids = {};
  Object.entries(nestedDateLocTimeData).sort((a,b) => a[0].localeCompare(b[0])).forEach(([date, times]) => {
    const numTimeSlots = Object.keys(times).length;
    dayGrids[date] = {
      grid: Array.from(Array(numTimeSlots), () => new Array(allLocations.length)),
      locCounters: new Map(allLocations.map(location => [location, 0])),
    };
    Object.entries(times).sort((a,b) => a[0].localeCompare(b[0])).forEach(([time, locations], timeIndex) => {
      allLocations.forEach((location, locIndex) => {
        const entry = locations[location];
        const defaults = { date, time, mins: 0, location, rowSpan: 0, skip: false };
        dayGrids[date].grid[timeIndex][locIndex] = Object.assign({}, defaults, entry);
        if (entry?.title) {
          const counters = dayGrids[date].locCounters;
          counters.set(location, counters.get(location) + 1);
        }
      });
    });
  });

  // Demark row span areas, and entries to skip
  Object.entries(dayGrids).forEach(([_date, {grid}]) => {
    grid.forEach((_row, timeIndex, rowAry) => {
      grid[timeIndex].forEach((item, locIndex) => {
        if (!item.title || item.skip) return;
        // See if this item spans any rows
        for (let idx = timeIndex + 1; idx < rowAry.length; idx++) {
          const itemEndTime = getEndTime(item, warn); // Note: end time can change if it's merged with another event
          const nextEntry = grid[idx][locIndex];
          if (1 === itemEndTime.localeCompare(nextEntry.time)) {
            // end > start overlap detected
            nextEntry.skip = true;
            item.rowSpan++;
            if (nextEntry.title) {
              // Manage overlapping events
              overlapItems(item, nextEntry, overlappedEvents, warn, formatNestedTitle);
            }
          }
        }
      });
    });
  });

  return { dayGrids, overlappedEvents };
}

const detectDoubleBookedParticipants = (program, log, warn) => {
  // Build a map of person -> list of events they're in
  const personEvents = {};

  program.forEach(item => {
    if (!item.people || item.people.length === 0) return;

    item.people.forEach(person => {
      if (!person.name || !person.id) return;

      const personKey = `${person.name} (${person.id})`;
      if (!personEvents[personKey]) {
        personEvents[personKey] = [];
      }

      personEvents[personKey].push({
        id: item.id,
        title: item.title,
        date: item.date,
        time: item.time,
        mins: item.mins,
        endTime: getEndTime(item, warn),
        loc: item.loc?.[0] || 'Unknown'
      });
    });
  });

  // Function to check if two events overlap
  const eventsOverlap = (event1, event2) => {
    // Must be on the same date
    if (event1.date !== event2.date) return false;

    // Must both have valid times
    if (!event1.time || !event2.time) return false;

    const start1 = event1.time;
    const end1 = event1.endTime;
    const start2 = event2.time;
    const end2 = event2.endTime;

    // Check if the time ranges overlap
    // Event 1 starts before event 2 ends AND event 1 ends after event 2 starts
    return (start1 < end2 && end1 > start2);
  };

  // Find overlapping events for each person
  const doubleBookedParticipants = {};

  Object.entries(personEvents).forEach(([personKey, events]) => {
    if (events.length < 2) return; // Can't be double-booked with only one event

    const overlaps = [];

    // Compare each event with every other event
    for (let i = 0; i < events.length; i++) {
      for (let j = i + 1; j < events.length; j++) {
        if (eventsOverlap(events[i], events[j])) {
          overlaps.push([events[i], events[j]]);
        }
      }
    }

    if (overlaps.length > 0) {
      doubleBookedParticipants[personKey] = overlaps;
    }
  });

  // Report the results
  if (Object.keys(doubleBookedParticipants).length === 0) {
    log('\n\n✓ No double-booked participants found!');
  } else {
    log(`\n\n⚠ Found ${Object.keys(doubleBookedParticipants).length} participant(s) with scheduling conflicts:`);

    Object.entries(doubleBookedParticipants).forEach(([personKey, overlaps]) => {
      log(`\n${personKey}:`);

      overlaps.forEach(([event1, event2], idx) => {
        log(`  Conflict ${idx + 1}:`);
        log(`    Event ${event1.id}: "${event1.title}"`);
        log(`      ${event1.date} ${event1.time}-${event1.endTime} @ ${event1.loc}`);
        log(`    Event ${event2.id}: "${event2.title}"`);
        log(`      ${event2.date} ${event2.time}-${event2.endTime} @ ${event2.loc}`);
      });
    });

    // Generate summary format as requested: Person, [id,id], [id,id]
    log('\n\n--- SUMMARY FORMAT ---\n');
    Object.entries(doubleBookedParticipants).forEach(([personKey, overlaps]) => {
      const conflictGroups = overlaps.map(([event1, event2]) => `[${event1.id},${event2.id}]`);
      log(`${personKey}, ${conflictGroups.join(', ')}`);
    });
  }
}

const reportOverlappedEvents = (overlappedEvents, log) => {
  // Report all overlapped events that were collected during processing
  if (overlappedEvents.length === 0) {
    log('\n✓ No overlapped events found!');
    return;
  }

  log(`\n⚠ Found ${overlappedEvents.length} overlapped event(s):`);

  overlappedEvents.forEach((overlap, idx) => {
    log(`\nOVERLAP ${idx + 1}:`);
    log(`  ${overlap.existingItem.date} ${overlap.existingItem.location}: ${overlap.existingItem.title}  ${overlap.existingItem.time}-${overlap.existingItem.endTime} ${overlap.existingItem.status}`);
    log(`  overlaps`);
    log(`  ${overlap.newItem.title} ${overlap.newItem.time}-${overlap.newItem.endTime} ${overlap.newItem.status}`);

    if (overlap.timeExtension) {
      log(`  WARNING: time extended by ${overlap.timeExtension} minutes; new end time: ${overlap.newItem.endTime}`);
    }
  });
  log(`\n${roomOverlapGuidance}`);
}

const selectProgramItems = (data, log) => {
  data.forEach(it => it.loc || log(`WARNING: ${it.title} has no location!`));
  return data.filter(it => it.id && it.loc?.at(0) && !(it.status || '').match(/Cancelled/i));
};

function getScheduleReport(data) {
  const messages = [];
  const log = message => messages.push(message);
  const program = selectProgramItems(data, log);
  const { overlappedEvents } = arrangeSchedule(program, {}, log);
  writeScheduleReport(program, overlappedEvents, log, log);
  return messages.join('\n').trim();
}

function writeScheduleReport(program, overlappedEvents, log, warn) {
  reportOverlappedEvents(overlappedEvents, log);
  detectDoubleBookedParticipants(program, log, warn);
}

module.exports = { arrangeSchedule, getScheduleReport, selectProgramItems, writeScheduleReport };
