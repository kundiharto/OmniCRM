/** Jenis relasi antarkontak + kebalikannya (ADR-0040). Satu sumber kebenaran untuk API & UI. */
export const RELATION_TYPES = ['pasangan', 'anak', 'orang_tua', 'saudara', 'kakek_nenek', 'cucu', 'kerabat', 'rekan', 'atasan', 'bawahan', 'teman', 'lainnya'] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const RELATION_LABEL: Record<RelationType, string> = {
  pasangan: 'Pasangan',
  anak: 'Anak',
  orang_tua: 'Orang tua',
  saudara: 'Saudara',
  kakek_nenek: 'Kakek/nenek',
  cucu: 'Cucu',
  kerabat: 'Kerabat',
  rekan: 'Rekan kerja',
  atasan: 'Atasan',
  bawahan: 'Bawahan',
  teman: 'Teman',
  lainnya: 'Lainnya',
};

/** Kebalikan relasi: bila B adalah `anak` dari A, maka A adalah `orang_tua` dari B. */
export const RELATION_INVERSE: Record<RelationType, RelationType> = {
  pasangan: 'pasangan',
  anak: 'orang_tua',
  orang_tua: 'anak',
  saudara: 'saudara',
  kakek_nenek: 'cucu',
  cucu: 'kakek_nenek',
  kerabat: 'kerabat',
  rekan: 'rekan',
  atasan: 'bawahan',
  bawahan: 'atasan',
  teman: 'teman',
  lainnya: 'lainnya',
};

/**
 * Konvensi: baris relasi pada kontak A bernilai "B adalah <relation>-nya A" (mis. A punya relasi "anak" bernama B → B anak A).
 * Cermin pada B: "A adalah <inverse(relation)>-nya B" (A orang tua B).
 */
export const inverseRelation = (r: string): RelationType => RELATION_INVERSE[r as RelationType] ?? 'lainnya';
export const isRelationType = (r: string): r is RelationType => (RELATION_TYPES as readonly string[]).includes(r);
