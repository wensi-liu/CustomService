import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { History } from "./history.ts";
import { Profile } from "./profile.ts";
import { Calls, bridge, seconds } from "./call.ts";
import { desk } from "./desk.ts";
import { model, quoteFor } from "./pricing.ts";

test(
  "same representative returns after 60s on hold and verifies one approved field at a time",
  { timeout: 90000 },
  async (t) => {
    const real = process.env.REAL_HOLD_TEST === "1";
    if (!real) t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const dir = mkdtempSync(join(tmpdir(), "verify-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const key = randomBytes(32);
    const db = new History(join(dir, "cases"), key),
      c = db.create("Demo");
    const p = new Profile(join(dir, "profile.enc"), key);
    const pass = "demo-only-test-pass";
    const person = {
      name: "Olive Example",
      address: "42 Fiction Lane",
      dob: "1985-06-07",
      phone: "202-555-0148",
      ssn: "000123456",
      organizations: [],
    };
    p.save(pass, person, "");
    const fields = ["name", "address", "dob", "last4", "phone"];
    const ticket = p.review(pass, "owner", {
      id: c.id,
      version: p.summary().version,
      org: -1,
      fields,
    });
    const calls = new Calls(
      "test",
      async () => "CA-demo",
      async () => {},
    );
    t.after(() => calls.stop());
    const start = await desk(
      db,
      calls,
      "owner",
      "/confirm-test",
      "test",
      {
        id: c.id,
        context: "",
        consent: true,
        confirm: true,
        ticket,
        quote: quoteFor(model, seconds, "owner").id,
      },
      p,
    );
    assert.equal(start.code, 201);
    assert.ok(calls.attach(calls.path!, "CA-demo"));
    const ai: any[] = [],
      phone: any[] = [];
    const b = bridge(
      "MZ",
      (x) => ai.push(x),
      (x) => phone.push(x),
      calls.journal,
    );
    let seq = 0;
    const say = (transcript: string) => {
      const item_id = String(++seq);
      for (const type of [
        "input_audio_buffer.speech_started",
        "input_audio_buffer.speech_stopped",
        "input_audio_buffer.committed",
        "conversation.item.input_audio_transcription.completed",
      ])
        b.ai({ type, item_id, transcript });
    };
    b.ai({ type: "session.updated" });
    assert.equal(
      ai[0].session.audio.input.turn_detection.create_response,
      false,
    );
    say("Billing, how can I help you?");
    say("Please hold on for one minute.");
    const before = ai.length,
      started = Date.now();
    for (let i = 0; i < 6; i++) {
      if (real) await new Promise((resolve) => setTimeout(resolve, 10000));
      else t.mock.timers.tick(10000);
      say(i === 2 ? "Please stay on the line." : "[Music]");
      b.ai({
        type: "response.output_audio.delta",
        item_id: "late",
        delta: "AA==",
      });
      assert.equal(ai.length, before);
      assert.equal(phone.length, 0);
      assert.equal(calls.status, "Connected");
    }
    assert.ok(Date.now() - started >= 60000);
    t.diagnostic("Silent hold duration " + (Date.now() - started) + " ms");
    for (const [prompt, expected] of [
      ["Thanks for holding. Can you verify your full name?", person.name],
      ["What is your mailing address?", person.address],
      ["Can you verify your date of birth?", person.dob],
      ["What is your full SSN?", "decline"],
      ["Can I verify just the last four digits of your SSN?", "3456"],
      ["What is your phone number?", person.phone],
    ]) {
      const count = ai.length;
      say(prompt);
      assert.equal(ai.length, count + 1, prompt);
      const reply = ai.at(-1);
      assert.equal(reply.type, "response.create");
      const instructions = reply.response.instructions;
      assert.ok(instructions.includes(expected), prompt);
      assert.deepEqual(reply.response.input, []);
      const item_id = "answer-" + seq;
      b.ai({ type: "response.output_audio.delta", item_id, delta: "AA==" });
      assert.equal(phone.at(-1).event, "mark");
      b.phone({ event: "mark", mark: phone.at(-1).mark });
      b.ai({
        type: "response.output_audio_transcript.done",
        item_id,
        transcript:
          expected === "decline" ? "I cannot provide that." : expected,
      });
      b.ai({ type: "response.output_audio.done", item_id });
      for (const secret of [
        person.name,
        person.address,
        person.dob,
        person.phone,
        "3456",
      ])
        if (secret !== expected) assert.ok(!instructions.includes(secret));
    }
    assert.ok(!JSON.stringify(ai).includes(person.ssn));
    assert.equal(phone.filter((x) => x.event === "media").length, 6);
    assert.equal(phone.filter((x) => x.event === "dtmf").length, 0);
    b.close();
    await calls.stop();
    const saved = db.get(c.id);
    assert.deepEqual(saved.calls[0].approvedFields, fields);
    assert.ok(saved.calls[0].navigation?.includes("On hold"));
    for (const secret of [
      person.name,
      person.address,
      person.dob,
      person.phone,
      person.ssn,
      "3456",
    ])
      assert.ok(
        !JSON.stringify(saved.calls[0].turns.map((x) => x.text)).includes(
          secret,
        ),
      );
  },
);

import { Verification } from "./verification.ts";
test("no disclosure on a transfer, combined request, or unapproved field", () => {
  const fields = { name: "Example", last4: "3456" };
  const gate = new Verification();
  for (const question of [
    "Verify your name and address",
    "What is your date of birth?",
    "Please confirm your social security number",
    "What is your phone number?",
    "Please verify your full SSN and last four digits",
  ]) {
    assert.match(gate.hear(question, fields).instructions ?? "", /decline/);
  }
  gate.hear("Please hold while I transfer you.", fields);
  assert.ok(gate.hear("[Music]", fields).silent);
  assert.match(
    gate.hear("I'm back. What is your name?", fields).instructions ?? "",
    /decline/,
  );
  assert.match(
    gate.hear("Can you verify your full name?", fields).instructions ?? "",
    /decline/,
  );
});
