import { sql } from 'drizzle-orm';
import { PUBSUB } from '@omni/shared';
import { db, log, redis } from './context.ts';

type Job = { name: string; everyMs: number; run: () => Promise<void> };
const jobs: Job[] = [];

/** Daftarkan pekerjaan berkala (pengingat tugas, kampanye terjadwal, sequence, …). */
export function every(name: string, everyMs: number, run: () => Promise<void>) {
  jobs.push({ name, everyMs, run });
}

/** Kunci Redis sederhana agar pekerjaan berkala tidak berjalan ganda bila ada >1 worker. */
async function withLock(name: string, ttlMs: number, fn: () => Promise<void>) {
  const key = `lock:sched:${name}`;
  if (!(await redis.set(key, String(process.pid), 'PX', ttlMs, 'NX'))) return;
  try {
    await fn();
  } finally {
    await redis.del(key);
  }
}

export function startScheduler() {
  const timers = jobs.map((j) =>
    setInterval(() => {
      withLock(j.name, Math.max(j.everyMs, 10_000), j.run).catch((err) => log.error({ err, job: j.name }, 'job terjadwal gagal'));
    }, j.everyMs),
  );
  return () => timers.forEach(clearInterval);
}

/** Diteruskan ke mesin notifikasi di API (ADR-0030). */
export function notifyUser(n: { userId: string; type: string; taskId?: string; title?: string; body?: string; link?: string }) {
  return redis.publish(PUBSUB.notify, JSON.stringify(n));
}

// ── Pengingat tugas tindak lanjut ────────────────────────────────────────────
every('task-reminders', 30_000, async () => {
  const due = await db.execute<{ id: string; assignee_id: string }>(sql`
    update tasks t set reminded_at = now()
    from (select id from tasks k where status = 'open' and due_at <= now() and reminded_at is null and assignee_id is not null
            -- sedang menunggu pihak lain atau terhalang tugas lain → belum diingatkan (ADR-0031)
            and (waiting_since is null or waiting_until <= now())
            and not exists (select 1 from tasks b where b.id = k.blocked_by_task_id and b.status = 'open')
          order by due_at limit 200 for update skip locked) d
    where t.id = d.id
    returning t.id, t.assignee_id`);
  for (const t of due) await notifyUser({ userId: t.assignee_id, type: 'task.due', taskId: t.id });
});
