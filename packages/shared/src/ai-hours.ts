/** Jam Kerja AI (Fase 29, ADR-0037): murni, tanpa DB. Nilai dari Konfigurasi `jamai.*`. */
export interface AiHoursCfg {
  mode: 'off' | 'outside';
  startHour: number;
  endHour: number;
  days: 'weekdays' | 'mon_sat' | 'every_day';
}

function localParts(tz: string, d: Date) {
  const f = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', weekday: 'short', timeZone: tz }).formatToParts(d);
  return { hour: Number(f.find((p) => p.type === 'hour')!.value), weekday: f.find((p) => p.type === 'weekday')!.value };
}

/** true bila TIM sedang bertugas pada waktu `now` (zona waktu workspace). */
export function isTeamOnShift(cfg: Pick<AiHoursCfg, 'startHour' | 'endHour' | 'days'>, tz: string, now = new Date()): boolean {
  const { hour, weekday } = localParts(tz, now);
  const dayOk = cfg.days === 'every_day' || (cfg.days === 'mon_sat' ? weekday !== 'Sun' : weekday !== 'Sat' && weekday !== 'Sun');
  if (!dayOk) return false;
  if (cfg.startHour === cfg.endHour) return true;
  return cfg.startHour < cfg.endHour ? hour >= cfg.startHour && hour < cfg.endHour : hour >= cfg.startHour || hour < cfg.endHour;
}

/** Siapa yang bertugas: 'ai' bila mode aktif dan di luar jam kerja tim; selain itu 'team'. Mode mati → null (tidak mengatur). */
export function aiHoursShift(cfg: AiHoursCfg, tz: string, now = new Date()): 'ai' | 'team' | null {
  if (cfg.mode !== 'outside') return null;
  return isTeamOnShift(cfg, tz, now) ? 'team' : 'ai';
}

export const TEMPERATURE_PRESETS = { consistent: 0.2, balanced: 0.5, creative: 0.9 } as const;
