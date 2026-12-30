import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setImmediate, setTimeout } from "node:timers/promises";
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
    let opened = false;
    void pending.then(() => (opened = true));
    phone.send(
      JSON.stringify({
        event: "start",
        start: { callSid: "CA4", streamSid: "M4" },
      }),
    );
    while (calls.status !== "Connected") await setImmediate();
    phone.send(JSON.stringify({ event: "media", media: { payload: "AQID" } }));
    await setTimeout(50);
    assert.equal(opened, false, "no voice session before a person answers");
    calls.answered(calls.path!, "CA4", "human");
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
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History } from "./history.ts";
import { checkRealtime, prepareVoice } from "./stream.ts";

// The production path: a verified session is ready before Twilio dials, with
// the approved-name greeting enabled.
async function dialed(t: test.TestContext, consent = true) {
  const root = mkdtempSync(join(tmpdir(), "screen-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new History(root, randomBytes(32));
  let hangups = 0;
  const socket = () =>
    Object.assign(new EventEmitter(), {
      sent: [] as any[],
      send(raw: string) {
        this.sent.push(JSON.parse(raw));
      },
      close() {},
    });
  const ai = socket(),
    phone = socket();
  const calls: Calls = new Calls(
    "key",
    async () => "CA",
    async () => {
      hangups++;
    },
    () => prepareVoice(() => ai as unknown as WebSocket, calls),
  );
  calls.journal = db.begin(db.create("Demo").id, "phone", consent, {
    fields: { name: "Olive Example" },
    introduce: true,
    scrub: (s: string) => s,
  });
  const log = calls.journal;
  const starting = calls.start("key", { confirm: true });
  t.after(() => calls.stop());
  ai.emit("open");
  ai.emit(
    "message",
    JSON.stringify({
      type: "session.updated",
      session: {
        model: "gpt-realtime-mini",
        instructions: ai.sent[0].session.instructions,
      },
    }),
  );
  assert.equal(await starting, 201);
  const path = calls.path!;
  connect(phone as unknown as WebSocket, calls, path, () =>
    assert.fail("the verified session must be reused"),
  );
  const attach = () =>
    phone.emit(
      "message",
      JSON.stringify({
        event: "start",
        start: { callSid: "CA", streamSid: "M" },
      }),
    );
  const greetings = () =>
    ai.sent.filter((x) => x.type === "response.create").length;
  return {
    calls,
    path,
    log,
    phone,
    attach,
    greetings,
    hangups: () => hangups,
  };
}
test("the approved-name greeting waits for a delayed human verdict", async (t) => {
  for (const consent of [true, false]) {
    const { calls, path, log, phone, attach, greetings } = await dialed(
      t,
      consent,
    );
    attach();
    assert.equal(calls.status, "Connected");
    assert.equal(greetings(), 0);
    calls.answered(path, "CA", "human");
    calls.answered(path, "CA", "human");
    assert.equal(greetings(), 1);
    assert.equal(phone.sent.length, 0);
    assert.equal(log.call.answer, "human");
    await calls.stop();
  }
});
test("a human verdict that beats the stream still releases the greeting", async (t) => {
  const { calls, path, attach, greetings } = await dialed(t);
  calls.answered(path, "CA", "human");
  assert.equal(greetings(), 0);
  attach();
  assert.equal(greetings(), 1);
});
test("voicemail, an unknown answer or no verdict ends the call unspoken", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const verdict of ["machine_start", "unknown", undefined]) {
    const { calls, path, phone, attach, greetings, hangups } = await dialed(t);
    attach();
    if (verdict) calls.answered(path, "CA", verdict);
    else {
      t.mock.timers.tick(14000);
      assert.equal(calls.status, "Connected");
      t.mock.timers.tick(1000);
    }
    await setImmediate();
    assert.equal(calls.path, undefined, String(verdict));
    assert.equal(hangups(), 1);
    calls.answered(path, "CA", "human");
    assert.equal(greetings(), 0);
    assert.equal(phone.sent.length, 0);
  }
});
test("a hangup while waiting for the verdict ends the attempt", async (t) => {
  const { calls, phone, attach, greetings } = await dialed(t);
  attach();
  phone.emit("message", JSON.stringify({ event: "stop" }));
  await setImmediate();
  assert.equal(calls.path, undefined);
  assert.equal(greetings(), 0);
});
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

test("a failed connection checkpoint hangs up once and clears the session", async (t) => {
  const { calls, path, log, phone, attach, greetings, hangups } =
    await dialed(t);
  // An unrelated stream is refused without disturbing the pending call.
  phone.emit(
    "message",
    JSON.stringify({ event: "start", start: { callSid: "OTHER" } }),
  );
  assert.equal(calls.path, path);
  assert.equal(calls.status, "Dialing");
  assert.equal(hangups(), 0);
  log.checkpoint = () => {
    throw Error("disk full");
  };
  attach();
  phone.emit("close");
  await setImmediate();
  assert.equal(hangups(), 1);
  assert.equal(calls.sid, undefined);
  assert.equal(calls.path, undefined);
  assert.equal(calls.journal, undefined);
  assert.equal(calls.prepared, undefined);
  assert.notEqual(calls.status, "Connected");
  assert.equal(greetings(), 0);
});
