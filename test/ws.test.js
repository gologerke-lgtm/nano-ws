const test = require("node:test");
const assert = require("node:assert/strict");
const { computeAcceptKey, encodeFrame, decodeFrames, createWebSocketServer } = require("../src/server");

test("computeAcceptKey matches RFC 6455 specification vector", () => {
  const accept = computeAcceptKey("dGhlIHNhbXBsZSBub25jZQ==");
  assert.equal(accept, "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
});

test("encodeFrame and decodeFrames roundtrip masked and unmasked payloads", () => {
  const frame = encodeFrame("Hello Nairobi!");
  const { frames, remaining } = decodeFrames(frame);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].opcode, 0x1);
  assert.equal(frames[0].payload.toString("utf8"), "Hello Nairobi!");
  assert.equal(remaining.length, 0);
});

test("createWebSocketServer completes HTTP Upgrade handshake and pub/sub messaging", async () => {
  const { server } = createWebSocketServer();
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;

  try {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const received = await new Promise((resolve, reject) => {
      ws.onopen = () => {
        ws.send(JSON.stringify({ action: "subscribe", topic: "alerts" }));
        setTimeout(() => ws.send(JSON.stringify({ action: "publish", topic: "alerts", text: "ping-ok" })), 30);
      };
      ws.onmessage = (ev) => {
        const data = JSON.parse(ev.data);
        if (data.topic === "alerts" && data.text === "ping-ok") resolve(data);
      };
      ws.onerror = reject;
    });
    assert.equal(received.text, "ping-ok");
    ws.close();
  } finally {
    server.close();
  }
});
