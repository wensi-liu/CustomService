import twilio from "twilio";
import { Calls, model, seconds } from "./call.ts";

export function signed(token: string, url: string, signature: string) {
  return (
    !!token && !!signature && twilio.validateRequest(token, signature, url, {})
  );
}
export async function control(
  calls: Calls,
  to: string,
  path: string,
  key: string,
) {
  if (!key || calls.key !== key) return { code: 401 };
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
  return {
    code,
    to,
    model,
    seconds,
    status: calls.status,
    active: !!calls.path,
    started: calls.started,
  };
}
