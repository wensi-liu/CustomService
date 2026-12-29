export const writtenInstructions =
  "Investigate only. You may request a billing explanation, eligible claim reprocessing or a refund without conditions. You have no authority to accept an offer or settlement, agree to payment arrangements, authorize a payment or waive rights. Never acknowledge liability, make a promise to pay, file a formal appeal, or imply acceptance. If pressed for a decision, explain that the owner will review the proposal in writing. Ask for any proposal, reasons, next steps and deadlines in writing by email to the address on file or through the secure portal. Ask for a reference number and expected delivery date before closing. Repeat them back for confirmation. Never supply a new address. For sensitive details request a secure message with email notification. If electronic delivery is unavailable, ask for a mailed letter or how the owner can obtain a copy. Do not claim a document arrived or a dispute was resolved based on a promise. ";

export type FollowUp = {
  state: string;
  channel: string;
  reference: string;
  due: string;
  evidence: string;
  reason?: string;
  version: number;
};
type Turn = { speaker: string; text: string; delivery?: string };
const channel = (text: string) =>
  /\b(?:portal|mychart)\b/i.test(text)
    ? "Portal"
    : /\be-?mail\b/i.test(text)
      ? "Email"
      : /\b(?:mailed|mail|postal)\b/i.test(text)
        ? "Mail"
        : "Unknown";
const written =
  /\b(?:e-?mail|portal|mychart|written|in writing|letter|documentation|document)\b/i;
const promise =
  /\b(?:i|we)(?: will|'ll) (?:send|post|upload|e-?mail|provide)\b|\byou(?: will|'ll) receive\b/i;
const refusal = /\b(?:no|cannot|can't|won't|unable|not|if|no longer|don't)\b/i;
function committed(text: string) {
  const normalized = text.replaceAll("’", "'");
  return (
    written.test(normalized) &&
    promise.test(normalized) &&
    !refusal.test(normalized) &&
    !normalized.includes("?")
  );
}
function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().startsWith(value)
  );
}
// Preserve only an explicit delivery date before long digit strings are redacted.
export function delivery(text: string) {
  if (!committed(text)) return;
  const dates: string[] = [];
  const months =
    "january february march april may june july august september october november december".split(
      " ",
    );
  for (const sentence of text.split(/[.!?;]+/)) {
    if (!committed(sentence)) continue;
    for (const match of sentence.matchAll(
      /\b(?:by|on) (?:(\d{4}-\d{2}-\d{2})|([a-z]+) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4}))\b/gi,
    )) {
      if (match[1]) dates.push(match[1]);
      else {
        const month = months.indexOf(match[2].toLowerCase()) + 1;
        dates.push(
          [
            match[4],
            String(month).padStart(2, "0"),
            match[3].padStart(2, "0"),
          ].join("-"),
        );
      }
    }
  }
  if (dates.length === 1 && validDate(dates[0])) return dates[0];
}
export function summarizeReply(turns: Turn[]): FollowUp | undefined {
  let requested = false,
    reference = "",
    last: Turn | undefined;
  for (const turn of turns) {
    if (turn.speaker === "Assistant") {
      if (
        written.test(turn.text) &&
        /\b(?:could|can|please|would|send|request)\b/i.test(turn.text)
      )
        requested = true;
      continue;
    }
    const ref = turn.text.match(
      /\b(?:reference|case)(?: number| code)?(?: is)?[ :#-]+([a-z0-9-]{2,32})\b/i,
    )?.[1];
    if (ref && /\d/.test(ref)) reference = ref;
    if (
      written.test(turn.text) ||
      (last && refusal.test(turn.text.replaceAll("’", "'")))
    )
      last = turn;
  }
  if (!turns.length) return;
  const promised = last && committed(last.text);
  const reply = last?.text.replaceAll("’", "'") ?? "";
  let state = last ? "Check" : requested ? "Requested" : "Not requested";
  if (promised) state = "Promised";
  else if (
    /\b(?:cannot|can't|unable to) (?:send|provide) (?:any|anything|written)/i.test(
      reply,
    )
  )
    state = "Unavailable";
  else if (
    !refusal.test(reply) &&
    !reply.includes("?") &&
    /\b(?:we|i)(?: have|'ve)? (?:sent|mailed|posted|emailed|uploaded)\b/i.test(
      reply,
    )
  )
    state = "Reported sent";
  else if (requested) state = "Requested";
  return {
    state,
    reference,
    channel: last ? channel(last.text) : "Unknown",
    due: promised ? (last?.delivery ?? "") : "",
    evidence: last?.text.slice(0, 500) ?? "",
    version: 0,
  };
}
export function reviewReply(
  current: FollowUp | undefined,
  data: Record<string, unknown>,
  filter: (s: string) => string,
): FollowUp {
  const { version, reference, due, state, channel, reason = "" } = data;
  if (
    !current ||
    typeof reason !== "string" ||
    reason.length > 300 ||
    current.version !== version ||
    typeof reference !== "string" ||
    reference.length > 60 ||
    typeof due !== "string" ||
    (due && !validDate(due)) ||
    typeof state !== "string" ||
    ![
      "Not requested",
      "Requested",
      "Promised",
      "Check",
      "Closed",
      "Unavailable",
      "Reported sent",
    ].includes(state) ||
    typeof channel !== "string" ||
    !["Email", "Portal", "Mail", "Unknown"].includes(channel)
  )
    throw Error("Invalid follow-up");
  return {
    ...current,
    reason: filter(reason.trim()),
    version: current.version + 1,
    reference: filter(reference.trim()),
    due,
    state,
    channel,
  };
}
