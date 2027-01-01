/** In-memory stand-in for the parts of Appwrite Databases that imports use. */
type Doc = Record<string, unknown> & { $id: string; $createdAt: string };
type ParsedQuery = { method: string; attribute?: string; values?: unknown[] };

const failure = (code: number, message: string) => Object.assign(new Error(message), { code });

/** Whether a document passes a filter query, or null if the query is not a filter. */
function matches(doc: Doc, { method, attribute = "", values = [] }: ParsedQuery): boolean | null {
  const value = String(doc[attribute] ?? "");
  switch (method) {
    case "equal": return values.includes(doc[attribute]);
    case "isNull": return doc[attribute] == null;
    // As in SQL, nothing is greater than or less than a missing value. Agrees with the sort order below.
    case "greaterThan": return doc[attribute] != null && value.localeCompare(String(values[0])) > 0;
    case "lessThan": return doc[attribute] != null && value < String(values[0]);
    case "greaterThanEqual": return value >= String(values[0]);
    case "lessThanEqual": return value <= String(values[0]);
    case "contains": return values.some((part) => value.includes(String(part)));
    case "and": return (values as ParsedQuery[]).every((query) => matches(doc, query));
    case "or": return (values as ParsedQuery[]).some((query) => matches(doc, query));
    default: return null;
  }
}

export class FakeDatabases {
  readonly collections = new Map<string, Doc[]>();
  /** Set to make a write fail, e.g. to imitate a dropped connection. */
  beforeCreate: ((collection: string, id: string) => void) | null = null;
  /** Documents returned, which is what Appwrite charges for. An empty result counts as one. */
  reads = 0;
  private clock = 0;

  all(collection: string): Doc[] {
    if (!this.collections.has(collection)) this.collections.set(collection, []);
    return this.collections.get(collection)!;
  }

  async createDocument(_db: string, collection: string, id: string, data: Record<string, unknown>) {
    this.beforeCreate?.(collection, id);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,35}$/.test(id)) throw failure(400, `Invalid document ID: ${id}`);
    if (this.all(collection).some((doc) => doc.$id === id)) throw failure(409, "Document already exists");
    const doc = { ...data, $id: id, $createdAt: new Date(Date.UTC(2026, 0, 1) + this.clock++).toISOString() };
    this.all(collection).push(doc);
    return structuredClone(doc);
  }

  async getDocument(_db: string, collection: string, id: string) {
    return structuredClone(this.find(collection, id));
  }

  async updateDocument(_db: string, collection: string, id: string, data: Record<string, unknown>) {
    return structuredClone(Object.assign(this.find(collection, id), data));
  }

  async deleteDocument(_db: string, collection: string, id: string) {
    const doc = this.find(collection, id);
    this.collections.set(collection, this.all(collection).filter((item) => item !== doc));
  }

  async listDocuments(_db: string, collection: string, queries: string[] = []) {
    let docs = [...this.all(collection)];
    let limit = 25;
    let offset = 0;
    let cursor: unknown;
    const orders: ((a: Doc, b: Doc) => number)[] = [];
    for (const query of queries.map((text) => JSON.parse(text) as ParsedQuery)) {
      const { method, attribute = "", values = [] } = query;
      const compare = (a: Doc, b: Doc) => String(a[attribute] ?? "").localeCompare(String(b[attribute] ?? ""));
      if (matches({ $id: "", $createdAt: "" }, query) !== null) docs = docs.filter((doc) => matches(doc, query));
      else if (method === "orderAsc") orders.push(compare);
      else if (method === "orderDesc") orders.push((a, b) => compare(b, a));
      else if (method === "limit") limit = Number(values[0]);
      else if (method === "offset") offset = Number(values[0]);
      else if (method === "cursorAfter") cursor = values[0];
      else throw failure(400, `Unsupported query: ${method}`);
    }
    docs.sort((a, b) => orders.reduce((result, order) => result || order(a, b), 0));
    const total = docs.length;
    if (cursor) docs = docs.slice(docs.findIndex((doc) => doc.$id === cursor) + 1);
    const documents = structuredClone(docs.slice(offset, offset + limit));
    this.reads += Math.max(1, documents.length);
    return { total, documents };
  }

  private find(collection: string, id: string): Doc {
    const doc = this.all(collection).find((item) => item.$id === id);
    if (!doc) throw failure(404, "Document not found");
    return doc;
  }
}
