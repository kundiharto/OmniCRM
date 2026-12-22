/** Jam tenang kampanye (murni, tanpa DB) — nilainya dari Konfigurasi: campaign.quietStartHour / quietEndHour. */

function localHour(tz: string, d = new Date()) {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: tz }).format(d));
}

/** Waktu berikutnya di luar jam tenang (bawaan 21.00–08.00 waktu workspace). Mulai = selesai → tanpa jam tenang. */
export function nextAllowed(tz: string, QUIET_START = 21, QUIET_END = 8, now = new Date()): Date {
  if (QUIET_START === QUIET_END) return now;
  const h = localHour(tz, now);
  const quiet = QUIET_START > QUIET_END ? h >= QUIET_START || h < QUIET_END : h >= QUIET_START && h < QUIET_END;
  if (!quiet) return now;
  const hoursUntil = (QUIET_END - h + 24) % 24 || 24;
  return new Date(now.getTime() + hoursUntil * 3600_000 - now.getMinutes() * 60_000 + 60_000);
}

