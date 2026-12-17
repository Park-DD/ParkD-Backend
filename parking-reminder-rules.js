const newYork = "America/New_York";
const nyClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: newYork, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
});

// Scheduled ASP suspensions published by NYC DOT. Unlisted years need a new calendar.
// https://www.nyc.gov/html/dot/html/motorist/alternate-side-parking.shtml
const suspensionCalendars = {
  2026: new Set("01-01 01-06 01-19 02-12 02-16 02-17 02-18 03-03 03-20 03-21 04-02 04-03 04-08 04-09 04-10 05-14 05-22 05-23 05-25 05-27 05-28 06-19 07-03 07-04 07-23 08-15 09-07 09-12 09-13 09-21 09-26 09-27 10-03 10-04 10-12 11-01 11-03 11-08 11-11 11-26 12-08 12-25".split(" ")),
  2027: new Set("01-01 01-06 01-18 02-05 02-06 02-07 02-10 02-12 02-15 03-09 03-10 03-23 03-25 03-26 03-28 04-22 04-23 04-28 04-29 04-30 05-06 05-16 05-17 05-31 06-11 06-12 06-18 06-19 07-04 07-05 08-12 08-15 09-06 10-02 10-03 10-11 10-16 10-17 10-23 10-24 10-28 11-01 11-02 11-11 11-25 12-08 12-24 12-25 12-31".split(" ")),
};
const weekdays = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
const weekdayNames = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const dayPatterns = new Map(weekdayNames.flatMap((day, index) => [
  [day, index], [weekdays[index], index], [`${weekdays[index]}S`, index], [`${day}S`, index],
]));
const dayPattern = [...dayPatterns.keys()].sort((a, b) => b.length - a.length).join("|");
const daysPattern = `(?:${dayPattern})(?:(?: *[,/&] *| AND | )(?:${dayPattern}))*`;
const hoursPattern = "(\\d{1,2}(?::\\d{2})?) *(AM|PM)? *- *(\\d{1,2}(?::\\d{2})?) *(AM|PM)";
const dayFirst = new RegExp(`^(${daysPattern}) ${hoursPattern}$`);
const timeFirst = new RegExp(`^${hoursPattern} (${daysPattern})$`);
const streetCleaning = /\b(?:SANITATION BROOM|STREET CLEANING)\b/;
const startOfRule = /^NO PARKING +\((?:SANITATION BROOM SYMBOL|STREET CLEANING)\) +/;

function minutesOfDay(time, meridiem) {
  const [hour, minute = 0] = time.split(":").map(Number);
  if (hour < 1 || hour > 12 || minute > 59) {
    return NaN;
  }
  return (hour % 12 + (meridiem === "PM" ? 12 : 0)) * 60 + minute;
}

function parseStreetCleaning(description, allowOvernight = false) {
  const text = (description || "").toUpperCase().replace(/\s+/g, " ").trim();
  if (!startOfRule.test(text)) {
    return null;
  }
  const rule = text.replace(startOfRule, "").replace(/\s*(?:<->|->|<-)$/, "");
  const first = rule.match(dayFirst);
  const last = rule.match(timeFirst);
  if (!first && !last) {
    return null;
  }
  const [days, start, startMeridiem, end, endMeridiem] = first
    ? first.slice(1)
    : [last[5], ...last.slice(1, 5)];
  const startMinutes = minutesOfDay(start, startMeridiem || endMeridiem);
  const endMinutes = minutesOfDay(end, endMeridiem);
  if (!Number.isFinite(startMinutes) || !Number.isFinite(endMinutes) || startMinutes === endMinutes ||
      (startMinutes > endMinutes && (!allowOvernight || !startMeridiem))) {
    return null;
  }
  const dayTokens = days.split(/[,/& ]+/).filter(token => token !== "AND");
  return { days: dayTokens.map(token => dayPatterns.get(token)), startMinutes, endMinutes };
}

function reminderWindow(now = new Date()) {
  const { year, month, day, hour } = Object.fromEntries(nyClock.formatToParts(now).map(({ type, value }) => [type, value]));
  // Advance the New York calendar date in UTC to avoid adding 24 hours across a daylight saving change.
  const tomorrow = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day) + 1));
  return { date: tomorrow.toISOString().slice(0, 10), weekday: tomorrow.getUTCDay(), afterSeven: Number(hour) >= 19 };
}

// Only return 'none' after checking a supported schedule. 'unavailable' means the
// calendar or panel text cannot establish whether a reminder is due.
function getReminderDeadline(sign, panels, now = new Date()) {
  if (sign.sourceId?.startsWith("csv:us:")) return { status: "unavailable" };
  const { date, weekday, afterSeven } = reminderWindow(now);
  const calendar = suspensionCalendars[date.slice(0, 4)];
  const sameSide = panels.filter(panel => panel.sideOfStreet === sign.sideOfStreet);
  // An unresolved panel on the same side can qualify the others. Never reparse
  // a rejected suggestion or an edited panel as a legacy NYC sign.
  if ([sign, ...sameSide].some(panel => panel.flag || panel.sourceId?.startsWith('csv:us:') ||
      (panel.provenance && !panel.rule) || (panel.rule && (panel.rule.weeksOfMonth || panel.rule.timezone !== newYork)))) {
    return { status: "unavailable" };
  }
  const cleaningPanels = sameSide.filter(panel => panel.rule
    ? panel.rule.type === 'street_cleaning'
    : streetCleaning.test((panel.description || "").toUpperCase()));
  const rules = cleaningPanels.map(panel => panel.rule || parseStreetCleaning(panel.description));
  if (!sign.sideOfStreet || !calendar || !rules.length || rules.some(rule => !rule)) {
    return { status: "unavailable" };
  }
  if (weekday === 0 || calendar.has(date.slice(5)) || (process.env.NYC_ASP_EXTRA_SUSPENSIONS || "").split(/[,\s]+/).includes(date)) {
    return { status: "none" };
  }
  // A window belongs to its start date, even when it ends tomorrow.
  if (rules.some(rule => !Array.isArray(rule.days) || !rule.days.length ||
      !Number.isInteger(rule.startMinutes) || rule.startMinutes < 0 || rule.startMinutes >= 1440 ||
      !Number.isInteger(rule.endMinutes) || rule.endMinutes < 0 || rule.endMinutes > 1440 ||
      rule.startMinutes === rule.endMinutes)) return { status: "unavailable" };
  const starts = rules.filter(rule => rule.days.includes(weekday)).map(rule => rule.startMinutes);
  if (!starts.length) {
    return { status: "none" };
  }
  const start = Math.min(...starts);
  const time = `${Math.floor(start / 60) % 12 || 12}:${String(start % 60).padStart(2, "0")} ${start < 720 ? "AM" : "PM"}`;
  return { status: "upcoming", date, time, afterSeven };
}

module.exports = { parseStreetCleaning, getReminderDeadline, reminderWindow };
