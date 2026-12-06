const fs=require('node:fs'),{spawnSync}=require('node:child_process');
// These browser-workbook stress tests are covered by the full pre-push
// suite. Keep the shared 1 GB production VPS free of their large heap peaks.
const browserStress=new Set(['calculations.test.js','daily-progress-export-range.test.js','daily-progress-regressions.test.js','daily-progress-share-excel.test.js']);
const files=fs.readdirSync('test').filter(name=>name.endsWith('.test.js')&&!browserStress.has(name)).map(name=>'test/'+name);
console.log('VPS verification: server and bounded client tests on the production Node version. Full browser workbook stress coverage runs before push.');
for(const args of [['--test','--test-concurrency=2',...files],['scripts/software_health_check.js'],['test/integration-regression-audit.js']]){
 const r=spawnSync(process.execPath,args,{env:{...process.env,NODE_ENV:'test'},stdio:'inherit'});if(r.error||r.status!==0)process.exit(r.status||1);
}
