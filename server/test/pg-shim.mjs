// Stands in for the "pg" package: same Pool.query / Pool.connect shape, backed by in-memory PGlite.
import { PGlite } from '@electric-sql/pglite';
const db = new PGlite();
let txChain = Promise.resolve();
class Pool {
  async query(text, params) {
    if (!params) { const all = await db.exec(text); const last = all.at(-1) ?? { rows: [] }; return { rows: last.rows, rowCount: last.affectedRows ?? last.rows.length }; }
    const r = await db.query(text, params);
    return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
  }
  async connect() {
    let releaseLock;
    const prev = txChain;
    txChain = new Promise((r) => { releaseLock = r; });
    await prev;
    return {
      query: (text, params) => this.query(text, params),
      release: () => releaseLock(),
    };
  }
  on() {}
  async end() {}
}
export default { Pool };
