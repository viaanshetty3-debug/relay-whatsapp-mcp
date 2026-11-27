#!/usr/bin/env python3
"""Rebuild deploy/piper-catalog.json from Piper's published voice list, at the pinned revision.
Run only when updating the pin:  python3 scripts/build-voice-catalog.py [path-to-voices.json]
Without an argument it downloads voices.json (about 250 KB) from the revision named in deploy/piper-voice.json."""
import json
from pathlib import Path
import sys
import urllib.request

ROOT=Path(__file__).resolve().parent.parent

def main():
    pin=json.loads((ROOT/'deploy/piper-voice.json').read_text())
    if len(sys.argv)>1:source=json.loads(Path(sys.argv[1]).read_text())
    else:
        url='https://huggingface.co/'+pin['repository']+'/resolve/'+pin['revision']+'/voices.json'
        with urllib.request.urlopen(url,timeout=120) as response:source=json.load(response)
    voices=[]
    for key,item in sorted(source.items()):
        files=[{'path':path,'size':meta['size_bytes'],'md5':meta['md5_digest']} for path,meta in sorted(item['files'].items()) if path.endswith('.onnx') or path.endswith('.onnx.json')]
        if len(files)!=2:continue
        language=item['language']
        voices.append({
            'id':key,'name':item['name'],'quality':item['quality'],'speakers':item.get('num_speakers',1),
            'language':language['code'],'languageName':language['name_english'],'country':language['country_english'],'family':language['family'],
            'speakerNames':sorted(item.get('speaker_id_map',{}),key=lambda n:item['speaker_id_map'][n]) if item.get('num_speakers',1)>1 else [],
            'files':files})
    catalog={'repository':pin['repository'],'revision':pin['revision'],'voices':voices}
    (ROOT/'deploy/piper-catalog.json').write_text(json.dumps(catalog,separators=(',',':'),ensure_ascii=False)+'\n')
    print(len(voices),'voices written;',len({v['language'] for v in voices}),'regional languages;',sum(max(1,v['speakers']) for v in voices),'speakers')

if __name__=='__main__':main()
