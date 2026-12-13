const http = require("node:http");
const crypto = require("node:crypto");

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function computeAcceptKey(clientKey) {
  return crypto.createHash("sha1").update(String(clientKey).trim() + WS_GUID).digest("base64");
}

function encodeFrame(text, opcode = 0x1) {
  const payload = Buffer.isBuffer(text) ? text : Buffer.from(String(text), "utf8");
  const len = payload.length;
  let header;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }

  return Buffer.concat([header, payload]);
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const byte0 = buffer[offset];
    const byte1 = buffer[offset + 1];
    const opcode = byte0 & 0x0f;
    const masked = (byte1 & 0x80) !== 0;
    let payloadLen = byte1 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload = buffer.subarray(cursor + maskLen, cursor + maskLen + payloadLen);
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }

    frames.push({ opcode, payload });
    offset = cursor + maskLen + payloadLen;
  }

  return { frames, remaining: buffer.subarray(offset) };
}

const UI_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NanoWS — RFC 6455 WebSocket & Pub/Sub Broker</title>
  <style>
    :root { --bg: #0f172a; --card: #1e293b; --accent: #ec4899; --ok: #10b981; --text: #f8fafc; --muted: #94a3b8; }
    * { box-sizing: border-box; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    body { margin: 0; background: var(--bg); color: var(--text); padding: 20px; max-width: 960px; margin-inline: auto; }
    header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; }
    h1 { margin: 0; font-size: 1.25rem; color: var(--accent); }
    .card { background: var(--card); border: 1px solid #334155; border-radius: 12px; padding: 14px; margin-bottom: 14px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    input, button { padding: 9px 12px; border-radius: 8px; border: 1px solid #334155; background: #020617; color: var(--text); font-size: 0.85rem; }
    input { flex: 1; min-width: 160px; }
    button { background: var(--accent); color: #fdf2f8; font-weight: 700; border: none; cursor: pointer; }
    button.sec { background: #334155; color: var(--text); }
    #log { background: #020617; padding: 12px; border-radius: 8px; height: 280px; overflow-y: auto; font-size: 0.8rem; }
    .msg { padding: 4px 0; border-bottom: 1px solid #1e293b; }
    .tag { color: var(--ok); font-weight: 700; }
  </style>
</head>
<body>
  <header>
    <h1>NanoWS Pub/Sub Broker</h1>
    <span id="status" style="font-size:0.8rem;color:var(--ok);">Connecting...</span>
  </header>
  <div class="card">
    <div class="row">
      <input id="roomInput" value="nairobi-dev" placeholder="Topic / Room" />
      <button class="sec" onclick="joinRoom()">Subscribe Topic</button>
    </div>
    <div class="row">
      <input id="msgInput" placeholder="Type message or JSON payload..." onkeydown="if(event.key==='Enter')sendMsg()" />
      <button onclick="sendMsg()">Publish</button>
    </div>
    <div id="log"></div>
  </div>
  <script>
    const log = document.getElementById("log");
    const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host);
    function append(html) {
      const div = document.createElement("div");
      div.className = "msg";
      div.innerHTML = html;
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    }
    ws.onopen = () => {
      document.getElementById("status").textContent = "Connected (RFC 6455)";
      joinRoom();
    };
    ws.onclose = () => { document.getElementById("status").textContent = "Disconnected"; };
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data);
      append('<span class="tag">[' + data.topic + ']</span> ' + data.text + ' <span style="color:#64748b;">(' + data.ts + ')</span>');
    };
    function joinRoom() {
      const topic = document.getElementById("roomInput").value.trim() || "general";
      ws.send(JSON.stringify({ action: "subscribe", topic }));
    }
    function sendMsg() {
      const topic = document.getElementById("roomInput").value.trim() || "general";
      const input = document.getElementById("msgInput");
      if (!input.value.trim()) return;
      ws.send(JSON.stringify({ action: "publish", topic, text: input.value.trim() }));
      input.value = "";
    }
  </script>
</body>
</html>`;

function createWebSocketServer() {
  const clients = new Set();
  const topics = new Map();

  function subscribe(client, topic) {
    client.topics.add(topic);
    if (!topics.has(topic)) topics.set(topic, new Set());
    topics.get(topic).add(client);
  }

  function unsubscribeAll(client) {
    for (const topic of client.topics) {
      const set = topics.get(topic);
      if (set) {
        set.delete(client);
        if (set.size === 0) topics.delete(topic);
      }
    }
    client.topics.clear();
  }

  function publish(topic, text) {
    const subs = topics.get(topic);
    if (!subs) return 0;
    const frame = encodeFrame(JSON.stringify({ topic, text, ts: new Date().toISOString().slice(11, 19) }));
    let delivered = 0;
    for (const client of subs) {
      if (!client.socket.destroyed) {
        client.socket.write(frame);
        delivered++;
      }
    }
    return delivered;
  }

  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(UI_HTML);
    }
    if (req.method === "GET" && req.url === "/_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(
        JSON.stringify({
          connectedClients: clients.size,
          topics: Object.fromEntries([...topics.entries()].map(([k, v]) => [k, v.size]))
        })
      );
    }
    res.writeHead(404);
    res.end("Not found");
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) return socket.destroy();

    const accept = computeAcceptKey(key);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const client = { id: crypto.randomUUID().slice(0, 8), socket, topics: new Set(), buf: Buffer.alloc(0) };
    clients.add(client);
    subscribe(client, "general");

    socket.on("data", (chunk) => {
      client.buf = Buffer.concat([client.buf, chunk]);
      const { frames, remaining } = decodeFrames(client.buf);
      client.buf = remaining;

      for (const frame of frames) {
        if (frame.opcode === 0x8) {
          socket.write(encodeFrame(Buffer.alloc(0), 0x8));
          socket.end();
          return;
        }
        if (frame.opcode === 0x9) {
          socket.write(encodeFrame(frame.payload, 0xa));
          continue;
        }
        if (frame.opcode === 0x1) {
          try {
            const msg = JSON.parse(frame.payload.toString("utf8"));
            if (msg.action === "subscribe" && msg.topic) {
              subscribe(client, String(msg.topic));
              socket.write(encodeFrame(JSON.stringify({ topic: "system", text: `Subscribed to #${msg.topic}`, ts: new Date().toISOString().slice(11, 19) })));
            } else if (msg.action === "publish" && msg.topic) {
              publish(String(msg.topic), String(msg.text || ""));
            }
          } catch {
            publish("general", frame.payload.toString("utf8"));
          }
        }
      }
    });

    const cleanup = () => {
      unsubscribeAll(client);
      clients.delete(client);
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  });

  return { server, clients, topics, publish };
}

module.exports = { createWebSocketServer, computeAcceptKey, encodeFrame, decodeFrames };
