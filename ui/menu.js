'use strict';
const $=id=>document.getElementById(id);
const names=['Roll','Pitch','Yaw',L('Throttle','Gas')];
const tabs=es
  ?['Emisora','PID','Rates','Dron','OSD','Práctica','Inicio','En juego']
  :['Radio','PID','Rates','Drone','OSD','Practice','Start','In game'];
// Same order as tabs: what each page is for.
const leads=es
  ?['Conecta, calibra y asigna los canales de tu mando.','Cómo corrige el dron.','Cuánto gira con cada movimiento de los sticks.','Modelo, piezas, tacto, viento, daños y freestyle.','Lo que ves escrito sobre la imagen, y la cámara.','Vuela aquí con teclado o mando, y revisa vuelos grabados.','Comprueba lo que falta y a volar.','Piloto, enlace con el juego, rendimiento y sonido.']
  :['Connect, calibrate and assign the channels of your controller.','How the drone corrects itself.','How far it turns for each stick movement.','Model, parts, feel, wind, damage and freestyle.','What is written over the picture, and the camera.','Fly here with keyboard or controller, and review recorded flights.','Check what is missing and fly.','Pilot, link with the game, performance and sound.'];
// The menu, by what you are doing. A tab keeps its number: saved sessions and links use it.
const tabGroups=[
  [L('Fly','Volar'),[6,7,5]],
  [L('Tune','Ajustar'),[3,1,2]],
  [L('Set up','Configurar'),[0,4]]
];
const DEFAULT_AUDIO={enabled:true,volume:0.18,motors:0.42,wind:0.25};
const STOCK_PID=[[60,45,35,25,90],[60,45,35,25,90],[100,45,0,20,90]];
const DEFAULT_PID_PROFILES=[
  [[60,45,35,25,90],[60,45,35,25,90],[100,45,0,20,90]],
  [[72,50,42,30,115],[74,52,44,32,115],[110,48,0,22,100]],
  [[46,40,28,20,65],[46,40,28,20,65],[85,38,0,16,70]]
];
const DEFAULT_MASTERS={gain:1,pd:1,propwash:1,ff:1};
const DEFAULT_RATE_PROFILES=[
  {rateType:0,rates:[[100,10,70],[100,10,70],[100,10,70]],throttleMid:50,throttleExpo:0},
  {rateType:1,rates:[[130,45,27],[130,45,27],[120,35,25]],throttleMid:45,throttleExpo:15},
  {rateType:1,rates:[[110,62,43],[110,62,43],[100,50,35]],throttleMid:50,throttleExpo:25}
];
const DEFAULT_FEEL={propPower:100,propwash:0,drag:100,lift:100,idle:10,throttleCap:100,antiGravity:3.5,tpa:20,tpaBreak:1650,throttleMid:50,throttleExpo:0,angleLimit:55};
const DEFAULT_WIND={speed:0,dir:0};
const DEFAULT_VIDEO={lens:0,bodycam:0,analog:false,link:0,look:1};
const cleanVideo=v=>{const at=(x,most)=>Math.max(0,Math.min(most,x|0));return{lens:at(v?.lens,3),bodycam:at(v?.bodycam,3),analog:!!v?.analog,link:at(v?.link,4),look:at(v?.look??1,3)}};
const DEFAULT_GAMEPLAY={damage:0,freestyle:false,people:true,leds:true,simpleCraft:false};

$('lang').value=es?'es':'en';
$('lang').onchange=()=>{localStorage.setItem('fpvi-lang',$('lang').value);sessionStorage.setItem('tab',current);location.reload()};
$('save').textContent=L('Export','Exportar');
$('importBtn').textContent=L('Import','Importar');
$('note').textContent=L('Saved on this computer','Guardado en este equipo');

const profile=JSON.parse(localStorage.getItem('fpvi-v1')||'null')||{
  version:'1.0.0',
  stickMode:2,
  pid:STOCK_PID.map(r=>r.slice()),
  rates:names.slice(0,3).map(()=>[100,10,70]),
  devices:{}
};
profile.version='1.0.0';
if(typeof profile.stickMode!=='number'||profile.stickMode<1||profile.stickMode>4)profile.stickMode=2;
profile.craft={...factory,...profile.craft};
if(!Array.isArray(profile.pidProfiles)||profile.pidProfiles.length!==3){
  profile.pidProfiles=DEFAULT_PID_PROFILES.map((p,i)=>i===0?profile.pid.map(r=>r.slice()):p.map(r=>r.slice()));
}
if(typeof profile.pidProfile!=='number'||profile.pidProfile<0||profile.pidProfile>2)profile.pidProfile=0;
if(!profile.pidMasters)profile.pidMasters={...DEFAULT_MASTERS};
if(!profile.pidBase)profile.pidBase=profile.pid.map(r=>r.slice());
if(typeof profile.rateType!=='number'||profile.rateType<0||profile.rateType>4)profile.rateType=0;
function sanitizeRateState(){
  const clampNum=(v,lo,hi,def)=>Number.isFinite(+v)?Math.max(lo,Math.min(hi,+v)):def;
  const clampRow=r=>Array.isArray(r)&&r.length>=3
    ?[Math.round(clampNum(r[0],0,255,100)),Math.round(clampNum(r[1],0,100,10)),Math.round(clampNum(r[2],0,99,70))]
    :[100,10,70];
  profile.rateType=Math.max(0,Math.min(4,Math.round(clampNum(profile.rateType,0,4,0))));
  profile.rateProfile=Math.max(0,Math.min(2,Math.round(clampNum(profile.rateProfile,0,2,0))));
  profile.linkRollPitch=Boolean(profile.linkRollPitch);
  if(!Array.isArray(profile.rates)||profile.rates.length!==3){
    profile.rates=DEFAULT_RATE_PROFILES[0].rates.map(r=>r.slice());
  }else{
    profile.rates=profile.rates.map(clampRow);
  }
  const f=profile.feel&&typeof profile.feel==='object'?profile.feel:{};
  profile.throttleMid=Math.round(clampNum(profile.throttleMid??f.throttleMid,10,90,50));
  profile.throttleExpo=Math.round(clampNum(profile.throttleExpo??f.throttleExpo,0,100,0));
  profile.angleLimit=Math.round(clampNum(profile.angleLimit??f.angleLimit,15,85,55)*10)/10;
  const slotDefaults=i=>({
    rateType:DEFAULT_RATE_PROFILES[i].rateType,
    rates:DEFAULT_RATE_PROFILES[i].rates.map(r=>r.slice()),
    throttleMid:DEFAULT_RATE_PROFILES[i].throttleMid,
    throttleExpo:DEFAULT_RATE_PROFILES[i].throttleExpo
  });
  if(!Array.isArray(profile.rateProfiles)||profile.rateProfiles.length!==3){
    profile.rateProfiles=[0,1,2].map(slotDefaults);
  }else{
    profile.rateProfiles=profile.rateProfiles.map((s,i)=>{
      const def=slotDefaults(i);
      if(!s||typeof s!=='object')return def;
      const rows=Array.isArray(s.rates)&&s.rates.length===3?s.rates.map(clampRow):def.rates;
      return {
        rateType:Math.max(0,Math.min(4,Math.round(clampNum(s.rateType,0,4,def.rateType)))),
        rates:rows,
        throttleMid:Math.round(clampNum(s.throttleMid,10,90,def.throttleMid)),
        throttleExpo:Math.round(clampNum(s.throttleExpo,0,100,def.throttleExpo))
      };
    });
  }
  // Keep active slot synced with active profile rate fields.
  profile.rateProfiles[profile.rateProfile]={
    rateType:profile.rateType,
    rates:profile.rates.map(r=>r.slice()),
    throttleMid:profile.throttleMid,
    throttleExpo:profile.throttleExpo
  };
}
if(typeof profile.pauseInMenu!=='boolean')profile.pauseInMenu=true;
if(typeof profile.manualDisarm!=='boolean')profile.manualDisarm=false;
if(typeof profile.perfProfile!=='number'||profile.perfProfile<0||profile.perfProfile>3)profile.perfProfile=2;
if(!profile.perfDefault100V1){
  if(!profile.perfProfile)profile.perfProfile=2;
  profile.perfDefault100V1=true;
  if(localStorage.getItem('fpvi-v1'))localStorage.setItem('fpvi-v1',JSON.stringify(profile));
}
if(typeof profile.camSyncMode!=='number'||profile.camSyncMode<0||profile.camSyncMode>1)profile.camSyncMode=0;
profile.feel={...DEFAULT_FEEL,...(profile.feel&&typeof profile.feel==='object'?profile.feel:{})};
profile.wind={...DEFAULT_WIND,...(profile.wind&&typeof profile.wind==='object'?profile.wind:{})};
profile.gameplay={...DEFAULT_GAMEPLAY,...(profile.gameplay&&typeof profile.gameplay==='object'?profile.gameplay:{})};profile.video=cleanVideo(profile.video);
sanitizeRateState();
profile.feel.throttleMid=profile.throttleMid;
profile.feel.throttleExpo=profile.throttleExpo;
profile.feel.angleLimit=profile.angleLimit;

// One-time audioV3 migration: old V1 (0.22/0.80/0.25) or V2 (0.35/0.85/0.30) defaults -> half-volume 0.18/0.42/0.25.
// Preserves custom user-edited values!
if(!profile.audioV3){
  const a=profile.audio;
  const near=(x,y)=>typeof x==='number'&&Math.abs(x-y)<1e-6;
  const isV1=a&&near(a.volume,0.22)&&near(a.motors,0.80)&&near(a.wind,0.25);
  const isV2=a&&near(a.volume,0.35)&&near(a.motors,0.85)&&near(a.wind,0.30);
  if(!a||isV1||isV2){
    profile.audio={...DEFAULT_AUDIO};
  }else if(typeof a==='object'&&a!==null){
    profile.audio={
      enabled:a.enabled??true,
      volume:Number.isFinite(a.volume)?a.volume:DEFAULT_AUDIO.volume,
      motors:Number.isFinite(a.motors)?a.motors:DEFAULT_AUDIO.motors,
      wind:Number.isFinite(a.wind)?a.wind:DEFAULT_AUDIO.wind
    };
  }else{
    profile.audio={...DEFAULT_AUDIO};
  }
  profile.audioV3=true;
  profile.audioV2=true;
  if(localStorage.getItem('fpvi-v1'))localStorage.setItem('fpvi-v1',JSON.stringify(profile));
}

let current=0, device, key='', mapping, calibration, capture, start, signature='';
let livePushTimer=0, lastLiveSeq=0, livePolling=false;
window.liveState=null;

// The bridge checks again. A chosen part stretches each limit to its own value.
function isValidLiveCraft(c){
  const own=craftModel(c)?.craft||{};
  return Object.entries(CRAFT_LIMITS).every(([k,[lo,hi]])=>
    Number.isFinite(+c[k])&&c[k]>=Math.min(lo,own[k]??lo)&&c[k]<=Math.max(hi,own[k]??hi));
}

function buildLivePayload(){
  const cam=profile.camera||{fov:110,tilt:10,hud:true,cross:true};
  const bf=cam.bf||{};
  const audio=profile.audio||DEFAULT_AUDIO;
  const c=profile.craft||factory;
  const f={...DEFAULT_FEEL,...profile.feel};
  const w={...DEFAULT_WIND,...profile.wind};
  const out={
    flightMode:profile.flightMode|0,
    pidProfile:profile.pidProfile|0,
    rateType:Math.max(0,Math.min(4,profile.rateType|0)),
    osdProfile:(bf.profile|0),
    doubleRotation:!!profile.doubleRotation,
    emulate:!!c.emulate,
    pauseInMenu:!!profile.pauseInMenu,
    manualDisarm:!!profile.manualDisarm,
    perfProfile:Math.max(0,Math.min(3,profile.perfProfile|0)),
    camSyncMode:Math.max(0,Math.min(1,profile.camSyncMode|0)),
    video:cleanVideo(profile.video),
    gameplay:{damage:Math.max(0,Math.min(2,profile.gameplay?.damage|0)),freestyle:!!profile.gameplay?.freestyle,people:profile.gameplay?.people!==false,leds:profile.gameplay?.leds!==false,simpleCraft:!!profile.gameplay?.simpleCraft},
    pid:profile.pid.map(r=>r.map(v=>Math.round(v))),
    rates:profile.rates.map(r=>r.map(v=>Math.round(v))),
    feel:{
      propPower:Math.max(50,Math.min(150,Math.round(+f.propPower||100))),
      propwash:Math.max(0,Math.min(150,Math.round(+f.propwash||0))),
      drag:Math.max(25,Math.min(200,Math.round(+f.drag||100))),
      lift:Math.max(0,Math.min(200,Math.round(+f.lift||100))),
      idle:Math.max(2,Math.min(15,Math.round(+f.idle||10))),
      throttleCap:Math.max(50,Math.min(100,Math.round(+f.throttleCap||100))),
      antiGravity:Math.max(1,Math.min(10,Math.round((+f.antiGravity||3.5)*10)/10)),
      tpa:Math.max(0,Math.min(65,Math.round(+(f.tpa??20)||0))),
      tpaBreak:Math.max(1200,Math.min(1900,Math.round(+f.tpaBreak||1650))),
      throttleMid:Math.max(10,Math.min(90,Math.round(+(profile.throttleMid??f.throttleMid??50)))),
      throttleExpo:Math.max(0,Math.min(100,Math.round(+(profile.throttleExpo??f.throttleExpo??0)))),
      angleLimit:Math.max(15,Math.min(85,Math.round(+(profile.angleLimit??f.angleLimit??55)*10)/10))
    },
    wind:{
      speed:Math.max(0,Math.min(25,Math.round((+w.speed||0)*10)/10)),
      dir:((Math.round(+w.dir||0)%360)+360)%360
    },
    camera:{
      tilt:+cam.tilt,fov:+cam.fov,hud:!!cam.hud,cross:!!cam.cross,
      format:bf.format|0,font:bf.font|0,imperial:!!bf.imperial,crossStyle:bf.crossStyle|0
    },
    audio:{
      enabled:!!audio.enabled,volume:+audio.volume,motors:+audio.motors,wind:+audio.wind
    }
  };
  if(isValidLiveCraft(c)){
    out.craft={
      massG:+c.massG,cells:c.cells|0,capacityMah:+c.capacityMah,
      kv:+c.kv,diameterIn:+c.diameterIn,pitchIn:+c.pitchIn,blades:c.blades|0,
      modelId:c.modelId|0
    };
    if(c.parts)out.craft.parts=Object.fromEntries(partIds.map(k=>[k,c.parts[k]|0]));
  }
  return out;
}

window.sendSpawnAction=async function(action){
  const msg=$('inFlightActionMsg');
  try{
    const r=await fetch('/live',{
      method:'POST',
      headers:{'Content-Type':'application/json','X-FPVI-Client':'hangar'},
      body:JSON.stringify({spawnAction:action|0}),
      signal:AbortSignal.timeout(1200)
    });
    if(!r.ok)throw Error();
    const res=await r.json();
    if(typeof res.editSeq==='number')lastLiveSeq=Math.max(lastLiveSeq,res.editSeq);
    if(msg){
      msg.textContent=action===1?L('Custom spawn saved.','Spawn personalizado guardado.'):
        action===2?L('Custom spawn cleared.','Spawn personalizado borrado.'):
        action===3?L('Respawn triggered.','Reaparición enviada.'):'';
    }
    await pollLive();
  }catch{
    if(msg)msg.textContent=L('Action failed. Check local bridge.','Error al enviar la acción.');
  }
};

// While the game flies another craft (F8), what belongs to the Hangar's stays here, unless it is changed:
// sending it would take the player off the craft they chose.
let sentCraft=null;
function livePayload(){
  const body=buildLivePayload(),own=JSON.stringify([body.craft,body.pid,body.rates,body.rateType,body.camera?.tilt,body.feel?.idle]);
  const keep=!!window.liveState?.craftPick&&(sentCraft===null||sentCraft===own);
  sentCraft=own;
  if(keep){
    for(const k of ['craft','pid','rates','rateType','emulate'])delete body[k];
    if(body.camera){body.camera={...body.camera};delete body.camera.tilt}
    if(body.feel){body.feel={...body.feel};for(const k of ['idle','throttleMid','throttleExpo'])delete body.feel[k]}
  }
  return body;
}
function scheduleLivePush(){
  clearTimeout(livePushTimer);
  livePushTimer=setTimeout(async()=>{
    try{
      const r=await fetch('/live',{
        method:'POST',
        headers:{'Content-Type':'application/json','X-FPVI-Client':'hangar'},
        body:JSON.stringify(livePayload()),
        signal:AbortSignal.timeout(1200)
      });
      if(r.ok){
        const res=await r.json();
        if(typeof res.editSeq==='number')lastLiveSeq=Math.max(lastLiveSeq,res.editSeq);
      }
    }catch{}
  },80);
}
window.syncLive=scheduleLivePush;

function updateTelemetryBar(){
  const svc=$('svcBadge');
  if(svc){
    const ok=!!serverState;
    svc.classList.toggle('on',ok);
    svc.lastElementChild.textContent=ok?L('Simulator on','Simulador activo'):L('Simulator off','Simulador parado');
  }
  const f8=$('menuOpenBadge');
  if(f8){
    const open=!!window.liveState?.menuOpen;
    f8.hidden=!open;
    f8.classList.toggle('warn',open);
    f8.textContent=open?L('F8 Menu Open','Menú F8 abierto'):'F8';
  }
}

function applyRemoteLive(data){
  let changed=false;
  if(data.craftPick){
    // Another craft for this flight: the Hangar keeps its own, and takes the rest.
    data={...data,pid:null,rates:null,craft:null,rateType:null,pidProfile:null,
      camera:data.camera&&{...data.camera,tilt:profile.camera?.tilt??10},
      feel:data.feel&&{...data.feel,idle:profile.feel?.idle??DEFAULT_FEEL.idle,throttleMid:profile.throttleMid,throttleExpo:profile.throttleExpo}};
  }
  if(Array.isArray(data.pid)&&data.pid.length===3){
    profile.pid=data.pid.map(r=>r.slice(0,5));
    profile.pidProfiles[profile.pidProfile|0]=profile.pid.map(r=>r.slice());
    profile.pidBase=profile.pid.map(r=>r.slice());
    profile.tuned=true;changed=true;
  }
  if(Array.isArray(data.rates)&&data.rates.length===3){
    profile.rates=data.rates.map(r=>r.slice(0,3));changed=true;
  }
  if(data.craft&&typeof data.craft==='object'){
    profile.craft={...profile.craft,...data.craft};changed=true;
    if(!data.craft.modelId&&!data.craft.parts){delete profile.craft.modelId;delete profile.craft.parts}
  }
  if(data.camera&&typeof data.camera==='object'){
    profile.camera={...(profile.camera||{fov:110,tilt:10,hud:true,cross:true}),tilt:data.camera.tilt,fov:data.camera.fov,hud:data.camera.hud,cross:data.camera.cross};
    if(profile.camera.bf){
      profile.camera.bf.format=data.camera.format??profile.camera.bf.format;
      profile.camera.bf.font=data.camera.font??profile.camera.bf.font;
      profile.camera.bf.imperial=data.camera.imperial??profile.camera.bf.imperial;
      profile.camera.bf.crossStyle=data.camera.crossStyle??profile.camera.bf.crossStyle;
    }
    changed=true;
  }
  if(data.audio&&typeof data.audio==='object'){
    profile.audio={...DEFAULT_AUDIO,...profile.audio,...data.audio};changed=true;
  }
  if(data.feel&&typeof data.feel==='object'){
    profile.feel={...DEFAULT_FEEL,...profile.feel,...data.feel};
    if(Number.isFinite(+data.feel.throttleMid))profile.throttleMid=Math.max(10,Math.min(90,Math.round(+data.feel.throttleMid)));
    if(Number.isFinite(+data.feel.throttleExpo))profile.throttleExpo=Math.max(0,Math.min(100,Math.round(+data.feel.throttleExpo)));
    if(Number.isFinite(+data.feel.angleLimit))profile.angleLimit=Math.max(15,Math.min(85,Math.round(+data.feel.angleLimit*10)/10));
    profile.feel.throttleMid=profile.throttleMid;
    profile.feel.throttleExpo=profile.throttleExpo;
    profile.feel.angleLimit=profile.angleLimit;
    changed=true;
  }
  if(data.wind&&typeof data.wind==='object'){
    profile.wind={...DEFAULT_WIND,...profile.wind,...data.wind};changed=true;
  }
  if(data.video&&typeof data.video==='object'){profile.video=cleanVideo({...DEFAULT_VIDEO,...profile.video,...data.video});changed=true;}
  if(data.gameplay&&typeof data.gameplay==='object'){
    profile.gameplay={...DEFAULT_GAMEPLAY,...profile.gameplay,...data.gameplay};changed=true;
  }
  if(typeof data.rateType==='number'&&data.rateType>=0&&data.rateType<=4){
    profile.rateType=data.rateType|0;changed=true;
  }
  if(changed&&Array.isArray(profile.rateProfiles)&&profile.rateProfiles.length===3){
    profile.rateProfiles[profile.rateProfile|0]={
      rateType:profile.rateType|0,
      rates:profile.rates.map(r=>r.slice()),
      throttleMid:profile.throttleMid,
      throttleExpo:profile.throttleExpo
    };
  }
  if(data.pauseInMenu!==undefined){profile.pauseInMenu=Boolean(data.pauseInMenu);changed=true;}
  if(data.manualDisarm!==undefined){profile.manualDisarm=Boolean(data.manualDisarm);changed=true;}
  if(typeof data.perfProfile==='number'&&data.perfProfile>=0&&data.perfProfile<=3){profile.perfProfile=data.perfProfile|0;changed=true;}
  if(typeof data.camSyncMode==='number'&&data.camSyncMode>=0&&data.camSyncMode<=1){profile.camSyncMode=data.camSyncMode|0;changed=true;}
  if(typeof data.flightMode==='number'){profile.flightMode=data.flightMode;changed=true;}
  if(typeof data.pidProfile==='number'){profile.pidProfile=data.pidProfile;changed=true;}
  if(typeof data.doubleRotation==='boolean'){profile.doubleRotation=data.doubleRotation;changed=true;}
  if(typeof data.emulate==='boolean'){profile.craft.emulate=data.emulate;changed=true;}
  if(changed){
    persist({skipLive:true});
    spec();
    if(current===1||current===2||current===3)show(current);
    else if(current===7)updateMissionLiveStatus();
    else if(current===6&&window.refreshDashOptions)window.refreshDashOptions();
  }
}

function updateMissionLiveStatus(){
  const d=window.liveState;
  const armEl=$('ifArmedBadge'),pauseEl=$('ifPauseBadge'),spawnEl=$('ifSpawnBadge');
  if(armEl){
    const manual=Boolean(d?.manualDisarm??profile.manualDisarm);
    const armed=typeof d?.armed==='boolean'?d.armed:Boolean(serverState?.world&&!manual);
    const live=Boolean(serverState?.game);
    armEl.className='ifBadge '+(manual?'warn':armed?'on':live?'amber':'');
    armEl.lastElementChild.textContent=manual?L('Manual disarm','Desarmado manual'):armed?L('Armed','Armado'):live?L('Disarmed','Desarmado'):L('Idle','En espera');
  }
  if(pauseEl){
    const menuOpen=Boolean(d?.menuOpen);
    const paused=Boolean(d?.menuPauseActive||(menuOpen&&Boolean(d?.pauseInMenu??profile.pauseInMenu)));
    pauseEl.className='ifBadge '+(paused?'amber':menuOpen?'warn':'on');
    pauseEl.lastElementChild.textContent=paused?L('Paused in menu','Pausado en menú'):menuOpen?L('Menu open','Menú abierto'):L('Simulator live','Simulador en vivo');
  }
  if(spawnEl){
    const cs=d?.customSpawn;
    const isSet=cs===true||(cs&&typeof cs==='object'&&Boolean(cs.active||cs.set));
    spawnEl.className='ifBadge '+(isSet?'on':'');
    const pos=cs&&typeof cs==='object'?(cs.pos||cs.position):null;
    if(isSet&&Array.isArray(pos)&&pos.length>=3){
      spawnEl.lastElementChild.textContent=L('Spawn set','Spawn activo')+' ('+pos.map(v=>Math.round(v)).join(',')+')';
    }else{
      spawnEl.lastElementChild.textContent=isSet?L('Own spawn','Spawn propio'):L('Default spawn','Spawn por defecto');
    }
  }
  const tp=$('togglePauseInMenu');
  if(tp&&document.activeElement!==tp)tp.checked=!!profile.pauseInMenu;
  const td=$('toggleManualDisarm');
  if(td&&document.activeElement!==td)td.checked=!!profile.manualDisarm;
  document.querySelectorAll('#perfProfileSeg button').forEach(b=>b.setAttribute('aria-pressed',String((+b.dataset.val)===(profile.perfProfile|0))));
  document.querySelectorAll('#camSyncSeg button').forEach(b=>b.setAttribute('aria-pressed',String((+b.dataset.val)===(profile.camSyncMode|0))));
}

async function pollLive(){
  if(livePolling||document.hidden||window.practicing)return;
  livePolling=true;
  try{
    const r=await fetch('/live',{cache:'no-store',signal:AbortSignal.timeout(900)});
    if(!r.ok)return;
    const data=await r.json();
    window.liveState=data;
    if(typeof data.editSeq==='number'&&data.editSeq>lastLiveSeq){
      const isExternal=lastLiveSeq>0&&data.source===2;
      lastLiveSeq=data.editSeq;
      if(isExternal)applyRemoteLive(data);
    }
    updateTelemetryBar();
    updateMissionLiveStatus();
  }catch{}
  finally{livePolling=false}
}
setInterval(pollLive,500);

function persist(opts){
  localStorage.setItem('fpvi-v1',JSON.stringify(profile));
  $('note').textContent=L('Saved and sent to the simulator','Guardado y enviado al simulador');
  updateTelemetryBar();
  if(!opts?.skipLive)scheduleLivePush();
}
function download(file,data){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([data],{type:'text/plain'}));
  a.download=file;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
$('save').onclick=()=>download('FPVI.json',JSON.stringify(profile,null,2));
$('importBtn').onclick=()=>$('importFile').click();
$('importFile').onchange=async e=>{
  const file=e.target.files?.[0];e.target.value='';if(!file)return;
  try{
    const parsed=JSON.parse(await file.text());
    if(!parsed||!Array.isArray(parsed.pid)||!Array.isArray(parsed.rates))throw Error();
    Object.assign(profile,parsed);
    profile.craft={...factory,...profile.craft};
    profile.audio={...DEFAULT_AUDIO,...profile.audio};
    profile.audioV3=true;
    if(typeof profile.rateType!=='number'||profile.rateType<0||profile.rateType>4)profile.rateType=0;
    if(typeof profile.pauseInMenu!=='boolean')profile.pauseInMenu=true;
    if(typeof profile.manualDisarm!=='boolean')profile.manualDisarm=false;
    if(typeof profile.perfProfile!=='number'||profile.perfProfile<0||profile.perfProfile>3)profile.perfProfile=2;
    profile.perfDefault100V1=true;
    if(typeof profile.camSyncMode!=='number'||profile.camSyncMode<0||profile.camSyncMode>1)profile.camSyncMode=0;
    profile.feel={...DEFAULT_FEEL,...(profile.feel&&typeof profile.feel==='object'?profile.feel:{})};
    profile.wind={...DEFAULT_WIND,...(profile.wind&&typeof profile.wind==='object'?profile.wind:{})};
    profile.gameplay={...DEFAULT_GAMEPLAY,...(profile.gameplay&&typeof profile.gameplay==='object'?profile.gameplay:{})};profile.video=cleanVideo(profile.video);
    sanitizeRateState();
    profile.feel.throttleMid=profile.throttleMid;
    profile.feel.throttleExpo=profile.throttleExpo;
    profile.feel.angleLimit=profile.angleLimit;
    if(!Array.isArray(profile.pidProfiles)||profile.pidProfiles.length!==3){
      profile.pidProfiles=DEFAULT_PID_PROFILES.map((p,i)=>i===0?profile.pid.map(r=>r.slice()):p.map(r=>r.slice()));
    }
    persist();show(current);
    $('note').textContent=L('Imported profile JSON','Perfil JSON importado');
  }catch{
    $('note').textContent=L('Invalid profile JSON','JSON de perfil no válido');
  }
};

function stop(){
  if(capture?.length) download('sticks.csv',Radio.csv(capture));
  capture=null; calibration=null;
}
const paths=[
  'M3 8h18v12H3z M6 8L3 3m15 5 3-5M6 14h5m-2.5-2.5v5M16 13h1m1 3h1',
  'M5 3v18M12 3v18M19 3v18M2 9h6m1 6h6m1-9h6',
  'M3 3v18h18M6 17Q18 17 20 4',
  'M5 5l14 14M19 5 5 19M2 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
  'M2 7h5l2-3h6l2 3h5v13H2zM8 13a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  'M3 11 21 3l-7 18-3-7zM11 14 21 3',
  'M3 10 12 3l9 7v11h-7v-7h-4v7H3z',
  'M2 20h20M4 20V9h5v11m0-16h6v16m0-9h5v9M12 1v3'
];
function icon(i){return '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[i]+'"/></svg>'}

function hangar(){
  if(window.dashboardTab)return window.dashboardTab();
}

let serverState=null, lastMotion=0, lastStep=0, polling=false;
function monitorPanel(){
  return L(
    '<div class="monitor"><div><span class="tag">Pilot</span><strong id="linkPilot">Checking…</strong></div><div><span class="tag">Game world</span><strong id="linkWorld">—</strong></div><div><span class="tag">Surfaces</span><strong id="linkCount">—</strong></div><div><span class="tag">Speed</span><strong id="linkSpeed">—</strong></div><div><span class="tag">Relative altitude</span><strong id="linkAlt">—</strong></div><div><span class="tag">Tilt</span><strong id="linkTilt">—</strong></div></div><p id="linkInfo" role="status">Checking local connection…</p><div id="motorStrip" hidden></div>',
    '<div class="monitor"><div><span class="tag">Piloto</span><strong id="linkPilot">Consultando…</strong></div><div><span class="tag">Mapa del juego</span><strong id="linkWorld">—</strong></div><div><span class="tag">Superficies</span><strong id="linkCount">—</strong></div><div><span class="tag">Velocidad</span><strong id="linkSpeed">—</strong></div><div><span class="tag">Altitud relativa</span><strong id="linkAlt">—</strong></div><div><span class="tag">Inclinación</span><strong id="linkTilt">—</strong></div></div><p id="linkInfo" role="status">Comprobando la conexión local…</p><div id="motorStrip" hidden></div>'
  );
}

function updateMonitor(){
  const s=serverState;
  const live=s?.game&&performance.now()-lastMotion<600;
  const connected=live&&s.world;
  const reverse=s?.game?is3D(s.mode??profile.flightMode):is3D();
  const waiting=connected&&performance.now()-lastStep>500;
  const toggle=$('probe');
  if(toggle)toggle.disabled=!s||s.game||probeRunning||launching;
  if($('run')&&!window.practicing){
    $('run').disabled=!!s?.game||!s||launching;
    const state=$('runstate');
    if(s?.game||!s||state.dataset.blocked){
      state.textContent=!s?L('Waiting for the local service.','Esperando al servicio local.'):s.game?L('Stop the game pilot to practice here.','Detén el piloto del juego para practicar aquí.'):L('Ready for practice. Only the ground has collisions.','Práctica lista. Solo el suelo tiene colisión.');
      state.dataset.blocked=s?.game||!s?'yes':'';
    }
  }
  if($('stopPilot')&&current===5)$('stopPilot').hidden=!s?.game&&!launching;
  if(window.updateDrone3D)window.updateDrone3D(connected&&!waiting?s.telemetry:null);
  updateTelemetryBar();
  if(window.updateDashboardStatus)window.updateDashboardStatus();
  if(!$('linkPilot'))return;
  updateMissionLiveStatus();
  const label=(id,value,ok)=>{const el=$(id);el.textContent=value;el.classList.toggle('good',!!ok)};
  label('linkPilot',!s?L("No data",'Sin datos'):!s.game?L("Stopped",'Detenido'):live?L("Live",'En directo'):L("No signal",'Sin señal'),live);
  label('linkWorld',connected?L("Connected",'Conectado'):live?L("No data",'Sin datos'):'—',connected);
  label('linkCount',connected?String(s.contacts):'—',connected);
  const t=s?.telemetry;
  const q=connected&&t?.quaternion;
  const tilt=q?Math.acos(Math.max(-1,Math.min(1,1-2*(q[1]**2+q[3]**2))))*180/Math.PI:null;
  label('linkTilt',tilt===null?'—':Math.round(tilt)+'°'+(tilt>90?L(" · Inverted",' · Invertido'):''),tilt!==null&&tilt<60);
  label('linkSpeed',connected&&t?(Math.hypot(...t.velocity)*3.6).toFixed(1)+' km/h':'—');
  label('linkAlt',connected&&t?t.position[1].toFixed(1)+' m':'—');
  $('linkInfo').textContent=!s?L("Local service unavailable. Restart the launcher.",'El servidor no responde o necesita actualizarse.'):!s.game?reverse?L("Start the pilot with the throttle centred.",'Inicia el piloto con el gas centrado.'):L("Start the pilot with throttle down.",'Inicia el piloto con el gas abajo.'):!live?L("No position updates. Reconnect the pilot.",'El piloto no envía posiciones nuevas.'):!connected?L("Waiting for the world. Press "+camKey()+" in story mode to activate the camera.",'No llegan datos del mapa. Pulsa '+camKey()+' en modo historia para activar la cámara.'):waiting?reverse?L("Hold the throttle centred for 0.4 s to arm.",'Para armar, mantén el gas centrado 0,4 s.'):L("Hold throttle down for 0.4 s to arm.",'Para armar, mantén el gas abajo 0,4 s.'):tilt>90&&reverse?L("Inverted. On the ground, centre the throttle and hold L3 for 0.6 s to right the drone.",'Invertido. En el suelo, centra el gas y mantén L3 durante 0,6 s para enderezar.'):tilt>90?L("On the ground, lower the throttle and hold L3 for 0.6 s.",'Una vez en el suelo, baja el gas y mantén L3 durante 0,6 s.'):s.contacts?L("Nearby surfaces detected.",'El simulador recibe superficies cercanas.'):L("World connected. No surfaces in range.",'El mapa responde. No se detectan superficies en las consultas actuales.');
  const strip=$('motorStrip');
  strip.hidden=!(connected&&!waiting&&t?.rpm);
  if(!strip.hidden){
    if(!strip.children.length)strip.innerHTML=t.rpm.map((_,i)=>'<label>M'+(i+1)+'<meter min="0" max="45000"></meter><output></output></label>').join('');
    t.rpm.forEach((value,i)=>{const el=strip.children[i];el.querySelector('meter').value=value;el.querySelector('output').textContent=Math.round(value)+' rpm'});
  }
}

async function pollMonitor(){
  if(polling)return;
  polling=true;
  try{
    const res=await fetch('/status',{cache:'no-store',signal:AbortSignal.timeout(900)});
    if(!res.ok)throw Error();
    const next=await res.json();
    if(typeof next.game!=='boolean'||typeof next.world!=='boolean')throw Error();
    if(next.game&&next.sequence!==serverState?.sequence)lastMotion=performance.now();
    if(!serverState?.world||!next.world||next.telemetry?.time!==serverState.telemetry?.time)lastStep=performance.now();
    serverState=next;
  }catch{serverState=null;lastMotion=0}
  finally{polling=false;updateMonitor()}
}
let probeRunning=false;
setInterval(()=>{if(!document.hidden&&!window.practicing&&(current===7||current===6||current===5||current===3))pollMonitor()},250);

function game(){
  const reverse=is3D();
  const audio=profile.audio??={...DEFAULT_AUDIO};
  $('panel').innerHTML=
    '<div class="missionGrid">'+
      '<div class="missionCol" id="missionLeft">'+
        '<div class="missionCard">'+
          '<h3>'+L('Pilot & Launch Control','Control de piloto y lanzamiento')+'</h3>'+
          launchControls()+
          '<div id="modeSlot"></div>'+
        '</div>'+
        '<div class="missionCard">'+
          '<h3>'+L('Quick In-Game Guide','Guía rápida en juego')+'</h3>'+
          '<div class="quickGuide">'+
            '<div><span>'+L('Camera Toggle','Activar cámara')+'</span><kbd>'+camKey()+'</kbd></div>'+
            '<div><span>'+L('In-Game Live Menu','Menú en vivo')+'</span><kbd>F8</kbd></div>'+
            '<div><span>'+L('Right Drone (ground)','Enderezar dron')+'</span><kbd>L3 · 0.6 s</kbd></div>'+
            '<div><span>'+L('Return Home','Volver al inicio')+'</span><kbd>R3 · 1.5 s</kbd></div>'+
          '</div>'+
          '<p style="margin:10px 0 0;font-size:12.5px">'+(reverse
            ?L('On foot in story mode, press '+camKey()+' and hold the throttle centred for 0.4 s. Pulling it down pushes the drone the other way. Press '+camKey()+' again to exit.','A pie en modo historia, pulsa '+camKey()+' y mantén el gas centrado 0,4 s. Si lo bajas, el dron empuja en sentido contrario. Pulsa '+camKey()+' para salir.')
            :L('On foot in story mode, press '+camKey()+' and hold the throttle down for 0.4 s. Press '+camKey()+' again to exit.','A pie en modo historia, pulsa '+camKey()+' y mantén el gas abajo 0,4 s. Pulsa '+camKey()+' para salir.'))+'</p>'+
        '</div>'+
        '<div class="cards mode" style="grid-template-columns:repeat(3,1fr);margin:0">'+
          '<div><b>'+L('Left stick','Stick izquierdo')+'</b><p>↕ '+names[3]+' · ↔ Yaw</p><small>'+(reverse?L('Centre: neutral','Centro: neutro'):L('Down 0% · Centre 50%','Abajo 0 % · Centro 50 %'))+'</small></div>'+
          '<div><b>'+L('Right stick','Stick derecho')+'</b><p>↕ Pitch · ↔ Roll</p><small>'+L('Mode 2 · No triggers','Modo 2 · Sin gatillos')+'</small></div>'+
          '<div><b>'+L('Hot-Sync','Sync en vivo')+'</b><p>PID · Rates · OSD</p><small>'+L('Live edits apply at 400 Hz','Cambios activos a 400 Hz')+'</small></div>'+
        '</div>'+
        '<details><summary>'+L('Connection test','Prueba de conexión')+'</summary><p>'+L('Send a stationary pose for five seconds with the pilot stopped.','Envía una posición fija durante cinco segundos con el piloto detenido.')+'</p><button id="probe">'+L('Test output','Probar salida')+'</button><p id="result" role="status"></p></details>'+
      '</div>'+
      '<div class="missionCol" id="missionRight">'+
        '<div class="missionCard">'+
          '<div class="line" style="margin-bottom:10px"><h3>'+L('Live Link Monitor','Monitor de enlace en vivo')+'</h3></div>'+
          monitorPanel()+
        '</div>'+
        '<div class="missionCard">'+
          '<div class="line" style="margin-bottom:6px"><h3>'+L('In-Flight Controls','Controles en vuelo')+'</h3></div>'+
          '<div class="inFlightBadges">'+
            '<span id="ifArmedBadge" class="ifBadge"><i class="dot"></i><span>—</span></span>'+
            '<span id="ifPauseBadge" class="ifBadge"><i class="dot"></i><span>—</span></span>'+
            '<span id="ifSpawnBadge" class="ifBadge"><i class="dot"></i><span>—</span></span>'+
          '</div>'+
          '<div class="inFlightBtns">'+
            '<button type="button" id="btnSpawnSet">'+L('Set Spawn Here','Fijar spawn aquí')+'</button>'+
            '<button type="button" id="btnSpawnClear" class="danger">'+L('Clear Spawn','Borrar spawn')+'</button>'+
            '<button type="button" id="btnSpawnRespawn" class="primary">'+L('Respawn Now','Reaparecer ahora')+'</button>'+
          '</div>'+
          '<div class="inFlightToggles">'+
            '<label class="ifToggle"><span>'+L('Pause Drone in F8 Menu','Pausar dron en menú F8')+'</span><input type="checkbox" id="togglePauseInMenu"></label>'+
            '<label class="ifToggle"><span>'+L('Manual Arm / Disarm','Armado / desarmado manual')+'</span><input type="checkbox" id="toggleManualDisarm"></label>'+
          '</div>'+
          '<div class="perfBox">'+
            '<div class="perfHead"><span class="tag">'+L('Performance in game','Rendimiento en el juego')+'</span><span class="perfSyncTag">'+L('Camera sync','Sincronía de cámara')+'</span></div>'+
            '<div class="seg perfSeg" id="perfProfileSeg">'+
              [['0',L('400 Hz Ultra','400 Hz Ultra')],['1',L('200 Hz Balanced','200 Hz Equilibrado')],['2',L('100 Hz Smooth','100 Hz Fluido')],['3',L('50 Hz Max FPS','50 Hz Máx FPS')]].map(([v,lbl])=>'<button type="button" data-val="'+v+'" aria-pressed="'+((profile.perfProfile|0)===+v)+'">'+lbl+'</button>').join('')+
            '</div>'+
            '<div class="perfRow">'+
              '<div class="seg camSyncSeg" id="camSyncSeg">'+
                [['0',L('Smooth 5 ms','Fluida 5 ms')],['1',L('Raw 0 ms','Directa 0 ms')]].map(([v,lbl])=>'<button type="button" data-val="'+v+'" aria-pressed="'+((profile.camSyncMode|0)===+v)+'">'+lbl+'</button>').join('')+
              '</div>'+
              '<small class="perfNote">'+L('Flight physics remain 1:1 at 400 Hz while this balances GTA VI camera, OSD, collision & streaming load live.','La física sigue 1:1 a 400 Hz mientras esto equilibra en vivo la carga de cámara, OSD, colisión y streaming de GTA VI.')+'</small>'+
            '</div>'+
          '</div>'+
          '<small id="inFlightActionMsg" role="status"></small>'+
        '</div>'+
        '<div class="missionCard sound">'+
          '<div class="line soundHead" style="margin-bottom:8px"><h3>'+L('Flight Audio','Sonido del vuelo')+'</h3><div class="soundHeadActions"><label class="soundToggle"><input type="checkbox" id="soundOn"><span>'+L('Enable','Activar')+'</span></label><button id="soundTest" type="button">'+L('Test Sound','Probar sonido')+'</button></div></div>'+
          [['volume',L('Volume','Volumen')],['motors',L('Motors','Motores')],['wind',L('Wind','Viento')]].map(([key,title])=>'<label class="control">'+title+'<input id="'+key+'" type="range" min="0" max="100"><output></output></label>').join('')+
          '<p style="margin:6px 0 0;font-size:12px">'+L('Changes apply live via hot-sync (defaults: 18% / 42% / 25%).','Los cambios se aplican en vivo (por defecto: 18 % / 42 % / 25 %).')+'</p>'+
        '</div>'+
      '</div>'+
    '</div>';
  $('modeSlot').append(modeSelector());
  $('btnSpawnSet').onclick=()=>window.sendSpawnAction(1);
  $('btnSpawnClear').onclick=()=>window.sendSpawnAction(2);
  $('btnSpawnRespawn').onclick=()=>window.sendSpawnAction(3);
  $('togglePauseInMenu').checked=!!profile.pauseInMenu;
  $('togglePauseInMenu').onchange=e=>{profile.pauseInMenu=e.target.checked;persist();updateMissionLiveStatus()};
  $('toggleManualDisarm').checked=!!profile.manualDisarm;
  $('toggleManualDisarm').onchange=e=>{profile.manualDisarm=e.target.checked;persist();updateMissionLiveStatus()};
  document.querySelectorAll('#perfProfileSeg button').forEach(b=>b.onclick=()=>{profile.perfProfile=+b.dataset.val;persist();updateMissionLiveStatus()});
  document.querySelectorAll('#camSyncSeg button').forEach(b=>b.onclick=()=>{profile.camSyncMode=+b.dataset.val;persist();updateMissionLiveStatus()});
  updateMissionLiveStatus();
  $('soundOn').checked=audio.enabled;$('soundOn').onchange=e=>{audio.enabled=e.target.checked;persist()};
  for(const key of ['volume','motors','wind']){
    const el=$(key);el.value=Math.round(audio[key]*100);el.nextElementSibling.textContent=el.value+'%';
    el.oninput=()=>{audio[key]=el.value/100;el.nextElementSibling.textContent=el.value+'%';persist()};
  }
  $('soundTest').onclick=e=>{
    const btn=e.currentTarget,AC=window.AudioContext||window.webkitAudioContext;
    if(!AC)return;
    btn.disabled=true;
    const ctx=new AC(),t0=ctx.currentTime,vol=Math.max(0.05,audio.volume),mot=audio.motors,wnd=audio.wind;
    const master=ctx.createGain();master.gain.setValueAtTime(vol,t0);master.connect(ctx.destination);
    const beep=(freq,start,dur)=>{
      const o=ctx.createOscillator(),g=ctx.createGain();
      o.type='sine';o.frequency.setValueAtTime(freq,t0+start);
      g.gain.setValueAtTime(0,t0+start);
      g.gain.linearRampToValueAtTime(0.32,t0+start+0.004);
      g.gain.setValueAtTime(0.32,t0+start+Math.max(0.004,dur-0.008));
      g.gain.linearRampToValueAtTime(0,t0+start+dur);
      o.connect(g);g.connect(master);o.start(t0+start);o.stop(t0+start+dur+0.01);
    };
    beep(1175,0.02,0.075);
    beep(1568,0.12,0.110);
    const filt=ctx.createBiquadFilter();filt.type='lowpass';
    filt.frequency.setValueAtTime(900,t0+0.35);
    filt.frequency.exponentialRampToValueAtTime(2400,t0+1.15);
    filt.frequency.exponentialRampToValueAtTime(950,t0+2.30);
    const mg=ctx.createGain();
    mg.gain.setValueAtTime(0,t0+0.35);
    mg.gain.linearRampToValueAtTime(0.18*mot,t0+0.55);
    mg.gain.linearRampToValueAtTime(0.40*mot,t0+1.15);
    mg.gain.linearRampToValueAtTime(0.14*mot,t0+1.85);
    mg.gain.linearRampToValueAtTime(0,t0+2.40);
    filt.connect(mg);mg.connect(master);
    [1,1.025,0.98,1.04].forEach(det=>{
      const o=ctx.createOscillator();o.type='sawtooth';
      o.frequency.setValueAtTime(190*det,t0+0.35);
      o.frequency.exponentialRampToValueAtTime(240*det,t0+0.60);
      o.frequency.exponentialRampToValueAtTime(660*det,t0+1.15);
      o.frequency.exponentialRampToValueAtTime(230*det,t0+2.10);
      o.frequency.exponentialRampToValueAtTime(170*det,t0+2.40);
      o.connect(filt);o.start(t0+0.35);o.stop(t0+2.45);
    });
    if(wnd>0){
      const len=Math.floor(ctx.sampleRate*2.1),buf=ctx.createBuffer(1,len,ctx.sampleRate),ch=buf.getChannelData(0);
      for(let i=0;i<len;i++)ch[i]=Math.random()*2-1;
      const src=ctx.createBufferSource();src.buffer=buf;
      const wf=ctx.createBiquadFilter();wf.type='bandpass';wf.Q.value=0.8;
      wf.frequency.setValueAtTime(320,t0+0.35);
      wf.frequency.exponentialRampToValueAtTime(1100,t0+1.20);
      wf.frequency.exponentialRampToValueAtTime(350,t0+2.35);
      const wg=ctx.createGain();
      wg.gain.setValueAtTime(0,t0+0.35);
      wg.gain.linearRampToValueAtTime(0.18*wnd,t0+1.20);
      wg.gain.linearRampToValueAtTime(0,t0+2.40);
      src.connect(wf);wf.connect(wg);wg.connect(master);
      src.start(t0+0.35);src.stop(t0+2.45);
    }
    setTimeout(()=>{ctx.close().catch(()=>{});if(btn.isConnected)btn.disabled=false},2550);
  };
  if(location.port==='8765')buildPicker();
  updateMonitor();pollMonitor();
  $('probe').onclick=async e=>{
    const target=$('result'),btn=e.target;if(probeRunning||!serverState||serverState.game)return;probeRunning=true;btn.disabled=true;let started=false;
    const send=async(path,body)=>{const res=await fetch('/'+path,{method:'POST',body,signal:AbortSignal.timeout(1500)});if(!res.ok)throw Error(L("Cannot send position. Check the local service.",'No se pudo enviar la posición. Comprueba el servidor local.'));return res.json()};
    try{
      await send('game','1 '+profile.camera.tilt+' '+profile.camera.fov);started=true;
      target.textContent=L("Sending test position…",'Enviando posición de prueba…');
      const until=performance.now()+5000;let first=true;
      while(current===7&&performance.now()<until){await send('step','0 0 0 0 0 '+Number(first));first=false;await new Promise(r=>setTimeout(r,40))}
      target.textContent=L("Test accepted. Check the in-game camera.",'El servidor aceptó la prueba. Comprueba la cámara en el juego.');
    }catch(err){target.textContent=err.message}
    finally{if(started)await send('game','0').catch(()=>{});probeRunning=false;pollMonitor()}
  };
}

function show(i){
  if(window.endFlight)window.endFlight();
  if(window.destroyDrone3D)window.destroyDrone3D();
  if(window.stopRatesLoop)window.stopRatesLoop();
  if(window.stopDashboardLoop)window.stopDashboardLoop();
  if(i!==0&&window.stopRadioTab)window.stopRadioTab();
  stop();current=i;spec();document.body.dataset.page=i;
  $('heading').textContent=tabs[i];
  $('lead').textContent=leads[i];
  document.querySelectorAll('#nav [data-id]').forEach(b=>{
    const here=i===+b.dataset.id;
    b.classList.toggle('active',here);
    if(here){b.setAttribute('aria-current','page');b.scrollIntoView({block:'nearest',inline:'nearest'})}
    else b.removeAttribute('aria-current');
  });
  if(i===6)return hangar();
  if(i===7)return game();
  if(i>=4){if(i===5&&!device&&Radio.list().length)receiver();window.flightTab(i);if(i===5){updateMonitor();pollMonitor()}return}
  if(!i){receiver();return}
  if(i===3){workshop();pollMonitor();return}
  tuning(i===1);
}

function receiver(){
  if(window.radioTab)return window.radioTab();
  const devices=Radio.list();
  signature=JSON.stringify(devices);
  device=devices.find(d=>d.index===device?.index)||devices[0];
  key=device?.id||'';
  $('panel').innerHTML=L(
    '<select id="pad" aria-label="Device"></select><p>Connect your radio in USB joystick mode. Move a stick or press a button, then check all four axes.</p>',
    '<select id="pad" aria-label="Dispositivo"></select><p>Conecta tu emisora en modo USB Joystick y mueve los sticks o pulsa un botón. Comprueba los cuatro ejes antes de grabar.</p>'
  );
  if(!device){
    $('pad').add(new Option(L("Waiting for a radio or gamepad",'Esperando emisora o mando')));
    $('panel').insertAdjacentHTML('beforeend',L('<button id="keyboard" class="primary">Practice with keyboard →</button>','<button id="keyboard" class="primary">Practicar con teclado →</button>'));
    $('keyboard').onclick=()=>show(5);return;
  }
  devices.forEach((d,i)=>$('pad').add(new Option(L('Controller ','Control ')+(i+1)+' · '+d.axes+L(' axes',' ejes'),d.index,false,d===device)));
  $('pad').onchange=()=>{device=devices.find(d=>d.index===+$('pad').value);show(0)};
  mapping=profile.devices[key]??=names.map((_,i)=>({axis:[2,3,0,1][i],invert:i%2===1,min:-1,max:1}));
  $('panel').insertAdjacentHTML('beforeend',
    L('<div class="sticks"><div><div class="stick"><i id="left"></i></div>Yaw / Throttle</div><div><div class="stick"><i id="right"></i></div>Roll / Pitch</div></div><table><tr><th>Channel</th><th>Axis</th><th>Reverse</th><th>Deadband (%)</th><th>Signal</th><th>µs</th></tr>',
      '<div class="sticks"><div><div class="stick"><i id="left"></i></div>Yaw / Gas</div><div><div class="stick"><i id="right"></i></div>Roll / Pitch</div></div><table><tr><th>Canal</th><th>Eje</th><th>Invertir</th><th>Zona muerta (%)</th><th>Señal</th><th>µs</th></tr>')+
    mapping.map((m,i)=>'<tr><td>'+names[i]+'</td><td><select id="axis'+i+'"></select></td><td><input id="inv'+i+L('" type="checkbox"></td><td><input aria-label="Deadband · ','" type="checkbox"></td><td><input aria-label="Zona muerta · ')+names[i]+'" type="number" min="0" max="25" step="1" id="dead'+i+'"></td><td><progress max="1000" id="bar'+i+'"></progress></td><td><output id="out'+i+'"></output></td></tr>').join('')+
    L('</table><div class="line"><button id="cal">Calibrate endpoints</button><button id="rec">Record CSV</button></div><p id="msg">Only increase deadband if a centred stick drifts.</p>',
      '</table><div class="line"><button id="cal">Calibrar extremos</button><button id="rec">Grabar CSV</button></div><p id="msg">Ajusta la zona muerta solo si un eje se mueve en reposo.</p>')
  );
  mapping.forEach((m,i)=>{
    const a=$('axis'+i), inv=$('inv'+i);
    for(let j=0;j<device.axes;j++)a.add(new Option(j+1,j));
    a.value=m.axis;inv.checked=m.invert;
    const dead=$('dead'+i);dead.value=Math.round((m.deadband||0)*100);
    dead.onchange=()=>{if(dead.validity.valid&&dead.value!==''){m.deadband=+dead.value/100;persist()}else dead.value=Math.round((m.deadband||0)*100)};
    a.onchange=()=>{Object.assign(m,{axis:+a.value,min:-1,max:1});persist()};
    inv.onchange=()=>{m.invert=inv.checked;persist()};
  });
  $('cal').onclick=()=>{
    if(!calibration){calibration=mapping.map(()=>[Infinity,-Infinity]);$('cal').textContent=L("Apply",'Aplicar');$('msg').textContent=L("Move every stick through its full range.",'Recorre todo el rango de cada stick.');return}
    if(calibration.some(([a,b])=>b-a<.5)){$('msg').textContent=L("Some axes have not reached both endpoints.",'Falta recorrer algún eje.');return}
    calibration.forEach(([min,max],i)=>Object.assign(mapping[i],{min,max}));persist();show(0);
  };
  $('rec').onclick=()=>{if(capture){show(0);return}capture=[];start=performance.now();$('rec').textContent=L("Stop and download",'Terminar y descargar')};
}

function frame(t){
  requestAnimationFrame(frame);
  if(window.radioFrame)return window.radioFrame(t);
  if(current||!device||document.hidden)return;
  const pad=Radio.read(device.index);if(!pad)return;
  const values=mapping.map((m,i)=>{
    const x=pad.axes[m.axis];if(!Number.isFinite(x)){$('out'+i).value='—';return null}
    if(calibration){const [a,b]=calibration[i];calibration[i]=[Math.min(a,x),Math.max(b,x)]}
    const ctr=Number.isFinite(m.center)?m.center:(m.min+m.max)/2;
    const v=Math.round(1500+500*Radio.normalize(x,m.min,ctr,m.max,m.invert,m.deadband??0));
    $('bar'+i).value=v-1000;$('out'+i).value=v;return v;
  });
  for(const [side,x,y] of [['left',2,3],['right',0,1]]){
    $(side).style.left=(50+((values[x]??1500)-1500)*.08)+'%';
    $(side).style.top=(50-((values[y]??1500)-1500)*.08)+'%';
  }
  const invalid=values.includes(null)||new Set(mapping.map(m=>m.axis)).size!==4;
  $('rec').disabled=!capture&&(invalid||!!calibration);$('cal').disabled=!!capture;
  const locked=!!capture||!!calibration;
  if($('axis0').disabled!==locked)document.querySelectorAll('#panel td select,#panel input').forEach(el=>el.disabled=locked);
  if(capture&&!invalid&&t>=start)capture.push([(t-start)/1000,...values]);
}

tabGroups.forEach(([title,ids],n)=>{
  const group=document.createElement('div');
  group.className='navGroup';group.setAttribute('role','group');group.setAttribute('aria-labelledby','navGroup'+n);
  group.innerHTML='<h2 id="navGroup'+n+'">'+title+'</h2>';
  ids.forEach(i=>{
    const b=document.createElement('button');
    b.type='button';b.dataset.id=i;b.innerHTML=icon(i)+tabs[i];b.onclick=()=>show(i);group.append(b);
  });
  $('nav').append(group);
});
$('home').onclick=()=>show(6);
$('status').onclick=()=>show(0);

function refreshRadio(){
  if(document.hidden)return;
  const list=Radio.list();
  $('status').textContent=list.length?L('Controller connected','Mando conectado'):L('No controller','Sin mando');
  $('status').classList.toggle('on',!!list.length);
  if(!current&&signature!==JSON.stringify(list))show(0);
}
refreshRadio();setInterval(refreshRadio,500);
const previous=Number(sessionStorage.getItem('tab')??6);sessionStorage.removeItem('tab');
window.addEventListener('DOMContentLoaded',()=>{updateTelemetryBar();pollLive();show(previous);loadInventory().then(updateTelemetryBar,()=>{})});
requestAnimationFrame(frame);
