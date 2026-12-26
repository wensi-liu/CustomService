import { WebSocket } from "ws";
import { Calls, bridge } from "./call.ts";
export function connect(
  phone: WebSocket,
  calls: Calls,
  path: string,
  open: () => WebSocket,
) {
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
      if (e.event !== "start") return session?.phone(e);
      if (ai || !calls.attach(path, e.start.callSid)) return phone.close();
      const openai = (ai = open());
      calls.closeStream = () => {
        clearTimeout(timeout);
        phone.close();
        openai.close();
      };
      openai.on("error", fail).on("close", fail);
      openai.on("open", () => {
        clearTimeout(timeout);
        session = bridge(
          e.start.streamSid,
          (x) => openai.send(JSON.stringify(x)),
          (x) => phone.send(JSON.stringify(x)),
        );
      });
      openai.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.type === "error" || msg.response?.status === "failed")
            return fail();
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
