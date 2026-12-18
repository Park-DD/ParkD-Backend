require("dotenv").config({ quiet: true });

const express = require("express");
const installTransport = require("./transport");
const logRequest = require("./request-logging");

const app = express();

app.use(logRequest);

const requiredEnvironment = [
  "DATABASE_URL",
  "CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
];

async function start() {
  const missingEnvironment = requiredEnvironment.filter(name => !process.env[name]?.trim());
  if (missingEnvironment.length > 0) {
    console.error(`[API] Add missing settings to Backend/.env: ${missingEnvironment.join(", ")}.`);
    process.exitCode = 1;
    return;
  }

  const { clerkMiddleware, getAuth } = require("@clerk/express");
  const parkingRouter = require("./routes/parking");
  const { router: parkingSignTilesRouter } = require("./routes/parkingSignTiles");
  const { syncDatabase } = require("./models");
  const { startParkingReminderWorker } = require("./parking-reminder-worker");

  // Clerk runs globally, while public sign tiles are mounted before user-authenticated API routes.
  const origins = installTransport(app);
  app.use(clerkMiddleware(process.env.NODE_ENV === 'production' ? { authorizedParties: origins } : {}));
  app.use(express.json({ limit: "32kb" }));

  app.use(parkingSignTilesRouter);

  app.get("/health", (req, res) => {
    res.status(200).json({ status: "ok" });
  });

  app.use("/api", (req, res, next) => {
    const auth = getAuth(req);
    const { isAuthenticated, userId } = auth;
    if (!isAuthenticated || !userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    req.clerkUserId = userId;
    req.factorAges = auth.sessionClaims?.fva;
    next();
  });

  app.use("/api/admin/imports", require("./routes/adminImports")({
    getUser: id => require("@clerk/express").clerkClient.users.getUser(id),
    models: require("./models"),
  }));

  const models = require('./models');
  app.use('/api', require('./routes/operations')({ models, users: require('@clerk/express').clerkClient.users }));

  app.get('/api/parking-state', (req, res, next) => {
    void models.visit(req.clerkUserId).catch(() => {});
    next();
  });

  app.use("/api", parkingRouter);

  // Avoid logging exception details, which may contain request data or credentials.
  app.use((error, req, res, next) => {
    if (res.headersSent) {
      console.error("[HTTP] Response interrupted after headers were sent.");
      res.destroy();
      return;
    }
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600
      ? error.status
      : 500;
    if (status >= 500) void models.incident("api.error", req.method + " " + (req.route?.path || "API"));
    res.status(status).json({
      error: status < 500 ? error.message : "The request could not be completed.",
    });
  });

  await syncDatabase();
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, "0.0.0.0");
  server.once("listening", () => {
    console.log(`[API] Listening on port ${port}.`);
    server.once("close", startParkingReminderWorker());
  });
  server.once("error", () => {
    console.error(`[API] Could not listen on port ${port}.`);
    process.exitCode = 1;
  });
}

if (require.main === module) {
  start().catch(() => {
    console.error("[API] Startup failed before the server could listen. Check Clerk and PostgreSQL configuration.");
    process.exitCode = 1;
  });
}

module.exports = app;
