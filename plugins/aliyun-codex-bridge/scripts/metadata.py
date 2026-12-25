"""Collect only public classifications for the exact versions embedded in the CLI."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import gzip
import json
import re
import subprocess
import sys

catalog = json.loads(gzip.decompress((Path(__file__).resolve().parents[1] / 'mcp/catalog.json.gz').read_bytes()))
dest = Path(sys.argv[1]) / catalog['version'] / 'classification'
dest.mkdir(parents=True, exist_ok=True)

def fetch(p):
    code, version = p['code'], p.get('version', '')
    if not p['commands']:
        return
    assert re.fullmatch('[a-z0-9-]+', code) and re.fullmatch('[A-Za-z0-9._-]+', version)
    path = dest / (code + '.json')
    if path.exists():
        return
    url = 'https://api.aliyun.com/meta/v1/products/%s/versions/%s/api-docs.json' % (code, version)
    try:
        raw = subprocess.check_output(['curl','-q','-fsS','--compressed','--max-time','40',
            '--max-filesize','50000000',url], stderr=subprocess.DEVNULL, timeout=46)
        result = json.loads(raw)
        if result['info']['version'] != version or result['info']['product'].lower() != code:
            return code
        actions = {key: [info.get('operationType'), sorted(set(a.get('operationType') or '?' for a in info.get('ramActions') or [])),bool(info.get('deprecated'))] for key,info in result['apis'].items()}
        path.write_text(json.dumps({'version':version,'actions':actions},separators=(',',':')))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError):
        return code

with ThreadPoolExecutor(5) as workers:
    missing = list(filter(None,workers.map(fetch,catalog['products'])))
print('Classified products:',len(list(dest.glob('*.json'))),'unavailable:',len(missing),missing[:25])
