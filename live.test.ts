import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { History } from "./history.ts";
import { liveBridge } from "./live.ts";
function setup(t: test.TestContext) {
  const root = mkdtempSync(join(tmpdir(), "live-events-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new History(root, randomBytes(32)),
    id = db.create("Demo").id;
  const log = db.begin(id, "phone", true, undefined, false, "gpt-live-1.2");
  log.call.liveStarted = Date.now();
  const events: any[] = [];
  const b = liveBridge(
    () => {},
    (e) => events.push(e),
    log,
    (s) => assert.fail(s),
  );
  const audio = (ms: number, sample = 0) => {
    b.ai({
      type: "session.output_audio.delta",
      delta: Buffer.alloc(ms * 8, sample).toString("base64"),
    });
    return events.at(-1);
  };
  const say = (side: string, delta: string, start: number, end: number) =>
    b.ai({
      type: "session." + side + "_transcript.delta",
      delta,
      start_ms: start,
      end_ms: end,
    });
  const finish = () => {
    b.close();
    log.finish("Ended");
    return db.get(id);
  };
  return { b, events, log, audio, say, finish };
}
test("untimed PCMU, late playback and overlapping acknowledgements preserve speaker sentences and order", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { b, say, audio, finish } = setup(t);
  const mark = audio(800);
  say("output", "What reference?", 0, 200);
  say("input", "Your reference number is ", 250, 380);
  say("output", "Mm-hmm", 400, 500);
  say("input", "H123", 520, 770);
  t.mock.timers.tick(11000);
  b.phone(mark);
  const x = finish().calls[0];
  assert.equal(x.turns[0].speaker, "Assistant");
  assert.equal(
    x.turns.find((v) => v.speaker === "Billing")?.text,
    "Your reference number is H123",
  );
  assert.equal(x.followUp?.reference, "H123");
});
test("neither a timer nor an overlapping speaker exposes private digit fragments", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { say, finish, log } = setup(t);
  say("input", "account number is 1234", 0, 300);
  t.mock.timers.tick(11000);
  say("input", " 56789", 310, 420);
  t.mock.timers.tick(11000);
  assert.doesNotMatch(JSON.stringify(log.call.turns), /56789/);
  assert.doesNotMatch(JSON.stringify(finish()), /56789/);
});
test("unacknowledged PCMU silence alone creates no speech gap", (t) => {
  const { audio, say, finish } = setup(t);
  say("input", "Hello", 0, 10);
  audio(1500, 255);
  audio(20, 127);
  assert.deepEqual(finish().calls[0].gaps, []);
});
test("a caller interrupt clears queued speech and returned marks never credit discarded audio", (t) => {
  const { audio, b, events, say, finish } = setup(t);
  const mark = audio(500);
  say("output", "unplayed", 0, 500);
  for (let i = 0; i < 30; i++)
    b.phone({
      event: "media",
      media: { payload: Buffer.alloc(160, 0).toString("base64") },
    });
  assert.equal(events.filter((e) => e.event === "clear").length, 1);
  b.phone(mark);
  const next = audio(250);
  say("output", "resumed", 500, 750);
  b.phone(next);
  const x = finish().calls[0];
  assert.deepEqual(
    x.turns.map((v) => v.text),
    ["resumed"],
  );
  assert.ok(x.gaps.length);
});

test("a delayed mark can insert a question before an already saved reply", (t) => {
  const { audio, b, say, finish, log } = setup(t);
  const mark = audio(500);
  say("output", "Which form?", 0, 400);
  say("input", "The blue one", 500, 750);
  say("input", "Anything else?", 2000, 2400);
  assert.equal(log.call.turns[0].text, "The blue one");
  b.phone(mark);
  assert.deepEqual(
    finish().calls[0].turns.map((x) => x.text),
    ["Which form?", "The blue one", "Anything else?"],
  );
});
test("moderation clears outstanding speech, ignores echoed marks and permits the next reply", (t) => {
  const { audio, b, say, finish, events } = setup(t);
  const mark = audio(500);
  say("output", "discard", 0, 500);
  b.ai({ type: "error", error: { code: "moderation_blocked" } });
  assert.equal(events.at(-1).event, "clear");
  b.phone(mark);
  b.phone(audio(200));
  say("output", "Next step", 500, 700);
  const x = finish().calls[0];
  assert.deepEqual(
    x.turns.map((v) => v.text),
    ["Next step"],
  );
  assert.ok(x.gaps.some((g) => g.includes("recoverable")));
});

test("only a corroborated output clock can confirm speech", (t) => {
  for (const silence of [true, false]) {
    const { audio, b, say, finish, log } = setup(t);
    if (silence) b.phone(audio(3000, 255));
    b.phone(audio(1000));
    say("output", "First", 3000, 4000);
    if (silence) b.phone(audio(2000, 127));
    say("output", "Second", 6000, 6500);
    b.phone(audio(500));
    say("output", "Not played", 8500, 9000);
    audio(500);
    const x = finish().calls[0];
    assert.deepEqual(
      x.turns.map((v) => [v.text, v.at - log.call.liveStarted!]),
      silence
        ? [
            ["First", 3000],
            ["Second", 6000],
          ]
        : [],
    );
    assert.ok(x.gaps.length);
  }
});
test("sparse audio cannot credit a partial acknowledgement or a silent frame", (t) => {
  const { audio, b, say, finish } = setup(t);
  b.phone(audio(500));
  say("output", "Partial", 3000, 4000);
  audio(500);
  const x = finish().calls[0];
  assert.equal(x.turns.length, 0);
  assert.ok(x.gaps.length);
  const silence = setup(t);
  silence.b.phone(silence.audio(5000, 255));
  silence.say("output", "Never spoken", 3000, 4000);
  assert.equal(silence.finish().calls[0].turns.length, 0);
});
test("private identifiers stay redacted across long pauses and overlapping speech", (t) => {
  for (const [first, last] of [
    ["account number is one two three", "four five six"],
    ["member id is", "H12345"],
    ["My account number is 1234.", "56789."],
    ["My member ID is.", "H12345."],
    ["My account number is 1234.", "Um, 56789."],
    ["My member ID is.", "H 12345."],
    ["My SSN is?", "one two three."],
    ["one two three", "four five six"],
    ["password is", "violetcloud"],
    ["one two three", "45678"],
    ["12345", "six seven eight"],
  ]) {
    const { audio, b, say, finish } = setup(t);
    say("input", first, 0, 200);
    b.phone(audio(600));
    say("output", "OK", 350, 500);
    say("input", last, 1200, 1450);
    const saved = finish();
    assert.ok(!JSON.stringify(saved).includes(last));
    assert.match(saved.context, /\[private\]|\[digits\]/);
  }
});
function sound(b: ReturnType<typeof liveBridge>, ms: number, sample = 0) {
  for (let i = 0; i < ms; i += 20)
    b.phone({
      event: "media",
      media: { payload: Buffer.alloc(160, sample).toString("base64") },
    });
}
test("a 300 ms acknowledgement preserves playback and sustained speech clears once until quiet", (t) => {
  const { audio, b, events, say, finish } = setup(t);
  const first = audio(200);
  say("output", "Still playing", 0, 200);
  sound(b, 300);
  assert.equal(events.filter((e) => e.event === "clear").length, 0);
  b.phone(first);
  sound(b, 200, 255);
  audio(800);
  sound(b, 600);
  audio(800);
  sound(b, 600);
  assert.equal(events.filter((e) => e.event === "clear").length, 1);
  sound(b, 200, 255);
  sound(b, 600);
  assert.equal(events.filter((e) => e.event === "clear").length, 2);
  assert.equal(finish().calls[0].turns[0].text, "Still playing");
});

test("a previous speech tail cannot confirm a later phrase", (t) => {
  for (const timing of ["missing", "queued", "late", "played"]) {
    const { audio, b, say, finish } = setup(t);
    b.phone(audio(3000, 255));
    b.phone(audio(1000));
    say("output", "First", 3000, 3950);
    b.phone(audio(2000, 255));
    if (timing === "queued") audio(1000);
    say("output", "Unheard", 5990, 6490);
    if (timing === "late") audio(1000);
    if (timing === "played") b.phone(audio(1000));
    const saved = finish();
    if (timing === "played") assert.match(saved.context, /Unheard/);
    else {
      assert.doesNotMatch(JSON.stringify(saved), /Unheard/);
      assert.ok(saved.calls[0].gaps.length);
    }
  }
});
test("final timing drift is allowed only for fully acknowledged speech", (t) => {
  for (const queued of [false, true]) {
    const { audio, b, say, finish } = setup(t);
    b.phone(audio(980));
    say("output", "Last", 0, 1000);
    if (queued) audio(20);
    assert.equal(finish().calls[0].turns.length, queued ? 0 : 1);
  }
});
test("brief dips preserve caller speech while a full pause resets it", (t) => {
  const { audio, b, events, finish } = setup(t);
  audio(4000);
  sound(b, 300);
  sound(b, 160, 255);
  for (let i = 0; i < 10; i++) {
    sound(b, 260);
    sound(b, 40, 255);
    assert.equal(
      events.filter((e) => e.event === "clear").length,
      i === 0 ? 0 : 1,
    );
  }
  finish();
});

test("earlier unlabelled speech cannot override a matching queued phrase", (t) => {
  const { audio, b, say, finish } = setup(t);
  b.phone(audio(500));
  b.phone(audio(500, 255));
  audio(500);
  say("output", "Queued", 1000, 1500);
  assert.equal(finish().calls[0].turns.length, 0);
});

test("a reference after a private field stays available for follow-up", (t) => {
  const { say, finish } = setup(t);
  say(
    "input",
    "I verified your account number. Reference 12345 is for this request.",
    0,
    500,
  );
  const call = finish().calls[0];
  assert.equal(call.followUp?.reference, "12345");
  assert.match(call.turns[0].text, /Reference 12345/);
});
test("a filler after punctuation cannot expose the rest of an identifier", (t) => {
  const { say, finish } = setup(t);
  say("input", "My account number is 1234.", 0, 500);
  say("input", "Um,", 1600, 1800);
  say("input", " 56789.", 3000, 3500);
  const saved = finish();
  assert.doesNotMatch(
    saved.context + " " + saved.calls[0].turns.map((x) => x.text).join(" "),
    /1234|56789/,
  );
});
test("acknowledged speech survives short quiet packets within phrases", (t) => {
  for (const dip of [20, 40]) {
    const { audio, b, say, finish } = setup(t);
    for (let i = 0; i < 4; i++) {
      b.phone(audio(180));
      b.phone(audio(dip, 255));
      b.phone(audio(220 - dip));
      say("output", " word" + i, 400 * i, 400 * i + 400);
    }
    const call = finish().calls[0];
    assert.deepEqual(call.gaps, []);
    assert.equal(call.turns[0].text, "word0 word1 word2 word3");
  }
});
test("old unlabelled speech cannot confirm an unheard phrase across silence", (t) => {
  for (const dip of [40, 300]) {
    const { audio, b, say, finish } = setup(t);
    b.phone(audio(3000, 255));
    b.phone(audio(400));
    b.phone(audio(dip, 255));
    b.phone(audio(560));
    b.phone(audio(2040 - dip, 255));
    say("output", "First", 3000, 3400);
    audio(1000);
    say("output", "Unheard", 5990, 6490);
    assert.doesNotMatch(JSON.stringify(finish()), /Unheard/);
  }
});
test("unmatched text cannot block subsequent confirmed turns until hangup", (t) => {
  const { audio, b, say, log, finish } = setup(t);
  b.phone(audio(500, 255));
  say("output", "Missing", 0, 400);
  b.phone(audio(500));
  say("output", "Confirmed", 500, 1000);
  b.phone(audio(1000, 255));
  b.phone(audio(500));
  say("output", "Next", 2000, 2500);
  assert.equal(log.call.turns[0]?.text, "Confirmed");
  assert.ok(finish().calls[0].gaps.length);
});

for (const reply of [
  "One moment, your reference number is 88421.",
  "In 30 days you will get a letter, reference number 88421.",
]) {
  test("keep the full follow-up sentence: " + reply, (t) => {
    const { say, finish } = setup(t);
    say("input", "I verified your account number. " + reply, 0, 1500);
    const saved = finish();
    assert.equal(saved.calls[0].followUp?.reference, "88421");
    assert.ok(saved.calls[0].turns[0].text.endsWith(reply));
    assert.match(saved.context, /88421/);
  });
}
for (const parts of [["It's 56789"], ["It’s", "56789"], ["It is 56 789"]]) {
  test("redact only the resumed identifier: " + parts.join(" "), (t) => {
    const { say, finish } = setup(t);
    say("input", "My account number is 1234.", 0, 500);
    parts.forEach((part, i) =>
      say(
        "input",
        part +
          (i === parts.length - 1 ? ", your reference number is 88421." : ""),
        1600 + i * 1600,
        1900 + i * 1600,
      ),
    );
    const saved = finish();
    const call = saved.calls[0];
    assert.doesNotMatch(
      saved.context + " " + call.turns.map((x) => x.text).join(" "),
      /1234|56 ?789/,
    );
    assert.equal(call.followUp?.reference, "88421");
  });
}

test("paused private fields leave no identifier or date suffix in call memory", (t) => {
  const { say, finish } = setup(t);
  say("input", "My member ID is.", 0, 300);
  say("input", "W12AB3456.", 1500, 1800);
  say("input", "DOB is.", 3000, 3300);
  say(
    "input",
    "1/5/1980. 2 claims were denied, reference number 88421.",
    4500,
    5000,
  );
  const saved = finish();
  const call = saved.calls[0];
  assert.doesNotMatch(
    saved.context + " " + call.turns.map((x) => x.text).join(" "),
    /AB3456|1980/,
  );
  assert.match(saved.context, /2 claims were denied/);
  assert.equal(call.followUp?.reference, "88421");
});
