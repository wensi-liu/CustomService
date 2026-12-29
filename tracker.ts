import { randomUUID } from "node:crypto";

type Entry = {
  replyTo?: string;
  id: string;
  kind: string;
  date: string;
  text: string;
  share: boolean;
  extension?: string;
};
export type Tracker = {
  version: number;
  status: string;
  disputed: number;
  recovered: number;
  next: string;
  due: string;
  entries: Entry[];
};
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid case update");
}
function cents(value: unknown) {
  check(typeof value === "string" && /^\d{1,8}(?:\.\d{1,2})?$/.test(value));
  const [whole, part = ""] = value.split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}
function date(value: unknown) {
  check(
    typeof value === "string" &&
      /^\d{4}-\d\d-\d\d$/.test(value) &&
      new Date(value).toISOString().startsWith(value),
  );
  return value;
}
function extension(value: string) {
  check(value.length <= 20971520);
  const bytes = Buffer.from(value, "base64");
  check(bytes.toString("base64") === value);
  if (bytes.subarray(0, 5).toString() === "%PDF-") return "pdf";
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "png";
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "jpg";
  throw Error("Unsupported document");
}
export function revision(
  previous: Tracker | undefined,
  data: Record<string, unknown>,
  filter: (s: string) => string,
) {
  const { entry, remove } = data;
  if (data.item !== undefined) {
    const { share, item } = data;
    check(
      previous &&
        previous.version === data.version &&
        remove === undefined &&
        !entry &&
        typeof share === "boolean" &&
        previous.entries.some((e) => e.id === item),
    );
    return {
      tracker: {
        ...previous,
        version: previous.version + 1,
        entries: previous.entries.map((e) =>
          e.id === item ? { ...e, share } : e,
        ),
      },
    };
  }
  if (remove !== undefined) {
    check(
      previous &&
        data.version === previous.version &&
        !entry &&
        previous.entries.some((e) => e.id === remove),
    );
    return {
      tracker: {
        ...previous,
        version: previous.version + 1,
        entries: previous.entries.filter((e) => e.id !== remove),
      },
    };
  }
  const { status, next, due } = data;
  const version = previous?.version ?? 0;
  check(data.version === version);
  check(
    typeof status === "string" &&
      ["Open", "Waiting", "Review", "Resolved"].includes(status),
  );
  check(typeof next === "string" && next.length <= 300);
  const tracker: Tracker = {
    version: version + 1,
    status,
    next: filter(next.trim()),
    due: due === "" ? "" : date(due),
    disputed: cents(data.disputed),
    recovered: cents(data.recovered),
    entries: [...(previous?.entries ?? [])],
  };
  check(tracker.recovered <= tracker.disputed);
  let upload: { id: string; file: string } | undefined;
  if (entry !== undefined) {
    check(entry && typeof entry === "object" && tracker.entries.length < 200);
    const {
      text,
      kind,
      share,
      file,
      date: when,
    } = entry as Record<string, unknown>;
    check(
      typeof text === "string" &&
        text.trim() &&
        text.length <= 600 &&
        typeof share === "boolean",
    );
    check(
      typeof kind === "string" &&
        ["Bill", "EOB", "Receipt", "Message", "Claim", "Action"].includes(kind),
    );
    const item: Entry = {
      id: randomUUID(),
      kind,
      date: date(when),
      text: filter(text.trim()),
      share,
    };
    if ("replyTo" in entry) {
      check(
        kind === "Message" &&
          typeof entry.replyTo === "string" &&
          entry.replyTo.length === 36,
      );
      item.replyTo = entry.replyTo;
    }
    if (file !== undefined) {
      check(typeof file === "string");
      item.extension = extension(file);
      upload = { id: item.id, file };
    }
    tracker.entries.unshift(item);
  }
  return { tracker, upload };
}
export function brief(tracker?: Tracker) {
  const parts: string[] = [];
  for (const entry of tracker?.entries ?? []) {
    if (!entry.share) continue;
    const line =
      entry.date + " " + entry.kind + " (owner summary): " + entry.text;
    if ([...parts, line].join("\n").length > 1400) {
      parts.push("[Earlier selections omitted for length]");
      break;
    }
    parts.push(line);
  }
  return parts.join("\n");
}
