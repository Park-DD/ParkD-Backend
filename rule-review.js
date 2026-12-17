const { z } = require('zod');
const { randomUUID } = require('node:crypto');

const candidate = z.strictObject({
  type: z.enum(['no_parking','no_standing','no_stopping','street_cleaning']),
  days: z.array(z.int().min(0).max(6)).min(1).max(7),
  startMinutes: z.int().min(0).max(1439),
  endMinutes: z.int().min(1).max(1440).or(z.literal(0)),
}).refine(r => new Set(r.days).size === r.days.length && r.startMinutes !== r.endMinutes);

// The adapter must enforce maxCents (including output tokens) and honor cancellation.
// Reserve worst-case cost before each attempt, even on timeout or provider failure.
async function suggest(rows, timezone, provider, budget) {
  for (const row of rows) {
    // A category description omits the Seattle panel's qualifiers and day codes.
    if (row.sourceSchedule || !provider || !Number.isSafeInteger(provider.maxCents) || provider.maxCents <= 0 ||
        !Number.isSafeInteger(budget.remaining) || row.description.length > 500 || !row.description) continue;
    for (let attempt = 0; attempt < 2 && budget.remaining >= provider.maxCents; attempt++) {
      budget.remaining -= provider.maxCents;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      try {
        const result = await Promise.race([
          provider.predict(row.description, { signal: controller.signal, maxCents: provider.maxCents }),
          new Promise((_, reject) => controller.signal.addEventListener('abort', reject, { once: true })),
        ]);
        const parsed = candidate.safeParse(result);
        if (parsed.success) {
          row.proposal = { ...parsed.data, timezone };
          row.token = randomUUID();
        } else row.error = 'Invalid proposal';
        break;
      } catch {
        if (attempt === 1 || budget.remaining < provider.maxCents) row.error = 'Provider unavailable';
      } finally {
        clearTimeout(timer);
      }
    }
  }
}

module.exports = { suggest };
