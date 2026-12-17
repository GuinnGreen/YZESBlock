import test from 'node:test';
import assert from 'node:assert/strict';
import {Firmware,inspectFirmware,STANDARD_VERSION} from '../src/firmware.js';
function fixture({type='5',after=STANDARD_VERSION,flashError=false}={}) {
 const calls=[];let flashed=false;
 const fw=new Firmware({sleep:async()=>{},stop:async()=>calls.push('STOP'),changed:()=>{},request:async(path,p)=>{
 calls.push(path+':'+JSON.stringify(p));
 if(path==='GetCOM')return '{"COM":["COM3"]}';
 if(path==='GO')return p.Data==='G 10'?(flashed?after:'Arduino:2.0.0'):'10,14,45:'+type;
 if(path==='FLASHNANO'){flashed=true;if(flashError)throw Error('network');}
 return 'ACK:0';
 }});return {fw,calls};
}
test('firmware identity distinguishes supported 5016B from other boards and empty replies',()=>{
 assert.equal(inspectFirmware(STANDARD_VERSION,'10,45:5').compatible,true);
 assert.equal(inspectFirmware(STANDARD_VERSION,'10,45:4').compatible,false);
 assert.equal(inspectFirmware('','ERR').board5016B,false);
});
test('connection check never flashes without confirmation',async()=>{
 const {fw,calls}=fixture();await fw.check('COM3');assert.equal(fw.verified,false);assert.ok(!calls.some(x=>x.startsWith('FLASH')));
});
test('confirmed update stops, disconnects, flashes once and verifies without restarting scripts',async()=>{
 const {fw,calls}=fixture();await fw.check('COM3');await fw.update();
 assert.equal(fw.verified,true);assert.equal(fw.busy,false);
 assert.equal(calls.filter(x=>x.startsWith('FLASHNANO')).length,1);
 assert.ok(calls.indexOf('STOP')<calls.findIndex(x=>x.startsWith('Disconnect')));
 assert.ok(calls.findIndex(x=>x.startsWith('Disconnect'))<calls.findIndex(x=>x.startsWith('FLASHNANO')));
});
test('Wi-Fi and unknown board never flash',async()=>{
 for(const [type,port] of [['4','COM3'],['5',null]]){const {fw,calls}=fixture({type});await fw.check(port);await assert.rejects(fw.update());assert.ok(!calls.some(x=>x.startsWith('FLASH')))}
});
test('ACK from flasher alone cannot claim success',async()=>{
 const {fw}=fixture({after:'Arduino:2.0.0'});await fw.check('COM3');await assert.rejects(fw.update(),/驗證/);assert.equal(fw.verified,false);
});
test('unknown flash outcome stays locked and prevents a second flash',async()=>{
 const {fw,calls}=fixture({flashError:true});await fw.check('COM3');await assert.rejects(fw.update());assert.equal(fw.busy,true);await assert.rejects(fw.update());assert.equal(calls.filter(x=>x.startsWith('FLASH')).length,1);
});
test('missing selected port cancels before flash',async()=>{
 const {fw,calls}=fixture();await fw.check('COM8');await assert.rejects(fw.update(),/消失/);assert.ok(!calls.some(x=>x.startsWith('FLASH')));
});
import {Board} from '../src/board.js';
test('firmware gate blocks hardware commands',async()=>{
 const calls=[];const b=new Board(async(...args)=>{calls.push(args);return '1'});b.firmwareBlocked=true;
 await assert.rejects(b.ledRGB(0,0,0),/韌體/);assert.equal(calls.length,0);
});
test('failed motor stop still attempts buzzer stop',async()=>{
 const commands=[];const b=new Board(async(path,p)=>{if(path==='IsConnectedWithMode')return '1';commands.push(p.Data);return p.Data.startsWith('S 90')?'ERR':'OK'});
 await assert.rejects(b.stop(),/停止/);assert.deepEqual(commands,['S 90 2 3 0','S 50 8']);
});
test('identity tolerates whitespace and command echo without accepting unrelated output',()=>{
 assert.equal(inspectFirmware(' Arduino : 3.1.0\r\n','G 1\r\n10, 45 : 5\r\n').compatible,true);
 for(const raw of ['10,45:4','10,45:255','10,45:5\n10,45:4','garbage 10,45:5','10,,45:5']) assert.equal(inspectFirmware(STANDARD_VERSION,raw).board5016B,false);
});
test('identity explains empty, unset, other, conflicting and malformed replies',()=>{
 for(const [raw,reason] of [['','empty'],['10,45:255','unset'],['10,45:4','other'],['10,45:5\n10,45:4','conflict'],['ERR','malformed']]) {
 const info=inspectFirmware(STANDARD_VERSION,raw);assert.equal(info.reason,reason);assert.ok(info.message);assert.equal(info.rawCapabilities,raw);
 }
});
test('identity retries incomplete replies but never retries a known other board',async()=>{
 let count=0;
 const fw=new Firmware({sleep:async()=>{},request:async(_,{Data})=>Data==='G 10'?STANDARD_VERSION:(++count<3?'':'10,45:5')});
 assert.equal((await fw.check('COM3')).compatible,true);assert.equal(count,3);
 count=0;fw.request=async(_,{Data})=>Data==='G 10'?STANDARD_VERSION:(count++,'10,45:4');
 assert.equal((await fw.check('COM3')).reason,'other');assert.equal(count,1);
});
test('cancelled identity retry cannot query a replacement connection',async()=>{
 let queries=0;const fw=new Firmware({request:async()=>{queries++;return '';},sleep:async()=>fw.invalidate()});
 await assert.rejects(fw.check('COM3'),/連線已變更/);assert.equal(queries,2);
});
test('unreadable board query is bounded and retains final diagnostics',async()=>{
 let count=0;const fw=new Firmware({sleep:async()=>{},request:async(_,{Data})=>Data==='G 10'?STANDARD_VERSION:(count++,'ERR')});
 const info=await fw.check('COM3');assert.equal(count,3);assert.equal(info.attempts,3);assert.equal(info.rawCapabilities,'ERR');assert.equal(fw.verified,false);
 await assert.rejects(fw.update(),/板型/);
});
function blankFixture({wrongVersion=false,failWrite=false,portMissing=false}={}) {
 let flashed=false,tag=255;const calls=[];let record=null;
 const fw=new Firmware({sleep:async()=>{},stop:async options=>calls.push(['STOP',options]),changed:()=>{},status:async()=>record,
 request:async(path,p)=>{
 calls.push([path,p]);
 if(path==='GetCOM')return JSON.stringify({COM:portMissing?[]:['COM3']});
 if(path==='FLASHNANO'){flashed=true;record={id:'fresh',port:'COM3',state:'finished',exitCode:0};return 'ACK:0';}
 if(path==='GO'){
  if(!flashed)return '';
  if(p.Data==='G 10')return wrongVersion?'Arduino:2.0.0':STANDARD_VERSION;
  if(p.Data==='G 1')return '10,32,45:'+tag;
  if(p.Data==='S 32 920 5'){if(!failWrite)tag=5;return 'OK';}
  if(p.Data==='G 33 920')return String(tag);
 }
 return 'ACK:0';
 }});return {fw,calls};
}
test('explicit first setup accepts blank firmware and verifies EEPROM then reconnects',async()=>{
 const {fw,calls}=blankFixture();await fw.check('COM3');
 await fw.update({initialize:true,confirmed:true,port:'COM3'});
 assert.equal(fw.verified,true);assert.equal(fw.info.board5016B,true);
 assert.deepEqual(calls.find(c=>c[0]==='STOP')[1],{localOnly:true});
 assert.equal(calls.filter(c=>c[0]==='FLASHNANO').length,1);
 const write=calls.findIndex(c=>c[1]?.Data==='S 32 920 5');
 assert.ok(write>calls.findIndex(c=>c[0]==='FLASHNANO'));
 assert.ok(calls.slice(write+1).some(c=>c[0]==='ConnectSerialPort'));
});
test('first setup requires explicit confirmation and selected existing USB port',async()=>{
 for(const options of [{initialize:true,port:'COM3'},{initialize:true,confirmed:true,port:null},{initialize:true,confirmed:true,port:'COM8'}]){
 const {fw,calls}=blankFixture();await assert.rejects(fw.update(options));assert.equal(calls.some(c=>c[0]==='FLASHNANO'),false);
 }
});
test('first setup refuses EEPROM changes with wrong flashed version and refuses failed readback',async()=>{
 for(const options of [{wrongVersion:true},{failWrite:true}]){
 const {fw,calls}=blankFixture(options);await fw.check('COM3');await assert.rejects(fw.update({initialize:true,confirmed:true,port:'COM3'}));assert.equal(fw.verified,false);
 assert.equal(calls.filter(c=>c[0]==='FLASHNANO').length,1);
 if(options.wrongVersion)assert.equal(calls.some(c=>c[1]?.Data==='S 32 920 5'),false);
 }
});
test('failed identity request retains selected port and diagnostic for first setup',async()=>{
 const fw=new Firmware({request:async()=>{throw Error('timeout');}});
 const info=await fw.check('COM3');assert.equal(info.reason,'unavailable');assert.equal(fw.port,'COM3');assert.match(info.message,/timeout/);assert.equal(fw.verified,false);
});
test('first setup can recover a lost flash response without flashing twice',async()=>{
 const {fw,calls}=blankFixture();const request=fw.request;
 fw.request=async(...args)=>{const result=await request(...args);if(args[0]==='FLASHNANO')throw Error('lost response');return result;};
 await assert.rejects(fw.update({initialize:true,confirmed:true,port:'COM3'}));assert.equal(fw.busy,true);
 await fw.recover();assert.equal(fw.verified,true);assert.equal(fw.info.boardType,5);
 assert.equal(calls.filter(c=>c[0]==='FLASHNANO').length,1);
});
test('bitmap capability is read from the board, not assumed from the version', () => {
  assert.equal(inspectFirmware('Arduino:3.1.0', '10,11,13,14,16,21,25,26,31,32,44,45,48,54,60:5').oledBitmap, true);
  assert.equal(inspectFirmware('Arduino:3.1.0', '10,11,13,14,16,21,22,24,25,26,27,31,32,41,43,44,45,48,54,56,58:5').oledBitmap, false);
  assert.equal(inspectFirmware('Arduino:3.1.0', '10,11,13,14,16,21,25,26,31,32,44,45,48,54,60:5').compatible, true);
});
test('identity recognises Quno board tag 6 as a known, compatible board', () => {
  const quno = inspectFirmware(STANDARD_VERSION, '10,11,70:6');
  assert.equal(quno.board, 'quno');
  assert.equal(quno.boardQuno, true);
  assert.equal(quno.board5016B, false);
  assert.equal(quno.compatible, true);
  assert.equal(quno.reason, 'confirmed');
  assert.match(quno.message, /Quno/);
  const b5016 = inspectFirmware(STANDARD_VERSION, '10,11,70:5');
  assert.equal(b5016.board, '5016B');
  assert.equal(b5016.boardQuno, false);
  for (const [raw, reason] of [['10,11,70:255', 'unset'], ['10,11,70:7', 'other']]) {
    const info = inspectFirmware(STANDARD_VERSION, raw);
    assert.equal(info.board, null);
    assert.equal(info.reason, reason);
    assert.equal(info.compatible, false);
  }
});

test('first-time setup preselects Quno for an Arduino-VID port and 5016B otherwise', async () => {
  const {defaultBoardForPort} = await import('../src/firmware.js');
  assert.equal(defaultBoardForPort({id: 'USB-2341:0043', info: {usbVendorId: 0x2341}}), 'quno');
  assert.equal(defaultBoardForPort({id: 'USB-2341:0043'}), 'quno');
  assert.equal(defaultBoardForPort({id: 'USB-1A86:7523', info: {usbVendorId: 0x1a86}}), '5016B');
  assert.equal(defaultBoardForPort(null), '5016B');
});
