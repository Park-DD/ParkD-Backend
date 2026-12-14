const { once } = require("node:events");
const { createServer } = require("node:http");
const { Duplex } = require("node:stream");

// Let Node parse an actual HTTP request without listening on a TCP port.
async function request(app, path, { method = "GET", headers = {}, body, rawBody } = {}) {
  const chunks = [];
  const socket = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  });
  const responseFinished = once(socket, "finish");
  const payload = rawBody ?? (body === undefined ? "" : JSON.stringify(body));
  const requestHeaders = {
    Host: "localhost",
    Connection: "close",
    ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
    ...headers,
  };
  const headerLines = Object.entries(requestHeaders).map(([name, value]) => `${name}: ${value}`);
  createServer(app).emit("connection", socket);
  socket.push([`${method} ${path} HTTP/1.1`, ...headerLines, "", payload].join("\r\n"));
  await responseFinished;
  const response = Buffer.concat(chunks);
  const separator = response.indexOf("\r\n\r\n");
  const [statusLine, ...fields] = response.subarray(0, separator).toString().split("\r\n");
  const status = Number(statusLine.split(" ")[1]);
  const responseHeaders = new Headers();
  for (const field of fields) {
    const colon = field.indexOf(":");
    responseHeaders.append(field.slice(0, colon), field.slice(colon + 1).trim());
  }
  const responseBody = response.subarray(separator + 4);
  return new Response(responseBody.length ? responseBody : null, { status, headers: responseHeaders });
}

module.exports = request;
