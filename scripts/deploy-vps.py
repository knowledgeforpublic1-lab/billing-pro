#!/usr/bin/env python3
"""Build, verify and deploy a Billing release; retain one stateless rollback container."""
import argparse, fcntl, hashlib, json, os, pathlib, subprocess, time, urllib.parse, urllib.request
ROOT = pathlib.Path(__file__).resolve().parents[1]
STATE = pathlib.Path('/home/opc/.billing-deploy')
DOMAIN = 'billing.130.210.67.101.sslip.io'
LABEL = 'com.billingpro.managed=1'

def run(*args, **kwargs):
    return subprocess.run(list(args), check=True, text=True, **kwargs)
def output(*args):
    return subprocess.check_output(list(args), text=True).strip()
def inspect(name):
    return json.loads(output('docker', 'inspect', name))[0]
def verification_inputs():
    digest=hashlib.sha256()
    for name in output('git','-C',str(ROOT),'ls-files').splitlines():
        if name.startswith(('api/','js/','css/','test/','public/')) or name.endswith('.html') or name in ('server.js','package.json','package-lock.json','Dockerfile.vps','.dockerignore','scripts/run-tests.js','scripts/run-vps-tests.js','scripts/software_health_check.js'):
            digest.update(name.encode()+b'\0'+(ROOT/name).read_bytes())
    return digest.hexdigest()
def health(name, sha):
    code = "fetch('http://127.0.0.1:4000/api/health',{signal:AbortSignal.timeout(5000)}).then(r=>r.json()).then(x=>{if(!x.ok||x.release!==process.env.BILLING_RELEASE)process.exit(1)}).catch(()=>process.exit(1))"
    for attempt in range(15):
        if subprocess.run(['docker','exec',name,'node','-e',code],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode == 0: return
        time.sleep(1)
    raise RuntimeError('Candidate health check failed')
def public_health(sha):
    for attempt in range(8):
        try:
            text=output('curl','--resolve',DOMAIN+':443:127.0.0.1','--max-time','5','--silent','--fail','https://'+DOMAIN+'/api/health')
            value=json.loads(text)
            if value.get('ok') and value.get('release')==sha: return
        except (subprocess.CalledProcessError,ValueError): pass
        time.sleep(1)
    raise RuntimeError('Public release check failed')
def configure_telegram(env):
    if not env.get('TELEGRAM_BOT_TOKEN'): return False
    body=urllib.parse.urlencode({'url':env['BILLING_PUBLIC_URL'].rstrip('/')+'/api/telegram/webhook','secret_token':env['TELEGRAM_WEBHOOK_SECRET']}).encode()
    try:
        request=urllib.request.Request('https://api.telegram.org/bot'+env['TELEGRAM_BOT_TOKEN']+'/setWebhook',data=body)
        with urllib.request.urlopen(request,timeout=15) as response:return bool(json.load(response).get('ok'))
    except Exception:return False

def deploy(auto=False, ref='master'):
    if output('git','-C',str(ROOT),'status','--porcelain'):
        raise RuntimeError('Deployment stopped: repository has uncommitted changes')
    if auto:
        run('git','-C',str(ROOT),'fetch','origin',ref,timeout=30)
        run('git','-C',str(ROOT),'merge','--ff-only','origin/'+ref,timeout=30)
    sha=output('git','-C',str(ROOT),'rev-parse','HEAD')
    envfile=STATE/'runtime.env'
    if not envfile.is_file():raise RuntimeError('Configure the owner-only runtime.env file first')
    os.chmod(envfile,0o600)
    env=dict(line.split('=',1) for line in envfile.read_text().splitlines() if line and not line.startswith('#'))
    envhash=hashlib.sha256(envfile.read_bytes()).hexdigest()
    previous=json.loads((STATE/'release.json').read_text()) if (STATE/'release.json').exists() else {}
    current=inspect('billing-pro')
    if current['Config'].get('Labels',{}).get('com.billingpro.release')==sha and previous.get('env_sha256')==envhash:
        print('Current release already verified:',sha[:12]);return
    if current.get('Mounts'):raise RuntimeError('Unexpected application mounts; preserve them before deploying')
    networks=current['NetworkSettings']['Networks']
    if 'studio-production_default' not in networks:raise RuntimeError('Expected private proxy/database network is unavailable')
    logpath=STATE/('deploy-'+time.strftime('%Y%m%d-%H%M%S')+'.log')
    audit='billing-pro-audit:'+sha[:12];image='billing-pro-release:'+sha[:12]
    base=['docker','build','--build-arg','NODE_OPTIONS=--max-old-space-size=192','--label',LABEL,'--label','com.billingpro.release='+sha,'-f',str(ROOT/'Dockerfile.vps')]
    reuse_verified = previous.get('release') == sha and current['Config'].get('Labels',{}).get('com.billingpro.release') == sha
    with logpath.open('w') as log:
        print('Building and testing release',sha[:12],flush=True)
        if not reuse_verified:
            run(*base,'-t',image,str(ROOT),stdout=log,stderr=subprocess.STDOUT)
            run('docker','run','--rm','--memory','256m',image,'npm','audit','--omit=dev','--audit-level=moderate','--fetch-timeout=15000','--fetch-retries=0',stdout=log,stderr=subprocess.STDOUT)
            version=output('docker','run','--rm',image,'node','--version')
            inputs=verification_inputs()
            cachepath=STATE/'verified-inputs.json'
            cache=json.loads(cachepath.read_text()) if cachepath.exists() else {}
            if cache.get('inputs')!=inputs or cache.get('node')!=version:
                run(*base,'--build-arg','BILLING_INCLUDE_DEV=1','-t',audit,str(ROOT),stdout=log,stderr=subprocess.STDOUT)
                run('docker','run','--rm','--memory','512m','--cpus','0.5','-e','NODE_ENV=test','-e','NODE_OPTIONS=--max-old-space-size=384','-v',str(ROOT/'test')+':/app/test:ro',audit,'npm','run','test:vps',stdout=log,stderr=subprocess.STDOUT)
                cachepath.write_text(json.dumps({'inputs':inputs,'node':version,'source_release':sha,'verified_at':time.time()}))
            else:print('Reused passing checks for identical application, test and dependency inputs on',version,flush=True)
    candidate='billing-pro-candidate-'+sha[:12]
    rollback='billing-pro-rollback-'+time.strftime('%Y%m%d-%H%M%S')
    limits=[]
    for flag,key in [('--memory','Memory'),('--memory-swap','MemorySwap')]:
        value=current.get('HostConfig',{}).get(key,0)
        if value:limits.extend([flag,str(value)])
    created=False;switched=False;renamed_old=False
    try:
        run('docker','run','-d','--name',candidate,'--label',LABEL,'--label','com.billingpro.release='+sha,'--restart','unless-stopped','--network','studio-production_default',*limits,'--log-opt','max-size=10m','--log-opt','max-file=3','--env-file',str(envfile),'-e','BILLING_RELEASE='+sha,image,stdout=subprocess.DEVNULL)
        created=True;health(candidate,sha)
        # Exercise the formerly failing cold reader without creating production records.
        code="const db=require('./api/db');const auth=require('./api/auth')({db,config:require('./api/auth-settings')});const workers=require('./api/daily-worker-auth')({db,auth});const routes=require('./api/daily-progress-routes')({db,auth,workers});routes.readData(true).then(x=>{console.log('Cold reader verified; reports:',x.reports.length);process.exit(0)}).catch(e=>{console.error(e.message);process.exit(1)})"
        run('docker','exec',candidate,'node','-e',code,timeout=45)
        run('docker','stop','--time','10','billing-pro',stdout=subprocess.DEVNULL)
        run('docker','rename','billing-pro',rollback);renamed_old=True
        run('docker','rename',candidate,'billing-pro');switched=True
        public_health(sha)
        for name in ['js/daily-progress-standalone.js','js/daily-progress.js','daily-progress.html']:
            body=subprocess.check_output(['curl','--resolve',DOMAIN+':443:127.0.0.1','--max-time','8','--silent','--fail','https://'+DOMAIN+'/'+name+'?release='+sha])
            if hashlib.sha256(body).digest()!=hashlib.sha256((ROOT/name).read_bytes()).digest():raise RuntimeError('Public file mismatch: '+name)
    except Exception:
        if switched:run('docker','rename','billing-pro',candidate)
        if renamed_old:run('docker','rename',rollback,'billing-pro');run('docker','start','billing-pro',stdout=subprocess.DEVNULL)
        elif not inspect('billing-pro')['State']['Running']:run('docker','start','billing-pro',stdout=subprocess.DEVNULL)
        if created:run('docker','rm','-f',candidate,stdout=subprocess.DEVNULL)
        raise
    webhook=configure_telegram(env)
    state={'release':sha,'image':image,'rollback_container':rollback,'env_sha256':envhash,'telegram_webhook_configured':webhook,'verified_at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())}
    temporary=STATE/'release.new.json';temporary.write_text(json.dumps(state,indent=2));temporary.replace(STATE/'release.json')
    older=previous.get('rollback_container','')
    if older and older!=rollback and older.startswith('billing-pro-rollback-'):
        try:
            old=inspect(older)
            if not old['State']['Running'] and not old.get('Mounts'):run('docker','rm',older,stdout=subprocess.DEVNULL)
        except subprocess.CalledProcessError:pass
    keep={inspect('billing-pro')['Image'],inspect(rollback)['Image']}
    for iid in set(output('docker','image','ls','--filter','label='+LABEL,'--format','{{.ID}}').splitlines()):
        try:
            full=output('docker','image','inspect','--format','{{.Id}}',iid)
            if full not in keep:subprocess.run(['docker','image','rm',iid],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        except subprocess.CalledProcessError:pass
    for old in sorted(STATE.glob('deploy-*.log'))[:-3]:old.unlink()
    print('Verified public release:',sha[:12],'; rollback retained:',rollback,'; Telegram webhook configured:',webhook)

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--auto',action='store_true');p.add_argument('--ref',default='master');args=p.parse_args()
    STATE.mkdir(mode=0o700,exist_ok=True)
    with (STATE/'deploy.lock').open('w') as lock:
        try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:raise SystemExit('Another Billing deployment is running')
        deploy(args.auto,args.ref)
