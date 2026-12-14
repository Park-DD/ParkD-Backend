const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const app = require("../app");
const logRequest = require("../request-logging");

test("quiets routine requests and retains failures without request data", ({ mock }) => {
  const info = mock.method(console, "log", () => {});
  const errors = mock.method(console, "error", () => {});
  const previousMode = process.env.LOG_HTTP_REQUESTS;

  function finishRequest(statusCode, route, method = "GET") {
    const req = {
      method,
      route: { path: route },
      url: "/private/40.7128?token=sensitive-query",
      headers: { authorization: "Bearer sensitive-header" },
    };
    const res = Object.assign(new EventEmitter(), { statusCode });
    let nextCalled = false;
    logRequest(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    res.emit("finish");
  }

  try {
    delete process.env.LOG_HTTP_REQUESTS;
    const tileRoute = "/api/parking-signs/tiles/:z/:x/:y.pbf";
    finishRequest(200, "/health");
    finishRequest(200, tileRoute);
    finishRequest(304, tileRoute);
    finishRequest(204, undefined, "OPTIONS");
    assert.equal(info.mock.callCount(), 0);

    finishRequest(204, "/api/cars/:carId", "DELETE");
    finishRequest(400, tileRoute);
    finishRequest(401, undefined);
    finishRequest(503, tileRoute);
    assert.deepEqual(info.mock.calls.map(call => call.arguments[0].split(" ")[1]), ["204", "400", "401"]);
    assert.equal(errors.mock.callCount(), 1);
    assert.match(errors.mock.calls[0].arguments[0], /^\[HTTP\] 503 \d+\.\dms$/);
    for (const { arguments: [line] } of [...info.mock.calls, ...errors.mock.calls]) {
      assert.doesNotMatch(line, /40\.7128|sensitive-|private/);
    }

    process.env.LOG_HTTP_REQUESTS = "all";
    finishRequest(304, tileRoute);
    assert.equal(info.mock.callCount(), 4);
    assert.match(info.mock.calls[3].arguments[0], /^\[HTTP\] 304 \d+\.\dms$/);
  } finally {
    if (previousMode === undefined) {
      delete process.env.LOG_HTTP_REQUESTS;
    } else {
      process.env.LOG_HTTP_REQUESTS = previousMode;
    }
  }
});

test("logs the response status for successful requests", async () => {
  app.get("/test-request-logging-200/:latitude/:longitude", (req, res) => {
    res.status(200).end();
  });
  app.delete("/test-request-logging-204", (req, res) => {
    res.status(204).end();
  });

  const originalLog = console.log;
  const logLines = [];
  console.log = line => logLines.push(line);
  const server = app.listen(0);

  try {
    await new Promise(resolve => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const response200 = await fetch(
      `${baseUrl}/test-request-logging-200/40.7128/-74.0060?token=sensitive-query-value`,
      { headers: { authorization: "Bearer sensitive-header-value" } },
    );
    const response204 = await fetch(`${baseUrl}/test-request-logging-204`, { method: "DELETE" });

    assert.equal(response200.status, 200);
    assert.equal(response204.status, 204);
    assert.equal(logLines.length, 2);
    assert.match(logLines[0], /^\[HTTP\] 200 \d+\.\d+ms$/);
    assert.match(logLines[1], /^\[HTTP\] 204 \d+\.\d+ms$/);
    assert.doesNotMatch(logLines.join("\n"), /40\.7128|-74\.0060|sensitive-/);
  } finally {
    console.log = originalLog;
    await new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    });
  }
});
