import { DurableObject } from "cloudflare:workers";

export interface LimitStatus {
  ok: boolean;
  used: number;
  limit: number;
  remaining: number;
  resetsAt: string;
}

/**
 * One global instance counting real builds per UTC day.
 * Durable Objects serialize requests, so concurrent visitors can't overshoot the cap.
 */
export class DailyLimit extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, n INTEGER NOT NULL)");
  }

  private today(): { day: string; resetsAt: string } {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
    return { day, resetsAt: new Date(next).toISOString() };
  }

  private used(day: string): number {
    const rows = this.ctx.storage.sql.exec("SELECT n FROM usage WHERE day = ?", day).toArray();
    return rows.length ? Number(rows[0].n) : 0;
  }

  status(limit: number): LimitStatus {
    const { day, resetsAt } = this.today();
    const used = this.used(day);
    return { ok: used < limit, used, limit, remaining: Math.max(0, limit - used), resetsAt };
  }

  /** Atomically take one build from today's budget. ok=false when the cap is reached. */
  reserve(limit: number): LimitStatus {
    const { day, resetsAt } = this.today();
    this.ctx.storage.sql.exec("DELETE FROM usage WHERE day < ?", day);
    const used = this.used(day);
    if (used >= limit) return { ok: false, used, limit, remaining: 0, resetsAt };
    this.ctx.storage.sql.exec(
      "INSERT INTO usage (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1", day);
    return { ok: true, used: used + 1, limit, remaining: limit - used - 1, resetsAt };
  }
}
