#!/usr/bin/env python3
"""Install natural-sounding local voices (Piper) for voice notes, without account keys.
No arguments: the default English voice, about 63 MB, checked against a pinned SHA-256.
  --list                 show every language and voice with its download size
  --voice ID [ID ...]    install voices by id, for example fr_FR-siwis-medium
  --language CODE        install every voice for a language: fr, fr_FR, en_GB ...
  --all                  install every voice (about 12 GB)
Voices from the catalog are checked against the MD5 that Piper publishes for the pinned revision."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import urllib.request

ROOT=Path(__file__).resolve().parent.parent

def catalog():return json.loads((ROOT/'deploy/piper-catalog.json').read_text())

def pick(data,args):
    voices=data['voices'];chosen={}
    for wanted in args.voice or []:
        match=[v for v in voices if v['id']==wanted]
        if not match:raise RuntimeError('Unknown voice '+wanted+'. Run with --list to see them.')
        chosen[wanted]=match[0]
    for code in args.language or []:
        match=[v for v in voices if v['language']==code or v['family']==code or v['language'].lower()==code.lower()]
        if not match:raise RuntimeError('No voices for language '+code+'. Run with --list to see them.')
        for v in match:chosen[v['id']]=v
    if args.all:chosen={v['id']:v for v in voices}
    return list(chosen.values())

def megabytes(n):return '%.0f MB'%(n/1e6)

def show(data):
    last=None
    for v in sorted(data['voices'],key=lambda v:(v['languageName'],v['country'],v['id'])):
        if (v['languageName'],v['country'])!=last:last=(v['languageName'],v['country']);print('\n%s (%s) [%s]'%(v['languageName'],v['country'],v['language']))
        print('  %-34s %-8s %3d speaker(s)  %s'%(v['id'],v['quality'],v['speakers'],megabytes(v['files'][0]['size'])))
    total=sum(v['files'][0]['size'] for v in data['voices']);print('\n%d voices, %d regional languages, %s in all.'%(len(data['voices']),len({v['language'] for v in data['voices']}),'%.1f GB'%(total/1e9)))

def fetch(data,voice,folder):
    for item in voice['files']:
        name=Path(item['path']).name;target=folder/name
        if target.exists() and target.stat().st_size==item['size'] and hashlib.md5(target.read_bytes()).hexdigest()==item['md5']:continue
        print('Downloading %s (%s)'%(name,megabytes(item['size'])),flush=True)
        url='https://huggingface.co/'+data['repository']+'/resolve/'+data['revision']+'/'+item['path']
        temp=target.with_suffix(target.suffix+'.partial');digest=hashlib.md5()
        with urllib.request.urlopen(url,timeout=120) as response,temp.open('wb') as output:
            while True:
                block=response.read(1024*1024)
                if not block:break
                digest.update(block);output.write(block)
        if digest.hexdigest()!=item['md5'] or temp.stat().st_size!=item['size']:temp.unlink();raise RuntimeError('Voice file checksum did not match: '+name)
        temp.replace(target);target.chmod(0o600)

def main():
    parser=argparse.ArgumentParser(description='Install Piper voices for Relay voice notes');parser.add_argument('--list',action='store_true');parser.add_argument('--voice',nargs='+');parser.add_argument('--language',nargs='+');parser.add_argument('--all',action='store_true');args=parser.parse_args()
    if args.list:show(catalog());return
    python=next((p for p in ['/Library/Frameworks/Python.framework/Versions/3.12/bin/python3',shutil.which('python3.12'),shutil.which('python3.11'),shutil.which('python3')] if p and Path(p).is_file()),None)
    if not python:raise RuntimeError('Install Python 3.10 or newer, then run this launcher again.')
    environment=ROOT/'.voice-venv';executable=environment/('Scripts/python.exe' if os.name=='nt' else 'bin/python')
    if not executable.exists():subprocess.run([python,'-m','venv',str(environment)],check=True)
    subprocess.run([str(executable),'-m','pip','install','--disable-pip-version-check','--cache-dir',str(ROOT/'.voice-models/pip-cache'),'-r',str(ROOT/'deploy/voice-requirements.txt')],check=True)
    manifest=json.loads((ROOT/'deploy/piper-voice.json').read_text());folder=ROOT/'.voice-models';folder.mkdir(mode=0o700,parents=True,exist_ok=True)
    for name,sha in manifest['files'].items():
        target=folder/name
        if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest()==sha:continue
        print('Downloading voice: '+name,flush=True)
        url='https://huggingface.co/'+manifest['repository']+'/resolve/'+manifest['revision']+'/'+manifest['folder']+'/'+name
        temp=target.with_suffix(target.suffix+'.partial')
        with urllib.request.urlopen(url,timeout=120) as response,temp.open('wb') as output:shutil.copyfileobj(response,output,1024*1024)
        if hashlib.sha256(temp.read_bytes()).hexdigest()!=sha:temp.unlink();raise RuntimeError('Voice file checksum did not match')
        temp.replace(target);target.chmod(0o600)
    chosen=pick(catalog(),args)
    if chosen:
        total=sum(f['size'] for v in chosen for f in v['files']);print('Installing %d voice(s), %s in all.'%(len(chosen),megabytes(total)),flush=True)
        for v in chosen:fetch(catalog(),v,folder)
    print('The Piper voice is ready. Voice notes now use it instead of the basic system voice. (Piper is GPL-licensed software that Relay runs as a separate program.)')

if __name__=='__main__':
    try:main()
    except Exception as error:print('Voice setup could not finish: '+str(error));raise SystemExit(1)
