const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('parallel Mongo cold starts share one connection and buffered find cursors can be awaited',async()=>{
 let connects=0,release;const gate=new Promise(r=>release=r);const rows=[{_id:'report_a_2026-12-05',value:{date:'2026-12-05'}}];const cursor={sort(){return this},limit(){return this},async toArray(){return rows}};
 const c={mongoDb:null,mongoConnecting:null,activeProvider:'mongodb',process:{env:{MONGODB_URI:'test-only'}},log:{info(){},error(){}},mongoose:{connection:{readyState:0,collection(){return {find(){return Promise.resolve(cursor)}}}},async connect(){connects++;await gate;this.connection.readyState=1;return {connected:true}}}};
 const s=fs.readFileSync('api/db.js','utf8').replace(/\r\n/g,'\n');vm.createContext(c);vm.runInContext(s.slice(s.indexOf('async function tryConnectMongo()'),s.indexOf('/**\n * Connect to database')),c);
 const reads=[c.tryConnectMongo(),c.tryConnectMongo(),c.tryConnectMongo()];assert.equal(connects,1);release();await Promise.all(reads);assert.equal(c.mongoConnecting,null);
 c.connect=async()=>{};vm.runInContext(s.slice(s.indexOf('async function listDailyRecords('),s.indexOf('module.exports = {')),c);
 assert.equal((await c.listDailyRecords('report_',{limit:1})).length,1);
 assert.equal((await c.listDailyReportsInRange({startDate:'2026-12-01',endDate:'2026-12-31'})).length,1);
});
