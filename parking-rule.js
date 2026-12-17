const { parseStreetCleaning } = require('./parking-reminder-rules');

// Minute offsets are local wall times. Days identify the start of each interval.
function normalize(description, timezone, dataset) {
  const text = description.trim().toUpperCase().replace(/\s+/g, ' ');
  if (dataset === require('./sign-profiles/san-francisco.json').dataset) {
    if (text === 'NPRK ANY TIME') return normalize('NO PARKING ANYTIME', timezone);
    const monthly = /^NPRK (\d{1,2}(?::\d\d)?(?:AM|PM)|12NN)-(\d{1,2}(?::\d\d)?(?:AM|PM)|12NN) (1ST & 3RD|2ND & 4TH) (SUN|MON|TUE|WED|THUR?|FRI|SAT) OF MONTH STCL$/.exec(text);
    if (monthly) {
      const [, start, end, weeks, weekday] = monthly;
      const hours = (start + '-' + end).replaceAll('12NN', '12PM');
      const rule = normalize('NO PARKING (STREET CLEANING) ' + weekday.slice(0,3) + ' ' + hours, timezone);
      return rule && { ...rule, weeksOfMonth: weeks.startsWith('1') ? [1,3] : [2,4] };
    }
  }
  const ban = /^NO (PARKING|STANDING|STOPPING) ANY ?TIME(?: (?:<->|--?>|<--?))?$/.exec(text);
  if (ban) return {
    type: 'no_' + ban[1].toLowerCase(), timezone,
    days: [0,1,2,3,4,5,6], startMinutes: 0, endMinutes: 1440,
  };
  const schedule = parseStreetCleaning(text, true);
  if (!schedule) return null;
  return { type: 'street_cleaning', timezone, ...schedule, days: [...new Set(schedule.days)].sort() };
}

module.exports = { normalize };
