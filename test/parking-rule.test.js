const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('../parking-rule');

test('San Francisco monthly cleaning is scoped to the source and preserves ordinal weeks', () => {
  const { dataset, timezone } = require('../sign-profiles/san-francisco.json');
  const text = 'NPRK 12NN-2PM 1ST & 3RD THUR OF MONTH STCL';
  assert.deepEqual(normalize(text,timezone,dataset), { type:'street_cleaning', days:[4],
    startMinutes:720, endMinutes:840, weeksOfMonth:[1,3], timezone });
  assert.equal(normalize(text,timezone),null);
  assert.equal(normalize('NPRK ANY TIME VEH OVER 22 FT',timezone,dataset),null);
  assert.equal(normalize('NPRK ANY TIME',timezone,dataset).type,'no_parking');
  assert.equal(normalize('NO PARKING ANYTIME -->',timezone).type,'no_parking');
});

test('normalizes explicit overnight windows and leaves exceptions and conflicts unresolved', () => {
  const timezone = 'America/New_York';
  assert.deepEqual(normalize('no parking (street cleaning) Fri & Mon 10pm-2am', timezone),
    { type: 'street_cleaning', timezone, days: [1,5], startMinutes: 1320, endMinutes: 120 });
  for (const text of ['NO PARKING ANYTIME EXCEPT TAXIS', 'NO STANDING ANYTIME NO PARKING ANYTIME',
    'NO PARKING (STREET CLEANING) MON 10-2AM', 'NO PARKING (STREET CLEANING) MON 13AM-2PM'])
    assert.equal(normalize(text, timezone), null);
});
