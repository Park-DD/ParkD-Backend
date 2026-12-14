const backgroundRoutes = new Set([
  "/health",
  "/api/parking-signs/tiles/:z/:x/:y.pbf",
]);

function logRequest(req, res, next) {
  const startedAt = process.hrtime.bigint();
  res.once("finish", () => {
    const { statusCode } = res;
    const isRoutine = statusCode < 400
      && (req.method === "OPTIONS" || backgroundRoutes.has(req.route?.path));

    if (isRoutine && process.env.LOG_HTTP_REQUESTS !== "all") {
      return;
    }

    // Request URLs, headers, bodies, and exception details can contain private data.
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    const line = `[HTTP] ${statusCode} ${durationMs.toFixed(1)}ms`;
    if (statusCode >= 500) {
      console.error(line);
    } else {
      console.log(line);
    }
  });
  next();
}

module.exports = logRequest;
