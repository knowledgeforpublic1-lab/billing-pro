#!/usr/bin/env python3
"""Enter a rotated Telegram token privately; never store it in shell history or Git."""
import getpass,json,os,pathlib,re,secrets,subprocess,urllib.request
state=pathlib.Path('/home/opc/.billing-deploy');path=state/'runtime.env'
with (state/'deploy.lock').open('w') as lock:
    import fcntl
    fcntl.flock(lock,fcntl.LOCK_EX)
    env=dict(line.split('=',1) for line in path.read_text().splitlines() if line and not line.startswith('#'))
    token=getpass.getpass('New Telegram bot token (hidden): ').strip()
    if not re.fullmatch(r'[0-9]{5,20}:[A-Za-z0-9_-]{30,100}',token):raise SystemExit('Invalid token format. No settings changed.')
    if token==env.get('TELEGRAM_BOT_TOKEN'):raise SystemExit('Enter the newly rotated token. No settings changed.')
    expected=env.get('TELEGRAM_BOT_ID') or env.get('TELEGRAM_BOT_TOKEN','').split(':')[0]
    if expected and token.split(':')[0]!=expected:raise SystemExit('This token belongs to a different bot. No settings changed.')
    try:
        with urllib.request.urlopen('https://api.telegram.org/bot'+token+'/getMe',timeout=15) as response:result=json.load(response)
        if not result.get('ok'):raise ValueError()
    except Exception:raise SystemExit('Unable to validate the new token. No settings changed. Try again when connected.')
    env['TELEGRAM_BOT_TOKEN']=token;env['TELEGRAM_BOT_ID']=token.split(':')[0];env['TELEGRAM_WEBHOOK_SECRET']=secrets.token_urlsafe(32)
    temporary=state/'runtime.new.env';fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600)
    with os.fdopen(fd,'w') as f:f.write(''.join(key+'='+value+'\n' for key,value in env.items()))
    temporary.replace(path)
print('Private configuration updated. Applying the verified release with the new webhook secret...')
raise SystemExit(subprocess.call(['python3',str(pathlib.Path(__file__).with_name('deploy-vps.py'))]))
