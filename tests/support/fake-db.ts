/**
 * An in-memory stand-in for the Prisma client, for tests that must not touch a database. It evaluates `where`
 * (equality, in, not, comparisons, AND/OR/NOT, is/some/none and nested relations) against rows that carry their
 * relations as nested objects, so a filter that a service forgets makes the test fail. A transaction that throws
 * restores every table. An operator it does not know throws instead of matching.
 */
type Row = Record<string, unknown>;
export interface Call {
  key: string;
  tx: boolean;
  args: Record<string, unknown> | undefined;
}

const isPlain = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);
const value = (v: unknown) => (v instanceof Date ? v.getTime() : v);
const OPERATORS = new Set(["equals", "in", "notIn", "not", "gt", "gte", "lt", "lte", "contains", "mode", "is", "some", "none"]);

function operator(op: string, actual: unknown, expected: unknown): boolean {
  switch (op) {
    case "equals": return value(actual ?? null) === value(expected);
    case "in": return (expected as unknown[]).includes(actual);
    case "notIn": return !(expected as unknown[]).includes(actual);
    case "not": return isPlain(expected) ? !field(actual, expected) : value(actual ?? null) !== value(expected);
    case "gt": return (value(actual) as number) > (value(expected) as number);
    case "gte": return (value(actual) as number) >= (value(expected) as number);
    case "lt": return (value(actual) as number) < (value(expected) as number);
    case "lte": return (value(actual) as number) <= (value(expected) as number);
    case "contains": return String(actual ?? "").toLowerCase().includes(String(expected).toLowerCase());
    case "mode": return true;
    case "is": return expected === null ? (actual ?? null) === null : isPlain(actual) && matches(actual, expected as Row);
    case "some": return Array.isArray(actual) && actual.some((r) => matches(r as Row, expected as Row));
    case "none": return !Array.isArray(actual) || !actual.some((r) => matches(r as Row, expected as Row));
    default: throw new Error(`fake-db: unknown operator ${op}`);
  }
}

function field(actual: unknown, expected: unknown): boolean {
  if (!isPlain(expected)) return value(actual ?? null) === value(expected);
  const keys = Object.keys(expected);
  if (keys.length > 0 && keys.every((k) => OPERATORS.has(k))) return keys.every((k) => operator(k, actual, expected[k]));
  if (keys.some((k) => OPERATORS.has(k))) throw new Error(`fake-db: mixed condition ${keys.join(", ")}`);
  if (Array.isArray(actual)) throw new Error("fake-db: a list relation needs some or none");
  return isPlain(actual) && matches(actual, expected);
}

export function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (expected === undefined) return true;
    if (key === "AND") return (Array.isArray(expected) ? expected : [expected]).every((w) => matches(row, w as Row));
    if (key === "OR") return (expected as Row[]).some((w) => matches(row, w));
    if (key === "NOT") return !matches(row, expected as Row);
    // A compound unique key: { businessId_phoneE164: { businessId, phoneE164 } }.
    if (key.includes("_") && isPlain(expected) && !(key in row)) return matches(row, expected);
    return field(row[key], expected);
  });
}

export function createFakeDb() {
  const tables: Record<string, Row[]> = {};
  const calls: Call[] = [];
  let sequence = 0;
  let raw: ((text: string, values: unknown[]) => unknown[] | undefined) | null = null;
  const table = (name: string) => (tables[name] ??= []);

  function model(name: string, tx: boolean) {
    return new Proxy({}, {
      get: (_t, method: string) => async (args?: { where?: Row; data?: unknown; create?: Row; update?: Row }) => {
        calls.push({ key: `${name}.${method}`, tx, args });
        const rows = table(name);
        const found = () => rows.filter((r) => matches(r, args?.where));
        const insert = (data: Row) => {
          const row = { id: `${name}-${++sequence}`, createdAt: new Date(), ...data };
          rows.push(row);
          return row;
        };
        switch (method) {
          case "findFirst":
          case "findUnique": return found()[0] ?? null;
          case "findFirstOrThrow":
          case "findUniqueOrThrow": {
            const row = found()[0];
            if (!row) throw new Error(`fake-db: no ${name}`);
            return row;
          }
          case "findMany": return found();
          case "count": return found().length;
          case "groupBy": return [];
          case "aggregate": return { _sum: {}, _count: { _all: found().length } };
          case "create": return insert(args!.data as Row);
          case "createMany": return { count: (args!.data as Row[]).map(insert).length };
          case "update": {
            const row = found()[0];
            if (!row) throw new Error(`fake-db: no ${name} to update`);
            return Object.assign(row, args!.data);
          }
          case "updateMany": return { count: found().map((r) => Object.assign(r, args!.data)).length };
          case "upsert": {
            const row = found()[0];
            return row ? Object.assign(row, args!.update) : insert(args!.create!);
          }
          case "delete":
          case "deleteMany": {
            const gone = found();
            tables[name] = rows.filter((r) => !gone.includes(r));
            return { count: gone.length };
          }
          default: throw new Error(`fake-db: ${name}.${method} is not supported`);
        }
      },
    });
  }

  function client(tx: boolean): unknown {
    return new Proxy({}, {
      get: (_t, name: string) => {
        if (name === "then") return undefined;
        if (name === "$transaction")
          return async (fn: (c: unknown) => Promise<unknown>) => {
            const before = Object.fromEntries(Object.entries(tables).map(([k, rows]) => [k, rows.map((r) => ({ ...r }))]));
            try {
              return await fn(client(true));
            } catch (error) {
              for (const k of Object.keys(tables)) tables[k] = before[k] ?? [];
              throw error;
            }
          };
        // Sequences and row locks.
        if (name === "$queryRaw")
          return async (parts: readonly string[], ...values: unknown[]) => {
            const text = parts.join("?");
            calls.push({ key: "$queryRaw", tx, args: { text, values } });
            return raw?.(text, values) ?? [{ value: ++sequence }];
          };
        if (name === "$executeRaw") return async () => 1;
        return model(name, tx);
      },
    });
  }

  return {
    db: client(false),
    calls,
    table,
    reset(rows: Record<string, Row[]>) {
      for (const k of Object.keys(tables)) delete tables[k];
      for (const [k, r] of Object.entries(rows)) tables[k] = r.map((x) => ({ ...x }));
      calls.length = 0;
      sequence = 0;
      raw = null;
    },
    /** Answers raw queries; undefined falls back to a sequence value. */
    onRaw(answer: NonNullable<typeof raw>) {
      raw = answer;
    },
    /** The write calls made, e.g. ["expense.create"]. */
    writes: () => calls.filter((c) => /^(create|update|upsert|delete)/.test(c.key.split(".")[1]!)).map((c) => c.key),
  };
}
