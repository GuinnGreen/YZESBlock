import test from 'node:test';
import assert from 'node:assert/strict';
import {Media} from '../src/media.js';
import {Cancelled} from '../src/core.js';
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
const stream=()=>{const track={readyState:'live',stop(){this.readyState='ended'}};return {getTracks:()=>[track],getVideoTracks:()=>[track],track}};
function setup(getUserMedia){
 const video={paused:true,srcObject:null,style:{},setAttribute(){},remove(){},async play(){this.paused=false}};
 const saved=['document','navigator','isSecureContext'].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]);
 Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:tag=>tag==='video'?video:{},body:{append(){}}}});
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{mediaDevices:{getUserMedia}}});
 Object.defineProperty(globalThis,'isSecureContext',{configurable:true,value:true,writable:true});
 return {media:new Media(),video,restore(){for(const [key,desc] of saved){if(desc)Object.defineProperty(globalThis,key,desc);else delete globalThis[key]}}};
}
test('camera reuses one acquisition for simultaneous and repeated starts',async()=>{
 const d=deferred();let calls=0;const f=setup(()=>{calls++;return d.promise});
 try{const a=f.media.cameraOn(),b=f.media.cameraOn();assert.equal(a,b);d.resolve(stream());await a;await f.media.cameraOn();assert.equal(calls,1)}finally{f.media.cameraOff();f.restore()}
});
test('stop while permission pending releases late camera and never reopens preview',async()=>{
 const d=deferred(),s=stream(),f=setup(()=>d.promise);
 try{const p=f.media.cameraOn();f.media.cameraOff();d.resolve(s);await assert.rejects(p,Cancelled);assert.equal(s.track.readyState,'ended');assert.equal(f.video.srcObject,null)}finally{f.restore()}
});
test('late cancelled acquisition cannot stop a newer successful stream',async()=>{
 const d=deferred(),old=stream(),fresh=stream();let calls=0;const f=setup(()=>++calls===1?d.promise:Promise.resolve(fresh));
 try{const p=f.media.cameraOn();f.media.cameraOff();await f.media.cameraOn();d.resolve(old);await assert.rejects(p,Cancelled);assert.equal(f.video.srcObject,fresh);assert.equal(fresh.track.readyState,'live')}finally{f.media.cameraOff();f.restore()}
});
test('playback failure releases hardware and allows retry',async()=>{
 const first=stream();let calls=0;const f=setup(async()=>++calls===1?first:stream());
 try{f.video.play=async()=>{throw new DOMException('busy','NotReadableError')};await assert.rejects(f.media.cameraOn(),/NotReadableError/);assert.equal(first.track.readyState,'ended');assert.equal(f.video.srcObject,null);f.video.play=async()=>{f.video.paused=false};await f.media.cameraOn();assert.equal(calls,2)}finally{f.media.cameraOff();f.restore()}
});
test('paused camera is released before reacquiring exclusive device',async()=>{
 const old=stream(),fresh=stream();let calls=0;const f=setup(async()=>{calls++;assert.equal(old.track.readyState,'ended');return fresh});
 try{f.video.srcObject=old;await f.media.cameraOn();assert.equal(calls,1);assert.equal(f.video.srcObject,fresh)}finally{f.media.cameraOff();f.restore()}
});
test('insecure LAN HTTP fails with actionable URL before requesting camera',async()=>{
 let calls=0;const f=setup(()=>{calls++});try{globalThis.isSecureContext=false;await assert.rejects(f.media.cameraOn(),/127.0.0.1:4443/);assert.equal(calls,0)}finally{f.restore()}
});
test('permission denial is explained and a later retry can succeed',async()=>{
 let calls=0;const f=setup(async()=>{if(++calls===1)throw new DOMException('denied','NotAllowedError');return stream()});
 try{await assert.rejects(f.media.cameraOn(),/Windows.*NotAllowedError/);await f.media.cameraOn();assert.equal(calls,2)}finally{f.media.cameraOff();f.restore()}
});
test('immediate microphone stop invalidates queued open; delayed start is released before next start',async()=>{
 const f=setup(()=>{});let started=0,stopped=0;const entered=deferred(),permission=deferred();
 const model={type:'聲音',async startAudio(){started++;entered.resolve();await permission.promise},async stopAudio(){stopped++}};
 try {
   const first=f.media.microphoneOn(model);const stop=f.media.stop();await assert.rejects(first,Cancelled);await stop;assert.equal(started,0);
   const pending=f.media.microphoneOn(model);await entered.promise;const release=f.media.stop();const again=f.media.microphoneOn(model);permission.resolve();
   await assert.rejects(pending,Cancelled);await release;await again;assert.equal(started,2);assert.equal(stopped,1);assert(f.media.mic);
   await f.media.stop();assert.equal(stopped,2);assert(!f.media.mic);
 }finally{f.restore()}
});
