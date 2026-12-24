'use strict';
// Betaflight CLI import (diff all / dump). Loaded before menu.js: use its globals (profile, persist, show, $) only inside functions.
//
// Two halves:
//  1. A pure parser and mapper (parse, map, apply, undo) that also runs under node. No DOM, no globals.
//  2. The panel below the PID tab, window.mountBetaflightImport.
// Names, defaults and formulas were checked against the public Betaflight sources of 4.2.11, 4.3.2, 4.4.3,
// 4.5.5, 2025.12.5, 2026.6.2 and 2026.12.2. The code here is original.
(()=>{
const MAX_CHARS=512*1024;   // a full `dump all` is below 100 KB
const AXES=['roll','pitch','yaw'];
const T=(en,es)=>({en,es});
const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));

// ---------------------------------------------------------------------------------------------
// Firmware families: every value a `diff` leaves out because it is still the default.
// pid rows are [P, I, D, F]; `alt` is d_min up to 4.5 and d_max from 2025.12 on.
const BF43={
  pid:[[45,80,40,120],[47,84,46,125],[45,80,0,120]],alt:[30,34,0],dMax:false,
  rates:{type:'ACTUAL',rc:7,expo:0,srate:67},
  ag:{def:3500,law:'smooth43'},tpaScope:'rate',angle:['level_limit',55],idle:'dshot_idle_value',
  bezier:false,craft:'name',pilot:'display_name',sliders:true
};
const BF44={...BF43,ag:{def:80,law:'derivative'},tpaScope:'pid',craft:'craft_name',pilot:'pilot_name'};
const BF45={...BF44,angle:['angle_limit',60]};
const BF2512={...BF45,pid:[[45,80,30,120],[47,84,34,125],[45,80,0,120]],alt:[40,46,0],dMax:true,idle:'motor_idle',bezier:true};
const FAMILIES={
  '4.2':{...BF43,pid:[[42,85,35,90],[46,90,38,95],[45,90,0,90]],alt:[23,25,0],
    rates:{type:'BETAFLIGHT',rc:100,expo:0,srate:70},ag:{def:3500,law:'smooth42'},sliders:false},
  '4.3':BF43,'4.4':BF44,'4.5':BF45,'2025.12':BF2512,'2026.6':BF2512,'2026.12':BF2512
};
const FAMILY_NAMES=Object.keys(FAMILIES);
const NEWEST='2026.12';

function familyOf(major,minor){
  const v=major*100+minor;
  if(v<402)return {family:'4.2',known:false,old:true};
  if(v>202612)return {family:NEWEST,known:false,newer:true};
  if(major===4&&minor>5)return {family:'2025.12',known:false};   // the development name of 2025.12
  let family='4.2';
  for(const name of FAMILY_NAMES){const [a,b]=name.split('.').map(Number);if(a*100+b<=v)family=name}
  return {family,known:FAMILY_NAMES.includes(major+'.'+minor)};
}

// ---------------------------------------------------------------------------------------------
// Rate curves in deg/s for a stick position 0..1.
const RATE_TYPES=['BETAFLIGHT','RACEFLIGHT','KISS','ACTUAL','QUICK'];
const RATE_LIMITS={BETAFLIGHT:[255,100,100],RACEFLIGHT:[200,100,255],KISS:[255,100,99],ACTUAL:[200,100,200],QUICK:[255,100,200]};
const FULL_RATE=1998;

function bfRate(type,rc,expo,srate,x,{quickExpo=false,limit=FULL_RATE}={}){
  const e=expo/100,cubic=x*x*x;
  const boost=k=>1/clamp(1-k,.01,1);
  let rate;
  if(type==='ACTUAL'){
    const centre=rc*10;
    rate=x*centre+Math.max(0,srate*10-centre)*x*(x**5*e+x*(1-e));
  }else if(type==='QUICK'){
    const centre=Math.max(1,rc)*2,gain=1-centre/Math.max(srate*10,centre);
    const shaped=cubic*e+x*(1-e);
    rate=quickExpo?shaped*centre*boost(x*gain):x*centre*boost(shaped*gain);
  }else if(type==='KISS'){
    rate=200*rc/100*(cubic*e+x*(1-e))*boost(x*srate/100);
  }else if(type==='RACEFLIGHT'){
    rate=10*rc*x*(1+e*(x*x-1))*(1+x*srate/100);
  }else{
    let gain=rc/100;
    if(gain>2)gain+=14.54*(gain-2);
    rate=200*gain*(x**4*e+x*(1-e))*(srate?boost(x*srate/100):1);
  }
  return Math.min(rate,limit,FULL_RATE);
}

// Same curves as include/fpv/rates.hpp and evalRateDps in hangar.js (the test compares them).
const FPVI_TYPES=['Classic / BF','Actual','Quick','KISS','Race'];
const FPVI_ROW=[[0,255],[0,100],[0,99]];
function fpviRate(type,[r0,r1,r2],x){
  const e=r1/100;
  if(type===1||type===2){
    const centre=clamp(r0*type,10,FULL_RATE),top=Math.max(centre,Math.min(r2*20,FULL_RATE));
    // FPVI's Actual bends with x^5 where Betaflight has x^6, so expo has to be recalculated.
    const bend=type===1?x**5*e+x*x*(1-e):x**3*(1-e)+x**5*e;
    return x*centre+(top-centre)*bend;
  }
  const boost=1/clamp(1-x*r2/100,.01,1);
  let gain=r0/100,shape=x**3*e+x*(1-e);
  if(type===4)shape=(1+e*(x*x-1))*x;
  if(type===0){shape=x**4*e+x*(1-e);if(gain>2)gain+=14.54*(gain-2)}
  return Math.min(200*gain*shape*boost,FULL_RATE);
}

const STICKS=Array.from({length:20},(_,i)=>(i+1)/20);
// Worst error of a candidate row: `rel` weighs it against the rate at that stick position, and a bit
// more at full stick, the number every pilot knows.
function curveError(target,type,row){
  const peak=target[target.length-1];
  let rel=0,abs=0;
  STICKS.forEach((x,i)=>{
    const d=Math.abs(fpviRate(type,row,x)-target[i]);
    abs=Math.max(abs,d);rel=Math.max(rel,d*(x===1?1.5:1)/(target[i]+.05*peak+1));
  });
  return {rel,abs};
}
// Best whole-number row of one FPVI model for a target curve. The first number is linear in every
// model, so it is solved by least squares for each pair of the other two and then polished.
function fitRow(target,type){
  const peak=target[target.length-1],w=target.map(t=>1/(t+.05*peak+1)**2);
  let best=null;
  const consider=row=>{
    const c=row.map((v,i)=>clamp(Math.round(v),...FPVI_ROW[i]));
    const err=curveError(target,type,c);
    if(!best||err.rel<best.rel-1e-9)best={row:c,...err};
  };
  const linear=type===1||type===2;
  const unit=[100,0,0];
  for(let e=0;e<=100;e+=2)for(let s=0;s<=99;s++){
    let num=0,den=0;
    STICKS.forEach((x,i)=>{
      let basis,rest=0;
      if(linear){
        const bend=type===1?x**5*e/100+x*x*(1-e/100):x**3*(1-e/100)+x**5*e/100;
        basis=x-bend;rest=s*20*bend;
      }else{unit[1]=e;unit[2]=s;basis=fpviRate(type,unit,x)}
      num+=w[i]*(target[i]-rest)*basis;den+=w[i]*basis*basis;
    });
    let r=den>0?num/den:0;
    if(linear)r/=type;
    else{if(type===0&&r>2)r=2+(r-2)/15.54;r*=100}
    consider([r,e,s]);
  }
  for(let moved=true;moved;){
    const from=best;
    for(let a=-2;a<=2;a++)for(let b=-2;b<=2;b++)for(let c=-1;c<=1;c++)
      consider([from.row[0]+a,from.row[1]+b,from.row[2]+c]);
    moved=best!==from;
  }
  return best;
}
const NATIVE={BETAFLIGHT:0,ACTUAL:1,QUICK:0,KISS:3,RACEFLIGHT:4};
const GOOD_FIT=.025;
// FPVI has one rate model for the three axes. Keep the pilot's own model when it reproduces the curve.
function fitRates(type,axes,options){
  const targets=axes.map(a=>STICKS.map(x=>bfRate(type,a.rc,a.expo,a.srate,x,{...options,limit:a.limit})));
  const home=NATIVE[type],cache=new Map();
  const direct=axes.map((a,i)=>{
    if(type!=='BETAFLIGHT'&&type!=='KISS'&&type!=='ACTUAL')return null;
    const row=type==='ACTUAL'?[a.rc*10,a.expo,Math.round(a.srate/2)]:[a.rc,a.expo,a.srate];
    return row.every((v,k)=>v>=FPVI_ROW[k][0]&&v<=FPVI_ROW[k][1])?{row,...curveError(targets[i],home,row)}:null;
  });
  if(direct.every(d=>d&&d.rel<=GOOD_FIT))return {type:home,fits:direct,targets,direct:true};
  const attempt=t=>{
    const fits=targets.map(target=>{
      const key=t+':'+target.join();
      if(!cache.has(key))cache.set(key,fitRow(target,t));
      return cache.get(key);
    });
    return {type:t,fits,targets,direct:false,worst:Math.max(...fits.map(f=>f.rel))};
  };
  const first=attempt(home);
  if(first.worst<=GOOD_FIT)return first;
  return [0,1,2,3,4].filter(t=>t!==home).map(attempt).reduce((a,b)=>b.worst<a.worst*.8?b:a,first);
}

// ---------------------------------------------------------------------------------------------
// Throttle curves, both 0..1 after the min_check dead zone, which is the same in both programs.
function fpviThrottle(x,mid,expo){
  const at=i=>{
    const d=10*i-mid,span=d>0?101-mid:d<0?mid:1;
    return 10*mid+Math.trunc(d*(100-expo+Math.trunc(expo*d*d/(span*span)))/10);
  };
  const i=Math.min(9,Math.floor(x*10+1e-9));
  return (at(i)+(x*10-i)*(at(i+1)-at(i)))/1000;
}
// From 2025.12: two parabolas that meet, flat for expo 100, at the hover point.
function bezierThrottle(x,mid,hover,expo){
  const m=mid/100,h=hover/100,e=expo/100;
  if(x<=m&&m>0){const t=x/m;return h*(t*(1-t)*(1+e)+t*t)}
  if(m>=1)return h;
  const t=(x-m)/(1-m);
  return h*(1-t)**2+(2-(1-h)*(1+e))*t*(1-t)+t*t;
}
function fitThrottle(mid,hover,expo){
  const xs=Array.from({length:21},(_,i)=>i/20),target=xs.map(x=>bezierThrottle(x,mid,hover,expo));
  let best=null;
  for(let m=10;m<=90;m++)for(let e=0;e<=100;e++){
    let err=0;
    for(let i=0;i<21&&(!best||err<best.err);i++)err=Math.max(err,Math.abs(fpviThrottle(xs[i],m,e)-target[i]));
    if(!best||err<best.err)best={mid:m,expo:e,err};
  }
  return best;
}

// ---------------------------------------------------------------------------------------------
// FPVI adds a fixed 21.586988 to the integral gain of every axis (src/controller.cpp); one point of
// I is worth 0.244381, so each FPVI I already contains 88 Betaflight points.
const BUILT_IN_I=21.586988/.244381;
// Anti-gravity: FPVI multiplies that same 21.586988 while the throttle moves more than 35 % in 50 ms.
// Only the old STEP mode works that way. The others are matched by the extra integral they add over one
// reference movement, zero to full (and back) in 0.1 s, which FPVI boosts for 0.075 s.
const AG_LAWS={
  step:{gain:g=>g/1000},
  smooth42:{gain:g=>1+(g-1000)/1000*1.415},   // 15 Hz throttle high-pass, gain - 1000
  smooth43:{gain:g=>1+g/1000*1.415},          // the same, without the - 1000
  derivative:{gain:g=>1+g/10*.481}           // throttle derivative, mean of (1-x)^2 and (1-x)^3 / 2
};

// ---------------------------------------------------------------------------------------------
// OSD. Position: x in bits 0-4 and 10, y in bits 5-9, visible in profile 1-3 in bits 11-13, style in 14-15.
function decodePosition(v){return {x:v&31|(v&1024)>>5,y:v>>5&31,mask:v>>11&7,style:v>>14&3}}
const OSD_FORMATS=[[53,20],[30,16],[30,13]];
const OSD_FORMAT_NAMES=['HD 53×20','PAL 30×16','NTSC 30×13'];
// Setting without osd_ and _pos: FPVI element, and the column / row offset between both origins.
const OSD_ELEMENTS={
  vbat:[0],avg_cell_voltage:[1],current:[2],mah_drawn:[3],power:[4],battery_usage:[5],rssi:[6],
  tim_1:[7],tim_2:[8],flymode:[9],craft_name:[10],pilot_name:[11],display_name:[11],throttle:[12],crosshairs:[13],
  ah:[14,-4,4],ah_sbar:[15,-7,0],compass_bar:[16],nheading:[17],nvario:[18],altitude:[19],gps_speed:[20],
  home_dir:[21],home_dist:[22],flight_dist:[23],esc_rpm:[24],g_force:[25],stick_overlay_left:[28],
  stick_overlay_right:[28],warnings:[31]
};
const OSD_ONLY_FPVI=[26,27,29,30];

// ---------------------------------------------------------------------------------------------
// Settings that change how a real quad flies but have no counterpart in FPVI. First match wins.
const NO_COUNTERPART=[
  [/^(gyro_|dterm_|dyn_notch|dyn_lpf|rpm_filter|yaw_lowpass|simplified_(gyro|dterm))/,T('Filter against motor noise. The simulated gyro has none, so there is nothing to filter.','Filtro contra el ruido de los motores. El giroscopio simulado no tiene ruido, así que no hay nada que filtrar.')],
  [/^(feedforward_|ff_)/,T('FPVI applies feedforward straight from the stick speed, without transition, averaging, smoothing, boost or limits.','FPVI aplica el feedforward directamente desde la velocidad del stick, sin transición, promedio, suavizado, boost ni límites.')],
  [/^(iterm_|abs_control)/,T('I-term relax, limit and windup are fixed in FPVI.','El I-term relax, su límite y el windup son fijos en FPVI.')],
  [/^anti_gravity_/,T('FPVI only has an anti-gravity gain.','FPVI solo tiene la ganancia de anti-gravity.')],
  [/^d_m(in|ax)_/,T('FPVI always uses the same response to go from D min to D.','FPVI usa siempre la misma respuesta para pasar de D min a D.')],
  [/^(angle_|horizon_|(roll|pitch)_level_expo)/,T('FPVI uses fixed self-levelling strength; only the angle limit is imported.','La fuerza de autonivelado es fija en FPVI; solo se importa el ángulo máximo.')],
  [/^(dyn_idle|idle_)/,T('FPVI holds a fixed idle command, not a minimum RPM.','FPVI mantiene una orden de ralentí fija, no unas RPM mínimas.')],
  [/^tpa_(low|curve|speed|max)/,T('FPVI only has the classic TPA line: rate and breakpoint.','FPVI solo tiene la recta clásica de TPA: porcentaje y punto de inicio.')],
  [/^(throttle_boost|thrust_linear|transient_throttle|airmode_)/,T('Throttle and thrust corrections of the mixer are not simulated.','Las correcciones de gas y empuje del mezclador no se simulan.')],
  [/^(vbat_sag|vbat_pid)/,T('FPVI does not compensate battery sag.','FPVI no compensa la caída de tensión.')],
  [/^motor_output_limit$/,T('It caps every motor, also in corrections. The FPVI limit only scales the stick, so copying it would feel different.','Limita cada motor, también en las correcciones. El límite de FPVI solo escala el stick y copiarlo se sentiría distinto.')],
  [/^rpm_limit/,T('FPVI has no RPM limiter.','FPVI no tiene limitador de RPM.')],
  [/^(use_)?integrated_yaw/,T('FPVI has no integrated yaw. If it is on, your yaw PIDs mean something else there.','FPVI no tiene integrated yaw. Si está activo, tus PID de yaw significan otra cosa allí.')],
  [/^rc_smoothing/,T('FPVI smooths the sticks in its own fixed way.','FPVI suaviza los sticks a su manera, sin ajuste.')],
  [/^(yaw_)?deadband$/,T('Deadband is set per radio in the FPVI Radio tab.','La zona muerta se ajusta por emisora en la pestaña Emisora de FPVI.')],
  [/^fpv_mix_degrees$/,T('FPVI does not mix roll and yaw with the camera angle, so banked turns feel different if you use it.','FPVI no mezcla roll y yaw con el ángulo de cámara; si lo usas, los giros se sentirán distintos.')],
  [/^(launch_|crash|acro_trainer|ez_landing|landing_|runaway|yaw_spin|auto_profile|s_(roll|pitch|yaw)$|spa_|pid_at_min|pidsum|acc_limit|yaw_accel|chirp|yaw_type)/,T('This flight controller function does not exist in FPVI.','Esta función de la controladora no existe en FPVI.')]
];

// ---------------------------------------------------------------------------------------------
// Parser. Reads what the CLI prints: comments, prompts, `set`, `profile N`, `rateprofile N`.
const fail=(en,es)=>({ok:false,error:T(en,es)});
const HEADER=/^[# ]*betaflight ?\/ ?(\S+)(?: \((\S+)\))? (\d{1,4})\.(\d{1,2})(?:\.(\d{1,3}))?(\S*)/i;
const OTHER_FIRMWARE=/^[# ]*(inav|emuflight|cleanflight|butterflight|rotorflight|quicksilver|kiss|raceflight) ?\//i;

function parse(input){
  if(typeof input!=='string'||!input.trim())return fail('Paste the output of the CLI command: diff all','Pega la salida del comando de la CLI: diff all');
  if(input.length>MAX_CHARS)return fail('Too long: more than 512 KB. A full dump is well below that. Nothing was read.','Demasiado largo: más de 512 KB. Un dump completo ocupa mucho menos. No se ha leído nada.');
  const out={
    ok:true,version:null,target:'',boardName:'',manufacturer:'',kind:'diff',entries:new Map(),features:new Map(),
    pidProfiles:[],rateProfiles:[],activePid:0,activeRate:0,battery:0,masterComplete:false,settings:0,ignored:0,warnings:[]
  };
  const seen={profile:[],rateprofile:[],battery_profile:[]};
  const at={profile:0,rateprofile:0,battery_profile:0};
  const section={value:'master'};
  let order=0,skipped=0,batch=false,dumpAsked=false;
  const clear=()=>{out.entries.clear();out.features.clear();out.settings=0;for(const k in seen){seen[k]=[];at[k]=0}section.value='master'};
  const store=(name,value)=>{
    name=name.trim().toLowerCase();
    if(!/^[a-z0-9_]{1,64}$/.test(name))return false;
    if(!out.entries.has(name))out.entries.set(name,[]);
    out.entries.get(name).push({value:value.trim().slice(0,80),pid:at.profile,rate:at.rateprofile,battery:at.battery_profile,section:section.value,order:order++});
    out.settings++;
    return true;
  };
  for(const raw of input.split(/\r\n|\r|\n/)){
    if(raw.length>1024){skipped++;continue}
    // Control characters (a copied prompt, a byte order mark) count as spaces.
    const line=raw.replace(/[\u0000-\u001f\u007f\ufeff]/g,' ').replace(/ {2,}/g,' ').trim();
    if(!line)continue;
    const low=line.toLowerCase();
    let m;
    if(line[0]==='#'){
      if((m=HEADER.exec(line))){
        if(out.settings){clear();out.warnings.push(T('There is more than one configuration in the text. The last one is used.','Hay más de una configuración en el texto. Se usa la última.'))}
        const major=+m[3],minor=+m[4];
        out.version={text:major+'.'+minor+(m[5]?'.'+m[5]:'')+m[6].slice(0,24),...familyOf(major,minor)};
        out.target=m[1].slice(0,40);
      }else if((m=OTHER_FIRMWARE.exec(line))){
        return fail('This text comes from '+m[1]+', not from Betaflight. Its values mean something else, so nothing was read.','Este texto es de '+m[1]+', no de Betaflight. Sus valores significan otra cosa y no se ha leído nada.');
      }else if((m=/^# ?name: ?(.{1,40})$/i.exec(line))&&m[1]!=='-')store('name',m[1]);
      else if(/^# ?dump\b/.test(low))dumpAsked=true;
      continue;
    }
    if(low.startsWith('set ')){
      const eq=line.indexOf('=');
      if(eq<0||!store(line.slice(4,eq),line.slice(eq+1)))out.ignored++;
    }else if((m=/^(profile|rateprofile|battery_profile) (\d{1,2})$/.exec(low))){
      const n=+m[2];
      if(n>9){out.ignored++;continue}
      at[m[1]]=n;seen[m[1]].push(n);
      section.value=m[1]==='profile'?'pid':m[1]==='rateprofile'?'rate':'battery';
    }else if((m=/^feature (-?)([a-z0-9_]{1,40})$/.exec(low)))out.features.set(m[2],!m[1]);
    else if((m=/^([a-z0-9_]{1,64}) set to (.{1,80})$/.exec(low)))store(m[1],line.slice(line.toLowerCase().indexOf(' set to ')+8));
    else if(low==='simplified_tuning apply'){out.applyAt=order++}
    else if(/^defaults\b/.test(low))clear();
    else if(/^dump\b/.test(low))dumpAsked=true;
    else if(low==='batch start')batch=true;
    else if(low==='batch end'||low==='save'||low==='exit')continue;
    else if((m=/^board_name (\S{1,40})$/i.exec(line)))out.boardName=m[1];
    else if((m=/^manufacturer_id (\S{1,12})$/i.exec(line)))out.manufacturer=m[1];
    else out.ignored++;
  }
  const relevant=[...out.entries.keys()].filter(n=>/^([pidf]_(roll|pitch|yaw)|(roll|pitch|yaw)_(rc_rate|expo|srate)|rates_type|osd_\w+_pos|d_m(in|ax)_\w+|tpa_\w+|thr_\w+|anti_gravity_gain|craft_name|name|dshot_idle_value|motor_idle)$/.test(n)).length;
  if(!out.version&&!relevant)return fail('This does not look like Betaflight CLI output. In Betaflight, open the CLI tab, type diff all, press Enter and copy everything.','Esto no parece la salida de la CLI de Betaflight. En Betaflight abre la pestaña CLI, escribe diff all, pulsa Intro y copia todo.');
  if(dumpAsked||out.settings>300)out.kind='dump';

  // A pasted fragment without any `profile` line belongs to the first profile.
  const pidNames=/^([pidf]|d_min|d_max)_(roll|pitch|yaw)$/,rateNames=/^(rates_type|(roll|pitch|yaw)_(rc_rate|expo|srate))$/;
  const has=re=>[...out.entries.keys()].some(n=>re.test(n));
  // The general settings are complete when the text starts at the top and reaches the profiles. Otherwise
  // some may have been left out of the copy, and a missing one says nothing.
  out.masterComplete=(!!out.version||batch)&&seen.profile.length>0;
  const loose={profile:!seen.profile.length&&has(pidNames),rateprofile:!seen.rateprofile.length&&has(rateNames)};
  for(const cmd in loose)if(loose[cmd])seen[cmd].push(0);
  const list=(cmd,key,nameKey)=>[...new Set(seen[cmd])].sort((a,b)=>a-b).map(index=>{
    const mine=e=>e[key]===index;
    const label=(out.entries.get(nameKey)||[]).filter(mine).pop()?.value;
    let changed=loose[cmd]?1:0;
    for(const es of out.entries.values())if(es.some(e=>e.section===(key==='pid'?'pid':'rate')&&mine(e)))changed++;
    return {index,name:label&&label!=='-'?label.slice(0,16):'',changed};
  });
  out.pidProfiles=list('profile','pid','profile_name');
  out.rateProfiles=list('rateprofile','rate','rateprofile_name');
  // `diff all` ends by selecting again the profile that was in use.
  const active=(cmd,profiles)=>{
    const s=seen[cmd];
    return s.length===profiles.length&&s.length>1?profiles[0].index:s.length?s[s.length-1]:0;
  };
  out.activePid=active('profile',out.pidProfiles);
  out.activeRate=active('rateprofile',out.rateProfiles);
  out.battery=seen.battery_profile.length?active('battery_profile',[...new Set(seen.battery_profile)].map(index=>({index}))):0;

  if(out.version?.old)out.warnings.push(T('Betaflight '+out.version.text+' is older than 4.2. Only the values written in the text are used, because the defaults of that version were not checked.','Betaflight '+out.version.text+' es anterior a 4.2. Solo se usan los valores escritos en el texto, porque no se han comprobado los de fábrica de esa versión.'));
  else if(out.version?.newer)out.warnings.push(T('Betaflight '+out.version.text+' is newer than '+NEWEST+', the last version checked. Its settings are read as '+NEWEST+'.','Betaflight '+out.version.text+' es posterior a '+NEWEST+', la última versión comprobada. Sus ajustes se leen como '+NEWEST+'.'));
  else if(out.version&&!out.version.known)out.warnings.push(T('Betaflight '+out.version.text+' is not a version that was checked. Its settings are read as '+out.version.family+'.','Betaflight '+out.version.text+' no es una versión comprobada. Sus ajustes se leen como '+out.version.family+'.'));
  if(!out.version)out.warnings.push(T('The version line is missing, so values that are not in the text cannot be known. Choose your version here or paste the whole output.','Falta la línea de versión, así que no se pueden conocer los valores que no están en el texto. Elige aquí tu versión o pega la salida completa.'));
  if(out.version&&(!out.pidProfiles.length||!out.rateProfiles.length))
    out.warnings.push(T('The text looks cut off: it has no '+(out.pidProfiles.length?'rate':'PID')+' profile. Copy the whole output.','El texto parece cortado: no contiene ningún perfil '+(out.pidProfiles.length?'de rates':'PID')+'. Copia la salida completa.'));
  if(skipped)out.warnings.push(T(skipped+' lines were too long and were skipped.','Se han saltado '+skipped+' líneas demasiado largas.'));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Mapper. Returns FPVI values and one report row per setting:
//   {group, setting, bf, fpvi, status, origin, note}
// status: imported, converted, clamped, unsupported. origin: file, default, sliders, none.
function map(parsed,choice={}){
  const pidIndex=choice.pid??parsed.activePid,rateIndex=choice.rate??parsed.activeRate;
  const chosen=!parsed.version&&FAMILIES[choice.family]?choice.family:null;
  const family=chosen||parsed.version?.family||null;
  const fam=family?FAMILIES[family]:null;
  const trusted=!!fam&&(!!chosen||!parsed.version.old);
  const versionText=chosen||(parsed.version?.known?parsed.version.text:family);
  const havePid=parsed.pidProfiles.some(p=>p.index===pidIndex),haveRate=parsed.rateProfiles.some(p=>p.index===rateIndex);
  const scopeOk={pid:havePid,rate:haveRate,master:parsed.masterComplete,battery:parsed.masterComplete};
  const rows=[],out={family,version:versionText,pidIndex,rateIndex,pid:null,rates:null,throttle:null,feel:{},osd:null,names:{},curves:null,rows};
  const used=new Set(['profile_name','rateprofile_name']);

  const last=(name,scope)=>{
    const all=parsed.entries.get(name);
    if(!all)return null;
    const mine=scope==='pid'?all.filter(e=>e.pid===pidIndex):scope==='rate'?all.filter(e=>e.rate===rateIndex):
      scope==='battery'?all.filter(e=>e.battery===parsed.battery):all;
    return mine[mine.length-1]||null;
  };
  // {v, origin} for a known value, {bad} for an unreadable one, null when it cannot be known.
  const read=(name,scope,def,convert)=>{
    used.add(name);
    const e=last(name,scope);
    if(e){const v=convert(e.value);return v===null?{bad:e.value}:{v,origin:'file',order:e.order,raw:e.value}}
    return trusted&&scopeOk[scope]&&def!==undefined?{v:def,origin:'default',raw:String(def)}:null;
  };
  const whole=s=>/^-?\d{1,9}$/.test(s)?+s:null;
  const num=(name,scope,def)=>read(name,scope,def,whole);
  const word=(name,scope,def,allowed)=>read(name,scope,def,s=>{const u=s.toUpperCase();return allowed.includes(u)?u:null});
  const row=(group,setting,bf,fpvi,status,origin,note)=>rows.push({group,setting,bf:String(bf),fpvi:fpvi===null?'—':String(fpvi),status,origin,note:note||T('','')});
  const unreadable=(group,name,r)=>row(group,name,r.bad,null,'unsupported','file',T('This value cannot be read. The FPVI value stays as it is.','Este valor no se puede leer. El valor de FPVI no cambia.'));
  const unknown=(group,name)=>row(group,name,'?',null,'unsupported','none',T('Not in the text, and the default is not known without the version. The FPVI value stays as it is.','No está en el texto y sin la versión no se conoce el valor de fábrica. El valor de FPVI no cambia.'));
  // Whole number inside FPVI's range, with the matching report row.
  const put=(group,name,r,value,lo,hi,note,unit='',exact=null)=>{
    const whole=exact??Math.round(value),v=clamp(whole,lo,hi);
    const status=v!==whole?'clamped':note?'converted':'imported';
    row(group,name,r.raw,v+unit,status,r.origin,v!==whole?T((note?note.en+' ':'')+'FPVI only goes from '+lo+' to '+hi+unit+'.',(note?note.es+' ':'')+'FPVI solo admite de '+lo+' a '+hi+unit+'.'):note);
    return v;
  };

  // --- Simplified tuning sliders -----------------------------------------------------------
  const sliders=(()=>{
    if(!fam?.sliders)return null;
    const pct=(name,def=100)=>{const e=last('simplified_'+name,'pid'),v=e?whole(e.value):def;return v===null?null:v/100};
    const names=['master_multiplier','pi_gain','i_gain','d_gain','feedforward_gain','pitch_d_gain','pitch_pi_gain',fam.dMax?'d_max_gain':'dmax_gain'];
    const values=names.map(n=>pct(n)),modeEntry=last('simplified_pids_mode','pid');
    const touched=!!modeEntry||names.some(n=>last('simplified_'+n,'pid'));
    const mode=(modeEntry?.value||'RPY').toUpperCase();
    if(values.includes(null)||!['RP','RPY'].includes(mode))return {touched,mode,values,rows:null};
    const [master,pi,iGain,d,ff,pitchD,pitchPi,boost]=values;
    const cut=(v,hi=250)=>Math.trunc(clamp(v,0,hi)+1e-6);
    return {touched,mode,values,rows:fam.pid.map(([P,I,D,F],a)=>{
      if(a===2&&mode==='RP')return null;
      const pp=master*pi*(a===1?pitchPi:1),low=fam.dMax?D:fam.alt[a],high=fam.dMax?fam.alt[a]:D;
      const base=low*master*d*(a===1?pitchD:1);
      const top=low>0&&high>0?base*(1+(high/low-1)*boost):base;
      return {p:cut(P*pp),i:cut(I*pp*iGain),low:cut(base),high:cut(top),f:cut(F*master*ff*(a===1?pitchPi:1),1000)};
    })};
  })();

  // --- PID -----------------------------------------------------------------------------------
  if(havePid){
    const pid=[],altName=fam?.dMax??[...parsed.entries.keys()].some(n=>n.startsWith('d_max_'))?'d_max_':'d_min_';
    const isMax=altName==='d_max_';
    let mismatch=null;
    AXES.forEach((axis,a)=>{
      const def=fam?.pid[a],auto=sliders?.rows?.[a];
      const get=(name,d,key)=>{
        const r=num(name,'pid',d);
        // `simplified_tuning apply` recalculates everything written before it.
        if(auto&&parsed.applyAt!==undefined&&!(r?.order>parsed.applyAt))return {v:auto[key],origin:'sliders',raw:String(auto[key])};
        if(auto&&sliders.touched&&r&&!r.bad&&Math.abs(r.v-auto[key])>1&&!mismatch)mismatch={name,file:r.v,slider:auto[key]};
        return r;
      };
      const P=get('p_'+axis,def?.[0],'p'),I=get('i_'+axis,def?.[1],'i'),D=get('d_'+axis,def?.[2],isMax?'low':'high'),
        alt=get(altName+axis,fam?.alt[a],isMax?'high':'low'),F=get('f_'+axis,def?.[3],'f');
      const line=[null,null,null,null,null];
      const ok=(r,name)=>{if(!r)unknown('pid',name);else if(r.bad!==undefined)unreadable('pid',name,r);else return true;return false};
      if(ok(P,'p_'+axis))line[0]=put('pid','p_'+axis,P,P.v,0,255);
      if(ok(I,'i_'+axis)){
        const v=Math.round(I.v-BUILT_IN_I);
        line[1]=clamp(v,0,255);
        row('pid','i_'+axis,I.raw,line[1],v===line[1]?'converted':'clamped',I.origin,v<0
          ?T('FPVI adds a built-in 88 to every I, so 0 here already holds like I 88 on your quad. That is the closest it can go.','FPVI suma 88 fijos a cada I, así que 0 aquí ya sujeta como un I 88 en tu dron. Es lo más cerca que puede quedar.')
          :T('Your I minus 88, because FPVI adds a built-in 88 to every I.','Tu I menos 88, porque FPVI suma 88 fijos a cada I.'));
      }
      const okD=ok(D,'d_'+axis),okAlt=ok(alt,altName+axis);
      if(okD&&okAlt){
        const high=isMax?alt.v:D.v,low=isMax?D.v:alt.v;
        const dynamic=low>0&&high>low,top=dynamic?high:D.v,min=dynamic?low:0;
        const boost=T('FPVI fades between both with its own fixed response.','FPVI pasa de uno a otro con su propia respuesta fija.');
        const still=T('The two D values do not leave room for a boost, so D stays constant and D min is off.','Los dos valores de D no dejan margen de boost: D queda constante y D min desactivado.');
        if(isMax){
          line[2]=put('pid',altName+axis,alt,top,0,255,dynamic?T('It is the FPVI D (the highest value). '+boost.en,'Es el D de FPVI (el valor más alto). '+boost.es):still);
          line[3]=put('pid','d_'+axis,D,min,0,255,dynamic?T('It is the FPVI D min (the resting value).','Es el D min de FPVI (el valor en reposo).'):still);
        }else{
          line[2]=put('pid','d_'+axis,D,top,0,255);
          line[3]=put('pid',altName+axis,alt,min,0,255,dynamic||alt.v===0?null:still);
        }
      }
      if(ok(F,'f_'+axis))line[4]=put('pid','f_'+axis,F,F.v,0,255);
      pid.push(line);
    });
    out.pid=pid;
    for(const n of parsed.entries.keys())if(/^simplified_(?!gyro|dterm)/.test(n))used.add(n);
    if(sliders?.touched){
      const applied=parsed.applyAt!==undefined&&sliders.rows;
      row('pid','simplified_*',sliders.mode+' ×'+sliders.values[0],null,applied?'converted':'unsupported','file',applied
        ?T('The text ends with simplified_tuning apply, so the PIDs above were calculated from your sliders.','El texto acaba con simplified_tuning apply, así que los PID de arriba se han calculado con tus deslizadores.')
        :mismatch&&sliders.rows
          ?T('The sliders do not match the PIDs: for '+mismatch.name+' they give '+mismatch.slider+' and the PID says '+mismatch.file+'. The PIDs count, as on the quad.','Los deslizadores no coinciden con los PID: para '+mismatch.name+' dan '+mismatch.slider+' y el PID dice '+mismatch.file+'. Mandan los PID, igual que en el dron.')
          :T('The sliders are already inside the PID values. They are not applied twice.','Los deslizadores ya están incluidos en los PID. No se aplican dos veces.'));
    }
  }

  // --- Rates and throttle curve ----------------------------------------------------------------
  if(haveRate){
    const d=fam?.rates,type=word('rates_type','rate',d?.type,RATE_TYPES),axes=[],reads=[];
    let ready=true;
    const check=(r,name)=>{if(!r){unknown('rates',name);ready=false}else if(r.bad!==undefined){unreadable('rates',name,r);ready=false}return ready};
    if(type&&type.bad===undefined){
      // The defaults only make sense together with the default rate type.
      const same=type.v===d?.type,[rcMax,expoMax,srateMax]=RATE_LIMITS[type.v];
      for(const axis of AXES){
        const rc=num(axis+'_rc_rate','rate',same||type.origin==='file'?d?.rc:undefined),expo=num(axis+'_expo','rate',d?.expo),srate=num(axis+'_srate','rate',d?.srate);
        const limit=num(axis+'_rate_limit','rate',FULL_RATE);
        for(const [r,n] of [[rc,'_rc_rate'],[expo,'_expo'],[srate,'_srate']])check(r,axis+n);
        const cap=limit&&limit.bad===undefined?clamp(limit.v,200,FULL_RATE):FULL_RATE;
        reads.push({axis,rc,expo,srate,limit});
        if(ready)axes.push({rc:clamp(rc.v,1,rcMax),expo:clamp(expo.v,0,expoMax),srate:clamp(srate.v,0,srateMax),limit:cap});
      }
    }else check(type,'rates_type');
    const quick=word('quickrates_rc_expo','rate','OFF',['ON','OFF']);
    if(ready&&axes.length===3){
      const quickExpo=quick?.v==='ON',fit=fitRates(type.v,axes,{quickExpo});
      const name=FPVI_TYPES[fit.type],exact=fit.fits.every(f=>f.abs<.5);
      out.rates={type:fit.type,rows:fit.fits.map(f=>f.row.slice())};
      out.curves=axes.map((ax,a)=>({
        axis:AXES[a],maxError:fit.fits[a].abs,
        quad:x=>bfRate(type.v,ax.rc,ax.expo,ax.srate,x,{quickExpo,limit:ax.limit}),
        fpvi:x=>fpviRate(fit.type,fit.fits[a].row,x)
      }));
      const plain=fit.direct&&type.v!=='ACTUAL';
      row('rates','rates_type',type.v,name,plain?'imported':'converted',type.origin,plain?null
        :fit.direct?T('Same formula, other units: FPVI stores deg/s at the centre and the maximum in steps of 20 deg/s.','Misma fórmula, otras unidades: FPVI guarda los °/s en el centro y el máximo en pasos de 20 °/s.')
        :T('FPVI has no curve with exactly this formula, so its '+name+' numbers were calculated to follow your deg/s curve at every stick position.','FPVI no tiene una curva con esa fórmula exacta, así que se han calculado los números de su modelo '+name+' para seguir tu curva en °/s en todo el recorrido del stick.'));
      reads.forEach((r,a)=>{
        const f=fit.fits[a],ax=axes[a],worst=Math.round(f.abs);
        const off=worst?T(' The two curves differ by '+worst+' deg/s at most.',' Las dos curvas difieren '+worst+' °/s como máximo.'):T('','');
        const join=(en,es)=>T(en+off.en,es+off.es);
        const cells=[['_rc_rate',r.rc],['_expo',r.expo],['_srate',r.srate]];
        cells.forEach(([suffix,read],k)=>{
          const bounded=[ax.rc,ax.expo,ax.srate][k]!==read.v;
          let note=null;
          if(fit.direct&&type.v==='ACTUAL')note=k===0?T(read.v+' × 10 = '+read.v*10+' deg/s at the centre.',read.v+' × 10 = '+read.v*10+' °/s en el centro.'):k===2?join(ax.srate*10+' deg/s at full stick, stored as '+f.row[2]+' × 20.',ax.srate*10+' °/s a fondo, guardado como '+f.row[2]+' × 20.'):null;
          else if(!fit.direct)note=join('Calculated together with the other two so the curve is the same.','Calculado junto con los otros dos para que la curva sea la misma.');
          if(bounded)note=T('Betaflight itself limits this value for '+type.v+' rates. '+(note?.en||''),'El propio Betaflight limita este valor con rates '+type.v+'. '+(note?.es||''));
          row('rates',r.axis+suffix,read.raw,f.row[k],bounded?'clamped':note?'converted':'imported',read.origin,note);
        });
        if(r.limit?.bad!==undefined)unreadable('rates',r.axis+'_rate_limit',r.limit);
        else if(r.limit?.origin==='file'&&r.limit.v<FULL_RATE){
          const peak=bfRate(type.v,ax.rc,ax.expo,ax.srate,1,{quickExpo});
          row('rates',r.axis+'_rate_limit',r.limit.raw,null,ax.limit<peak?'converted':'imported','file',ax.limit<peak
            ?join('FPVI has no rate limit. The curve was calculated to stop near '+ax.limit+' deg/s.','FPVI no tiene límite de giro. La curva se ha calculado para quedarse cerca de '+ax.limit+' °/s.')
            :T('No effect: your curve never reaches it.','Sin efecto: tu curva nunca llega.'));
        }
      });
      if(quick?.origin==='file'&&type.v==='QUICK')row('rates','quickrates_rc_expo',quick.raw,null,'converted','file',T('Included in the calculated curve.','Incluido en la curva calculada.'));
      if(!exact&&fit.fits.some(f=>f.rel>.05))row('rates','rates_type',type.v,name,'clamped',type.origin,T('This curve is outside what FPVI can draw. Compare the deg/s table before you apply it.','Esta curva se sale de lo que FPVI puede dibujar. Compara la tabla de °/s antes de aplicarla.'));
    }

    const mid=num('thr_mid','rate',50),expo=num('thr_expo','rate',0),newCurve=fam?.bezier||!fam&&parsed.entries.has('thr_hover');
    const hover=newCurve?num('thr_hover','rate',50):null,all=[['thr_mid',mid],['thr_expo',expo],...(newCurve?[['thr_hover',hover]]:[])];
    let curveOk=true;
    for(const [n,r] of all)if(!r){unknown('rates',n);curveOk=false}else if(r.bad!==undefined){unreadable('rates',n,r);curveOk=false}
    if(curveOk){
      const m=clamp(mid.v,0,100),e=clamp(expo.v,0,100),h=newCurve?clamp(hover.v,0,100):m;
      if(!newCurve||e===0&&h===m){
        out.throttle={mid:put('rates','thr_mid',mid,m,10,90),expo:put('rates','thr_expo',expo,e,0,100)};
        if(newCurve)row('rates','thr_hover',hover.raw,null,'imported',hover.origin,T('A straight throttle, the same in FPVI.','Gas lineal, igual en FPVI.'));
      }else{
        const f=fitThrottle(m,h,e),pct=(f.err*100).toFixed(1);
        out.throttle={mid:f.mid,expo:f.expo};
        const note=T('Since 2025.12 the throttle curve has another formula. Mid and expo were calculated to follow it; the largest difference is '+pct+' % throttle.','Desde 2025.12 la curva de gas tiene otra fórmula. Mid y expo se han calculado para seguirla; la mayor diferencia es de un '+pct+' % de gas.');
        const status=f.err>.05?'clamped':'converted';
        row('rates','thr_mid',mid.raw,f.mid,status,mid.origin,note);
        row('rates','thr_expo',expo.raw,f.expo,status,expo.origin,note);
        row('rates','thr_hover',hover.raw,null,status,hover.origin,note);
      }
    }
  }

  // --- Feel ----------------------------------------------------------------------------------
  const feel=out.feel;
  const tpaScope=fam?.tpaScope||((parsed.entries.get('tpa_rate')||parsed.entries.get('tpa_breakpoint')||[])[0]?.section==='rate'?'rate':'pid');
  if(scopeOk[tpaScope]){
    const rate=num('tpa_rate',tpaScope,65),bp=num('tpa_breakpoint',tpaScope,1350),mode=read('tpa_mode',tpaScope,'D',s=>/^(PD|D|PDS)$/i.test(s)?s.toUpperCase():null);
    const curve=read('tpa_curve_type','pid',undefined,s=>s.toUpperCase());
    const values=[['tpa_mode',mode],['tpa_rate',rate],['tpa_breakpoint',bp]];
    if(!rate)unknown('feel','tpa_rate');
    else if(rate.bad!==undefined)unreadable('feel','tpa_rate',rate);
    else if(rate.v===0)feel.tpa=put('feel','tpa_rate',rate,0,0,65,null,' %');
    else if(mode?.v==='PD'&&bp&&bp.bad===undefined&&(!curve||curve.v==='CLASSIC')){
      row('feel','tpa_mode',mode.raw,null,'imported',mode.origin,T('FPVI also lowers P and D together.','FPVI también baja P y D a la vez.'));
      feel.tpa=put('feel','tpa_rate',rate,rate.v,0,65,null,' %');
      feel.tpaBreak=put('feel','tpa_breakpoint',bp,bp.v,1200,1900,null,' µs');
    }else for(const [n,r] of values)if(r)row('feel',n,r.raw??r.bad,null,'unsupported',r.origin||'file',curve&&curve.v!=='CLASSIC'
      ?T('FPVI has no '+curve.v+' TPA curve. Your FPVI TPA stays as it is.','FPVI no tiene la curva de TPA '+curve.v+'. El TPA de FPVI no cambia.')
      :T('Your TPA only lowers D. The one in FPVI lowers P and D together, so copying it would weaken P at full throttle. Your FPVI TPA stays as it is.','Tu TPA solo baja D. El de FPVI baja P y D a la vez, y copiarlo debilitaría P a fondo de gas. El TPA de FPVI no cambia.'));
  }
  if(havePid){
    const ag=num('anti_gravity_gain','pid',fam?.ag.def),mode=word('anti_gravity_mode','pid','SMOOTH',['SMOOTH','STEP']);
    const off=parsed.features.get('anti_gravity')===false;
    const law=mode?.v==='STEP'?'step':fam?.ag.law||(ag?.v>250?'smooth43':null);
    if(off){
      feel.antiGravity=1;
      row('feel','feature ANTI_GRAVITY','OFF','1 ×','converted','file',T('Anti-gravity is off on your quad. Gain 1 is off in FPVI.','Anti-gravity está apagado en tu dron. Ganancia 1 es apagado en FPVI.'));
    }else if(!ag||!law&&ag.bad===undefined)unknown('feel','anti_gravity_gain');
    else if(ag.bad!==undefined)unreadable('feel','anti_gravity_gain',ag);
    else{
      const v=Math.round(AG_LAWS[law].gain(Math.max(0,ag.v))*10)/10;
      feel.antiGravity=put('feel','anti_gravity_gain',ag,v,1,10,law==='step'
        ?T('Divided by 1000. The same method in both.','Dividido entre 1000. El mismo método en los dos.')
        :T('Betaflight adds I in proportion to the throttle movement; FPVI switches a fixed boost on. The gain gives the same total for a full punch and chop of 0.1 s each. Other movements will differ.','Betaflight añade I en proporción al movimiento del gas; FPVI activa un refuerzo fijo. La ganancia da el mismo total en un acelerón y un corte completos de 0,1 s cada uno. Otros movimientos serán distintos.'),' ×',v);
    }
  }
  if(haveRate){
    const type=word('throttle_limit_type','rate','OFF',['OFF','SCALE','CLIP']),pct=num('throttle_limit_percent','rate',100);
    if(!type)unknown('feel','throttle_limit_type');
    else if(type.bad!==undefined)unreadable('feel','throttle_limit_type',type);
    else if(type.v==='OFF'){feel.throttleCap=100;row('feel','throttle_limit_type','OFF','100 %','imported',type.origin,T('No throttle limit.','Sin límite de gas.'))}
    else if(!pct)unknown('feel','throttle_limit_percent');
    else if(pct.bad!==undefined)unreadable('feel','throttle_limit_percent',pct);
    else if(type.v==='SCALE'){
      row('feel','throttle_limit_type','SCALE',null,'imported',type.origin,T('FPVI scales the whole throttle too.','FPVI también escala todo el gas.'));
      feel.throttleCap=put('feel','throttle_limit_percent',pct,pct.v,50,100,out.throttle?.expo?T('FPVI scales before the throttle curve and Betaflight after it, so with expo they differ slightly.','FPVI escala antes de la curva de gas y Betaflight después, así que con expo difieren un poco.'):null,' %');
    }else for(const [n,r] of [['throttle_limit_type',type],['throttle_limit_percent',pct]])row('feel',n,r.raw,null,'unsupported',r.origin,T('CLIP cuts the top of the stick. FPVI scales the whole stick, which would change your hover point. The FPVI limit stays as it is.','CLIP recorta la parte alta del stick. FPVI escala todo el recorrido, lo que movería tu punto de vuelo estacionario. El límite de FPVI no cambia.'));
  }
  if(scopeOk.master||parsed.entries.has('dshot_idle_value')||parsed.entries.has('motor_idle')){
    const protocol=last('motor_pwm_protocol')?.value.toUpperCase()||'';
    const analog=/^(PWM|ONESHOT125|ONESHOT42|MULTISHOT|BRUSHED)$/.test(protocol)&&!fam?.dMax;
    const name=analog?'min_throttle':fam?.idle||(parsed.entries.has('motor_idle')?'motor_idle':'dshot_idle_value');
    const idle=num(name,'master',analog?(protocol==='BRUSHED'?undefined:1070):protocol==='BRUSHED'?700:550);
    if(!idle)unknown('feel',name);
    else if(idle.bad!==undefined)unreadable('feel',name,idle);
    else{
      const v=analog?(idle.v-1000)/10:idle.v/100;
      const rpm=[['dyn_idle_min_rpm'],['idle_min_rpm']].map(([n])=>num(n,'pid')).find(r=>r?.v>0);
      feel.idle=put('feel',name,idle,v,2,15,T((analog?'Microseconds above 1000':'Hundredths of a percent')+': '+v+' %, rounded to a whole percent.'+(rpm?' Your quad uses dynamic idle, which holds RPM instead; FPVI only has this fixed idle.':''),(analog?'Microsegundos por encima de 1000':'Centésimas de porcentaje')+': '+v+' %, redondeado a un porcentaje entero.'+(rpm?' Tu dron usa ralentí dinámico, que mantiene RPM; FPVI solo tiene este ralentí fijo.':'')),' %');
    }
  }
  if(havePid){
    const [name,def]=fam?fam.angle:[parsed.entries.has('angle_limit')?'angle_limit':'level_limit'];
    const angle=num(name,'pid',def);
    if(!angle)unknown('feel',name);
    else if(angle.bad!==undefined)unreadable('feel',name,angle);
    else feel.angleLimit=put('feel',name,angle,angle.v,15,85,name==='angle_limit'?T('Same angle at full stick. Since 4.5 the lean follows your rate curve on the way there; in FPVI it follows the stick in a straight line.','Mismo ángulo a fondo de stick. Desde 4.5 la inclinación sigue tu curva de rates hasta llegar; en FPVI sigue al stick en línea recta.'):null,'°');
  }

  // --- OSD -------------------------------------------------------------------------------------
  const positions=[...parsed.entries.keys()].filter(n=>/^osd_\w+_pos$/.test(n));
  // No positions at all means a quad without OSD: not a reason to empty the one in FPVI.
  if(positions.length)mapOsd();
  function mapOsd(){
    const osd={elems:{},format:null,settings:{}},known=[],skipped=[];
    for(const setting of positions){
      const r=num(setting,'master');
      const key=setting.slice(4,-4),target=Object.hasOwn(OSD_ELEMENTS,key)?OSD_ELEMENTS[key]:null;
      if(r.bad!==undefined||r.v<0||r.v>65535){unreadable('osd',setting,{bad:r.raw??r.bad});continue}
      const p=decodePosition(r.v);
      if(target)known.push({setting,key,target,p});
      else if(p.mask)skipped.push(setting);
    }
    // Grid of the quad: canvas size, then video system, then what the positions themselves need.
    const w=num('osd_canvas_width','master'),h=num('osd_canvas_height','master'),video=read('vcd_video_system','master',undefined,s=>s.toUpperCase());
    const reach=known.filter(k=>k.p.mask).reduce((m,k)=>[Math.max(m[0],k.p.x),Math.max(m[1],k.p.y)],[0,0]);
    const canvas=[w?.v>0?w.v:0,h?.v>0?h.v:0];
    const hd=canvas[0]>30||!canvas[0]&&(video?.v==='HD'||reach[0]>29||reach[1]>15);
    osd.format=hd?0:video?.v==='NTSC'||canvas[1]===13?2:1;
    const [cols,lines]=OSD_FORMATS[osd.format],from=[canvas[0]||cols,canvas[1]||lines];
    const shift=hd?[Math.round((cols-from[0])/2),Math.round((lines-from[1])/2)]:[0,0],resized=shift[0]||shift[1];
    row('osd','osd_canvas',canvas[0]?from.join('×'):video?.v||'?',OSD_FORMAT_NAMES[osd.format],resized||!canvas[0]&&!video?'converted':'imported',w||video?'file':'none',
      resized?T('FPVI has no grid of that size. Elements were moved to keep the centre in the centre.','FPVI no tiene una cuadrícula de ese tamaño. Los elementos se han movido para que el centro siga en el centro.')
        :canvas[0]||video?null:T('The text does not say the grid size. It was deduced from the positions.','El texto no indica el tamaño de la cuadrícula. Se ha deducido de las posiciones.'));
    if(!trusted||!scopeOk.master){
      // Without the version, an element missing from the text could be anywhere: only touch the listed ones.
    }else{
      for(const [key,[id]] of Object.entries(OSD_ELEMENTS))if(!osd.elems[id])osd.elems[id]={mask:0};
      if(!parsed.entries.has('osd_warnings_pos')){
        osd.elems[31]={col:Math.max(0,cols/2-6|0),row:hd?13:lines===16?11:10,mask:7};
        row('osd','osd_warnings_pos',lineText(osd.elems[31]),lineText(osd.elems[31]),'imported','default');
      }
      for(const id of OSD_ONLY_FPVI)osd.elems[id]={mask:0};
      row('osd','FPVI','',null,'converted','none',T('Camera angle, wind speed, crash count and debug only exist in FPVI. They are hidden so the screen looks like yours.','Ángulo de cámara, viento, choques y debug solo existen en FPVI. Se ocultan para que la pantalla quede como la tuya.'));
    }
    function lineText(e){return e.mask?L3(e)+' · '+[1,2,3].filter(n=>e.mask>>n-1&1).map(n=>'P'+n).join(' '):'—'}
    function L3(e){return e.col+','+e.row}
    const taken=new Set();
    for(const {setting,key,target,p} of known){
      let [id,dx=0,dy=0]=target,note=null;
      if(key==='tim_1'||key==='tim_2'){
        const def=key==='tim_1'?2560:2561,timer=num('osd_'+key.replace('_',''),'master',def),source=timer&&timer.bad===undefined?timer.v&15:def&15;
        id=source===0?7:8;
        if(source>2)note=T('FPVI has no timer of that kind. It shows the flight time.','FPVI no tiene un temporizador de ese tipo. Muestra el tiempo de vuelo.');
      }
      if(key==='ah'||key==='ah_sbar')note=T('Same place on screen; FPVI counts from another corner.','Mismo sitio en pantalla; FPVI cuenta desde otra esquina.');
      if(id===28)note=T('FPVI draws both sticks as one element.','FPVI dibuja los dos sticks como un solo elemento.');
      if(!p.mask){if(!taken.has(id))osd.elems[id]={mask:0};continue}
      if(taken.has(id)){row('osd',setting,p.x+','+p.y,null,'unsupported','file',T('FPVI has only one of these and it is already placed.','FPVI solo tiene uno de estos y ya está colocado.'));continue}
      const want=[p.x+dx+shift[0],p.y+dy+shift[1]],e={col:clamp(want[0],0,cols-1),row:clamp(want[1],0,lines-1),mask:p.mask};
      const moved=e.col!==want[0]||e.row!==want[1];
      if(resized&&!note)note=T('Moved with the grid.','Movido con la cuadrícula.');
      osd.elems[id]=e;taken.add(id);
      row('osd',setting,lineText({col:p.x,row:p.y,mask:p.mask}),lineText(e),moved?'clamped':note?'converted':'imported','file',moved?T('It did not fit and was moved to the edge.','No cabía y se ha movido al borde.'):note);
    }
    for(const s of skipped)row('osd',s,'on',null,'unsupported','file',T('FPVI has no such element.','FPVI no tiene ese elemento.'));
    osd.cross=(osd.elems[13]?.mask||0)>0;

    const set=osd.settings,alarm=(name,scope,def,key,lo,hi,toFpvi,note,unit)=>{
      const r=num(name,scope,def);
      if(!r)return;
      if(r.bad!==undefined)return unreadable('osd',name,r);
      set[key]=put('osd',name,r,toFpvi(r.v),lo,hi,note,unit);
    };
    const units=word('osd_units','master','METRIC',['METRIC','IMPERIAL','BRITISH']);
    if(units?.bad!==undefined)unreadable('osd','osd_units',units);
    else if(units?.v==='BRITISH')row('osd','osd_units','BRITISH',null,'unsupported',units.origin,T('FPVI cannot mix mph with metres. Its units stay as they are.','FPVI no puede mezclar mph con metros. Sus unidades no cambian.'));
    else if(units){set.imperial=units.v==='IMPERIAL';row('osd','osd_units',units.v,units.v,'imported',units.origin)}
    const active=num('osd_profile','master',1);
    if(active?.bad!==undefined)unreadable('osd','osd_profile',active);
    else if(active){set.profile=clamp(active.v,1,3)-1;row('osd','osd_profile',active.raw,'P'+(set.profile+1),active.v===set.profile+1?'imported':'clamped',active.origin)}
    const scope=parsed.entries.get('vbat_min_cell_voltage')?.[0].section==='battery'||fam&&(family==='2026.6'||family==='2026.12')?'battery':'master';
    alarm('vbat_warning_cell_voltage',scope,350,'warnCell',250,420,v=>v);
    alarm('vbat_min_cell_voltage',scope,330,'critCell',250,420,v=>v);
    alarm('osd_cap_alarm','master',2200,'warnMah',0,20000,v=>v,null,' mAh');
    const fly=[['osd_tim1',2560],['osd_tim2',2561]].map(([n,d])=>[n,num(n,'master',d)]).find(([,r])=>r&&r.bad===undefined&&[1,2].includes(r.v&15));
    if(fly){
      const minutes=fly[1].v>>8&255;
      set.warnFly=clamp(minutes*60,0,3600);
      row('osd',fly[0],minutes+' min',set.warnFly+' s',minutes>60?'clamped':'converted',fly[1].origin,T('Alarm of the armed timer, in seconds.','Alarma del temporizador de vuelo, en segundos.'));
    }
    used.add('osd_tim1');used.add('osd_tim2');
    if(parsed.entries.has('osd_stick_overlay_radio_mode'))row('osd','osd_stick_overlay_radio_mode',last('osd_stick_overlay_radio_mode').value,null,'unsupported','file',T('FPVI takes the stick mode from its Radio tab.','FPVI toma el modo de los sticks de su pestaña Emisora.'));
    used.add('osd_stick_overlay_radio_mode');
    out.osd=osd;
  }

  // --- Names -----------------------------------------------------------------------------------
  for(const [key,names] of [['craft',['craft_name','name']],['pilot',['pilot_name','display_name']]]){
    names.forEach(n=>used.add(n));
    const setting=names.find(n=>last(n)),e=setting&&last(setting);
    if(!e||e.value==='-'||!e.value){
      if(fam&&scopeOk.master)row('names',fam[key],'',null,'imported','default',T('Empty on your quad. The FPVI name stays as it is.','Vacío en tu dron. El nombre de FPVI no cambia.'));
      continue;
    }
    const clean=e.value.replace(/[^ -~]/g,'').trim().slice(0,16);
    if(!clean){row('names',setting,e.value,null,'unsupported','file',T('The OSD font has none of these characters.','La fuente del OSD no tiene ninguno de estos caracteres.'));continue}
    out.names[key]=clean;
    row('names',setting,e.value,clean,clean===e.value?'imported':'clamped','file',clean===e.value?null:T('Up to 16 plain characters.','Hasta 16 caracteres sin acentos.'));
  }

  // --- Everything else that is written in the text ---------------------------------------------
  let rest=0;
  for(const [name,entries] of parsed.entries){
    if(used.has(name)||/^osd_\w+_pos$/.test(name))continue;
    const e=entries.filter(x=>x.section==='pid'?x.pid===pidIndex:x.section==='rate'?x.rate===rateIndex:true).pop();
    if(!e)continue;
    const why=NO_COUNTERPART.find(([re])=>re.test(name));
    if(why)row('other',name,e.value,null,'unsupported','file',why[1]);else rest++;
  }
  if(parsed.features.get('airmode')===false)row('other','feature AIRMODE','OFF',null,'unsupported','file',T('Air mode is always on in FPVI.','Air mode está siempre activo en FPVI.'));
  out.unrelated=rest;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Apply to an FPVI profile object and take it back. No DOM: the panel calls persist() afterwards.
const copy=v=>v===undefined?undefined:JSON.parse(JSON.stringify(v));
const FEEL_KEYS=['tpa','tpaBreak','antiGravity','idle','throttleCap','angleLimit'];
const RATE_KEYS=['rateType','rates','throttleMid','throttleExpo'];

// What each group would write, or null when the text has nothing for it.
function plan(profile,mapped){
  const bf=profile.camera?.bf||{},feel=profile.feel||{};
  const pid=mapped.pid?.some(r=>r.some(v=>v!==null))?mapped.pid.map((r,a)=>r.map((v,t)=>v??profile.pid[a][t])):null;
  const rates=mapped.rates||mapped.throttle?{
    rateType:mapped.rates?mapped.rates.type:profile.rateType|0,
    rates:mapped.rates?copy(mapped.rates.rows):copy(profile.rates),
    throttleMid:mapped.throttle?.mid??profile.throttleMid,throttleExpo:mapped.throttle?.expo??profile.throttleExpo
  }:null;
  const chosen=FEEL_KEYS.filter(k=>mapped.feel[k]!==undefined);
  return {
    pid,rates,
    feel:chosen.length?Object.fromEntries(chosen.map(k=>[k,{old:k==='angleLimit'?profile.angleLimit??feel.angleLimit:feel[k],now:mapped.feel[k]}])):null,
    osd:mapped.osd&&Object.keys(mapped.osd.elems).length?mapped.osd:null,
    names:Object.keys(mapped.names).length?Object.fromEntries(Object.entries(mapped.names).map(([k,v])=>[k,{old:bf[k]??'',now:v}])):null
  };
}

function apply(profile,mapped,groups){
  const want=plan(profile,mapped),undo={groups:[]};
  const on=g=>groups[g]&&want[g]&&undo.groups.push(g);
  if(on('pid')){
    const slot=profile.pidProfile|0;
    undo.pid={slot,saved:copy(profile.pidProfiles[slot]),values:copy(profile.pid),base:copy(profile.pidBase),masters:copy(profile.pidMasters),tuned:profile.tuned};
    profile.pid=want.pid;
    profile.pidBase=copy(want.pid);
    profile.pidMasters={gain:1,pd:1,propwash:1,ff:1};
    profile.pidProfiles[slot]=copy(want.pid);
    profile.tuned=true;
  }
  if(on('rates')){
    const slot=profile.rateProfile|0;
    undo.rates={slot,saved:copy(profile.rateProfiles[slot]),values:copy(Object.fromEntries(RATE_KEYS.map(k=>[k,profile[k]]))),link:profile.linkRollPitch};
    Object.assign(profile,copy(want.rates));
    profile.rateProfiles[slot]=copy(want.rates);
    profile.feel={...profile.feel,throttleMid:profile.throttleMid,throttleExpo:profile.throttleExpo};
    if(profile.rates[0].join()!==profile.rates[1].join())profile.linkRollPitch=false;
  }
  if(on('feel')){
    undo.feel=Object.fromEntries(Object.entries(want.feel).map(([k,v])=>[k,v.old]));
    profile.feel={...profile.feel,...Object.fromEntries(Object.entries(want.feel).map(([k,v])=>[k,v.now]))};
    if(want.feel.angleLimit)profile.angleLimit=want.feel.angleLimit.now;
  }
  const cam=profile.camera,bf=cam?.bf;
  if(bf&&(groups.osd&&want.osd||groups.names&&want.names))undo.osd={bf:copy(bf),cross:cam.cross,imperial:cam.imperial};
  if(bf&&on('osd')){
    const osd=want.osd,[cols,rows]=OSD_FORMATS[osd.format];
    bf.format=osd.format;
    Object.assign(bf,osd.settings);
    bf.elems=bf.elems.map((e,id)=>{
      const n=osd.elems[id],col=n?.col??e[0],line=n?.row??e[1];
      return [clamp(col,0,cols-1),clamp(line,0,rows-1),n?n.mask:e[2],e[3]|0];
    });
    if(osd.cross)cam.cross=true;
    // /live sends the units of the camera, /osd those of the layout. Keep both the same.
    if(osd.settings.imperial!==undefined)cam.imperial=osd.settings.imperial;
  }
  if(bf&&on('names'))for(const [k,v] of Object.entries(want.names))bf[k]=v.now;
  return undo;
}

// Restores only what the import wrote, in the slots it wrote to, even if another slot is active now.
function undoImport(profile,undo){
  if(undo.pid){
    const {slot,saved,values,base,masters,tuned}=undo.pid;
    profile.pidProfiles[slot]=copy(saved);
    if((profile.pidProfile|0)===slot){profile.pid=copy(values);profile.pidBase=copy(base);profile.pidMasters=copy(masters);profile.tuned=tuned}
  }
  if(undo.rates){
    const {slot,saved,values,link}=undo.rates;
    profile.rateProfiles[slot]=copy(saved);
    profile.linkRollPitch=link;
    if((profile.rateProfile|0)===slot){
      Object.assign(profile,copy(values));
      profile.feel={...profile.feel,throttleMid:values.throttleMid,throttleExpo:values.throttleExpo};
    }
  }
  if(undo.feel){
    profile.feel={...profile.feel,...undo.feel};
    if(undo.feel.angleLimit!==undefined)profile.angleLimit=undo.feel.angleLimit;
  }
  if(undo.osd&&profile.camera){
    if(undo.groups.includes('osd')){profile.camera.bf=copy(undo.osd.bf);profile.camera.cross=undo.osd.cross;profile.camera.imperial=undo.osd.imperial}
    else{profile.camera.bf.craft=undo.osd.bf.craft;profile.camera.bf.pilot=undo.osd.bf.pilot}
  }
}

const api={MAX_CHARS,FAMILY_NAMES,FPVI_TYPES,OSD_FORMAT_NAMES,parse,map,plan,apply,undo:undoImport,bfRate,fpviRate,fpviThrottle,bezierThrottle,decodePosition};
if(typeof module!=='undefined'&&module.exports)module.exports=api;
if(typeof window==='undefined')return;
window.BetaflightImport=api;

// ---------------------------------------------------------------------------------------------
// Panel. The pasted text only ever reaches the page through textContent.
// The state lives here because the PID tab is rebuilt on every profile or axis change.
const ui={text:'',parsed:null,mapped:null,pid:null,rate:null,family:'',undo:null,message:'',error:false,open:false,
  groups:{pid:true,rates:true,feel:true,osd:true,names:true}};

function h(tag,props,...children){
  const el=document.createElement(tag);
  for(const [k,v] of Object.entries(props||{})){
    if(k==='class')el.className=v;
    else if(k.startsWith('aria-')||k==='role'||k==='scope'||k==='for')el.setAttribute(k,v);
    else el[k]=v;
  }
  el.append(...children.filter(c=>c!==null&&c!==undefined));
  return el;
}
const say=t=>L(t.en,t.es);
const hidden=text=>h('span',{class:'bfiHidden'},text);
// "45 → 60" that a screen reader says as "45 becomes 60".
function change(old,now,unit=''){
  const same=String(old)===String(now);
  return same?h('span',{class:'bfiSame'},now+unit):h('span',{class:'bfiChange'},h('s',null,old+unit),h('i',{'aria-hidden':'true'},' → '),hidden(L(' becomes ',' pasa a ')),h('b',null,now+unit));
}
function table(caption,head,rows,scrolls=false){
  // tabIndex: a table that scrolls can be moved with the arrow keys.
  return h('div',{class:'bfiScroll',tabIndex:scrolls?0:-1},h('table',{class:'bfiTable'},h('caption',{class:'bfiHidden'},caption),
    h('thead',null,h('tr',null,...head.map(t=>h('th',{scope:'col'},t)))),
    h('tbody',null,...rows.map(cells=>h('tr',null,...cells.map((c,i)=>i?h('td',null,c):h('th',{scope:'row'},c)))))));
}

window.mountBetaflightImport=el=>{
  ensureBf(profile.camera);
  const area=h('textarea',{id:'bfiText',rows:5,spellcheck:false,autocomplete:'off',value:ui.text,
    placeholder:'# diff all\n\n# version\n# Betaflight / STM32F405 (S405) 4.5.1 …'});
  area.setAttribute('aria-describedby','bfiHelp');
  const file=h('input',{type:'file',accept:'.txt,.cli,.cfg,.config,text/plain',hidden:true,id:'bfiFile'});
  const open=h('button',{type:'button',id:'bfiOpen'},L('Open a file…','Abrir un archivo…'));
  const wipe=h('button',{type:'button',id:'bfiClear',class:'ghostBtn'},L('Clear','Vaciar'));
  const status=h('p',{id:'bfiStatus',class:'bfiStatus',role:'status'});
  const undo=h('button',{type:'button',id:'bfiUndo',hidden:!ui.undo},L('Undo the import','Deshacer la importación'));
  const picks=h('div',{class:'bfiPicks',id:'bfiPicks'}),result=h('div',{id:'bfiResult'});
  const card=h('div',{class:'bfiCard'},
    h('div',{class:'line'},h('h3',{id:'bfiTitle'},L('Import from Betaflight','Importar de Betaflight')),h('span',{class:'kicker'},'CLI · diff all')),
    h('p',{id:'bfiHelp'},L('Fly here with the tune of your own quad. In Betaflight open the CLI tab, type diff all, copy everything and paste it below. Nothing changes until you press Apply.','Vuela aquí con los ajustes de tu propio dron. En Betaflight abre la pestaña CLI, escribe diff all, copia todo y pégalo abajo. Nada cambia hasta que pulses Aplicar.')),
    h('label',{for:'bfiText',class:'bfiLabel'},L('CLI output','Salida de la CLI')),area,
    h('div',{class:'bfiButtons'},open,file,wipe,undo),status,picks,result);
  el.setAttribute('aria-labelledby','bfiTitle');
  el.replaceChildren(card);

  const tell=(text,error=false)=>{ui.message=text;ui.error=error;status.textContent=text;status.classList.toggle('bad',error)};
  function readText(announce=true){
    ui.parsed=ui.mapped=null;
    if(ui.text.trim()){
      const p=parse(ui.text);
      if(p.ok){ui.parsed=p;ui.pid=p.activePid;ui.rate=p.activeRate;if(p.version)ui.family='';if(announce)tell(L('Settings read: ','Ajustes leídos: ')+p.settings+L('. Check the preview below.','. Revisa la vista previa de abajo.'))}
      else tell(say(p.error),true);
    }else tell('');
    drawPicks();drawPreview();
  }
  const load=text=>{ui.text=text.length>MAX_CHARS?'':text;area.value=ui.text;if(text.length>MAX_CHARS){ui.parsed=ui.mapped=null;drawPicks();drawPreview();tell(say(parse(text).error),true)}else readText()};

  let timer=0;
  area.oninput=()=>{
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(!area.isConnected)return;
      if(area.value.length>MAX_CHARS)load(area.value);else{ui.text=area.value;readText()}
    },150);
  };
  open.onclick=()=>file.click();
  file.onchange=async()=>{
    const f=file.files?.[0];file.value='';
    if(!f)return;
    // Four bytes per character at most, so a longer file cannot be a valid one.
    if(f.size>MAX_CHARS*4)return tell(L('That file is too large to be a CLI dump. Nothing was read.','Ese archivo es demasiado grande para ser un volcado de la CLI. No se ha leído nada.'),true);
    try{load(await f.text())}catch{tell(L('The file could not be read.','No se pudo leer el archivo.'),true)}
  };
  wipe.onclick=()=>{load('');area.focus()};

  function select(id,label,options,value,onPick){
    const s=h('select',{id},...options.map(([v,t])=>new Option(t,v)));
    s.value=value;s.onchange=()=>{onPick(s.value);drawPreview()};
    return h('label',{for:id},h('span',null,label),s);
  }
  function drawPicks(){
    picks.replaceChildren();
    const p=ui.parsed;
    if(!p)return;
    const board=[p.manufacturer,p.boardName].filter(Boolean).join(' ');
    picks.append(h('div',{class:'bfiFacts',id:'bfiFacts'},h('b',null,p.version?'Betaflight '+p.version.text:L('Unknown version','Versión desconocida')),
      h('span',null,[p.target,board,p.kind].filter(Boolean).join(' · '))));
    const name=x=>L('Profile ','Perfil ')+(x.index+1)+(x.name?' · '+x.name:'')+(x.changed?'':L(' · all defaults',' · todo de fábrica'));
    if(!p.version)picks.append(select('bfiFamily',L('Firmware version','Versión del firmware'),[['',L('I do not know','No lo sé')],...FAMILY_NAMES.map(f=>[f,f])],ui.family,v=>{ui.family=v}));
    if(p.pidProfiles.length)picks.append(select('bfiPid',L('PID profile of the quad','Perfil PID del dron'),p.pidProfiles.map(x=>[x.index,name(x)]),ui.pid,v=>{ui.pid=+v}));
    if(p.rateProfiles.length)picks.append(select('bfiRate',L('Rate profile of the quad','Perfil de rates del dron'),p.rateProfiles.map(x=>[x.index,name(x)]),ui.rate,v=>{ui.rate=+v}));
    if(p.warnings.length)picks.append(h('ul',{class:'bfiWarn'},...p.warnings.map(w=>h('li',null,say(w)))));
  }

  const GROUPS={
    pid:()=>L('PIDs','PID'),rates:()=>L('Rates and throttle curve','Rates y curva de gas'),feel:()=>L('Feel','Tacto'),
    osd:()=>'OSD',names:()=>L('Names','Nombres')
  };
  function groupCard(key,available,...body){
    const lost=ui.mapped.rows.filter(r=>r.group===key&&r.status==='unsupported'&&r.setting!=='simplified_*').map(r=>r.setting);
    const box=h('input',{type:'checkbox',id:'bfiUse_'+key,checked:!!available&&ui.groups[key],disabled:!available});
    box.onchange=()=>{ui.groups[key]=box.checked;updateApply()};
    return h('section',{class:'bfiGroup bfiGroup_'+key},h('label',{class:'bfiPick',for:'bfiUse_'+key},box,h('span',null,GROUPS[key]())),
      ...(available?body:[h('p',null,L('The text has nothing for this.','El texto no trae nada de esto.'))]),
      lost.length?h('small',null,L('Not carried over: ','No se traslada: ')+lost.slice(0,6).join(', ')+(lost.length>6?'…':'')+L('. The reason is in the list below.','. El motivo está en la lista de abajo.')):null);
  }
  let button=null,wanted=null;
  function updateApply(){
    if(!button)return;
    const on=Object.keys(GROUPS).filter(k=>wanted[k]&&ui.groups[k]);
    button.disabled=!on.length;
    const where=[on.includes('pid')&&L('PID profile ','perfil PID ')+((profile.pidProfile|0)+1),on.includes('rates')&&L('rate profile ','perfil de rates ')+((profile.rateProfile|0)+1)].filter(Boolean).join(L(' and ',' y '));
    button.textContent=where?L('Apply to ','Aplicar al ')+where:L('Apply','Aplicar');
  }

  function drawPreview(){
    result.replaceChildren();button=null;
    if(!ui.parsed)return;
    const m=ui.mapped=map(ui.parsed,{pid:ui.pid,rate:ui.rate,family:ui.family});
    wanted=plan(profile,m);
    const axes=names.slice(0,3),grid=h('div',{class:'bfiGrid'});

    grid.append(groupCard('pid',wanted.pid,wanted.pid&&table(L('PIDs, before and after','PID, antes y después'),['','P','I','D','D min','FF'],
      wanted.pid.map((r,a)=>[axes[a],...r.map((v,t)=>change(profile.pid[a][t],v))])),
      h('small',null,L('FPVI adds 88 to every I by itself, so a lower number here holds like the one on your quad.','FPVI suma 88 a cada I por su cuenta: un número más bajo aquí sujeta como el de tu dron.'))));

    const stops=[.1,.25,.5,.75,1],round=v=>String(Math.round(v));
    grid.append(groupCard('rates',wanted.rates,
      m.curves&&h('p',null,L('Model: ','Modelo: '),change(FPVI_TYPES[profile.rateType|0],FPVI_TYPES[m.rates.type]),L('. Turn speed in deg/s at each stick position:','. Velocidad de giro en °/s en cada posición del stick:')),
      m.curves&&table(L('Turn speed by stick position','Velocidad de giro por posición del stick'),['',...stops.map(x=>x*100+'%')],
        m.curves.flatMap((c,a)=>[
          [axes[a]+' · '+L('your quad','tu dron'),...stops.map(x=>round(c.quad(x)))],
          [L('FPVI after','FPVI después'),...stops.map(x=>h('b',null,round(c.fpvi(x))))],
          [L('FPVI now','FPVI ahora'),...stops.map(x=>h('span',{class:'bfiSame'},round(fpviRate(profile.rateType|0,profile.rates[a],x))))]
        ])),
      m.curves&&h('small',null,L('Largest difference with your quad: ','Mayor diferencia con tu dron: ')+round(Math.max(...m.curves.map(c=>c.maxError)))+L(' deg/s.',' °/s.')),
      wanted.rates&&table(L('Throttle curve','Curva de gas'),['',L('Now and after','Ahora y después')],[
        ['Throttle mid',change(profile.throttleMid,wanted.rates.throttleMid,' %')],['Throttle expo',change(profile.throttleExpo,wanted.rates.throttleExpo,' %')]])));

    const feelLabels={tpa:['TPA',' %'],tpaBreak:[L('TPA breakpoint','Inicio del TPA'),' µs'],antiGravity:['Anti-gravity',' ×'],idle:[L('Motor idle','Ralentí'),' %'],
      throttleCap:[L('Throttle limit','Límite de gas'),' %'],angleLimit:[L('Angle limit','Ángulo máximo'),'°']};
    grid.append(groupCard('feel',wanted.feel,wanted.feel&&table(L('Feel, before and after','Tacto, antes y después'),['',L('Now and after','Ahora y después')],
      Object.entries(wanted.feel).map(([k,v])=>[feelLabels[k][0],change(v.old??DEFAULT_FEEL[k],v.now,feelLabels[k][1])]))));

    const bf=profile.camera.bf,count=(elems,p)=>elems.filter(e=>e>>p&1).length;
    grid.append(groupCard('osd',wanted.osd,wanted.osd&&(()=>{
      const after=bf.elems.map((e,i)=>wanted.osd.elems[i]?.mask??e[2]);
      return table(L('OSD, before and after','OSD, antes y después'),['',L('Now and after','Ahora y después')],[
        [L('Grid','Cuadrícula'),change(OSD_FORMAT_NAMES[bf.format|0],OSD_FORMAT_NAMES[wanted.osd.format])],
        ...[0,1,2].map(p=>[L('Elements in P','Elementos en P')+(p+1),change(count(bf.elems.map(e=>e[2]),p),count(after,p))])]);
    })(),wanted.osd&&!profile.camera.hud?h('small',null,L('The OSD is switched off in FPVI. Turn it on in the OSD tab.','El OSD está apagado en FPVI. Actívalo en la pestaña OSD.')):null));

    grid.append(groupCard('names',wanted.names,wanted.names&&table(L('Names, before and after','Nombres, antes y después'),['',L('Now and after','Ahora y después')],
      Object.entries(wanted.names).map(([k,v])=>[k==='craft'?L('Craft','Dron'):L('Pilot','Piloto'),change(v.old||'—',v.now)]))));

    const badges={imported:L('Imported','Importado'),converted:L('Converted','Convertido'),clamped:L('Limited','Limitado'),unsupported:L('Not supported','No compatible')};
    const tally=Object.keys(badges).map(k=>[k,m.rows.filter(r=>r.status===k).length]).filter(([,n])=>n);
    const report=h('details',{class:'bfiReport',id:'bfiReport',open:ui.open},
      h('summary',null,L('What happened to each setting: ','Qué ha pasado con cada ajuste: ')+tally.map(([k,n])=>badges[k].toLowerCase()+' '+n).join(', ')),
      table(L('Report by setting','Informe por ajuste'),[L('Betaflight setting','Ajuste de Betaflight'),L('Your quad','Tu dron'),'FPVI',L('Result','Resultado')],
        m.rows.map(r=>[h('code',null,r.setting),r.bf||'—',r.fpvi,h('div',null,h('span',{class:'bfiBadge '+r.status},badges[r.status]),
          r.origin==='default'?h('span',{class:'bfiBadge default'},L('Default of ','De fábrica en ')+m.version):null,h('span',{class:'bfiNote'},say(r.note)))]),true),
      m.unrelated?h('p',null,L('Left out because they do not change how the quad flies (ports, receiver, video, LEDs…): ','Fuera por no cambiar cómo vuela el dron (puertos, receptor, vídeo, LED…): ')+m.unrelated+'.'):null,
      m.rows.some(r=>r.origin==='default')?h('p',null,L('A diff only lists what you changed, so the rest is the default of that version. A few boards ship their own defaults: if a value looks wrong, paste dump all.','Un diff solo muestra lo que cambiaste, así que el resto es el valor de fábrica de esa versión. Algunas placas traen los suyos: si un valor no cuadra, pega dump all.')):null);
    report.ontoggle=()=>{ui.open=report.open};
    button=h('button',{type:'button',id:'bfiApply',class:'primary'});
    button.onclick=()=>{
      const done=apply(profile,m,ui.groups);
      if(!done.groups.length)return;
      ui.undo=done;
      finish(L('Applied: ','Aplicado: ')+done.groups.map(k=>GROUPS[k]()).join(', ')+'.','bfiUndo',done);
    };
    result.append(grid,h('div',{class:'bfiButtons'},button),report);
    updateApply();
  }

  // Save, send to the simulator, redraw the tab with the new values and keep the keyboard focus here.
  function finish(message,focus,done){
    sanitizeRateState();
    persist();
    if(done.osd)fetch('/osd',{method:'POST',headers:{'Content-Type':'application/json','X-FPVI-Client':'hangar'},
      body:JSON.stringify(bfOsdPayload(profile.camera)),signal:AbortSignal.timeout(1500)}).catch(()=>{});
    ui.message=message;ui.error=false;
    const y=window.scrollY,axis=+(document.querySelector('[data-axis][aria-pressed=true]')?.dataset.axis||0);
    if(current===1)pidTuning(axis);else show(current);
    window.scrollTo(0,y);
    ($(focus)||$('bfiText'))?.focus({preventScroll:true});
  }
  undo.onclick=()=>{
    const done=ui.undo;
    if(!done)return;
    ui.undo=null;
    undoImport(profile,done);
    finish(L('Import undone. Your previous values are back.','Importación deshecha. Vuelven tus valores anteriores.'),'bfiApply',done);
  };

  drawPicks();drawPreview();
  if(ui.message){
    status.classList.toggle('bad',ui.error);
    // A live region is only announced when it changes after being on the page.
    setTimeout(()=>{status.textContent=ui.message},30);
  }
};
})();
