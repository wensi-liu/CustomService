import { navigationBridge } from "./navigation.ts";
import { WebSocket } from "ws";
import { liveBridge } from "./live.ts";
import { liveModel } from "./pricing.ts";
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
  let attached = false;
  const expire = () =>
    setTimeout(() => finish("Voice connection timed out"), 15000);
  let timeout = expire();
  function finish(message = "Ended") {
    clearTimeout(timeout);
    if (attached && calls.path === path && calls.status === "Connected")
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
      if (attached || !calls.attach(path, e.start.callSid))
        return phone.close();
      attached = true;
      clearTimeout(timeout);
      if (!calls.prepared && calls.preflight) {
        void calls.stop("Missing verified voice session");
        return;
      }
      const release = calls.closeStream;
      calls.closeStream = () => {
        phone.close();
        release?.();
      };
      // Caller audio before the verdict is dropped, not sent to the model.
      calls.whenAnswered(() => speak(e.start.streamSid));
    } catch {
      fail();
    }
  });
  function speak(streamSid: string) {
    if (calls.prepared) {
      try {
        session = calls.prepared(streamSid, (event) =>
          phone.send(JSON.stringify(event)),
        );
      } catch {
        void calls.stop("Could not attach verified voice session");
      }
      return;
    }
    try {
      timeout = expire();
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
              streamSid,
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
          streamSid,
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
  }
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

// The primary Live socket can report a single blocked utterance while
// continuing the session. Startup errors and terminal events always stop.
function recoverableLiveError(event: {
  client_event_id?: string;
  error?: { code?: string; type?: string; client_event_id?: string };
}) {
  const error = event.error;
  // A rejected input command can leave the call deaf. Only an isolated
  // moderation interruption without a rejected command may continue.
  return (
    !event.client_event_id &&
    !error?.client_event_id &&
    error?.type !== "invalid_request_error" &&
    (error?.code === "moderation_blocked" || error?.type === "moderation_error")
  );
}

// Configure the same socket used for the call. Defer the greeting and menu timer
// until the signed Twilio stream attaches, even if ringing takes several seconds.
export function prepareVoice(
  open: () => WebSocket,
  calls: Calls,
): Promise<string | undefined> {
  const log = calls.journal,
    path = calls.path;
  if (!log?.call.audit || !path)
    return Promise.resolve("Missing approved context");
  const audit = log.call.audit;
  const live = log.call.model === liveModel;
  return new Promise((resolve) => {
    const socket = open();
    let session: ReturnType<typeof bridge> | undefined;
    let interruptions = 0;
    let approved = false,
      closed = false,
      attached = false;
    let instructions = "",
      ack: unknown;
    let deliver: ((e: Record<string, unknown>) => void) | undefined;
    const timeout = setTimeout(
      () => fail("Context confirmation timed out"),
      12000,
    );
    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      if (live && log?.call.liveStarted) log.call.liveEnded = Date.now();
      try {
        session?.close();
      } finally {
        try {
          if (live && approved && socket.readyState === 1)
            socket.send(JSON.stringify({ type: "session.close" }));
        } finally {
          socket.close();
          if (!approved) resolve("Context not confirmed");
        }
      }
    }
    function fail(message = providerFailure()) {
      if (closed || calls.path !== path) return;
      if (approved) {
        void calls.stop(message);
        return;
      }
      resolve(message);
      close();
    }
    calls.closeStream = close;
    socket.on("error", () => fail()).on("close", () => fail());
    socket.on("open", () => {
      if (closed || calls.path !== path) return close();
      try {
        const send = (event: Record<string, unknown>) => {
          if (event.type === "session.update" || event.type === "session.start")
            instructions = (event.session as { instructions: string })
              .instructions;
          socket.send(JSON.stringify(event));
        };
        const audio = (event: Record<string, unknown>) => deliver?.(event);
        session = live
          ? liveBridge(send, audio, log, fail)
          : log.call.navigationModel
            ? navigationBridge("", send, audio, log, fail)
            : bridge(
                "",
                send,
                audio,
                log,
                log.call.navigation ||
                  (log.allowed && Object.keys(log.identity).length)
                  ? fail
                  : undefined,
              );
      } catch {
        fail();
      }
    });
    socket.on("message", (raw) => {
      if (closed || calls.path !== path) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (live && approved && msg.type === "error") {
          if (!recoverableLiveError(msg)) {
            if (attached && log.allowed)
              log.gap("Live session error. Caller audio may be missing.");
            return fail(providerFailure(msg.error));
          }
          if (++interruptions >= 3)
            return fail("Repeated Live interruptions. Call stopped.");
          if (attached) session?.ai(msg);
          else log.gap("Live reported an error before audio attachment");
          return;
        }
        if (
          live &&
          msg.type === "session.input_transcript.delta" &&
          typeof msg.delta === "string" &&
          msg.delta.trim()
        )
          interruptions = 0;
        if (msg.type === "error" || msg.response?.status === "failed")
          return fail(
            providerFailure(msg.error ?? msg.response?.status_details?.error),
          );
        if (
          live &&
          [
            "session.closed",
            "session.error",
            "session.delegation.created",
          ].includes(msg.type)
        )
          return fail("Live session ended or requested unsupported delegation");
        if (msg.type === (live ? "session.started" : "session.updated")) {
          if (live) {
            log.call.liveStarted = Date.now();
            if (
              msg.session?.status !== "active" ||
              msg.session.audio?.format?.type !== "audio/pcmu" ||
              msg.session.audio.format.rate !== 8000 ||
              msg.session.delegation?.type !== "client"
            )
              return fail("Live session settings were not confirmed");
          }
          if (
            !session ||
            approved ||
            !instructions ||
            msg.session?.instructions !== instructions ||
            msg.session.model !== log.call.model
          )
            return fail("Voice model did not confirm the complete context");
          ack = msg;
          audit.loaded = Date.now();
          log.checkpoint();
          clearTimeout(timeout);
          calls.prepared = (sid, push) => {
            if (closed || attached || !session || calls.path !== path)
              throw Error("Stale voice session");
            attached = true;
            deliver = (event) => push({ ...event, streamSid: sid });
            session.ai(ack);
            return session;
          };
          approved = true;
          resolve(undefined);
        } else if (attached) session?.ai(msg);
        else if (live && approved && msg.type === "session.output_audio.delta")
          session?.ai({ ...msg, beforeAttachment: true });
      } catch {
        fail();
      }
    });
  });
}
