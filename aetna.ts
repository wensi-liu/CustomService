const keys = [
  "originalPaid",
  "newPaid",
  "originalShare",
  "newShare",
  "paid",
  "bill",
] as const;
export type Figures = Partial<
  Record<(typeof keys)[number] | "service", string>
>;

export function validatedFigures(raw: unknown): Figures | undefined {
  if (raw === null) return undefined;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error();
  const allowed = new Set<string>([...keys, "service"]);
  if (Object.keys(raw).some((k) => !allowed.has(k))) throw Error();
  const input = raw as Record<string, unknown>,
    result: Figures = {};
  for (const k of keys) {
    const v = input[k];
    if (v === undefined || v === "") continue;
    if (typeof v !== "string" || !/^\d{1,8}(\.\d{1,2})?$/.test(v))
      throw Error();
    result[k] = v;
  }
  if (!Object.keys(result).length) throw Error();
  const date = input.service;
  if (date !== undefined && date !== "") {
    if (
      typeof date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw Error();
    result.service = date;
  }
  return result;
}
