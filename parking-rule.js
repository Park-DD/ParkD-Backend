const { parseStreetCleaning } = require('./parking-reminder-rules');

// Minute offsets are local wall times. Days identify the start of each interval.
function normalize(description, timezone) {
  const text = description.trim().toUpperCase().replace(/\s+/g, ' ');
  const ban = /^NO (PARKING|STANDING|STOPPING) ANY ?TIME(?: (?:<->|->|<-))?$/.exec(text);
  if (ban) return {
    type: 'no_' + ban[1].toLowerCase(), timezone,
    days: [0,1,2,3,4,5,6], startMinutes: 0, endMinutes: 1440,
  };
  const schedule = parseStreetCleaning(text, true);
  if (!schedule) return null;
  return { type: 'street_cleaning', timezone, ...schedule, days: [...new Set(schedule.days)].sort() };
}

module.exports = { normalize };
