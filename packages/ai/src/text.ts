export const STOP = new Set(
  'yang dan atau di ke dari ini itu ada apa apakah kak kakak mau ya untuk dengan saya aku kami kamu anda bisa tidak gak nggak dong sih nya juga sudah belum akan lagi pak bu min admin halo hai the and for with what how is are pakai pakainya gimana bagaimana kenapa mengapa berapa kapan dimana mana tolong info tanya minta mohon boleh'.split(' '),
);

/** Kata kunci pencarian dari kalimat pelanggan, tahan akhiran bahasa Indonesia ("baterainya" → juga "baterai"). */
export function searchTerms(q: string, stop: Set<string> = STOP, max = 12): string[] {
  const out: string[] = [];
  for (const w of q.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []) {
    if (stop.has(w) || out.includes(w)) continue;
    out.push(w);
    const m = /^(.{4,}?)(nya|kah|lah|pun)$/.exec(w);
    if (m && !stop.has(m[1]!) && !out.includes(m[1]!)) out.push(m[1]!);
  }
  return out.slice(0, max);
}
