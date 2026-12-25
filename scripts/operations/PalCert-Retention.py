#!/usr/bin/python3
"""Install once as root on the PalCert production host. Default: preview only."""
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path('/var/lib/palcert-deploy')
BIN = Path('/usr/local/sbin/palcert-retention.py')
UNITS = Path('/etc/systemd/system')
SERVICES = ('api','web','worker','document-engine','migrate')
PREFIX = 'ghcr.io/palcertcom/palcert-'
DOCKER = '/usr/bin/docker'
NAME = 'palcert-retention'
SERVICE = """[Unit]
Description=Retain three verified PalCert releases
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I /usr/local/sbin/palcert-retention.py --apply
TimeoutStartSec=10min
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
UMask=0077
"""
WATCH = """[Unit]
Description=Run PalCert retention after an atomic successful deployment receipt
[Path]
PathChanged=/var/lib/palcert-deploy/current.json
Unit=palcert-retention.service
[Install]
WantedBy=multi-user.target
"""
TIMER = """[Unit]
Description=Catch up after a reboot or deployment lock contention
[Timer]
OnBootSec=5min
OnUnitActiveSec=30min
Unit=palcert-retention.service
[Install]
WantedBy=timers.target
"""

def need(ok, msg):
    if not ok:
        raise ValueError(msg)

def read(path):
    st = path.lstat()
    need(path.is_file() and not path.is_symlink() and st.st_uid == 0 and not st.st_mode & 0o022, 'unsafe state file')
    return json.loads(path.read_bytes())

def releases(root):
    current = read(root/'current.json')
    verified = []
    for receipt in root.glob('*/receipt.json'):
        need(not receipt.parent.is_symlink(), 'unsafe directory')
        r = read(receipt)
        if r.get('outcome') != 'success':
            continue
        sha = r['commit']
        need(re.fullmatch('[a-f0-9]{40}', sha), 'invalid commit')
        raw = (receipt.parent/'release-manifest.json').read_bytes()
        need('sha256:'+hashlib.sha256(raw).hexdigest() == r['manifestDigest'], 'manifest mismatch')
        m = json.loads(raw)
        need(m['commit']==sha and m['registry']=='ghcr.io' and len(m['images'])==5, 'unexpected manifest')
        refs = {}
        for service in SERVICES:
            image = m['images']['documentEngine' if service=='document-engine' else service]
            ref = PREFIX+service+'@'+image['digest']
            need('ghcr.io/'+image['repository']==PREFIX+service and re.fullmatch('sha256:[a-f0-9]{64}',image['digest']), 'invalid image')
            refs[service] = ref
        verified.append((dt.datetime.fromisoformat(r['verifiedAt'].replace('Z','+00:00')),r,refs))
    verified.sort(key=lambda x:x[0],reverse=True)
    need(verified and verified[0][1]==current, 'no matching successful deployment')
    distinct = {}
    for _,r,refs in verified:
        distinct.setdefault(r['commit'],refs)
    return distinct

def docker(*args):
    return subprocess.check_output([DOCKER,*args],text=True,timeout=90,stderr=subprocess.PIPE,
        env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin','HOME':'/root','DOCKER_HOST':'unix:///var/run/docker.sock'}).strip()

def plan(history,run):
    protected = list(history)[:3]
    inventory = set(run('image','ls','--no-trunc','--digests','--format','{{.Repository}}@{{.Digest}}').splitlines())
    keep = {v for sha in protected for v in history[sha].values()}
    need(keep <= inventory, 'protected release incomplete')
    used = set()
    live = {}
    containers = run('ps','-aq','--no-trunc').splitlines()
    need(containers, 'no containers')
    for c in json.loads(run('container','inspect',*containers)):
        used.add(c['Image'])
        if c['State']['Running']:
            live[c['Name']] = c
    def inspect(ref):
        return json.loads(run('image','inspect',ref))[0]
    for sha in protected:
        for service,ref in history[sha].items():
            info = inspect(ref)
            need(info['Config']['Labels'].get('org.opencontainers.image.revision')==sha, 'protected revision mismatch')
            used.add(info['Id'])
            if sha == protected[0] and service!='migrate':
                c = live['/palcert-prod-'+service+'-1']
                need(c['Image']==info['Id'] and c['State']['Health']['Status']=='healthy','runtime health or image mismatch')
    selected = {}
    for sha in list(history)[3:]:
        for service,ref in history[sha].items():
            if ref in keep or ref not in inventory:
                continue
            im = inspect(ref)
            if im['Id'] in used or (im['Config'].get('Labels') or {}).get('org.opencontainers.image.revision')!=sha:
                continue
            # Some image stores expose the digest reference as a pseudo-tag.
            # Allow only that identity or the repository's literal <none> tag.
            tags = set(im.get('RepoTags') or [])
            allowed = {ref, PREFIX+service+':<none>', '<none>:<none>'}
            if set(im.get('RepoDigests') or [])!={ref} or not tags <= allowed:
                continue
            selected[ref]=im['Id']
    return selected

def clean(apply):
    need(ROOT.is_dir() and not ROOT.is_symlink() and ROOT.stat().st_uid==0 and not ROOT.stat().st_mode & 0o022, 'unsafe deploy directory')
    with (ROOT/'deploy.lock').open('r+') as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('BUSY delayed until next timer')
            return False
        need(not (ROOT/'blocked.json').exists(),'deployment blocked')
        history = releases(ROOT)
        latest = next(iter(history))
        marker = ROOT/'retention-verified-v2.json'
        if apply and marker.exists() and read(marker)==read(ROOT/'current.json'):
            return True
        before = shutil.disk_usage('/var/lib/docker').free
        targets = plan(history,docker)
        print('CURRENT',latest[:12],'KEEP',min(3,len(history)),'CANDIDATES',len(targets))
        if not apply:
            return True
        for ref,image in targets.items():
            need(re.fullmatch('sha256:[0-9a-f]{64}', image), 'invalid local id')
            docker('image','rm','--no-prune',image)
        need(not plan(history,docker), 'unexpected remaining targets')
        tmp = marker.with_suffix('.tmp')
        tmp.write_text(json.dumps(read(ROOT/'current.json')))
        tmp.replace(marker)
        free = shutil.disk_usage('/var/lib/docker').free
        print('VERIFIED removed',len(targets),'freed_GiB',round((free-before)/2**30,3),'available_GiB',round(free/2**30,3))
        return True

def install():
    need(clean(False),'retry after deployment')
    files = {BIN:Path(__file__).read_bytes(),**{UNITS/(NAME+'.'+k):v.encode() for k,v in [('path',WATCH),('timer',TIMER),('service',SERVICE)]}}
    for path,content in files.items():
        need(not path.is_symlink() and (not path.exists() or (path.read_bytes()==content and path.stat().st_uid==0 and not path.stat().st_mode & 0o022)), 'existing file differs')
    for path,content in files.items():
        if not path.exists():
            with path.open('xb') as f:
                f.write(content)
            path.chmod(0o700 if path==BIN else 0o644)
    def ctl(*args):
        subprocess.run(['/usr/bin/systemctl',*args],check=True)
    ctl('daemon-reload')
    for suffix in ('.path','.timer'):
        ctl('enable','--now',NAME+suffix)
        ctl('is-active',NAME+suffix)
    ctl('start',NAME+'.service')
    ctl('show',NAME+'.service','-p','Result')
    print('RETENTION_INSTALLED')

if __name__=='__main__':
    os.umask(0o077)
    need(os.geteuid()==0,'root required')
    if sys.argv[1:]==['--install']:
        install()
    elif sys.argv[1:] in ([],['--apply']):
        clean(bool(sys.argv[1:]))
    else:
        sys.exit('usage: --install | --apply | no flag for preview')
