import test from 'node:test';
import assert from 'node:assert/strict';
import {Board} from '../src/board.js';
import {Firmware} from '../src/firmware.js';
import {AIState} from '../src/core.js';
test('emergency stop works while ordinary controls are firmware blocked',async()=>{
 const commands=[];const b=new Board(async(p,a)=>p==='IsConnectedWithMode'?'1':(commands.push(a.Data),'ACK:0'));
 b.firmwareBlocked=true;await b.stop();assert.deepEqual(commands,['S 90 2 3 0','S 50 8']);await assert.rejects(b.motor('正轉',10));
});
test('invalidated connection cannot accept a late firmware response',async()=>{
 let release;const f=new Firmware({request:async(p,a)=>a.Data==='G 10'?await new Promise(r=>release=r):'10,45:5'});
 const pending=f.check('COM3');f.invalidate();release('Arduino:3.1.0');await assert.rejects(pending);assert.equal(f.info,null);assert.equal(f.port,null);assert.equal(f.verified,false);
});
test('single LED sends only changed LED after initial synchronization',async()=>{
 const cmds=[];const b=new Board(async(p,a)=>p==='IsConnectedWithMode'?'1':(cmds.push(a.Data),'OK'));
 await b.ledOneRGB(1,1,2,3);cmds.length=0;await b.ledOneRGB(2,4,5,6);assert.equal(cmds.length,1);assert.match(cmds[0],/^S 45 4 1 8/);
});
test('stopped inference retains result but marks it as stopped with timestamp',async()=>{
 const a=new AIState();await a.replace(async()=>({labels:['A'],predict:async()=>[{className:'A',probability:1}]}));await a.classify();a.stop();assert.equal(a.result,'A');assert.equal(a.status,'辨識已停止');assert.ok(a.lastUpdated>0);assert.equal(a.recognizing,false);
});
test('recovery waits for fresh successful flash record and never reflashes',async()=>{
 let record={id:'old',port:'COM3',state:'finished',exitCode:0};let flashes=0;
 const f=new Firmware({status:async()=>record,stop:async()=>{},sleep:async()=>{},changed:()=>{},request:async(p,a)=>{
 if(p==='GetCOM')return '{"COM":["COM3"]}';if(p==='GO')return a.Data==='G 10'?'Arduino:3.1.0':'10,45:5';if(p==='FLASHNANO'){flashes++;throw Error('network');}return 'ACK:0';
 }});
 await f.check('COM3');await assert.rejects(f.update());await assert.rejects(f.recover());assert.equal(f.busy,true);
 record={id:'new',port:'COM3',state:'running'};await assert.rejects(f.recover());assert.equal(f.busy,true);
 record={id:'new',port:'COM3',state:'finished',exitCode:0};await f.recover();assert.equal(f.busy,false);assert.equal(f.verified,true);assert.equal(flashes,1);
});
test('nonzero flasher exit never reports successful verification',async()=>{
 let record=null;const f=new Firmware({status:async()=>record,stop:async()=>{},sleep:async()=>{},changed:()=>{},request:async(p,a)=>{
 if(p==='GetCOM')return '{"COM":["COM3"]}';if(p==='GO')return a.Data==='G 10'?'Arduino:3.1.0':'10,45:5';if(p==='FLASHNANO')record={id:'new',port:'COM3',state:'finished',exitCode:1};return 'ACK:0';}});
 await f.check('COM3');await assert.rejects(f.update(),/燒錄程序/);assert.equal(f.verified,false);
});
test('a failed emergency stop prevents any flash request',async()=>{
 const calls=[];const f=new Firmware({changed:()=>{},stop:async()=>{throw Error('stop failed');},request:async(p,a)=>{calls.push(p);return a.Data==='G 10'?'Arduino:2.0.0':'10:5';}});
 await f.check('COM3');await assert.rejects(f.update(),/stop failed/);assert.ok(!calls.includes('FLASHNANO'));assert.equal(f.busy,false);
});
