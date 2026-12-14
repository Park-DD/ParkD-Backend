const { z } = require("zod");

const uuid = z.string({ error: "Expected a UUID." })
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i, "Expected a valid UUID.");
const note = z.string({ error: "Expected text or null." }).trim()
  .max(240, "Keep the parking note to 240 characters.").nullable()
  .transform(value => value || null);
const reminderEnabled = z.boolean({ error: "Expected true or false." });

function carText(label) {
  return z.string({ error: issue => issue.input === undefined ? `${label} is required.` : `${label} must be text.` })
    .trim().max(100, `${label} must be 100 characters or fewer.`);
}

const carBody = z.object({
  name: carText("Nickname").min(1, "Nickname is required.").transform(name => name.replace(/\s+/g, " ")),
  make: carText("Make").min(1, "Make is required."),
  model: carText("Model").min(1, "Model is required."),
  color: carText("Color").optional(),
}).strict().transform(({ name, make, model, color }) => ({
  name, make, model, color: color || null,
}));

const selectedCarBody = z.object({ carId: uuid.nullable() }).strict();

const parkingDetailsBody = z.object({
  note: note.optional(),
  reminderEnabled: reminderEnabled.optional(),
}).strict().refine(body => Object.keys(body).length > 0, {
  error: "Provide a parking note or reminder preference.",
});

const currentParkingBody = z.object({
  carId: uuid,
  location: z.object({
    latitude: z.number({ error: "Latitude must be a number." })
      .min(-90, "Latitude must be between -90 and 90.").max(90, "Latitude must be between -90 and 90."),
    longitude: z.number({ error: "Longitude must be a number." })
      .min(-180, "Longitude must be between -180 and 180.").max(180, "Longitude must be between -180 and 180."),
  }).strict(),
  signId: uuid.nullable().default(null),
  note: note.default(null),
  reminderEnabled: reminderEnabled.default(false),
}).strict();

module.exports = { uuid, carBody, selectedCarBody, parkingDetailsBody, currentParkingBody };
