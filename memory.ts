import type { Attempt, Case } from "./history.ts";
import { brief } from "./tracker.ts";

export type Scope = "phone" | "simulation" | "navigation";
export type Memory = {
  text: string;
  status: string;
  next: string;
  issues: string[];
  through?: string;
};
export type Audit = {
  scope: Scope;
  before?: Memory;
  after?: Memory;
  reviews: { at: number; text: string; previous?: string }[];
  loaded?: number;
};
export const limit = 8000;
export function scopeOf(x: Attempt): Scope {
  return (
    x.audit?.scope ??
    (x.navigationModel || x.status.endsWith("· Imported")
      ? "navigation"
      : x.mode)
  );
}
// Screening never released the conversation, so nobody was spoken to or
// transcribed and there is nothing to review or carry forward. Real gaps,
// damaged files and crashes still need a review. So do attempts saved without
// `released`: earlier builds could speak before detection finished.
const consent = ["Transcription disabled", "Owner stopped transcription"];
function unspoken(x: Attempt) {
  return (
    x.released === false &&
    !x.turns.length &&
    x.status !== "Interrupted" &&
    x.gaps.every((g) => consent.includes(g))
  );
}
function interrupted(x: Attempt) {
  return (
    x.gaps.length > 0 ||
    x.status === "Interrupted" ||
    !x.turns.some((t) => t.speaker === "Billing")
  );
}
function stage(c: Case, x: Attempt) {
  if (interrupted(x))
    return [
      "Review needed",
      "Verify missing speech and outstanding questions before continuing.",
    ];
  const f = x.followUp;
  if (c.tracker?.entries.some((e) => e.replyTo === x.id))
    return [
      "Reply received",
      "Review the written response. Do not assume resolution.",
    ];
  if (f?.state === "Promised" || f?.state === "Reported sent")
    return [
      "Waiting for written reply",
      "Check for delivery" +
        (f.due ? " by " + f.due : ". Verify the delivery date.") +
        " Confirm receipt separately.",
    ];
  if (f?.state === "Unavailable")
    return ["Review needed", "Ask for an alternative written channel."];
  if (f?.state === "Requested")
    return [
      "Confirmation requested",
      "Obtain a delivery commitment and reference.",
    ];
  return [
    "Open · outcome unconfirmed",
    "Verify the outstanding issue and next step. Do not assume resolution.",
  ];
}
function stamp(x: Attempt) {
  return new Date(x.started).toISOString() + " · " + x.id.slice(0, 8);
}
function block(c: Case, x: Attempt) {
  const [status, next] = stage(c, x);
  const latest = x.audit?.reviews.at(-1);
  if (latest)
    return stamp(x) + " · Owner checkpoint through this call\n" + latest.text;
  return [
    stamp(x) + " · " + status + " · " + x.status,
    next,
    ...x.gaps.map((g) => "Gap: " + g),
    ...x.turns.map((t, i) => "#" + (i + 1) + " " + t.speaker + " — " + t.text),
  ].join("\n");
}
export function historyFor(c: Case, scope: Scope) {
  const calls = c.calls.filter(
    (x) =>
      x.ended &&
      scopeOf(x) === scope &&
      !unspoken(x) &&
      (x.turns.length ||
        x.connected ||
        x.gaps.some((g) => g !== "Transcription disabled") ||
        x.status === "Interrupted" ||
        x.navigationModel),
  );
  const checkpoint = calls.findIndex((x) => x.audit?.reviews.length);
  return checkpoint < 0 ? calls : calls.slice(0, checkpoint + 1);
}
export function compose(
  c: Case,
  scope: Scope,
  filter: (s: string) => string = (s) => s,
): Memory {
  const calls = historyFor(c, scope),
    last = calls[0];
  const issues: string[] = [];
  const empty = {
    status: "No previous call",
    next: "Establish the current status.",
    text: "",
    issues,
  };
  if (scope === "navigation") {
    if (!last) return empty;
    const transfer =
      last.navigation?.some((s) => s.startsWith("Transfer announced")) ||
      last.turns.some(
        (t) =>
          t.speaker === "Billing" &&
          /connecting you now|transferring you now/i.test(t.text),
      );
    const status = transfer
      ? "Transfer announced, human unconfirmed"
      : "Navigation incomplete";
    const next = transfer
      ? "Wait silently through transfer announcements and surveys."
      : "Listen through the complete menu before choosing a route.";
    return {
      status,
      next,
      text: status + ". " + next,
      issues,
      through: last.id,
    };
  }
  const [status, next] = !last
    ? [empty.status, empty.next]
    : last.audit?.reviews.length
      ? ["Owner reviewed", "Follow the owner checkpoint."]
      : stage(c, last);
  for (const x of calls) {
    if (!x.audit?.reviews.length && interrupted(x))
      issues.push("Review incomplete transcript " + x.id.slice(0, 8));
  }
  const text = filter(
    [
      scope === "phone" &&
        c.note &&
        "Owner corrections take priority: " + c.note,
      scope === "phone" && brief(c.tracker),
      last && "Latest status: " + status + "\nNext step: " + next,
      ...calls.map((x) => block(c, x)),
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  if (text.length > limit)
    issues.push(
      "Memory exceeds " +
        limit +
        " characters. Review a checkpoint or exclude selected summaries.",
    );
  return { text, status, next, issues, through: last?.id };
}
// A draft is only a suggestion. Nothing is replaced until the owner approves.
export function suggest(c: Case) {
  const calls = historyFor(c, "phone");
  if (!calls.length) return "";
  const lines = calls.map((x) => {
    const prior = x.audit?.reviews.at(-1);
    if (prior) return "Previous checkpoint: " + prior.text;
    const [status, next] = stage(c, x);
    return [stamp(x), status, next, ...x.gaps, x.summary]
      .filter(Boolean)
      .join("\n");
  });
  return lines.join("\n\n");
}
