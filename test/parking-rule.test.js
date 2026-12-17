const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize } = require('../parking-rule');

test('normalizes explicit overnight windows and leaves exceptions and conflicts unresolved', () => {
  const timezone = 'America/New_York';
  assert.deepEqual(normalize('no parking (street cleaning) Fri & Mon 10pm-2am', timezone),
    { type: 'street_cleaning', timezone, days: [1,5], startMinutes: 1320, endMinutes: 120 });
  for (const text of ['NO PARKING ANYTIME EXCEPT TAXIS', 'NO STANDING ANYTIME NO PARKING ANYTIME',
    'NO PARKING (STREET CLEANING) MON 10-2AM', 'NO PARKING (STREET CLEANING) MON 13AM-2PM'])
    assert.equal(normalize(text, timezone), null);
});
