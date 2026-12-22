#!/usr/bin/env python3
"""Bangun packages/db/data/wilayah-id.tsv.gz dari repo sumber (ADR-0029).

Pakai:
  git clone https://github.com/cahyadsn/wilayah.git        <dir>/wilayah
  git clone https://github.com/cahyadsn/wilayah_kodepos.git <dir>/wilayah_kodepos
  python3 -I scripts/ops/build-region-data.py <dir> "<label keputusan>"
Setelah itu jalankan `npm run db:migrate` (mengimpor bila versi berubah).
"""
import collections, gzip, hashlib, io, json, pathlib, re, subprocess, sys

src = pathlib.Path(sys.argv[1])
decree = sys.argv[2]
out = pathlib.Path(__file__).resolve().parents[2] / 'packages/db/data'


def rows(path):
    s = path.read_text(encoding='utf-8-sig')
    s = re.sub(r'/\*.*?\*/', '', s, flags=re.S)
    return dict((c, v.replace("''", "'").replace("\\'", "'").strip())
                for c, v in re.findall(r"\(\s*'([\d.]+)'\s*,\s*'((?:[^'\\]|''|\\.)*)'\s*\)", s))


def commit(repo):
    sha, date = subprocess.check_output(['git', '-C', str(src / repo), 'log', '-1', '--format=%H %cI'], text=True).split()
    return {'repo': f'https://github.com/cahyadsn/{repo}', 'commit': sha, 'commitDate': date, 'license': 'MIT'}


names = rows(src / 'wilayah/db/wilayah.sql')
postal = rows(src / 'wilayah_kodepos/db/wilayah_kodepos.sql')
shape = re.compile(r'^\d{2}(\.\d{2}(\.\d{2}(\.\d{4})?)?)?$')
bad = [c for c in names if not shape.match(c) or ('.' in c and c.rsplit('.', 1)[0] not in names)]
assert not bad, f'kode tidak valid / yatim: {bad[:5]}'
counts = collections.Counter(len(c.split('.')) for c in names)
missing = [c for c in names if len(c.split('.')) == 4 and not re.fullmatch(r'\d{5}', postal.get(c, ''))]

buf = io.BytesIO()
with gzip.GzipFile(fileobj=buf, mode='wb', mtime=0) as gz:
    for c in sorted(names):
        gz.write(f'{c}\t{names[c]}\t{postal.get(c, "") if len(c) == 13 else ""}\n'.encode())
data = buf.getvalue()
out.mkdir(parents=True, exist_ok=True)
(out / 'wilayah-id.tsv.gz').write_bytes(data)
sources = [commit('wilayah'), commit('wilayah_kodepos')]
meta = {
    'version': f'{sources[0]["commit"][:10]}-{sources[1]["commit"][:10]}',
    'decree': decree,
    'sources': sources,
    'counts': {'provinsi': counts[1], 'kabupatenKota': counts[2], 'kecamatan': counts[3], 'kelurahanDesa': counts[4]},
    'villagesWithoutPostalCode': len(missing),
    'rows': len(names),
    'sha256': hashlib.sha256(data).hexdigest(),
}
(out / 'wilayah-id.meta.json').write_text(json.dumps(meta, indent=2) + '\n')
lic = ''.join(f'== {s["repo"]}\n\n{(src / s["repo"].rsplit("/", 1)[1] / "LICENSE").read_text()}\n\n' for s in sources)
(out / 'LICENSE-wilayah.txt').write_text(lic)
print(json.dumps(meta, indent=2))
print(len(data), 'byte')
