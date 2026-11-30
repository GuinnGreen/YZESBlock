import test from 'node:test';
import assert from 'node:assert/strict';
import {AIState,Cancelled} from '../src/core.js';
import {linkModel} from '../src/model-files.js';
import {Board} from '../src/board.js';
test('cancelled replacement retains old model and disposes late candidate',async()=>{
 const ai=new AIState(()=>{}); const old={labels:['原模型'],dispose(){throw Error('old disposed');}};
 ai.model=old;let finish,disposed=false;
 const pending=ai.replace(()=>new Promise(r=>finish=r));ai.cancelLoad();
 finish({labels:['新模型'],dispose(){disposed=true;}});
 await assert.rejects(pending,Cancelled);assert.equal(ai.model,old);assert(disposed);assert.match(ai.status,/已取消/);
});
test('link download propagates abort and reports real file stage',async()=>{
 const original=globalThis.fetch;const stages=[];const controller=new AbortController();
 globalThis.fetch=async(url,{signal})=>new Promise((resolve,reject)=>{signal.addEventListener('abort',()=>reject(Error('aborted')));});
 try {const pending=linkModel('https://teachablemachine.withgoogle.com/models/test/',{signal:controller.signal,onProgress:s=>stages.push(s)});controller.abort();await assert.rejects(pending,/aborted/);assert.match(stages[0],/model.json/);}finally{globalThis.fetch=original;}
});
test('OLED truncation informs user and unsupported characters fail explicitly',()=>{
 const board=new Board();let notice='';board.onNotice=s=>notice=s;board.run=()=>Promise.resolve();
 board.oled(1,'12345678901234567890123');assert.match(notice,/21/);assert.throws(()=>board.oled(1,'億載'),/英文/);
});
