import test from 'node:test';
import assert from 'node:assert/strict';
import {discoverBoards} from '../src/discover-board.js';
function fake(devices) {
 let selected = null;
 const calls = [];
 return {calls, request:async (route, params={}) => {
  calls.push([route, params]);
  if(route==='GetCOM') return JSON.stringify({COM:Object.keys(devices)});
  if(route==='Disconnect') {selected=null;return 'ACK:0';}
  if(route==='ConnectSerialPort') {selected=params.COM;return 'ACK:0';}
  if(route==='GO') return devices[selected][params.Data==='G 10'?0:1];
  throw Error('unexpected write');
 }};
}
test('finds actual 5016B instead of first COM; only queries firmware',async()=>{
 const f=fake({COM1:['',''],COM3:['Arduino:3.1.0','10,14:5']});
 const result=await discoverBoards(f.request);
 assert.deepEqual(result.matches.map(x=>x.port),['COM3']);
 assert(f.calls.filter(([p])=>p==='GO').every(([,p])=>['G 10','G 1'].includes(p.Data)));
 assert.equal(f.calls.at(-1)[0],'Disconnect');
});
test('multiple boards remain ambiguous and blank Nano is not identified',async()=>{
 const f=fake({COM1:['',''],COM3:['Arduino:3.1.0','10:5'],COM7:['Arduino:2.0.0','10:5']});
 assert.equal((await discoverBoards(f.request)).matches.length,2);
});
test('other board tag excluded; cancellation closes current port',async()=>{
 const f=fake({COM1:['Arduino:3.1.0','10:2']});
 assert.equal((await discoverBoards(f.request)).matches.length,0);
 let cancelled=false;
 const r=await discoverBoards(f.request,{progress:()=>{cancelled=true;},cancelled:()=>cancelled});
 assert(r.cancelled);assert.equal(f.calls.at(-1)[0],'Disconnect');
});
test('no serial ports and failed cleanup never proceed to another port',async()=>{
 assert.deepEqual((await discoverBoards(fake({}).request)).matches,[]);
 const f=fake({COM1:['',''],COM3:['','']});let n=0;
 await assert.rejects(discoverBoards(async (r,p)=>r==='Disconnect'&&++n===2?'ERR':f.request(r,p)),/無法確認/);
 assert.equal(f.calls.filter(([r])=>r==='ConnectSerialPort').length,1);
});
test('adoption keeps only a sole match probed last; preferred port is probed last',async()=>{
 const f=fake({COM3:['Arduino:3.1.0','10:5'],COM9:['','']});
 const r=await discoverBoards(f.request,{adopt:true,prefer:'COM3'});
 assert.equal(r.connected,'COM3');
 assert.deepEqual(f.calls.filter(([p])=>p==='ConnectSerialPort').map(([,p])=>p.COM),['COM9','COM3']);
 assert.notEqual(f.calls.at(-1)[0],'Disconnect');
 const two=fake({COM3:['Arduino:3.1.0','10:5'],COM7:['Arduino:3.1.0','10:5']});
 const m=await discoverBoards(two.request,{adopt:true});
 assert.equal(m.connected,null);assert.equal(two.calls.at(-1)[0],'Disconnect');
 const first=fake({COM3:['Arduino:3.1.0','10:5'],COM9:['','']});
 assert.equal((await discoverBoards(first.request,{adopt:true})).connected,null);
});
