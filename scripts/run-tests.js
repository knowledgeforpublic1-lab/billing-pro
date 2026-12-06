const {spawnSync}=require('node:child_process');
const env={...process.env,NODE_ENV:'test'};
for(const args of [['--test','--test-concurrency=1','test/*.test.js'],['scripts/software_health_check.js'],['test/integration-regression-audit.js']]){
 const result=spawnSync(process.execPath,args,{env,stdio:'inherit'});
 if(result.error){console.error(result.error.message);process.exit(1)}
 if(result.status!==0)process.exit(result.status||1);
}
