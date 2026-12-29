// The model never supplies keypad arguments. Match complete, limited English menu clauses.
const numbers = "zero one two three four five six seven eight nine".split(" ");
const choice = "([0-9]|" + numbers.join("|") + ")";
const target =
  "(billing(?: department| questions)?|claims?|(?:a |an )?(?:representative|agent|operator)|appointments?|hours|directions)";
const forward = new RegExp(
  "^(?:for|to speak (?:with|to)) " +
    target +
    " (?:please )?press " +
    choice +
    "(?=$|[ .!?;])",
);
const reverse = new RegExp(
  "^(?:please )?press " + choice + " for " + target + "(?=$|[ .!?;])",
);
function selection(text: string) {
  const routes = new Map<string, string>();
  const used = new Set<string>();
  let remaining = text;
  while (remaining) {
    const a = forward.exec(remaining),
      b = reverse.exec(remaining);
    const match = a ?? b;
    if (!match) return;
    remaining = remaining.slice(match[0].length).replace(/^[ .!?;]+/, "");
    if (/^(or|and) /.test(remaining))
      remaining = remaining.slice(remaining.indexOf(" ") + 1);
    const label = match[a ? 1 : 2],
      value = match[a ? 2 : 1];
    const digit = value.length === 1 ? value : String(numbers.indexOf(value));
    if (used.has(digit)) return;
    used.add(digit);
    const goal = /^billing/.test(label)
      ? "billing"
      : /^claim/.test(label)
        ? "claims"
        : /representative|agent|operator/.test(label)
          ? "agent"
          : "";
    if (goal && routes.has(goal)) return;
    if (goal) routes.set(goal, digit);
  }
  return routes.get("billing") ?? routes.get("claims") ?? routes.get("agent");
}
export class Menu {
  phase: "menu" | "hold" | "agent" | "stopped" = "menu";
  private failures = 0;
  private presses = 0;
  private last = "";
  private reached = false;
  private miss() {
    if (++this.failures >= 2) {
      this.phase = "stopped";
      return "stop";
    }
    this.phase = "menu";
    return "retry";
  }
  hear(raw: string): string {
    if (this.phase === "stopped") return "stop";
    if (raw.length > 1500) return this.miss();
    const text = raw
      .toLowerCase()
      .replace(/[,’]/g, (x) => (x === "’" ? "'" : " "))
      .replace(/\s+/g, " ")
      .trim();
    if (!text || /^(?:\[?music\]?|♪+|\(music\))$/.test(text))
      return this.phase === "hold" ? "hold" : "silent";
    if (
      /\b(?:please (?:stay on the line|hold)|on hold|hold (?:on|while|for)|next available|your call is important|estimated wait|hold music)\b/.test(
        text,
      )
    ) {
      this.phase = "hold";
      return "hold";
    }
    const keypad = /\b(?:press|keypad|dial|enter|select|push)\b/.test(text);
    if (
      !keypad &&
      /\b(?:how (?:can|may) i (?:help|assist)|i'm back|i am back|are you still there|thanks? (?:you )?for holding[,. ]+this is)\b/.test(
        text,
      )
    ) {
      this.phase = "agent";
      this.reached = true;
      this.failures = 0;
      return "speak";
    }
    if (this.phase === "hold") return "hold";
    if (this.phase === "agent" && !keypad) return "speak";
    const digit = this.reached ? undefined : selection(text);
    if (!digit) return this.miss();
    if (++this.presses > 5) {
      this.phase = "stopped";
      return "stop";
    }
    if (this.last === digit && ++this.failures >= 2) {
      this.phase = "stopped";
      return "stop";
    }
    this.last = digit;
    return digit;
  }
}
export function describe(action: string) {
  return (
    (
      {
        hold: "On hold",
        speak: "Representative",
        retry: "Waiting for a clearer prompt",
        stop: "Menu attempts exhausted",
        silent: "Listening",
      } as Record<string, string>
    )[action] ?? "Key " + action
  );
}
