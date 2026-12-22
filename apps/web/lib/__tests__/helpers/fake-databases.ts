/** In-memory stand-in for the parts of Appwrite Databases that imports use. */
type Doc = Record<string, unknown> & { $id: string; $createdAt: string };
type ParsedQuery = { method: string; attribute?: string; values?: unknown[] };

const failure = (code: number, message: string) => Object.assign(new Error(message), { code });

export class FakeDatabases {
  readonly collections = new Map<string, Doc[]>();
  /** Set to make a write fail, e.g. to imitate a dropped connection. */
  beforeCreate: ((collection: string, id: string) => void) | null = null;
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
    let cursor: unknown;
    for (const query of queries.map((text) => JSON.parse(text) as ParsedQuery)) {
      const { method, attribute = "", values = [] } = query;
      const compare = (a: Doc, b: Doc) => String(a[attribute] ?? "").localeCompare(String(b[attribute] ?? ""));
      if (method === "equal") docs = docs.filter((doc) => values.includes(doc[attribute]));
      else if (method === "greaterThanEqual") docs = docs.filter((doc) => String(doc[attribute]) >= String(values[0]));
      else if (method === "lessThanEqual") docs = docs.filter((doc) => String(doc[attribute]) <= String(values[0]));
      else if (method === "orderAsc") docs.sort(compare);
      else if (method === "orderDesc") docs.sort((a, b) => compare(b, a));
      else if (method === "limit") limit = Number(values[0]);
      else if (method === "cursorAfter") cursor = values[0];
      else throw failure(400, `Unsupported query: ${method}`);
    }
    const total = docs.length;
    if (cursor) docs = docs.slice(docs.findIndex((doc) => doc.$id === cursor) + 1);
    return { total, documents: structuredClone(docs.slice(0, limit)) };
  }

  private find(collection: string, id: string): Doc {
    const doc = this.all(collection).find((item) => item.$id === id);
    if (!doc) throw failure(404, "Document not found");
    return doc;
  }
}
