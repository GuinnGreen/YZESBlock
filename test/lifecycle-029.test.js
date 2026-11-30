import test from 'node:test';
import assert from 'node:assert/strict';
import {AIState} from '../src/core.js';
import {discoverBoards} from '../src/discover-board.js';
import {inspectFirmware} from '../src/firmware.js';
test('failed pre-swap releases only rejected candidate exactly once',async()=>{
 const ai=new AIState();const old={labels:['old'],dispose(){throw Error('active model disposed')}};
 await ai.replace(async()=>old);ai.beforeSwap=async()=>{throw Error('device cleanup')};let count=0;
 await assert.rejects(ai.replace(async()=>({labels:['candidate'],dispose(){count++}})),/device cleanup/);
 assert.equal(ai.model,old);assert.equal(count,1);
});
test('discovery accepts an exact echo but does not accept conflicting replies or a different board',async()=>{
 const response='G 10\r\nArduino:3.1.0';const results=await discoverBoards(async(route,p)=>route==='GetCOM'?'{"COM":["COM3"]}':route==='GO'?(p.Data==='G 10'?response:'G 1\r\n10,14,45:5'):'ACK:0');
 assert.equal(results.matches.length,1);assert.equal(results.matches[0].compatible,true);
 for(const response of ['G 100\nArduino:3.1.0','Arduino:2.0.0\nArduino:3.1.0','ERR\nArduino:3.1.0','G 10'])assert.equal(inspectFirmware(response,'10,14:5').compatible,false);
 assert.equal(inspectFirmware(response,'10,14:4').compatible,false);
});
