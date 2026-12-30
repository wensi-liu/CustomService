import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { Calls, bridge, seconds } from "./call.ts";

test("unauthorized, changed destination and unconfirmed requests cannot dial", async () => {
  const calls = new Calls(
    "owner",
    async () => {
      assert.fail("dialed");
    },
    async () => {},
  );
  assert.equal(await calls.start("", { confirm: true }), 401);
  assert.equal(await calls.start("owner", { confirm: true, to: "other" }), 400);
  assert.equal(await calls.start("owner", {}), 400);
});
test("one paid attempt, private stream, stop and timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let count = 0,
    ended = 0;
  const calls = new Calls(
    "owner",
    async () => {
      count++;
      return "CA1";
    },
    async () => {
      ended++;
    },
  );
  const start = () => calls.start("owner", { confirm: true });
  const first = start();
  assert.equal(await start(), 409);
  assert.equal(await first, 201);
  assert.equal(count, 1);
  assert.equal(calls.attach("wrong", "CA1"), false);
  assert.equal(calls.attach(calls.path!, "CA1"), true);
  assert.equal(calls.attach(calls.path!, "CA1"), false);
  await calls.stop();
  assert.equal(ended, 1);
  await start();
  t.mock.timers.tick(300000);
  assert.equal(ended, 2);
});
test("the duration cap names the limit it hit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = new Calls(
    "owner",
    async () => "CA9",
    async () => {},
  );
  await calls.start("owner", { confirm: true });
  calls.attach(calls.path!, "CA9");
  t.mock.timers.tick(seconds * 1000);
  await setImmediate();
  assert.equal(calls.path, undefined);
  assert.match(calls.status, /limit/i);
  assert.match(calls.status, new RegExp(String(seconds / 60)));
});
test("audio passes both ways, interruption clears playback and truncates at last mark", () => {
  const ai: any[] = [],
    phone: any[] = [];
  const b = bridge(
    "M1",
    (x) => ai.push(x),
    (x) => phone.push(x),
  );
  assert.equal(ai[0].session.audio.input.format.type, "audio/pcmu");
  b.phone({ event: "media", media: { payload: "AQID" } });
  assert.equal(ai.at(-1).audio, "AQID");
  b.ai({
    type: "response.output_audio.delta",
    item_id: "A",
    delta: Buffer.alloc(800).toString("base64"),
  });
  assert.equal(phone[0].event, "media");
  b.phone(phone[1]);
  b.ai({ type: "response.output_audio.delta", item_id: "A", delta: "AQID" });
  b.ai({ type: "input_audio_buffer.speech_started" });
  assert.equal(phone.at(-1).event, "clear");
  assert.equal(ai.at(-1).audio_end_ms, 100);
});
test("completed callback ends only the matching attempt without another hangup", async () => {
  const calls = new Calls(
    "owner",
    async () => "CA3",
    async () => assert.fail("already ended"),
  );
  await calls.start("owner", { confirm: true });
  try {
    calls.completed("/other", "CA3", "busy");
    assert.ok(calls.path);
    calls.completed(calls.path!, "CA3", "no-answer");
    assert.equal(calls.status, "no-answer");
    assert.equal(calls.path, undefined);
  } finally {
    clearTimeout(calls.timer);
  }
});
test("a completed phone leg without a stream is not a successful connection", async () => {
  const calls = new Calls(
    "owner",
    async () => "CA5",
    async () => {},
  );
  await calls.start("owner", { confirm: true });
  calls.completed(calls.path!, "CA5", "completed");
  assert.match(calls.status, /audio never connected/i);
});
test("exhausted credit blocks dialing and explains how to recover", async () => {
  let count = 0;
  const calls = new Calls(
    "owner",
    async () => {
      count++;
      return "CA1";
    },
    async () => {},
    async () => "OpenAI API credits exhausted. Add credits before retrying.",
  );
  const code = await calls.start("owner", { confirm: true });
  clearTimeout(calls.timer);
  assert.equal(count, 0);
  assert.equal(code, 503);
  assert.match(calls.status, /credits exhausted/);
  assert.equal(calls.path, undefined);
});
