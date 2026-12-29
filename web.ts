import twilio from "twilio";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Calls, model, sameKey, seconds } from "./call.ts";

const callbackPath = /^\/(status|amd)(\/media\/[a-f0-9-]{36})$/;
// Twilio posts call progress and answering-machine verdicts to the public
// media origin. Stream-stop and final callbacks can arrive after local cleanup.
export function mediaListener(calls: Calls, token: string, origin: string) {
  return (req: IncomingMessage, res: ServerResponse) => {
    const route =
      req.method === "POST" ? callbackPath.exec(req.url ?? "") : null;
    if (!route) return void res.writeHead(404).end();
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
          origin + req.url,
          fields,
        )
      )
        return void res.writeHead(403).end();
      const [, kind, path] = route;
      if (kind === "amd")
        calls.answered(path, fields.CallSid, fields.AnsweredBy);
      else {
        if (
          fields.StreamEvent === "stream-error" &&
          fields.CallSid === calls.sid
        )
          console.warn(
            "Twilio reported a stream error",
            fields.StreamError?.match(/\b[1-5]\d\d\b/)?.[0] ?? "unknown",
          );
        calls.completed(path, fields.CallSid, fields.CallStatus);
      }
      res.writeHead(204).end();
    });
  };
}

export function signed(token: string, url: string, signature: string) {
  if (!token || !signature) return false;
  // Match only the configured public host and this attempt's random path.
  const socketUrl = url.replace(/^https:/, "wss:");
  return [url, url + "/", socketUrl, socketUrl + "/"].some((candidate) =>
    twilio.validateRequest(token, signature, candidate, {}),
  );
}
export async function control(
  calls: Calls,
  to: string,
  path: string,
  key: string,
) {
  if (!sameKey(key, calls.key)) return { code: 401 };
  let code = 200;
  if (path === "/simulate") {
    if (calls.path) return { code: 409 };
    calls.status = "Simulating";
    calls.started = Date.now();
    calls.path = "simulation";
    calls.timer = setTimeout(() => void calls.stop(), 30000);
  } else if (path === "/confirm-test") {
    if (!to) return { code: 503 };
    code = await calls.start(key, { confirm: true });
  } else if (path === "/stop") await calls.stop();
  else if (path !== "/status") return { code: 404 };
  // The live attempt comes from memory, so polling never reloads the archive.
  // Audit snapshots quote the whole case and stay out of this payload.
  const running = calls.journal?.call.ended ? undefined : calls.journal;
  const attempt = running && { ...running.call, audit: undefined };
  return {
    code,
    to,
    model,
    seconds,
    status: calls.status,
    active: !!calls.path,
    started: calls.started,
    attempt,
    case: running?.c.id,
  };
}
