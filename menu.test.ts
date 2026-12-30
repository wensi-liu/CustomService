import test from "node:test";
import assert from "node:assert/strict";
import { Menu } from "./menu.ts";
import { model, quoteFor } from "./pricing.ts";
import { bridge } from "./call.ts";
import { History } from "./history.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

test("choose only explicit single menu digits and bound retries", () => {
  const m = new Menu();
  assert.equal(
    m.hear("For appointments press one. For billing, press two."),
    "2",
  );
  assert.equal(m.hear("Press zero for a representative."), "0");
  assert.equal(m.hear("Press zero for a representative."), "0");
  assert.equal(m.hear("Press zero for a representative."), "stop");
  assert.equal(m.hear("Billing, how can I help you?"), "stop");
  for (const prompt of [
    "Press 12 for billing",
    "To pay, press 1",
    "To accept this offer press two",
    "For billing press 1 then enter your PIN",
    "Press 1 for billing or press 2 for billing",
    "Enter account number",
    "For billing press one. Press 2 to authorize payment.",
  ]) {
    const restricted = new Menu();
    assert.equal(restricted.hear(prompt), "retry", prompt);
    assert.equal(restricted.hear(prompt), "stop");
  }
});
test("hold stays quiet through music and announcements, agent can return without new keypad access", () => {
  const m = new Menu();
  assert.equal(m.hear("For billing, please press 3."), "3");
  assert.equal(m.hear("Please hold for the next available agent."), "hold");
  for (const text of [
    "[Music]",
    "You're number 2 in line",
    "hello",
    "thank you for waiting",
    "",
  ])
    assert.equal(m.hear(text), "hold");
  assert.equal(
    m.hear("Hi, this is Alex from billing. How may I help you?"),
    "speak",
  );
  assert.equal(m.hear("Can you repeat that?"), "speak");
  assert.equal(m.hear("Please hold."), "hold");
  assert.equal(m.hear("Thanks for holding, I'm back."), "speak");
  assert.equal(m.hear("Press 1 for billing"), "retry");
});
test("bridge gates speech, deduplicates menu turns, sends Twilio digits and resumes only on agent cue", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "menu-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new History(dir, randomBytes(32));
  const log = db.begin(db.create("Demo").id, "phone", true);
  const ai: any[] = [],
    phone: any[] = [],
    stops: string[] = [];
  const b = bridge(
    "MZ",
    (x) => ai.push(x),
    (x) => phone.push(x),
    log,
    (reason) => stops.push(reason),
  );
  const say = (item_id: string, transcript: string) =>
    b.ai({
      type: "conversation.item.input_audio_transcription.completed",
      item_id,
      transcript,
    });
  b.ai({ type: "session.updated" });
  assert.equal(ai[0].session.audio.input.turn_detection.create_response, false);
  assert.equal(ai.length, 1);
  say("1", "For billing press two");
  say("1", "For billing press two");
  assert.deepEqual(phone[0], {
    event: "dtmf",
    streamSid: "MZ",
    dtmf: { digits: "2" },
  });
  assert.equal(phone.length, 2);
  b.phone({ event: "mark", mark: phone[1].mark });
  say("2", "Please hold");
  say("3", "[music]");
  b.ai({ type: "response.output_audio.delta", item_id: "bad", delta: "AA==" });
  assert.equal(phone.length, 2);
  assert.equal(ai.length, 1);
  say("4", "Billing, how may I help you?");
  assert.equal(ai.at(-1).type, "response.create");
  say("5", "Please hold");
  say("6", "I'm back");
  assert.equal(ai.filter((x) => x.type === "response.create").length, 2);
  say("7", "Press one for billing");
  say("8", "Press one for billing");
  assert.equal(stops.length, 1);
  assert.equal(phone.length, 2);
  assert.ok(log.call.navigation?.length);
});
test("silence timeout stops listening but never fires on hold or after closing", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const dir = mkdtempSync(join(tmpdir(), "menu-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new History(dir, randomBytes(32));
  const stops: string[] = [];
  const start = () =>
    bridge(
      "MZ",
      () => {},
      () => {},
      db.begin(db.create("Demo").id, "phone", true),
      (reason) => stops.push(reason),
    );
  const hold = start();
  hold.ai({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "1",
    transcript: "Please hold",
  });
  start().close();
  start();
  t.mock.timers.tick(31000);
  assert.deepEqual(stops, ["Menu timed out"]);
});

test("parse a complete multi-option prompt regardless of digit placement", () => {
  for (const prompt of [
    "Press 1 for appointments, press 2 for billing",
    "For billing press two, for claims press three",
    "For billing please press two",
    "For appointments, press 1, or for billing press 2",
    "To speak with a representative, press two.",
  ]) {
    assert.equal(new Menu().hear(prompt), "2", prompt);
  }
});

test("paid menu mode requires consent, excludes profile tickets and is off by default", async (t) => {
  const { desk } = await import("./desk.ts");
  const { Calls, seconds } = await import("./call.ts");
  const dir = mkdtempSync(join(tmpdir(), "menu-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new History(dir, randomBytes(32)),
    c = db.create("Example");
  const calls = new Calls(
    "owner",
    async () => "CA1",
    async () => {},
  );
  const dial = (extra: Record<string, unknown>) =>
    desk(db, calls, "owner phone", "/confirm-test", "owner", {
      id: c.id,
      context: "",
      consent: true,
      confirm: true,
      quote: quoteFor(model, seconds, "owner phone").id,
      ...extra,
    });
  assert.equal((await dial({ menu: true, consent: false })).code, 409);
  assert.equal((await dial({ menu: true, ticket: "unapproved" })).code, 409);
  assert.equal(db.get(c.id).calls.length, 0);
  assert.equal((await dial({ menu: true })).code, 201);
  assert.deepEqual(calls.journal?.call.navigation, ["Listening for menu"]);
  await calls.stop();
  assert.equal((await dial({})).code, 201);
  assert.equal(calls.journal?.call.navigation, undefined);
  await calls.stop();
});
