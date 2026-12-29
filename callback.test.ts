import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import twilio from "twilio";
import { Calls } from "./call.ts";
import { mediaListener } from "./web.ts";

const token = "test-auth-token";
const origin = "https://example.org";

async function harness(t: test.TestContext) {
  let hangups = 0;
  const calls = new Calls(
    "owner",
    async () => "CA1",
    async () => {
      hangups++;
    },
  );
  assert.equal(await calls.start("owner", { confirm: true }), 201);
  const path = calls.path!;
  t.after(() => {
    clearTimeout(calls.timer);
  });
  const server = createServer(mediaListener(calls, token, origin));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  t.after(() => server.close());
  const post = (
    target: string,
    fields: Record<string, string>,
    signature?: string,
  ) =>
    fetch("http://127.0.0.1:" + port + target, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature":
          signature ??
          twilio.getExpectedTwilioSignature(token, origin + target, fields),
      },
      body: new URLSearchParams(fields).toString(),
    });
  return { calls, path, post, port, hangups: () => hangups };
}

test("only a correctly signed callback for the live attempt is accepted", async (t) => {
  const { calls, path, post } = await harness(t);
  const fields = { CallSid: "CA1", CallStatus: "completed" };
  assert.equal((await post("/status" + path, fields, "forged")).status, 403);
  assert.equal((await post("/status" + path, fields, "")).status, 403);
  assert.equal(calls.status, "Dialing");
  // A valid signature over different values must not authorize these values.
  const other = twilio.getExpectedTwilioSignature(
    token,
    origin + "/status" + path,
    {
      CallSid: "CA1",
      CallStatus: "busy",
    },
  );
  assert.equal((await post("/status" + path, fields, other)).status, 403);
  assert.ok(calls.path);
  assert.equal((await post("/status" + path, fields)).status, 204);
  assert.equal(calls.path, undefined);
  assert.match(calls.status, /audio never connected/i);
});

test("callbacks outside the attempt path or method are not routed", async (t) => {
  const { calls, path, post, port } = await harness(t);
  const fields = { CallSid: "CA1", CallStatus: "completed" };
  for (const target of [
    "/status/media/short",
    "/status",
    path,
    "/status" + path + "/extra",
    "/status/media/00000000-0000-0000-0000-00000000000g",
  ])
    assert.equal((await post(target, fields)).status, 404, target);
  const other = "/status/media/00000000-0000-0000-0000-000000000000";
  assert.equal((await post(other, fields)).status, 204);
  const get = await fetch("http://127.0.0.1:" + port + "/status" + path);
  assert.equal(get.status, 404);
  assert.ok(calls.path, "no foreign callback may end the live attempt");
  assert.equal(calls.status, "Dialing");
});

test("an oversized callback body is dropped without touching the attempt", async (t) => {
  const { calls, path, post } = await harness(t);
  await assert.rejects(
    post("/status" + path, {
      CallSid: "CA1",
      CallStatus: "completed",
      Padding: "x".repeat(20000),
    }),
  );
  assert.ok(calls.path);
  assert.equal(calls.status, "Dialing");
});

test("a machine answer ends the call without leaving a message", async (t) => {
  const { calls, path, post, hangups } = await harness(t);
  assert.ok(calls.attach(path, "CA1"));
  assert.equal(
    (await post("/amd" + path, { CallSid: "CA1", AnsweredBy: "human" })).status,
    204,
  );
  assert.equal(calls.status, "Connected");
  assert.equal(
    (await post("/amd" + path, { CallSid: "CA1", AnsweredBy: "machine_start" }))
      .status,
    204,
  );
  assert.equal(calls.path, undefined);
  assert.equal(hangups(), 1);
  assert.match(calls.status, /voicemail/i);
  assert.doesNotMatch(calls.status, /message left|left a message/i);
});

test("an inconclusive or unknown answer verdict leaves the call alone", async (t) => {
  const { calls, path, post } = await harness(t);
  assert.ok(calls.attach(path, "CA1"));
  for (const AnsweredBy of ["unknown", "", "something_new"]) {
    assert.equal(
      (await post("/amd" + path, { CallSid: "CA1", AnsweredBy })).status,
      204,
    );
    assert.equal(calls.status, "Connected");
  }
  await calls.stop();
});
