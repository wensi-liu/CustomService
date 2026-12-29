import { navigationBridge } from "./navigation.ts";
import { WebSocket } from "ws";
import { Calls, bridge } from "./call.ts";
export function connect(
  phone: WebSocket,
  calls: Calls,
  path: string,
  open: () => WebSocket,
) {
  const buffered: unknown[] = [];
  let ai: WebSocket | undefined;
  let session: ReturnType<typeof bridge> | undefined;
  const timeout = setTimeout(() => finish("Voice connection timed out"), 15000);
  function finish(message = "Ended") {
    clearTimeout(timeout);
    if (ai && calls.path === path && calls.status === "Connected")
      void calls.stop(message);
    else phone.close();
  }
  const fail = () => finish("Voice connection failed");
  phone.on("error", fail).on("close", () => finish());
  phone.on("message", (data) => {
    try {
      const e = JSON.parse(data.toString());
      if (e.event === "stop") return finish();
      if (e.event !== "start") {
        if (
          !session &&
          ai &&
          calls.journal?.call.navigationModel &&
          e.event === "media"
        ) {
          if (buffered.length >= 250) return fail();
          buffered.push(e);
        }
        return session?.phone(e);
      }
      if (ai || !calls.attach(path, e.start.callSid)) return phone.close();
      const openai = (ai = open());
      calls.closeStream = () => {
        clearTimeout(timeout);
        session?.close();
        phone.close();
        openai.close();
      };
      openai.on("error", fail).on("close", fail);
      openai.on("open", () => {
        clearTimeout(timeout);
        if (calls.path !== path || calls.status !== "Connected")
          return openai.close();
        if (calls.journal?.call.navigationModel) {
          try {
            session = navigationBridge(
              e.start.streamSid,
              (x) => openai.send(JSON.stringify(x)),
              (x) => phone.send(JSON.stringify(x)),
              calls.journal,
              finish,
            );
            for (const chunk of buffered.splice(0)) session.phone(chunk);
          } catch {
            fail();
          }
          return;
        }
        session = bridge(
          e.start.streamSid,
          (x) => openai.send(JSON.stringify(x)),
          (x) => phone.send(JSON.stringify(x)),
          calls.journal,
          calls.journal?.call.navigation ||
            (calls.journal?.allowed &&
              Object.keys(calls.journal.identity).length)
            ? finish
            : undefined,
        );
      });
      openai.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === "error" || msg.response?.status === "failed")
            return finish(
              providerFailure(msg.error ?? msg.response?.status_details?.error),
            );
          session?.ai(msg);
        } catch {
          fail();
        }
      });
    } catch {
      fail();
    }
  });
}

function providerFailure(error?: { code?: string; type?: string }) {
  if (error?.code === "credit_balance_exhausted")
    return "OpenAI API credits exhausted. Add credits before retrying.";
  if (error?.type === "insufficient_quota")
    return "OpenAI quota unavailable. Check API billing and limits.";
  return "OpenAI Realtime unavailable. Check API access and connectivity.";
}

// Verify model admission without sending audio or requesting a response.
export function checkRealtime(
  open: () => WebSocket,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const ws = open();
    const timeout = setTimeout(() => finish(providerFailure()), 10000);
    let done = false;
    function finish(reason?: string) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      resolve(reason);
      ws.close();
    }
    ws.on("error", () => finish(providerFailure()));
    ws.on("close", () => finish(providerFailure()));
    ws.on("message", (raw) => {
      try {
        const e = JSON.parse(raw.toString());
        if (e.type === "error") finish(providerFailure(e.error));
        if (e.type === "session.created") finish();
      } catch {
        finish(providerFailure());
      }
    });
  });
}
