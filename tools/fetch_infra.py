"""Build data/infra.json from Väylä's open rail infrastructure register (Digitraffic infra-api, CC BY 4.0).

One record per interval between operating points (liikennepaikkaväli): number of tracks, length,
line number and line-km midpoint, plus a simplified geometry for matching delay sections to it.
Usage: python3 tools/fetch_infra.py   (writes data/infra.json)
"""
import gzip, json, math, urllib.request
BASE = 'https://rata.digitraffic.fi/infra-api/0.8'
def get(name):
    req = urllib.request.Request(f'{BASE}/{name}.json?srsName=crs:84', headers={'Digitraffic-User': 'rail-delay-intelligence-demo', 'Accept-Encoding': 'gzip'})
    with urllib.request.urlopen(req, timeout=120) as r:  # urllib follows the 307 to the current version
        data = r.read()
        return json.loads(gzip.decompress(data) if r.headers.get('Content-Encoding') == 'gzip' else data)
first = lambda v: v[0] if isinstance(v, list) else v

places = {first(v)['tunniste']: first(v) for v in get('rautatieliikennepaikat').values()}
code = lambda oid: (places.get(oid, {}).get('lyhenne') or '').upper()

def simplify(pts, n=12):
    if len(pts) <= n: return pts
    step = (len(pts) - 1) / (n - 1)
    return [pts[round(i * step)] for i in range(n)]

out = []
for v in get('liikennepaikkavalit').values():
    v = first(v)
    lines = [p for part in (v.get('geometria') or []) for p in part]
    if not lines: continue
    km = v['ratakmvalit'][0] if v.get('ratakmvalit') else None
    if km:
        a = km['alku']['ratakm'] * 1000 + km['alku']['etaisyys']; b = km['loppu']['ratakm'] * 1000 + km['loppu']['etaisyys']
        length_km = abs(b - a) / 1000; mid = (a + b) / 2
        mid_label = f"{km['ratanumero']} km {int(mid // 1000)}+{int(mid % 1000):03d}"
    else:
        length_km = sum(math.dist(p, q) for p, q in zip(lines, lines[1:])) * 80; mid_label = ''
    m = lines[len(lines) // 2]
    out.append({
        'id': v['tunniste'], 'a': code(v['alkuliikennepaikka']), 'b': code(v['loppuliikennepaikka']),
        'tracks': len(v.get('raiteet') or []), 'km': round(length_km, 2), 'line': km['ratanumero'] if km else '',
        'midKm': mid_label, 'mid': [round(m[1], 5), round(m[0], 5)],
        'geom': [[round(p[1], 5), round(p[0], 5)] for p in simplify(lines)],
    })
json.dump({'source': 'Väylävirasto / Fintraffic infra-api 0.8 (CC BY 4.0)', 'intervals': out}, open('data/infra.json', 'w'), separators=(',', ':'), ensure_ascii=False)
print(len(out), 'intervals')
