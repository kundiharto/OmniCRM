/**
 * Normalisasi teks anti-obfuscation (ADR-0019 §3.3) — murni & deterministik.
 * "J.U.D.O.L", "𝐬𝐥𝐨𝐭 𝐠𝐚𝐜𝐨𝐫", "g4c0r", "S L O T" → "judol", "slot gacor", "gacor", "slot".
 */

const LEET: Record<string, string> = { '4': 'a', '@': 'a', '8': 'b', '3': 'e', '6': 'g', '1': 'i', '!': 'i', '|': 'i', '0': 'o', '5': 's', '$': 's', '7': 't', '2': 'z', '9': 'g' };

/** Huruf matematis/fullwidth/circled → ASCII lewat NFKD; diakritik dibuang. */
function foldUnicode(s: string) {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[​-‏⁠﻿]/g, '') // karakter tak terlihat
    .replace(/[ⓐ-ⓩ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x24d0 + 97))
    .replace(/[🅐-🅩]/gu, (c) => String.fromCharCode(c.codePointAt(0)! - 0x1f150 + 97))
    .replace(/[🄰-🅉]/gu, (c) => String.fromCharCode(c.codePointAt(0)! - 0x1f130 + 97))
    .replace(/[🇦-🇿]/gu, (c) => String.fromCharCode(c.codePointAt(0)! - 0x1f1e6 + 97));
}

/** Gabungkan huruf tunggal yang dipisah titik/spasi/strip: "J.U.D.O.L" / "s l o t" → "judol" / "slot". */
function joinSpacedLetters(s: string) {
  return s.replace(/\b(?:[a-z0-9@$!|][\s._\-*·•,/\\]{1,3}){2,}[a-z0-9@$!|]\b/gi, (m) => m.replace(/[\s._\-*·•,/\\]/g, ''));
}

/** Leetspeak hanya di dalam kata yang memuat huruf (angka murni seperti harga tidak diubah). */
function deLeet(s: string) {
  return s.replace(/[a-z0-9@$!|]+/gi, (w) => {
    const letters = (w.match(/[a-z]/gi) ?? []).length;
    const subs = (w.match(/[0-9@$!|]/g) ?? []).length;
    // "g4c0r", "sl0t" diubah; "rp150", "2pcs", "a1" (kode) tidak
    return letters >= 2 && subs > 0 && subs <= letters ? w.replace(/[0-9@$!|]/g, (c) => LEET[c] ?? c) : w;
  });
}

export function normalizeForSpam(input: string) {
  let s = foldUnicode(input).toLowerCase();
  s = joinSpacedLetters(s);
  s = deLeet(s);
  s = s.replace(/(.)\1{2,}/g, '$1$1'); // "gacoooor" → "gacoor"
  return s.replace(/\s+/g, ' ').trim();
}
