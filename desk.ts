import { control } from "./web.ts";
import type { Calls } from "./call.ts";
import type { History } from "./history.ts";
export async function desk(
  db: History,
  calls: Calls,
  to: string,
  path: string,
  key: string,
  data: Record<string, unknown>,
) {
  if (!key || key !== calls.key) return { code: 401 };
  const id = String(data.id ?? "");
  if (path === "/history") return { code: 200, cases: db.list() };
  if (path === "/withdraw") {
    calls.journal?.withdraw();
    await calls.stop("Transcription stopped by owner");
    return { code: 200 };
  }
  if (
    ["/create", "/note", "/delete", "/simulate", "/confirm-test"].includes(path)
  ) {
    if (calls.path) return { code: 409 };
    if (path === "/create")
      return { code: 200, id: db.create(String(data.name ?? "")).id };
    if (path === "/delete") {
      db.remove(id);
      return { code: 200 };
    }
    if (path === "/note") {
      db.note(id, String(data.note ?? ""));
      return { code: 200 };
    }
    const simulation = path === "/simulate";
    if (
      !simulation &&
      (!to ||
        data.confirm !== true ||
        data.context !== db.get(id).context ||
        typeof data.consent !== "boolean")
    )
      return { code: 409 };
    const log = (calls.journal = db.begin(
      id,
      simulation ? "simulation" : "phone",
      simulation || data.consent === true,
    ));
    if (simulation) {
      const script = [
        log.memory.includes("H123")
          ? "I’m an AI assistant following up on reference H123. Has the credit been restored?"
          : "I’m an AI assistant. Can you explain this $35 increase?",
        "The insurer reversed a credit. Your reference is H123.",
        "Could you send written confirmation?",
      ];
      script.forEach((text, i) =>
        setTimeout(
          () => {
            if (calls.journal === log)
              log.turn(String(i + 1), i === 1 ? "Billing" : "Assistant", text);
          },
          (i + 1) * 1500,
        ).unref(),
      );
    }
  }
  return control(calls, to, path, key);
}
