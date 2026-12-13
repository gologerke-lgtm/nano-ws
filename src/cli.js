#!/usr/bin/env node
const { createWebSocketServer } = require("./server");

const port = Number(process.env.PORT || 5400);
const { server } = createWebSocketServer();
server.listen(port, () => console.log(`NanoWS RFC 6455 Broker running on http://localhost:${port}`));
