const assert = require("node:assert/strict");
const test = require("node:test");
const { getReminderDeadline, reminderWindow } = require("../parking-reminder-rules");

const sign = { sideOfStreet: "N" };
const posted = (rule, sideOfStreet = "N") => ({ sideOfStreet, description: rule });
const sundayEvening = new Date("2026-12-14T01:30:00Z");

test("derives tomorrow and the evening cutoff in New York across UTC midnight and DST", () => {
  assert.deepEqual(reminderWindow(sundayEvening), { date: "2026-12-14", weekday: 1, afterSeven: true });
  assert.equal(reminderWindow(new Date("2026-03-08T22:59:00Z")).afterSeven, false);
  assert.equal(reminderWindow(new Date("2026-03-08T23:00:00Z")).afterSeven, true);
  assert.equal(reminderWindow(new Date("2026-11-02T00:00:00Z")).afterSeven, true);
});

test("returns the earliest supported sweeping time on the linked side", () => {
  const panels = [
    posted("NO PARKING (SANITATION BROOM SYMBOL) MONDAY 11AM-1PM <->"),
    posted("NO PARKING (SANITATION BROOM SYMBOL) 8:30-10AM MONDAY & THURSDAY"),
    posted("NO PARKING (SANITATION BROOM SYMBOL) MONDAY 7-8AM", "S"),
  ];
  assert.deepEqual(getReminderDeadline(sign, panels, sundayEvening),
    { status: "upcoming", date: "2026-12-14", time: "8:30 AM", afterSeven: true });
});

test("skips holiday and Sunday deadlines and declines unclear rules", () => {
  const simple = [posted("NO PARKING (SANITATION BROOM SYMBOL) FRIDAY 8-11AM")];
  assert.deepEqual(getReminderDeadline(sign, simple, new Date("2026-12-24T23:00:00Z")), { status: "none" });
  const sunday = [posted("NO PARKING (SANITATION BROOM SYMBOL) SUNDAY 8-11AM")];
  assert.deepEqual(getReminderDeadline(sign, sunday, new Date("2026-12-13T01:00:00Z")), { status: "none" });
  const unclear = [posted("NO PARKING (SANITATION BROOM SYMBOL) MONDAY 8-11AM EXCEPT HOLIDAYS")];
  assert.deepEqual(getReminderDeadline(sign, unclear, sundayEvening), { status: "unavailable" });
  assert.deepEqual(getReminderDeadline(sign, [posted("NO STANDING ANYTIME")], sundayEvening), { status: "unavailable" });
  assert.deepEqual(getReminderDeadline(sign, simple, new Date("2028-01-06T23:00:00Z")), { status: "unavailable" });
});
