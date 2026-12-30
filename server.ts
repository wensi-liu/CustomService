import { oneNavigation, concierge } from "./navigation.ts";
import { join } from "node:path";
import { Profile } from "./profile.ts";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import twilio from "twilio";
import { WebSocket, WebSocketServer } from "ws";
import { Calls, model, seconds } from "./call.ts";
import { connect, prepareVoice } from "./stream.ts";
import { openHistory } from "./storage.ts";
import { desk } from "./desk.ts";
import { signed } from "./web.ts";

const {
  TWILIO_ACCOUNT_SID: account,
  TWILIO_AUTH_TOKEN: token = "",
  TWILIO_FROM: from = "",
  OWNER_PHONE: to = "",
  OPENAI_API_KEY: api,
  PUBLIC_URL: url = "",
} = process.env;
const test = !!process.env.DESK_TEST_ROOT;
const port = test ? 43210 : 3210;
const db = openHistory();
const profile = new Profile(join(db.root, "..", "profile.enc"), db.key);
if (!db.list().length) db.create("Hospital rehearsal");
const enabled =
  !test &&
  !!(
    account &&
    token &&
    api &&
    /^https:\/\/[a-z0-9.-]+$/.test(url) &&
    /^\+1\d{10}$/.test(to) &&
    /^\+1\d{10}$/.test(from) &&
    from !== to
  );
const client = enabled ? twilio(account, token, { timeout: 15000 }) : undefined;
const key = randomBytes(24).toString("hex");
const openRealtime = () =>
  new WebSocket("wss://api.openai.com/v1/realtime?model=" + model, {
    headers: { Authorization: "Bearer " + api },
  });
const calls: Calls = new Calls(
  key,
  async (path) => {
    if (!client) throw Error();
    const navigation = calls.journal?.call.navigationModel === model;
    if (!navigation) {
      const ids = await client.outgoingCallerIds.list({
        phoneNumber: to,
        limit: 1,
      });
      if (ids[0]?.phoneNumber !== to || calls.path !== path) throw Error();
    }
    if (calls.path !== path) throw Error();
    const xml = new twilio.twiml.VoiceResponse();
    xml.connect().stream({
      url: url.replace("https:", "wss:") + path,
      statusCallback: url + "/status" + path,
    });
    xml.hangup();
    const call = await client.calls.create({
      from,
      to: navigation ? concierge : to,
      record: false,
      twiml: xml.toString(),
      statusCallback: url + "/status" + path,
      timeLimit: seconds,
      timeout: 25,
    });
    return call.sid;
  },
  async (sid) => {
    await client!.calls(sid).update({ status: "completed" });
  },
  () => prepareVoice(openRealtime, calls),
);

const navigate =
  enabled && process.argv.includes("--navigation-once")
    ? oneNavigation(db, calls)
    : undefined;
const html = readFileSync(new URL("./index.html", import.meta.url));
createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self' 'unsafe-inline'; worker-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  );
  if (req.headers.host !== "127.0.0.1:" + port) return res.writeHead(403).end();
  if (req.method === "GET" && req.url === "/")
    return res
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(html);
  if (
    req.method === "GET" &&
    ["/pdf.min.mjs", "/pdf.worker.min.mjs"].includes(req.url!)
  ) {
    const asset = new URL(
      "./node_modules/pdfjs-dist/build" + req.url,
      import.meta.url,
    );
    return res
      .writeHead(200, { "Content-Type": "text/javascript" })
      .end(readFileSync(asset));
  }
  if (req.method !== "POST") return res.writeHead(405).end();
  const supplied = String(req.headers["x-owner"] || "");
  if (key !== supplied) return res.writeHead(401).end();
  try {
    let raw = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      raw += chunk;
      if (
        raw.length >
        (req.url === "/track"
          ? 20971520 + 16384
          : ["/confirm-test", "/review-memory"].includes(req.url ?? "")
            ? 65536
            : 16384)
      )
        return res.writeHead(413).end();
    }
    if (navigate && req.url === "/navigation") {
      const code = await navigate(supplied, JSON.parse(raw));
      return res
        .writeHead(code, { "Content-Type": "application/json" })
        .end(JSON.stringify({ code }));
    }
    const result = await desk(
      db,
      calls,
      enabled ? to : "",
      req.url!,
      supplied,
      JSON.parse(raw || "{}"),
      profile,
    );
    res
      .writeHead(result.code, { "Content-Type": "application/json" })
      .end(JSON.stringify(result));
  } catch {
    res.writeHead(400).end("{}");
  }
}).listen(port, "127.0.0.1", () => {
  console.log(
    "Open http://127.0.0.1:" + port + "/ and enter this temporary owner key:",
    key,
  );
  if (!enabled) console.log("Paid calls disabled. See README.md for setup.");
});

const media = createServer((req, res) => {
  // Stream-stop and final call callbacks can arrive after local cleanup.
  const path = req.url?.match(/^\/status(\/media\/[a-f0-9-]{36})$/)?.[1];
  if (!path || req.method !== "POST") return res.writeHead(404).end();
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 16384) req.destroy();
  });
  req.on("end", () => {
    const fields = Object.fromEntries(new URLSearchParams(body));
    if (
      !twilio.validateRequest(
        token,
        String(req.headers["x-twilio-signature"] || ""),
        url + req.url,
        fields,
      )
    )
      return res.writeHead(403).end();
    if (fields.StreamEvent === "stream-error" && fields.CallSid === calls.sid) {
      console.warn(
        "Twilio reported a stream error",
        fields.StreamError?.match(/\b[1-5]\d\d\b/)?.[0] ?? "unknown",
      );
    }
    calls.completed(path, fields.CallSid, fields.CallStatus);
    res.writeHead(204).end();
  });
});
const sockets = new WebSocketServer({ noServer: true, maxPayload: 65536 });
media.on("upgrade", (req, socket, head) => {
  const path = req.url!;
  if (
    !enabled ||
    path !== calls.path ||
    !signed(token, url + path, String(req.headers["x-twilio-signature"] || ""))
  ) {
    console.warn(
      "Media upgrade rejected:",
      path !== calls.path ? "inactive path" : "signature mismatch",
    );
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  sockets.handleUpgrade(req, socket, head, (phone) => {
    console.info("Media WebSocket accepted");
    connect(phone, calls, path, openRealtime);
  });
});
if (enabled) media.listen(3211, "127.0.0.1");
