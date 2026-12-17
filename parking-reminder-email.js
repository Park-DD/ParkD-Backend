const { createHash } = require("node:crypto");

function emailRemindersConfigured() {
  return Boolean(process.env.RESEND_API_KEY?.trim() && process.env.PARKING_REMINDER_FROM?.trim());
}

async function sendParkingReminder({ carId, carName, address, deadline }) {
  const { date, time } = deadline;
  // A provider request can succeed before the delivery record commits. Keep the same
  // idempotency key across retries for this car and local deadline.
  const key = createHash("sha256").update(`${carId}/${date}/${time}`).digest("hex");
  const localDate = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" })
    .format(new Date(`${date}T00:00:00Z`));
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(6000),
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
      "Idempotency-Key": `parkd-reminder/${key}`,
    },
    body: JSON.stringify({
      from: process.env.PARKING_REMINDER_FROM,
      to: [address],
      subject: "ParkD street-cleaning reminder",
      text: `Move ${carName} before ${time} New York time on ${localDate}. Check the posted signs and NYC311 for current suspensions.`,
    }),
  });
  if (!response.ok) {
    throw new Error(`Reminder delivery returned HTTP ${response.status}.`);
  }
}

module.exports = { emailRemindersConfigured, sendParkingReminder };
