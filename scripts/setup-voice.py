#!/usr/bin/env python3
"""Install a natural-sounding local voice (Piper) for voice notes, without account keys.
Downloads about 63 MB once: the voice model, checked against a pinned SHA-256."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import urllib.request

ROOT=Path(__file__).resolve().parent.parent

def main():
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
    print('The Piper voice is ready. Voice notes now use it instead of the basic system voice. (Piper is GPL-licensed software that Relay runs as a separate program.)')

if __name__=='__main__':
    try:main()
    except Exception as error:print('Voice setup could not finish: '+str(error));raise SystemExit(1)
