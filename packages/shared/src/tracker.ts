/** Tracker website (Fase 30, ADR-0038): klasifikasi sumber kunjungan & validasi event kustom — murni. */
export type VisitSource = 'direct' | 'organic' | 'ads' | 'utm' | 'social' | 'ai' | 'referral';

export const SOURCE_LABEL: Record<VisitSource, string> = {
  direct: 'Langsung', organic: 'Pencarian organik', ads: 'Iklan berbayar', utm: 'Tautan UTM', social: 'Media sosial', ai: 'Asisten AI', referral: 'Situs lain',
};

const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia|brave)\./i;
const SOCIAL = /(^|\.)(facebook\.com|instagram\.com|tiktok\.com|twitter\.com|x\.com|t\.co|youtube\.com|linkedin\.com|pinterest\.com|threads\.net|wa\.me|whatsapp\.com)$/i;
const AI = /(^|\.)(chatgpt\.com|chat\.openai\.com|openai\.com|perplexity\.ai|claude\.ai|gemini\.google\.com|copilot\.microsoft\.com|you\.com|poe\.com|grok\.com|deepseek\.com)$/i;

export interface VisitInput { url?: string; referrer?: string; host?: string }
export interface VisitClass { source: VisitSource; utm: { source?: string; medium?: string; campaign?: string; content?: string; term?: string }; clickId?: string }

const host = (u?: string) => { try { return u ? new URL(u).hostname.toLowerCase().replace(/^www\./, '') : ''; } catch { return ''; } };

export function classifyVisit(i: VisitInput): VisitClass {
  let params = new URLSearchParams();
  try { if (i.url) params = new URL(i.url).searchParams; } catch { /* url tak valid → tanpa parameter */ }
  const g = (k: string) => params.get(k)?.trim().slice(0, 80) || undefined;
  const utm = { source: g('utm_source'), medium: g('utm_medium'), campaign: g('utm_campaign'), content: g('utm_content'), term: g('utm_term') };
  Object.keys(utm).forEach((k) => (utm as Record<string, unknown>)[k] === undefined && delete (utm as Record<string, unknown>)[k]);
  const clickId = g('fbclid') ?? g('gclid') ?? g('ttclid') ?? g('msclkid');
  const ref = host(i.referrer);
  const own = i.host?.replace(/^www\./, '').toLowerCase();
  const refExternal = ref && ref !== own ? ref : '';
  if (refExternal && AI.test(refExternal)) return { source: 'ai', utm, clickId };
  if (clickId || /^(cpc|ppc|paid|paidsocial|paid_social|ads|display)$/i.test(utm.medium ?? '')) return { source: 'ads', utm, clickId };
  if (utm.source || utm.medium || utm.campaign) return { source: 'utm', utm, clickId };
  if (refExternal && SEARCH.test(refExternal)) return { source: 'organic', utm, clickId };
  if (refExternal && SOCIAL.test(refExternal)) return { source: 'social', utm, clickId };
  if (refExternal) return { source: 'referral', utm, clickId };
  return { source: 'direct', utm, clickId };
}

export const EVENT_NAME_RE = /^[a-z][a-z0-9_]{1,39}$/;
export const BUILTIN_EVENTS = ['pageview', 'cta_click', 'form_submit'] as const;
export const MAX_EVENT_PROPS = 10;

/** Event kustom: nama snake_case, maksimum 10 properti bertipe string(≤100)/angka/boolean. */
export function sanitizeProps(raw: unknown): { ok: true; props: Record<string, string | number | boolean> } | { ok: false; error: string } {
  if (raw == null) return { ok: true, props: {} };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'props harus objek' };
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > MAX_EVENT_PROPS) return { ok: false, error: `Maksimum ${MAX_EVENT_PROPS} properti` };
  const props: Record<string, string | number | boolean> = {};
  for (const [k, v] of entries) {
    if (!EVENT_NAME_RE.test(k)) return { ok: false, error: `Nama properti tidak valid: ${k}` };
    if (typeof v === 'string') props[k] = v.slice(0, 100);
    else if (typeof v === 'number' && Number.isFinite(v)) props[k] = v;
    else if (typeof v === 'boolean') props[k] = v;
    else return { ok: false, error: `Tipe properti ${k} harus string, angka, atau boolean` };
  }
  return { ok: true, props };
}
