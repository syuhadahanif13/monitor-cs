// Counters a new branch starts with: Counter 1 … Counter COUNTER_DEFAULT (admin pusat, 2026-12-17; was 3).
// Existing branches were topped up to the same number by migration 0017.
import { randomToken } from './auth.ts';

export const COUNTER_DEFAULT = 5;

type Kueri = { query: (sql: string, params: unknown[]) => Promise<unknown> };

/** Adds Counter 1 … Counter n to a new branch (c: a pool client in a transaction, or the pool). */
export async function buatCounterAwal(c: Kueri, branchId: string, n = COUNTER_DEFAULT) {
  for (let i = 1; i <= n; i++) {
    await c.query('INSERT INTO counters (branch_id, nama, display_token, agent_token) VALUES ($1,$2,$3,$4)', [branchId, `Counter ${i}`, randomToken(), randomToken()]);
  }
}
