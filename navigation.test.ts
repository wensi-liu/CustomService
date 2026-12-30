import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { History } from "./history.ts";
import { navigationBridge } from "./navigation.ts";

function setup(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "nav-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new History(root, randomBytes(32)),
    c = db.create("Test");
  db.note(c.id, "PRIVATE-CONTEXT");
  const log = db.begin(c.id, "phone", true);
  const ai: any[] = [],
    phone: any[] = [],
    stops: string[] = [];
  const b = navigationBridge(
    "MZ",
    (x) => ai.push(x),
    (x) => phone.push(x),
    log,
    (r) => stops.push(r),
  );
  const answer = (id: string, transcript: string) => {
    b.ai({
      type: "response.output_audio.delta",
      response_id: id,
      delta: "AA==",
    });
    b.ai({
      type: "response.done",
      response: {
        id,
        status: "completed",
        output: [{ type: "message", content: [{ type: "audio", transcript }] }],
        usage: { input_tokens: 5, output_tokens: 2 },
      },
    });
  };
  return { db, log, ai, phone, stops, b, answer };
}
test("navigation streams audio to Mini without case context and waits for confirmed playback", (t) => {
  const { db, log, ai, phone, stops, b, answer } = setup(t);
  assert.doesNotMatch(JSON.stringify(ai), /PRIVATE-CONTEXT/);
  b.ai({
    type: "session.updated",
    session: { model: "gpt-realtime-2.1-mini" },
  });
  b.phone({ event: "media", media: { payload: "AA==" } });
  assert.equal(ai.at(-1).type, "input_audio_buffer.append");
  b.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "in",
    transcript: "Welcome. We offer ID cards. How can we direct your call?",
  });
  assert.equal(phone.length, 0);
  answer("a", "Representative.");
  assert.equal(phone[0].event, "media");
  assert.equal(log.call.turns.length, 1);
  b.phone({ event: "mark", mark: phone[1].mark });
  answer("b", "Claims.");
  b.phone({ event: "mark", mark: phone[3].mark });
  b.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "transfer",
    transcript:
      "Connecting you now. After speaking with the representative, please stay on the line to complete a brief survey.",
  });
  assert.equal(stops.length, 0);
  assert.equal(ai.filter((x) => x.type === "response.create").length, 1);
  b.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "agent",
    transcript: "Hi, this is Jordan. How may I help you?",
  });
  answer("c", "Stop.");
  assert.equal(phone.length, 4);
  assert.equal(stops.length, 1);
  log.finish(stops[0]);
  assert.equal(db.get(log.c.id).calls[0].turns.length, 5);
  assert.equal(log.call.usage.responses, 3);
  assert.doesNotMatch(db.get(log.c.id).context, /Representative/);
});
test("no audio released for private or unexpected replies, model mismatch or repetition", (t) => {
  for (const text of [
    "Hello, I'm an AI assistant testing phone navigation. Thank you. Goodbye.",
    "I'm the member.",
    "My ID is 123.",
    "I accept.",
    "Call me.",
    "",
  ]) {
    const { b, phone, stops, answer } = setup(t);
    b.ai({
      type: "session.updated",
      session: { model: "gpt-realtime-2.1-mini" },
    });
    answer("a", text);
    assert.equal(phone.length, 0);
    assert.equal(stops.length, 1);
  }
  const { b, stops, answer, phone } = setup(t);
  b.ai({ type: "session.updated", session: { model: "gpt-realtime-2.1" } });
  answer("a", "Claims.");
  assert.equal(phone.length, 0);
  assert.equal(stops.length, 1);
  const repeat = setup(t);
  repeat.b.ai({
    type: "session.updated",
    session: { model: "gpt-realtime-2.1-mini" },
  });
  repeat.answer("a", "Representative.");
  repeat.b.phone({ event: "mark", mark: repeat.phone[1].mark });
  repeat.answer("b", "Representative.");
  assert.equal(repeat.phone.length, 2);
  assert.equal(repeat.stops.length, 1);
});

import { oneNavigation } from "./navigation.ts";
import { Calls } from "./call.ts";
test("a single local approval authorizes one isolated attempt and never retries", async (t) => {
  const { db } = setup(t);
  let attempts = 0;
  const calls = new Calls(
    "owner",
    async () => {
      attempts++;
      return "CA";
    },
    async () => {},
  );
  const run = oneNavigation(db, calls);
  assert.equal(await run("owner", {}), 403);
  assert.equal(await run("other", { confirm: "Aetna navigation only" }), 403);
  assert.equal(
    await run("owner", { confirm: "Aetna navigation only", to: "somewhere" }),
    403,
  );
  assert.equal(attempts, 0);
  assert.equal(await run("owner", { confirm: "Aetna navigation only" }), 201);
  assert.deepEqual(calls.journal!.identity, {});
  assert.equal(calls.journal!.call.navigationModel, "gpt-realtime-2.1-mini");
  await calls.stop();
  assert.equal(await run("owner", { confirm: "Aetna navigation only" }), 409);
  assert.equal(attempts, 1);
});
test("a machine verdict never ends navigation, in the menu or after a transfer", async (t) => {
  const { db } = setup(t);
  let hangups = 0;
  const calls = new Calls(
    "owner",
    async () => "CA",
    async () => {
      hangups++;
    },
  );
  await oneNavigation(db, calls)("owner", { confirm: "Aetna navigation only" });
  const path = calls.path!,
    log = calls.journal!;
  assert.equal(calls.screened, false);
  assert.ok(calls.attach(path, "CA"));
  const phone: any[] = [];
  const b = navigationBridge(
    "MZ",
    () => {},
    (x) => phone.push(x),
    log,
    (reason) => void calls.stop(reason),
  );
  b.ai({
    type: "session.updated",
    session: { model: "gpt-realtime-2.1-mini" },
  });
  calls.answered(path, "CA", "machine_start");
  assert.equal(calls.status, "Connected");
  b.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "transfer",
    transcript: "Connecting you now.",
  });
  calls.answered(path, "CA", "machine_start");
  assert.equal(calls.status, "Connected");
  assert.equal(hangups, 0);
  assert.equal(log.call.answer, "machine");
  // Speech stays disabled after the transfer regardless of the verdict.
  b.ai({
    type: "response.output_audio.delta",
    response_id: "r",
    delta: "AA==",
  });
  b.ai({
    type: "response.done",
    response: {
      id: "r",
      status: "completed",
      output: [{ content: [{ transcript: "Claims." }] }],
    },
  });
  assert.equal(phone.length, 0);
  await calls.stop();
  assert.equal(hangups, 1);
});
test("wait through a paused greeting and persist the next prompt before requesting a decision", (t) => {
  const { b, ai, phone, answer, log, stops } = setup(t);
  b.ai({
    type: "session.updated",
    session: { model: "gpt-realtime-2.1-mini" },
  });
  assert.equal(ai[0].session.audio.input.turn_detection.create_response, false);
  const chunk = (id: string, text: string) => {
    b.ai({ type: "input_audio_buffer.speech_started", item_id: id });
    b.ai({ type: "input_audio_buffer.committed", item_id: id });
    const n = ai.length;
    b.ai({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: id,
      transcript: text,
    });
    assert.equal(log.call.turns.at(-1)?.text, text);
    assert.equal(ai.length, n + 1);
    assert.equal(ai.at(-1).type, "response.create");
  };
  chunk("a", "Welcome. I'm your virtual assistant.");
  answer("one", "Wait.");
  assert.equal(phone.length, 0);
  chunk("b", "Are you a member or provider?");
  answer("two", "Representative.");
  b.phone({ event: "mark", mark: phone[1].mark });
  chunk("c", "Please state your reason for calling.");
  answer("three", "Representative.");
  assert.match(stops[0], /Repeated/);
  assert.equal(log.call.turns.length, 4);
});
