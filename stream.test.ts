import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { Calls } from "./call.ts";
import { connect } from "./stream.ts";
test(
  "local WebSockets deliver the greeting and close on hangup",
  { timeout: 5000 },
  async (t) => {
    const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    t.after(() => {
      for (const c of server.clients) c.terminate();
      server.close();
    });
    await once(server, "listening");
    const address = server.address();
    if (typeof address !== "object" || !address) throw Error();
    const url = "ws://127.0.0.1:" + address.port;
    const calls = new Calls(
      "key",
      async () => "CA4",
      async () => {},
    );
    await calls.start("key", { confirm: true });
    t.after(() => calls.stop());
    server.once("connection", (ws) =>
      connect(ws, calls, calls.path!, () => new WebSocket(url)),
    );
    const phone = new WebSocket(url);
    await once(phone, "open");
    const pending = once(server, "connection");
    phone.send(
      JSON.stringify({
        event: "start",
        start: { callSid: "CA4", streamSid: "M4" },
      }),
    );
    const [ai] = await pending;
    const [config] = await once(ai, "message");
    assert.equal(JSON.parse(config.toString()).type, "session.update");
    ai.send(JSON.stringify({ type: "session.updated" }));
    const [reply] = await once(ai, "message");
    assert.equal(JSON.parse(reply.toString()).type, "response.create");
    ai.send(
      JSON.stringify({
        type: "response.output_audio.delta",
        item_id: "i",
        delta: "AQID",
      }),
    );
    const [audio] = await once(phone, "message");
    assert.equal(JSON.parse(audio.toString()).media.payload, "AQID");
    phone.close();
    await once(ai, "close");
    assert.equal(calls.status, "Ended");
  },
);
import { EventEmitter } from "node:events";
import { checkRealtime } from "./stream.ts";
test("preflight identifies credit errors and never requests generated audio", async () => {
  for (const exhausted of [true, false]) {
    const socket = Object.assign(new EventEmitter(), {
      close() {},
      send() {
        assert.fail("unexpected generation");
      },
    });
    const result = checkRealtime(() => socket as unknown as WebSocket);
    socket.emit(
      "message",
      JSON.stringify(
        exhausted
          ? { type: "error", error: { code: "credit_balance_exhausted" } }
          : { type: "session.created" },
      ),
    );
    assert.equal(
      await result,
      exhausted
        ? "OpenAI API credits exhausted. Add credits before retrying."
        : undefined,
    );
  }
});
