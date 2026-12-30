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
async function dialed(
  t: test.TestContext,
  consent = true,
  selected = "gpt-realtime-2.1-mini",
) {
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
  calls.journal = db.begin(
    db.create("Demo").id,
    "phone",
    consent,
    {
      fields: { name: "Olive Example" },
      introduce: true,
      scrub: (s: string) => s,
    },
    false,
    selected,
  );
  const log = calls.journal;
  const starting = calls.start("key", { confirm: true });
  t.after(() => calls.stop());
  ai.emit("open");
  ai.emit(
    "message",
    JSON.stringify({
      type: "session.updated",
      session: {
        model: selected,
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

test("Live validates instructions before dialing, streams PCMU and records only played speech", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "live-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new History(root, randomBytes(32)),
    id = db.create("Demo").id;
  db.note(id, "Ask about H123");
  const sent: any[] = [],
    played: any[] = [];
  const ws = Object.assign(new EventEmitter(), {
    send(s: string) {
      sent.push(JSON.parse(s));
    },
    close() {},
  });
  const calls: Calls = new Calls(
    "key",
    async () => "CA",
    async () => {},
    () => prepareVoice(() => ws as unknown as WebSocket, calls),
  );
  calls.journal = db.begin(id, "phone", true, undefined, false, "gpt-live-1.2");
  t.after(() => calls.stop());
  const ready = calls.start("key", { confirm: true });
  ws.emit("open");
  assert.equal(sent[0].type, "session.start");
  assert.match(sent[0].session.instructions, /H123/);
  const emit = (e: any) => ws.emit("message", JSON.stringify(e));
  emit({
    type: "session.started",
    session: { ...sent[0].session, status: "active" },
  });
  assert.equal(await ready, 201);
  const bridge = calls.prepared!("M", (e) => played.push(e));
  emit({ type: "error", error: { code: "moderation_blocked" } });
  assert.ok(calls.path);
  assert.ok(calls.journal?.call.gaps.length);
  bridge.phone({ event: "media", media: { payload: "AA==" } });
  assert.equal(sent.at(-1).type, "session.input_audio.append");
  emit({
    type: "session.input_transcript.delta",
    delta: "Hello",
    start_ms: 0,
    end_ms: 40,
  });
  emit({
    type: "session.output_audio.delta",
    delta: Buffer.alloc(800).toString("base64"),
  });
  emit({
    type: "session.output_transcript.delta",
    delta: "Hi",
    start_ms: 40,
    end_ms: 100,
  });
  bridge.phone(played.at(-1));
  emit({
    type: "session.output_audio.delta",
    delta: Buffer.alloc(640).toString("base64"),
  });
  emit({
    type: "session.output_transcript.delta",
    delta: "unheard",
    start_ms: 100,
    end_ms: 180,
  });
  await calls.stop();
  const call = db.get(id).calls[0];
  assert.deepEqual(
    call.turns.map((x) => x.text),
    ["Hello", "Hi"],
  );
  assert.ok(call.gaps.length);
  assert.ok(call.estimate.openai !== null);
});

test("a mismatched Live acknowledgement stops before dialing without fallback", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "mismatch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new History(root, randomBytes(32));
  let request: any,
    attempts = 0;
  const ws = Object.assign(new EventEmitter(), {
    send(raw: string) {
      request = JSON.parse(raw);
    },
    close() {},
  });
  const calls: Calls = new Calls(
    "key",
    async () => {
      attempts++;
      return "CA";
    },
    async () => {},
    () => prepareVoice(() => ws as unknown as WebSocket, calls),
  );
  calls.journal = db.begin(
    db.create("mismatch").id,
    "phone",
    true,
    undefined,
    false,
    "gpt-live-1.2",
  );
  const ready = calls.start("key", { confirm: true });
  ws.emit("open");
  ws.emit(
    "message",
    JSON.stringify({
      type: "session.started",
      session: {
        ...request.session,
        status: "active",
        instructions: "missing",
      },
    }),
  );
  assert.equal(await ready, 503);
  assert.equal(attempts, 0);
  assert.equal(calls.path, undefined);
});

test("full Realtime uses the selected session and still waits for a person", async (t) => {
  const { calls, path, attach, greetings, log } = await dialed(
    t,
    true,
    "gpt-realtime-2.1",
  );
  assert.equal(log.call.model, "gpt-realtime-2.1");
  attach();
  assert.equal(greetings(), 0);
  calls.answered(path, "CA", "human");
  assert.equal(greetings(), 1);
  await calls.stop();
});

test("Live stops paid calls on rejected appends, invalid requests, unknown errors and repeated interruptions", async (t) => {
  for (const kind of ["append", "request", "unknown", "repeated"]) {
    const root = mkdtempSync(join(tmpdir(), "live-errors-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const db = new History(root, randomBytes(32)),
      sent: any[] = [];
    const ws = Object.assign(new EventEmitter(), {
      send(s: string) {
        sent.push(JSON.parse(s));
      },
      close() {},
    });
    let hangups = 0;
    const calls: Calls = new Calls(
      "key",
      async () => "CA",
      async () => {
        hangups++;
      },
      () => prepareVoice(() => ws as unknown as WebSocket, calls),
    );
    t.after(() => calls.stop());
    calls.journal = db.begin(
      db.create("Demo").id,
      "phone",
      true,
      undefined,
      false,
      "gpt-live-1.2",
    );
    const ready = calls.start("key", { confirm: true });
    ws.emit("open");
    const emit = (event: any) => ws.emit("message", JSON.stringify(event));
    emit({
      type: "session.started",
      session: { ...sent[0].session, status: "active" },
    });
    assert.equal(await ready, 201);
    const attempt = calls.journal.call;
    const bridge = calls.prepared!("M", () => {});
    for (let i = 0; i < 2; i++)
      bridge.phone({ event: "media", media: { payload: "AA==" } });
    assert.ok(sent[1].event_id);
    assert.notEqual(sent[1].event_id, sent[2].event_id);
    const error =
      kind === "append"
        ? { code: "moderation_blocked", client_event_id: sent[1].event_id }
        : kind === "request"
          ? { type: "invalid_request_error" }
          : kind === "unknown"
            ? { code: "unrecognized" }
            : { code: "moderation_blocked" };
    if (kind === "repeated") {
      for (let i = 0; i < 2; i++) emit({ type: "error", error });
      assert.ok(calls.path);
    }
    emit({ type: "error", error });
    await setImmediate();
    assert.equal(hangups, 1);
    assert.ok(attempt.gaps.length);
    assert.equal(calls.path, undefined);
  }
});
