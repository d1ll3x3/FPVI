'use strict';
const es=localStorage.getItem('fpvi-lang')==='es', L=(en,spanish)=>es?spanish:en;
document.documentElement.lang=es?'es':'en';
const factory={massG:315,cells:4,capacityMah:1300,kv:2500,diameterIn:5.1,pitchIn:4.6,blades:3};
// Whoop to 13 inch lifter, as include/fpv/craft.hpp and pilot/fpvi_pilot.py.
const CRAFT_LIMITS={massG:[15,12000],cells:[1,12],capacityMah:[100,30000],kv:[100,40000],diameterIn:[1,14],pitchIn:[.5,13],blades:[2,6]};
// What a slider covers: the usual 3 to 7 inch span, or half to twice the value of a craft outside it.
const CRAFT_USUAL={massG:[150,1200],cells:[2,6],capacityMah:[450,6000],kv:[1000,3500],diameterIn:[3,7],pitchIn:[2,6],blades:[2,4]};
function craftRange(k,value){
  const [a,b]=CRAFT_USUAL[k],[lo,hi]=CRAFT_LIMITS[k];
  if(value>=a&&value<=b)return [a,b];
  if(k==='blades')return [lo,hi];
  if(k==='cells')return [Math.max(lo,value-2),Math.min(hi,value+4)];
  const round=v=>k==='diameterIn'||k==='pitchIn'?Math.round(v*10)/10:Math.round(v);
  return [Math.max(lo,round(value/2)),Math.min(hi,round(value*2))];
}
if(location.port==='8765')fetch('/launcher/locale',{method:'POST',headers:{'X-FPVI-Client':'hangar'},body:es?'es':'en'}).catch(()=>{});
const partIds=['battery','esc','motor','prop','frame'];
const craftValues=()=>{
  const c=profile.craft,base=[...Object.keys(factory).map(k=>c[k]),Number(!!c.emulate)];
  return c.modelId||c.parts?[...base,c.modelId||0,...partIds.map(k=>c.parts?.[k]||0)]:base;
};
const is3D=(mode=profile.flightMode)=>mode===3;
// Colours live in style.css; a canvas or an SVG needs their value.
const cssColour=name=>getComputedStyle(document.documentElement).getPropertyValue('--'+name).trim();
const channelColors=['roll','pitch','yaw','throttle'].map(cssColour);
const axisColors=channelColors.slice(0,3);

let activeDrone3D=null;
let ratesRafId=0;
window.destroyDrone3D=()=>{
  if(activeDrone3D){activeDrone3D.destroy();activeDrone3D=null;}
};
window.updateDrone3D=(telemetry)=>{
  if(activeDrone3D){
    activeDrone3D.update({craft:profile.craft,look:craftLook(),camera:profile.camera||{fov:110,tilt:10},telemetry});
  }
  const badge=$('d3dLiveBadge');
  if(badge){
    if(telemetry?.quaternion){
      const q=telemetry.quaternion;
      const tilt=Math.round(Math.acos(Math.max(-1,Math.min(1,1-2*(q[1]**2+q[3]**2))))*180/Math.PI);
      const rpm=telemetry.rpm?Math.round(telemetry.rpm.reduce((a,b)=>a+b,0)/telemetry.rpm.length):0;
      badge.textContent='LIVE · '+tilt+'° · '+rpm+' RPM';
    }else if(activeDrone3D){
      badge.textContent=(activeDrone3D.getMode()==='webgl'?'WEBGL':'CANVAS')+' · '+L('Drag to orbit','Arrastra');
    }
  }
};
window.stopRatesLoop=()=>{
  if(ratesRafId){cancelAnimationFrame(ratesRafId);ratesRafId=0;}
};

function spec(){
  const d=profile.craft;
  $('build').textContent=d.massG+' g · '+d.cells+'S · '+d.kv+' KV';
  $('modeTag').textContent=modeNames[profile.flightMode||0].toUpperCase();
  if(typeof updateTelemetryBar==='function')updateTelemetryBar();
}

function slider(label,value,min,max,step,unit,apply,id){
  const el=document.createElement('label');
  el.className='adjust';
  el.innerHTML='<span>'+label+'</span><input type="range"><input type="number"><small>'+unit+'</small>';
  const [r,n]=el.querySelectorAll('input');
  for(const a of [r,n]){Object.assign(a,{min,max,step,value});a.setAttribute('aria-label',label+' '+unit)}
  if(id)n.id=id;
  r.oninput=()=>{n.value=r.value;apply(+r.value)};
  n.oninput=()=>{if(n.value!==''&&n.validity.valid){r.value=n.value;apply(+n.value)}};
  n.onchange=()=>{n.value=r.value};
  return el;
}

// The catalog entry of a craft, once the catalog has arrived.
function craftModel(c=profile.craft){
  return typeof inventory==='undefined'||!inventory?null:inventory.models.find(m=>m.id===(c.modelId||25))||null;
}
// What a craft looks like. The bridge knows it for the one in flight; until its answer matches the
// numbers here, the catalog entry with the pilot's prop and pack is close enough. Null: only numbers.
function craftLook(c=profile.craft){
  const live=window.liveState,same=['diameterIn','blades','cells','capacityMah'];
  if(live?.look&&live.craft&&same.every(k=>Math.abs(live.craft[k]-c[k])<1e-3)&&(live.craft.modelId||25)===(c.modelId||25))return live.look;
  const m=craftModel(c);
  if(!m?.look)return null;
  const grow=Math.cbrt(c.cells*c.capacityMah/(m.craft.cells*m.craft.capacityMah))||1;
  return {...m.look,propDiameter:c.diameterIn*25.4,blades:c.blades,battery:m.look.battery.map(v=>v*grow)};
}
function craftTitle(m){return m?.name?m.name[es?1:0]:'FPVI · '+String(m?.id||25).padStart(3,'0')}

// Static thrust of one motor with this prop, only good to compare two sets of numbers.
function thrustScale(c){return Math.pow(c.diameterIn,3)*Math.pow(c.pitchIn,.55)*Math.pow(c.blades,.25)*Math.pow(c.kv*c.cells,2)}

function estimateCraftMetrics(c){
  const vMax=4.2*c.cells;
  const vNom=3.85*c.cells;
  const diamM=c.diameterIn*0.0254;
  const areaM2=4*Math.PI*(diamM*0.5)**2;
  const diskLoading=c.massG/(areaM2*100); // g / dm^2
  const m=craftModel(c);
  if(m?.figures){
    // The simulator has measured this craft; other numbers scale from there.
    const tw=m.figures.tw*(thrustScale(c)/c.massG)/(thrustScale(m.craft)/m.craft.massG);
    const same=Object.keys(m.craft).every(k=>m.craft[k]===c[k])&&(!c.parts||Object.keys(m.parts).every(k=>(c.parts[k]||m.parts[k])===m.parts[k]));
    const hover=m.figures.hover*Math.sqrt(m.figures.tw/Math.max(tw,.1));
    return {vMax,tw,diskLoading,hoverPct:Math.max(3,Math.min(100,Math.round(hover*100))),
      topKmh:same?m.figures.topKmh:undefined,minutes:same?m.figures.minutes:undefined};
  }
  // Empirical quad static thrust estimate per motor in grams (scales with D^3 * pitch^0.6 * blades^0.25 * rpm^2).
  const rpmEst=Math.min(52000,c.kv*vNom*0.72);
  const propFactor=Math.pow(c.diameterIn/5.1,3)*Math.pow(c.pitchIn/4.6,0.55)*Math.pow(c.blades/3,0.25);
  const motorThrustG=Math.max(5,Math.min(9000,980*propFactor*Math.pow(rpmEst/27500,2)));
  const totalThrustG=motorThrustG*4;
  const tw=totalThrustG/Math.max(10,c.massG);
  const hoverPct=Math.max(8,Math.min(85,Math.round(Math.sqrt(1/Math.max(0.25,tw))*100)));
  return {vMax,tw,diskLoading,hoverPct};
}

// --- PIDs, rates, tilt and idle belong to each size --------------------------------------------
// The size craft bring a tune of their own. What the pilot had is kept and comes back with an older
// craft, and changes made on a size craft are remembered for it.
const cloned=v=>JSON.parse(JSON.stringify(v));
const tuneKey=c=>{const m=craftModel(c);return m?.tune?String(m.id):'own'};
function currentTune(){
  const t={};
  for(const k of ['pid','pidProfiles','pidProfile','pidBase','pidMasters','tuned','rates','rateType','rateProfile','rateProfiles','throttleMid','throttleExpo'])
    if(profile[k]!==undefined)t[k]=cloned(profile[k]);
  t.tilt=profile.camera?.tilt??10;
  t.idle=profile.feel?.idle??DEFAULT_FEEL.idle;
  return t;
}
// Three PID profiles from the measured one: as it is, sharper, softer.
function sizePidProfiles(tune){
  const scale=(k,ff)=>tune.pid.map(r=>r.map((v,i)=>Math.max(0,Math.min(255,Math.round(v*(i===4?ff:i===1?1:k))))));
  return [scale(1,1),scale(1.12,1.25),scale(.8,.7)];
}
function defaultPidProfiles(){
  const m=craftModel();
  return m?.tune?sizePidProfiles(m.tune):DEFAULT_PID_PROFILES.map(p=>p.map(r=>r.slice()));
}
function sizeTune(tune){
  const pidProfiles=sizePidProfiles(tune),rateProfiles=cloned(DEFAULT_RATE_PROFILES);
  rateProfiles[0]={rateType:0,rates:cloned(tune.rates),throttleMid:50,throttleExpo:0};
  return {pid:cloned(pidProfiles[0]),pidBase:cloned(pidProfiles[0]),pidProfiles,pidProfile:0,pidMasters:{...DEFAULT_MASTERS},tuned:true,
    rates:cloned(tune.rates),rateType:0,rateProfile:0,rateProfiles,throttleMid:50,throttleExpo:0,tilt:tune.tilt,idle:tune.idle};
}
// The only way to change craft: numbers, parts and the tune that goes with them. model: a catalog
// entry, or null for the stock numbers without a choice of parts.
function selectCraft(craft,model){
  const from=tuneKey(profile.craft),emulate=!!profile.craft.emulate;
  const before=currentTune();
  profile.craft=model?{...factory,...craft,modelId:model.id,parts:{...model.parts},emulate}:{...factory,...craft};
  const to=tuneKey(profile.craft);
  if(from!==to){
    profile.tunes={...profile.tunes,[from]:before};
    const next=profile.tunes[to]||(model?.tune?sizeTune(model.tune):null);
    if(next){
      const {tilt,idle,...rest}=cloned(next);
      Object.assign(profile,rest);
      profile.camera={...(profile.camera||{fov:110,hud:true,cross:true}),tilt};
      profile.feel={...DEFAULT_FEEL,...profile.feel,idle,throttleMid:rest.throttleMid??50,throttleExpo:rest.throttleExpo??0};
    }
  }
  persist();
}

function workshop(){
  window.destroyDrone3D();
  const categories=[
    [L('Frame','Chasis'),L('All-up weight, including the pack','Peso total con batería'),[['massG',L('Weight','Peso'),1,'g']]],
    [L('Battery','Batería'),L('Pack voltage and capacity','Voltaje y capacidad'),[['cells',L('Cells','Celdas'),1,'S'],['capacityMah',L('Capacity','Capacidad'),1,'mAh']]],
    [L('Motors','Motores'),L('Four matched motors','Cuatro motores iguales'),[['kv',L('Motor speed','Constante'),1,'KV']]],
    [L('Propellers','Hélices'),L('Geometry for all four rotors','Geometría de los cuatro rotores'),[['diameterIn',L('Diameter','Diámetro'),.1,'in'],['pitchIn',L('Pitch','Paso'),.1,'in'],['blades',L('Blades','Palas'),1,'×']]]
  ];
  $('panel').innerHTML=
    '<div class="garage">'+
      '<div class="garageInfo">'+
        '<div class="garageTitleRow"><h3 id="craftName">FPVI · 025</h3><span class="buildBadge">'+L('Custom build','Montaje propio')+'</span></div>'+
        '<div id="craftUse"></div>'+
        '<div id="catalogState" role="status">'+L('Manual tuning active','Ajuste manual activo')+'</div>'+
      '</div>'+
      '<div class="garageActions">'+
        '<button id="stock" type="button">'+L('Restore stock','Restaurar de serie')+'</button>'+
        '<button id="browse" type="button" class="primary" disabled>'+L('Change drone','Cambiar dron')+'</button>'+
      '</div>'+
    '</div>'+
    '<div class="bench">'+
      '<div class="blueprint">'+
        '<div class="drone3dWrap">'+
          '<canvas id="drone3dCanvas" width="560" height="420" aria-label="'+L('Interactive 3D drone model','Modelo 3D interactivo del dron')+'"></canvas>'+
          '<div class="d3dToolbar">'+
            '<button type="button" id="d3dReset">'+L('Reset view','Centrar')+'</button>'+
            '<button type="button" id="d3dOrbit" aria-pressed="true">'+L('Auto-orbit','Auto-órbita')+'</button>'+
            '<button type="button" id="d3dFov" aria-pressed="true">FOV</button>'+
            '<span class="d3dBadge" id="d3dLiveBadge">3D</span>'+
          '</div>'+
        '</div>'+
        '<div id="stats"></div>'+
      '</div>'+
      '<div id="parts"></div>'+
    '</div>'+
    '<div class="feelCard" id="feelCard">'+
      '<div class="feelHead">'+
        '<div><h3>'+L('Aero, feel and wind','Aerodinámica, tacto y viento')+'</h3><small>'+L('Tune aero, thrust, idle and live wind vector without touching stock defaults.','Ajusta aerodinámica, empuje, ralentí y viento en vivo sin alterar los valores base.')+'</small></div>'+
        '<button type="button" id="resetFeel">'+L('Reset Feel to 1:1 Stock','Restaurar tacto 1:1')+'</button>'+
      '</div>'+
      '<div class="feelGrid">'+
        '<div class="feelSliders" id="feelSliders"></div>'+
        '<div class="windPanel">'+
          '<div class="windCompassWrap" id="windCompassWrap" title="'+L('Drag to set wind direction','Arrastra para fijar la dirección del viento')+'">'+
            '<svg id="windCompassSvg" viewBox="0 0 140 140" aria-label="'+L('Wind compass arrow','Brújula de viento')+'"></svg>'+
            '<div class="windDirLabel" id="windDirLabel">0.0 m/s · 0°</div>'+
          '</div>'+
          '<div class="windControls" id="windControls"></div>'+
        '</div>'+
      '</div>'+
    '</div>'+
    '<p class="hint">'+L('Drag the 3D viewport to orbit, scroll to zoom, double-click to reset. Geometry updates live with props, motors, battery, and camera tilt.','Arrastra el visor 3D para girar, usa la rueda para zoom y doble clic para centrar. La geometría se actualiza en vivo.')+'</p>';

  const c=profile.craft;
  if(window.Drone3D){
    activeDrone3D=window.Drone3D.create($('drone3dCanvas'),{
      craft:c,
      look:craftLook(c),
      camera:profile.camera||{fov:110,tilt:10},
      autoOrbit:true,
      showFov:true
    });
    window.updateDrone3D(serverState?.world?serverState.telemetry:null);
    $('d3dReset').onclick=()=>activeDrone3D?.resetView();
    $('d3dOrbit').onclick=e=>{
      const next=!activeDrone3D?.isAutoOrbit();
      activeDrone3D?.setAutoOrbit(next);
      e.currentTarget.setAttribute('aria-pressed',String(!!next));
    };
    $('d3dFov').onclick=e=>{
      const next=!activeDrone3D?.isShowFov();
      activeDrone3D?.setShowFov(next);
      e.currentTarget.setAttribute('aria-pressed',String(!!next));
    };
  }

  function refresh(){
    spec();
    const m=estimateCraftMetrics(c);
    $('stats').innerHTML=[
      c.massG+' g',
      c.cells+'S · '+m.vMax.toFixed(1)+' V',
      c.capacityMah+' mAh',
      c.kv+' KV',
      L('T/W ','Empuje/Peso ')+m.tw.toFixed(1)+':1',
      L('Disk ','Carga ')+m.diskLoading.toFixed(1)+' g/dm²',
      L('Hover ~','Estacionario ~')+m.hoverPct+'%',
      c.diameterIn+'×'+c.pitchIn+'×'+c.blades,
      ...(m.topKmh?[L('Top ~','Máxima ~')+m.topKmh+' km/h']:[]),
      ...(m.minutes?[L('Hover ','Vuelo ')+m.minutes+' min']:[])
    ].map(x=>'<b>'+x+'</b>').join('');
    activeDrone3D?.update({craft:c,look:craftLook(c),camera:profile.camera||{fov:110,tilt:10}});
  }

  categories.forEach(([title,desc,fields],i)=>{
    const box=document.createElement('section');box.innerHTML='<div class="partHead"><b>0'+(i+1)+'　'+title+'</b><small>'+desc+'</small></div>';
    fields.forEach(([k,label,step,unit])=>{
      const [min,max]=craftRange(k,c[k]),fits=Number.isInteger(+(c[k]/step).toFixed(6));
      const row=slider(label,c[k],min,max,fits?step:'any',unit,v=>{c[k]=v;refresh();persist()},k);
      // The number box takes any craft; the slider stays around this one.
      const n=row.querySelector('[type=number]');[n.min,n.max]=CRAFT_LIMITS[k];
      box.append(row);
    });
    if(i===1){
      const line=document.createElement('label');
      line.className='batteryToggle';
      line.innerHTML='<input id="emulate" type="checkbox"> '+L('Battery drain · Enable to use pack capacity','Descarga · Activa para usar la capacidad');
      const input=line.querySelector('input');input.checked=!!c.emulate;
      input.onchange=()=>{c.emulate=input.checked;persist()};
      box.append(line);
    }
    $('parts').append(box);
  });
  $('stock').onclick=()=>{selectCraft({},null);workshop()};
  // Aero, Feel & Wind workbench
  const feel=profile.feel??={...DEFAULT_FEEL};
  const wind=profile.wind??={...DEFAULT_WIND};
  const feelDefs=[
    ['propPower',L('Prop power','Potencia hélice'),50,150,1,'%'],
    ['propwash',L('Propwash / VRS','Turbulencia VRS'),0,150,1,'%'],
    ['drag',L('Frame drag','Resistencia aire'),25,200,1,'%'],
    ['lift',L('Frame lift','Sustentación'),0,200,1,'%'],
    ['idle',L('Motor idle','Ralentí motores'),2,15,1,'%'],
    ['throttleCap',L('Throttle cap','Límite gas'),50,100,1,'%']
  ];
  feelDefs.forEach(([k,label,min,max,step,unit])=>{
    $('feelSliders').append(slider(label,feel[k]??DEFAULT_FEEL[k],min,max,step,unit,v=>{feel[k]=v;persist()},'feel-'+k));
  });
  function drawWindCompass(){
    const svg=$('windCompassSvg');
    if(!svg)return;
    const spd=Math.max(0,Math.min(25,+wind.speed||0));
    const dir=((+wind.dir||0)%360+360)%360;
    const rad=(dir-90)*Math.PI/180;
    const rLen=spd>0.05?18+32*(spd/25):0;
    const x2=70+Math.cos(rad)*rLen,y2=70+Math.sin(rad)*rLen;
    const x1=70-Math.cos(rad)*(rLen*0.35),y1=70-Math.sin(rad)*(rLen*0.35);
    const arrowColor=spd>12?'var(--bad)':spd>4?'var(--warn)':'var(--text)';
    svg.innerHTML=
      '<defs><marker id="windArrowHead" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="'+arrowColor+'"/></marker></defs>'+
      '<circle cx="70" cy="70" r="56" fill="var(--s1)" stroke="var(--line2)" stroke-width="1.5"/>'+
      '<circle cx="70" cy="70" r="36" fill="none" stroke="var(--line)" stroke-dasharray="3 3"/>'+
      '<line x1="70" y1="16" x2="70" y2="24" stroke="var(--text)" stroke-width="2"/>'+
      '<line x1="70" y1="116" x2="70" y2="124" stroke="var(--line2)" stroke-width="1.5"/>'+
      '<line x1="16" y1="70" x2="24" y2="70" stroke="var(--line2)" stroke-width="1.5"/>'+
      '<line x1="116" y1="70" x2="124" y2="70" stroke="var(--line2)" stroke-width="1.5"/>'+
      '<text x="70" y="12" text-anchor="middle" fill="var(--text)" font-size="10" font-family="inherit" font-weight="700">N</text>'+
      '<text x="131" y="73" text-anchor="middle" fill="var(--dim)" font-size="9.5" font-family="inherit">E</text>'+
      '<text x="70" y="135" text-anchor="middle" fill="var(--dim)" font-size="9.5" font-family="inherit">S</text>'+
      '<text x="9" y="73" text-anchor="middle" fill="var(--dim)" font-size="9.5" font-family="inherit">W</text>'+
      (rLen>0?'<line x1="'+x1.toFixed(1)+'" y1="'+y1.toFixed(1)+'" x2="'+x2.toFixed(1)+'" y2="'+y2.toFixed(1)+'" stroke="'+arrowColor+'" stroke-width="3" stroke-linecap="round" marker-end="url(#windArrowHead)"/>':'')+
      '<circle cx="70" cy="70" r="3.5" fill="'+arrowColor+'"/>';
    const lbl=$('windDirLabel');
    if(lbl)lbl.textContent=spd.toFixed(1)+' m/s · '+Math.round(dir)+'°';
  }
  const spdEl=slider(L('Wind speed','Viento'),wind.speed??0,0,25,0.5,'m/s',v=>{wind.speed=v;drawWindCompass();persist()},'wind-speed');
  const dirEl=slider(L('Direction','Dirección'),wind.dir??0,0,359,1,'°',v=>{wind.dir=((Math.round(v)%360)+360)%360;drawWindCompass();persist()},'wind-dir');
  $('windControls').append(spdEl,dirEl);
  const compass=$('windCompassWrap');
  const setDirFromPointer=e=>{
    const rect=compass.getBoundingClientRect();
    const dx=e.clientX-(rect.left+rect.width/2);
    const dy=e.clientY-(rect.top+rect.height/2);
    const deg=((Math.round(Math.atan2(dy,dx)*180/Math.PI+90)%360)+360)%360;
    wind.dir=deg;
    const inputs=dirEl.querySelectorAll('input');
    inputs.forEach(inp=>inp.value=deg);
    drawWindCompass();
    persist();
  };
  compass.onpointerdown=e=>{compass.setPointerCapture(e.pointerId);setDirFromPointer(e)};
  compass.onpointermove=e=>{if(compass.hasPointerCapture(e.pointerId))setDirFromPointer(e)};
  $('resetFeel').onclick=()=>{
    profile.feel={...DEFAULT_FEEL};
    profile.wind={...DEFAULT_WIND};
    persist();
    workshop();
  };
  drawWindCompass();
  refresh();
  window.refreshCraftStats=refresh;
  mountSection('gameplayPanel',window.mountGameplay);
  inventoryPanel();
}

// Panels that live in their own files, appended to the current tab.
function mountSection(id,mount){
  if(!mount)return;
  const el=document.createElement('section');el.id=id;$('panel').append(el);mount(el);
}

function catalogLimits(own){
  for(const [k,value] of Object.entries(own)){
    if(!$(k))continue;
    for(const el of $(k).parentNode.querySelectorAll('input')){
      el.min=Math.min(+el.min,value);el.max=Math.max(+el.max,value);
      if(!Number.isInteger(+(value/+el.step).toFixed(6)))el.step='any';
      el.value=profile.craft[k];
    }
  }
}

// 5-model clean-room rate system metadata (exact match to include/fpv/rates.hpp).
// All models share wire format rates[axis][0..2] as integers [0..255, 0..100, 0..99],
// normalized by / 100.0 inside include/fpv/rates.hpp.
const RATE_MODELS=[
  {
    id:0,name:'Betaflight',label:()=>L('Classic / BF','Clásico / BF'),
    desc:()=>L('Classic RC rate, expo and super rate curve','Curva clásica de RC rate, expo y super rate'),
    stock:[100,10,70],
    defs:[
      ['RC rate',0,255,1,'×100',()=>L('Base speed','Velocidad base'),null],
      ['Expo',0,100,1,'%',()=>L('Stick centre','Centro del stick'),null],
      ['Super rate',0,99,1,'%',()=>L('Full stick','Extremos'),null]
    ]
  },
  {
    id:1,name:'Actual',label:()=>'Actual',
    desc:()=>L('Centre sensitivity (°/s), expo (%) and max rate (×20 °/s)','Sensibilidad central (°/s), expo (%) y máx. (×20 °/s)'),
    stock:[140,50,34],
    defs:[
      ['Center sens',10,255,1,'°/s',()=>L('Centre speed','Velocidad centro'),v=>v+' °/s'],
      ['Expo',0,100,1,'%',()=>L('Transition','Transición'),v=>v+'%'],
      ['Max rate',0,99,1,'×20',()=>L('Full stick','Extremos'),v=>(v*20)+' °/s']
    ]
  },
  {
    id:2,name:'Quick',label:()=>'Quick',
    desc:()=>L('Centre sensitivity (×2 °/s), expo (%) and max rate (×20 °/s)','Sensibilidad central (×2 °/s), expo (%) y máx. (×20 °/s)'),
    stock:[100,10,34],
    defs:[
      ['Center scale',5,255,1,'×2',()=>L('Centre speed','Velocidad centro'),v=>(v*2)+' °/s'],
      ['Expo',0,100,1,'%',()=>L('Stick centre','Centro del stick'),v=>v+'%'],
      ['Max rate',0,99,1,'×20',()=>L('Full stick','Extremos'),v=>(v*20)+' °/s']
    ]
  },
  {
    id:3,name:'KISS',label:()=>'KISS',
    desc:()=>L('KISS RC rate, RC curve (%) and rate multiplier (%)','RC rate, curva RC (%) y multiplicador rate (%)'),
    stock:[100,10,70],
    defs:[
      ['RC rate',0,255,1,'×100',()=>L('Base speed','Velocidad base'),v=>(v*2)+' °/s'],
      ['RC curve',0,100,1,'%',()=>L('Stick centre','Centro del stick'),v=>v+'%'],
      ['Rate',0,99,1,'%',()=>L('Full stick','Extremos'),v=>v+'%']
    ]
  },
  {
    id:4,name:'Race',label:()=>'Race',
    desc:()=>L('Race RC rate, quadratic expo (%) and super boost (%)','RC rate, expo cuadrático (%) y super (%)'),
    stock:[100,10,70],
    defs:[
      ['RC rate',0,255,1,'×100',()=>L('Base speed','Velocidad base'),v=>(v*2)+' °/s'],
      ['Expo',0,100,1,'%',()=>L('Stick centre','Centro del stick'),v=>v+'%'],
      ['Super',0,99,1,'%',()=>L('Full stick','Extremos'),v=>v+'%']
    ]
  }
];

// Clean-room 5-model rate calculation (deg/s) matching include/fpv/rates.hpp bit-for-bit.
// Input row is integer [0..255, 0..100, 0..99]; stick magnitude xAbs in [0, 1].
function evalRateDps(type,[r0,r1,r2],xAbs){
  const a=Math.max(0,Math.min(1,xAbs));
  const p0=r0/100,p1=r1/100,p2=r2/100;
  const e=Math.max(0,Math.min(1,p1));
  const t=Math.max(0,Math.min(4,type|0));
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
  const MAX=1998.0;
  let rate=0;
  if(t===1){
    // Actual
    const center=clamp(p0*100.0,10.0,MAX);
    const maxRate=Math.max(center,clamp(p2*2000.0,0.0,MAX));
    const expof=a*(a*a*a*a*e+a*(1.0-e));
    rate=a*center+(maxRate-center)*expof;
  }else if(t===2){
    // Quick
    const center=clamp(p0*200.0,10.0,MAX);
    const maxRate=Math.max(center,clamp(p2*2000.0,0.0,MAX));
    const curve=a*a*a*(1.0-e)+a*a*a*a*a*e;
    rate=a*center+(maxRate-center)*curve;
  }else if(t===3){
    // KISS
    const rc=Math.max(0.0,p0);
    const sr=clamp(p2,0.0,0.99);
    const curve=a*a*a*e+a*(1.0-e);
    const kissFactor=1.0/clamp(1.0-a*sr,0.01,1.0);
    rate=200.0*rc*curve*kissFactor;
  }else if(t===4){
    // Race
    const rc=Math.max(0.0,p0);
    const sr=clamp(p2,0.0,0.99);
    const shaped=(1.0+e*(a*a-1.0))*a;
    const superFactor=1.0/clamp(1.0-a*sr,0.01,1.0);
    rate=200.0*rc*shaped*superFactor;
  }else{
    // Classic / Betaflight
    const c=a*a*a*a*e+a*(1.0-e);
    let rc=p0;
    if(rc>2.0)rc+=14.54*(rc-2.0);
    rate=200.0*rc*c;
    if(p2>0.0)rate/=clamp(1.0-a*p2,0.01,1.0);
  }
  return Math.min(MAX,Math.max(0,rate));
}

// Convert a single axis's [r0,r1,r2] between rate models while keeping peak & centre deg/s sensible.
function convertRateRow(oldType,newType,row){
  if(oldType===newType)return row.slice();
  const peak=Math.max(150,Math.min(1998,evalRateDps(oldType,row,1)));
  const ctr10=Math.max(10,Math.min(600,evalRateDps(oldType,row,0.1)));
  const centerEst=Math.max(20,Math.min(peak*0.7,ctr10*10));
  if(newType===1){
    // Actual: r0 = center dps (10..255), r1 = expo %, r2 = max / 20 (0..99)
    const r0=Math.max(10,Math.min(255,Math.round(centerEst)));
    const r2=Math.max(Math.ceil(r0/20),Math.min(99,Math.round(peak/20)));
    return [r0,50,r2];
  }
  if(newType===2){
    // Quick: r0 = center / 2 (5..255), r1 = expo %, r2 = max / 20 (0..99)
    const r0=Math.max(5,Math.min(255,Math.round(centerEst/2)));
    const r2=Math.max(Math.ceil(r0/10),Math.min(99,Math.round(peak/20)));
    return [r0,10,r2];
  }
  // Classic (0), KISS (3), Race (4): all peak at 200*rc/(1 - sr)
  const rcRate=100;
  const sr=Math.max(0,Math.min(99,Math.round((1-200/peak)*100)));
  return [rcRate,10,sr];
}

// Native Betaflight 4.2 throttle curve matching src/controller.cpp (throttleCommand).
function evalThrottleUs(thr01,mid,expo,capPct=100){
  const u=Math.max(0,Math.min(1,thr01));
  const us=Math.round(1000+1000*u);
  const m=Math.max(10,Math.min(90,Math.round(mid)));
  const e=Math.max(0,Math.min(100,Math.round(expo)));
  const minCheck=1050;
  const point=i=>{
    const d=10*i-m;
    const span=d>0?101-m:(d<0?m:1);
    return Math.trunc(1000+10*m+Math.trunc(d*(100-e+Math.trunc(e*d*d/(span*span)))/10));
  };
  const v=Math.trunc((Math.max(minCheck,Math.min(2000,us))-minCheck)*1000/(2000-minCheck));
  const i=Math.trunc(v/100);
  const p0=point(i),p1=point(Math.min(10,i+1));
  const rawUs=p0+Math.trunc((v-i*100)*(p1-p0)/100);
  const cap=Math.max(50,Math.min(100,+capPct||100))/100;
  return Math.round(1000+(rawUs-1000)*cap);
}

const RATE_PRESETS=[
  {id:'stock',label:'Stock 667°',baseType:0,rows:[[100,10,70],[100,10,70],[100,10,70]]},
  {id:'race',label:'Race 533°',baseType:1,rows:[[130,45,27],[130,45,27],[120,35,25]]},
  {id:'freestyle',label:'Freestyle 750°',baseType:1,rows:[[110,55,38],[110,55,38],[100,45,32]]},
  {id:'juicy',label:'Juicy SBang 920°',baseType:1,rows:[[95,65,46],[95,65,46],[90,55,38]]},
  {id:'cinema',label:'Cinema 380°',baseType:1,rows:[[65,40,19],[65,40,19],[60,30,17]]}
];

// Analytic 2nd-order step response preview for Roll/Pitch/Yaw PID terms.
function computeStepResponse(row,isYaw){
  const [p,iTerm,d,dmin,ff]=row;
  const effP=Math.max(10,p);
  const effD=isYaw?Math.max(4,d*0.6+dmin*0.4+8):Math.max(4,d*0.65+dmin*0.35);
  const wn=(isYaw?7.5:9.5)*Math.sqrt(effP/60);
  const zeta=Math.max(0.28,Math.min(1.85,(effD/32)*Math.sqrt(60/effP)*(isYaw?1.08:0.94)));
  const ffBoost=Math.min(0.45,(ff/255)*0.32);
  const iPull=Math.min(0.18,(iTerm/180)*0.12);
  const dt=0.004,steps=150; // 0..0.60 s
  let y=0,v=0,intErr=0,peak=0,riseT=null,settleT=0.60;
  const pts=[];
  for(let k=0;k<=steps;k++){
    const t=k*dt;
    pts.push([t,y]);
    if(riseT===null&&y>=0.9)riseT=t;
    if(y>peak)peak=y;
    const err=1-y;
    intErr+=err*dt*iPull*wn*wn;
    const ffDrive=t<0.045?ffBoost*wn*wn*0.38:0;
    const acc=wn*wn*err+intErr-2*zeta*wn*v+ffDrive;
    v+=acc*dt;
    y+=v*dt;
    y=Math.max(-0.2,Math.min(1.65,y));
    if(Math.abs(1-y)>0.05)settleT=t;
  }
  const overshoot=Math.max(0,(peak-1)*100);
  return {pts,overshoot,riseMs:Math.round((riseT??0.6)*1000),settleMs:Math.round(settleT*1000)};
}

function readLiveSticks(){
  // Priority 1: connected browser radio/gamepad
  const list=window.Radio?Radio.list():[];
  if(list.length){
    const d=(device&&list.find(p=>p.id===device.id&&p.index===device.index))||list[0];
    const pad=Radio.read(d.index);
    if(pad&&pad.axes?.length>=3){
      const map=profile.devices?.[d.id]||names.map((_,i)=>({axis:[2,3,0,1][i],invert:i%2===1,min:-1,max:1,deadband:0}));
      const normAxis=i=>{
        const m=map[i];
        const raw=pad.axes[m.axis];
        if(!Number.isFinite(raw))return i===3?-1:0;
        const lo=m.min??-1,hi=m.max??1;
        const ctr=Number.isFinite(m.center)?m.center:(lo+hi)/2;
        return Math.max(-1,Math.min(1,Radio.normalize(raw,lo,ctr,hi,m.invert,m.deadband??0)));
      };
      const out=[0,1,2].map(normAxis);
      const thr=pad.axes.length>=4&&map[3]?Math.max(0,Math.min(1,(normAxis(3)+1)*0.5)):0;
      return {rc:out,thr,source:L('Radio live','Emisora en vivo')};
    }
  }
  // Priority 2: GET /live rc stream when pilot active
  if(window.liveState&&Array.isArray(window.liveState.rc)&&window.liveState.rc.length>=3){
    const thr=window.liveState.rc.length>=4?Math.max(0,Math.min(1,Number(window.liveState.rc[3])||0)):0;
    return {
      rc:[0,1,2].map(i=>Math.max(-1,Math.min(1,Number(window.liveState.rc[i])||0))),
      thr,
      source:window.liveState.shmRc?L('Pilot live','Piloto en vivo'):L('Simulator live','Simulador en vivo')
    };
  }
  return {rc:[0,0,0],thr:0,source:L('IDLE · Connect radio or fly','EN REPOSO · Conecta emisora')};
}

function pidTuning(axis=0){
  window.stopRatesLoop();
  const termDefs=[
    ['P',255,L('Response','Respuesta')],
    ['I',255,L('Hold','Estabilidad')],
    ['D',255,L('Damping','Amortiguación')],
    ['D min',255,L('Min D','D mín.')],
    ['FF',255,L('Feedfwd','Anticipación')]
  ];
  const profIdx=profile.pidProfile|0;
  const profNames=[L('Profile 1 · Balanced','Perfil 1 · Equilibrado'),L('Profile 2 · Freestyle','Perfil 2 · Freestyle'),L('Profile 3 · Smooth','Perfil 3 · Suave')];
  const masters=profile.pidMasters??={gain:1,pd:1,propwash:1,ff:1};
  if(!Array.isArray(profile.pidBase)||profile.pidBase.length!==3){
    profile.pidBase=profile.pid.map(r=>r.slice());
  }

  $('panel').innerHTML=
    '<div class="pidTopBar">'+
      '<div class="pidProfiles seg" role="group" aria-label="'+L('PID Profiles','Perfiles PID')+'">'+
        profNames.map((n,i)=>'<button type="button" data-pid-profile="'+i+'" aria-pressed="'+(i===profIdx)+'">'+n+'</button>').join('')+
      '</div>'+
      '<div class="seg" role="group" aria-label="'+L('Active axis','Eje activo')+'">'+
        names.slice(0,3).map((n,i)=>'<button type="button" data-axis="'+i+'" aria-pressed="'+(i===axis)+'" style="--accent:'+axisColors[i]+'">'+n+'</button>').join('')+
      '</div>'+
      '<button type="button" id="stock">'+L('Reset profile','Restaurar perfil')+'</button>'+
    '</div>'+
    '<div class="pidMasterCard">'+
      '<div class="line"><span class="kicker">'+L('Master sliders','Ajustes maestros')+'</span><small>'+L('Scale all 3 axes cleanly from baseline','Escala los 3 ejes desde la base')+'</small></div>'+
      '<div class="pidMastersGrid" id="pidMasters"></div>'+
    '</div>'+
    '<div class="pidLayout">'+
      '<div class="pidMatrixCard">'+
        '<div class="pidMatrixHead"><span>'+L('Axis','Eje')+'</span>'+termDefs.map(([k,,desc])=>'<span>'+k+'<br><small style="font-weight:500;letter-spacing:0">'+desc+'</small></span>').join('')+'</div>'+
        '<div id="pidMatrix"></div>'+
        '<div id="legend"></div>'+
      '</div>'+
      '<div class="pidStepCard">'+
        '<div class="line"><span class="kicker">'+L('Step response preview','Respuesta al escalón')+'</span><small>0 → 600 ms</small></div>'+
        '<svg id="stepResponseSvg" viewBox="0 0 420 220" aria-label="'+L('PID Step Response','Respuesta al escalón PID')+'"></svg>'+
        '<div class="pidStepMeta" id="stepMeta"></div>'+
      '</div>'+
    '</div>'+
    '<div class="pidDampingCard">'+
      '<div class="line"><span class="kicker">'+L('Dynamic damping','Amortiguación dinámica')+'</span><button type="button" id="resetDamping" class="ghostBtn">'+L('Stock','Serie')+'</button></div>'+
      '<div class="pidDampingGrid" id="pidDamping"></div>'+
    '</div>'+
    '<p class="hint">'+L('Active axis row exposes direct P/I/D/D_min/FF sliders. Edits hot-sync live to the 400 Hz flight controller without resetting the drone.','La fila activa controla P/I/D/D_min/FF. Los cambios se sincronizan en vivo a 400 Hz sin reiniciar el dron.')+'</p>';

  // Render master sliders
  const masterDefs=[
    ['gain',L('Overall Gain','Ganancia global'),0.5,1.8,0.02],
    ['pd',L('P / D Damping','Amortiguación P/D'),0.5,1.8,0.02],
    ['propwash',L('Propwash D','D Propwash'),0.5,1.8,0.02],
    ['ff',L('Stick Feedforward','Anticipación FF'),0.3,2.0,0.02]
  ];
  const clamp255=v=>Math.max(0,Math.min(255,Math.round(v)));
  function applyMasters(){
    for(let a=0;a<3;a++){
      const base=profile.pidBase[a];
      const row=profile.pid[a];
      row[0]=clamp255(base[0]*masters.gain);
      row[1]=clamp255(base[1]*masters.gain);
      row[2]=clamp255(base[2]*masters.gain*masters.pd*masters.propwash);
      row[3]=clamp255(base[3]*masters.gain*masters.pd);
      row[4]=clamp255(base[4]*masters.gain*masters.ff);
    }
    profile.pidProfiles[profile.pidProfile|0]=profile.pid.map(r=>r.slice());
    profile.tuned=true;
    syncMatrixInputs();
    renderStep();
    persist();
  }
  masterDefs.forEach(([key,label,min,max,step])=>{
    const el=slider(label,masters[key],min,max,step,'×',v=>{masters[key]=v;applyMasters()},'master-'+key);
    $('pidMasters').append(el);
  });

  // Render 3x5 PID matrix
  const matrix=$('pidMatrix');
  const cellRefs=[];
  for(let a=0;a<3;a++){
    const rowEl=document.createElement('div');
    rowEl.className='pidAxisRow'+(a===axis?' activeRow':'');
    rowEl.dataset.axisRow=a;
    const lbl=document.createElement('span');
    lbl.className='pidAxisLabel';
    lbl.style.color=axisColors[a];
    lbl.textContent=names[a];
    rowEl.append(lbl);
    const refs=[];
    for(let t=0;t<5;t++){
      const cell=document.createElement('div');
      cell.className='pidCell';
      const n=document.createElement('input');
      n.type='number';n.min=0;n.max=255;n.step=1;n.value=profile.pid[a][t];
      n.setAttribute('aria-label',names[a]+' '+termDefs[t][0]);
      // Ensure #pid0..#pid4 map to the active selected axis (default Roll=0 -> #pid3 edits Roll D_min!)
      if(a===axis)n.id='pid'+t;
      const r=document.createElement('input');
      r.type='range';r.min=0;r.max=255;r.step=1;r.value=profile.pid[a][t];
      r.style.accentColor=axisColors[a];
      r.setAttribute('aria-label',names[a]+' '+termDefs[t][0]+' slider');
      const applyCell=v=>{
        const val=clamp255(v);
        profile.pid[a][t]=val;
        profile.pidBase[a][t]=val;
        profile.pidProfiles[profile.pidProfile|0][a][t]=val;
        profile.tuned=true;
        persist();
        renderStep();
        updateLegend();
      };
      r.oninput=()=>{n.value=r.value;applyCell(+r.value)};
      n.oninput=()=>{if(n.value!==''&&n.validity.valid){r.value=n.value;applyCell(+n.value)}};
      n.onchange=()=>{n.value=r.value};
      cell.append(n,r);
      rowEl.append(cell);
      refs.push([n,r]);
    }
    matrix.append(rowEl);
    cellRefs.push(refs);
  }

  function syncMatrixInputs(){
    for(let a=0;a<3;a++){
      for(let t=0;t<5;t++){
        const [n,r]=cellRefs[a][t];
        n.value=profile.pid[a][t];
        r.value=profile.pid[a][t];
      }
    }
    updateLegend();
  }

  function updateLegend(){
    $('legend').innerHTML=profile.pid.map((r,i)=>'<span style="color:'+axisColors[i]+'">'+names[i]+'<br>'+r.join(' / ')+'</span>').join('');
  }

  function renderStep(){
    const svg=$('stepResponseSvg');
    if(!svg)return;
    const X0=36,Y0=190,W=368,H=162;
    const toX=t=>X0+(t/0.6)*W;
    const toY=y=>Y0-(y/1.4)*H;
    const results=profile.pid.map((r,i)=>computeStepResponse(r,i===2));
    const grid=[0,0.5,1.0,1.25].map(v=>'<line x1="'+X0+'" y1="'+toY(v).toFixed(1)+'" x2="'+(X0+W)+'" y2="'+toY(v).toFixed(1)+'" stroke="'+(v===1?'var(--line2)':'var(--line)')+'" stroke-dasharray="'+(v===1?'5 4':'none')+'"/>'+
      '<text x="4" y="'+(toY(v)+4).toFixed(1)+'" fill="var(--dim)" font-size="10" font-family="inherit">'+v.toFixed(1)+'</text>').join('');
    const timeLabels=[0,0.2,0.4,0.6].map(t=>{
      const anchor=t===0?'start':t===0.6?'end':'middle';
      return '<text x="'+toX(t).toFixed(1)+'" y="210" text-anchor="'+anchor+'" fill="var(--dim)" font-size="10" font-family="inherit">'+Math.round(t*1000)+'ms</text>';
    }).join('');
    const curves=results.map((res,i)=>'<polyline fill="none" stroke="'+axisColors[i]+'" stroke-width="'+(i===axis?3:1.8)+'" opacity="'+(i===axis?1:0.55)+'" points="'+res.pts.map(([t,y])=>toX(t).toFixed(1)+','+toY(y).toFixed(1)).join(' ')+'"/>').join('');
    svg.innerHTML=grid+timeLabels+curves;
    const activeRes=results[axis];
    $('stepMeta').innerHTML=
      '<span>'+names[axis]+' '+L('Rise','Subida')+': <b>'+activeRes.riseMs+' ms</b></span>'+
      '<span>'+L('Overshoot','Sobreimpulso')+': <b>'+activeRes.overshoot.toFixed(1)+'%</b></span>'+
      '<span>'+L('Settle ±5%','Estabiliza ±5%')+': <b>'+activeRes.settleMs+' ms</b></span>';
  }

  document.querySelectorAll('[data-axis]').forEach(b=>b.onclick=()=>pidTuning(+b.dataset.axis));
  document.querySelectorAll('[data-pid-profile]').forEach(b=>b.onclick=()=>{
    const slot=+b.dataset.pidProfile;
    profile.pidProfiles[profile.pidProfile|0]=profile.pid.map(r=>r.slice());
    profile.pidProfile=slot;
    profile.pid=profile.pidProfiles[slot].map(r=>r.slice());
    profile.pidBase=profile.pid.map(r=>r.slice());
    profile.pidMasters={...DEFAULT_MASTERS};
    profile.tuned=true;
    persist();
    pidTuning(axis);
  });
  $('stock').onclick=()=>{
    const def=(defaultPidProfiles()[profile.pidProfile|0]||STOCK_PID).map(r=>r.slice());
    profile.pid=def;
    profile.pidBase=def.map(r=>r.slice());
    profile.pidProfiles[profile.pidProfile|0]=def.map(r=>r.slice());
    profile.pidMasters={...DEFAULT_MASTERS};
    profile.tuned=true;
    persist();
    pidTuning(axis);
  };
  // Dynamic Damping controls (synced with feel.antiGravity, feel.tpa, feel.tpaBreak)
  const feel=profile.feel??={...DEFAULT_FEEL};
  [
    ['antiGravity',L('Anti-Gravity','Anti-Gravedad'),1.0,10.0,0.1,'×','damp-antigravity'],
    ['tpa',L('TPA','TPA'),0,65,1,'%','damp-tpa'],
    ['tpaBreak',L('TPA Breakpoint','Punto TPA'),1200,1900,10,'µs','damp-tpabreak']
  ].forEach(([k,label,min,max,step,unit,id])=>{
    $('pidDamping').append(slider(label,feel[k]??DEFAULT_FEEL[k],min,max,step,unit,v=>{feel[k]=v;persist()},id));
  });
  $('resetDamping').onclick=()=>{
    feel.antiGravity=DEFAULT_FEEL.antiGravity;
    feel.tpa=DEFAULT_FEEL.tpa;
    feel.tpaBreak=DEFAULT_FEEL.tpaBreak;
    persist();
    pidTuning(axis);
  };
  updateLegend();
  renderStep();
  mountSection('betaflightPanel',window.mountBetaflightImport);
}

function ratesTuning(axis=0){
  window.stopRatesLoop();
  const rateAxisColors=axisColors;
  const rType=Math.max(0,Math.min(4,profile.rateType|0));
  profile.rateType=rType;
  const slotIdx=Math.max(0,Math.min(2,profile.rateProfile|0));
  profile.rateProfile=slotIdx;
  if(!Array.isArray(profile.rateProfiles)||profile.rateProfiles.length!==3){
    profile.rateProfiles=(typeof DEFAULT_RATE_PROFILES!=='undefined'?DEFAULT_RATE_PROFILES:
      [{rateType:0,rates:[[100,10,70],[100,10,70],[100,10,70]],throttleMid:50,throttleExpo:0},
       {rateType:1,rates:[[130,45,27],[130,45,27],[120,35,25]],throttleMid:45,throttleExpo:15},
       {rateType:1,rates:[[110,62,43],[110,62,43],[100,50,35]],throttleMid:50,throttleExpo:25}])
      .map(s=>({rateType:s.rateType,rates:s.rates.map(r=>r.slice()),throttleMid:s.throttleMid,throttleExpo:s.throttleExpo}));
  }
  const feel=profile.feel??={...DEFAULT_FEEL};
  profile.throttleMid=Math.max(10,Math.min(90,Math.round(+(profile.throttleMid??feel.throttleMid??50))));
  profile.throttleExpo=Math.max(0,Math.min(100,Math.round(+(profile.throttleExpo??feel.throttleExpo??0))));
  profile.angleLimit=Math.max(15,Math.min(85,Math.round(+(profile.angleLimit??feel.angleLimit??55)*10)/10));
  feel.throttleMid=profile.throttleMid;
  feel.throttleExpo=profile.throttleExpo;
  feel.angleLimit=profile.angleLimit;

  const model=RATE_MODELS[rType];
  const rows=profile.rates;
  let activeAxis=Math.max(0,Math.min(2,axis|0));
  let fullView=false;

  const profNames=[
    L('Profile 1 · Freestyle','Perfil 1 · Freestyle'),
    L('Profile 2 · Racing','Perfil 2 · Racing'),
    L('Profile 3 · Juicy / Cinema','Perfil 3 · Juicy / Cine')
  ];
  const syncActiveSlot=()=>{
    profile.rateProfiles[slotIdx]={
      rateType:rType,
      rates:rows.map(r=>r.slice()),
      throttleMid:profile.throttleMid,
      throttleExpo:profile.throttleExpo
    };
  };
  const fmtSub=(def,v)=>def[6]?('= '+def[6](v)):(v+(def[4]==='%'?'%':' '+def[4]));
  syncActiveSlot();

  $('panel').innerHTML=
    '<div class="ratesTopBar">'+
      '<div class="seg ratesProfileSeg" role="group" aria-label="'+L('Rate profiles','Perfiles de rates')+'">'+
        profNames.map((n,i)=>'<button type="button" data-rate-profile="'+i+'" aria-pressed="'+(i===slotIdx)+'">'+n+'</button>').join('')+
      '</div>'+
      '<div class="seg ratesModelSeg" role="group" aria-label="'+L('Rate system','Sistema de rates')+'">'+
        RATE_MODELS.map(m=>'<button type="button" data-rate-type="'+m.id+'" aria-pressed="'+(m.id===rType)+'">'+m.name+'</button>').join('')+
      '</div>'+
      '<div class="ratesTopRight">'+
        '<div class="seg ratesAxisSeg" role="group" aria-label="'+L('Active axis','Eje activo')+'">'+
          [0,1,2].map(i=>'<button type="button" data-axis="'+i+'" aria-pressed="'+(i===activeAxis)+'" style="--accent:'+rateAxisColors[i]+'">'+names[i]+'</button>').join('')+
        '</div>'+
        '<button type="button" id="stock">'+L('Reset','Restaurar')+'</button>'+
      '</div>'+
    '</div>'+
    '<div class="ratesPresetBar">'+
      '<div class="ratesModelMeta"><b>'+model.label()+'</b><span>· '+model.desc()+'</span></div>'+
      '<div class="ratesPresetGroup" role="group" aria-label="'+L('Pro FPV presets','Presets FPV pro')+'">'+
        RATE_PRESETS.map(p=>'<button type="button" class="ratesPresetBtn" data-rate-preset="'+p.id+'">'+p.label+'</button>').join('')+
      '</div>'+
    '</div>'+
    '<div class="ratesStudioGrid">'+
      '<div class="ratesMatrixCard">'+
        '<div class="ratesCardHead">'+
          '<span class="kicker">'+L('Rates of the three axes','Rates de los tres ejes')+'</span>'+
          '<label class="ratesLinkToggle"><input type="checkbox" id="linkRollPitch"> <span>'+L('Link Roll & Pitch','Enlazar R+P')+'</span></label>'+
        '</div>'+
        '<div class="ratesMatrixHead">'+
          '<span>'+L('Axis','Eje')+'</span>'+
          model.defs.map(([k,,,,unit,desc])=>'<span>'+k+'<small>'+desc()+' · '+unit+'</small></span>').join('')+
          '<span>'+L('Peak / 360°','Máx / 360°')+'</span>'+
        '</div>'+
        '<div id="ratesMatrix"></div>'+
        '<div class="ratesZonesStrip" id="ratesZonesStrip"></div>'+
      '</div>'+
      '<div class="ratesGraphCard">'+
        '<div class="ratesCardHead">'+
          '<span class="kicker">'+L('Live rate curve','Curva en vivo')+'</span>'+
          '<div class="ratesGraphTools">'+
            '<span class="ratesSourceTag" id="ratesSourceTag"></span>'+
            '<div class="seg ratesViewSeg" role="group" aria-label="'+L('Curve view','Vista de curva')+'">'+
              '<button type="button" data-rate-view="half" aria-pressed="true">0→100%</button>'+
              '<button type="button" data-rate-view="full" aria-pressed="false">±100%</button>'+
            '</div>'+
          '</div>'+
        '</div>'+
        '<div class="ratesChartWrap" id="ratesChartWrap">'+
          '<div id="chart"></div>'+
          '<svg id="ratesLiveSvg" viewBox="0 0 440 250" aria-label="'+L('Live stick position overlay','Posición de sticks en vivo')+'"></svg>'+
          '<div class="ratesHoverPill" id="ratesHoverPill" hidden></div>'+
        '</div>'+
        '<div id="ratesLiveReadout"></div>'+
        '<div id="legend"></div>'+
      '</div>'+
    '</div>'+
    '<div class="ratesThrottleCard">'+
      '<div class="ratesCardHead">'+
        '<div><span class="kicker">'+L('Throttle curve and level tilt','Curva de gas e inclinación')+'</span><small class="ratesThrNote">'+L('Native Betaflight 4.2 curve · hot-syncs live to 400 Hz controller','Curva nativa Betaflight 4.2 · sync en vivo a 400 Hz')+'</small></div>'+
        '<button type="button" id="resetThrottle" class="ghostBtn">'+L('Stock','Serie')+'</button>'+
      '</div>'+
      '<div class="ratesThrottleGrid">'+
        '<div class="ratesThrottleSliders" id="ratesThrottleSliders"></div>'+
        '<div class="ratesThrottleChart">'+
          '<svg id="throttleCurveSvg" viewBox="0 0 360 135" aria-label="'+L('Throttle Curve','Curva de gas')+'"></svg>'+
          '<div class="ratesThrReadout" id="thrLiveReadout">THR 0% → OUT 0% · 1000 µs</div>'+
        '</div>'+
      '</div>'+
    '</div>'+
    '<p class="hint">'+L('Switch rate profiles, compare all 3 axes live, hover the curve to inspect stick °/s, or dial throttle mid/expo and Angle/Horizon tilt limit without resetting the drone.','Cambia perfiles de rates, compara los 3 ejes en vivo, pasa el cursor por la curva o ajusta mid/expo de gas e inclinación máxima sin reiniciar el dron.')+'</p>';

  // Build 3x3 Matrix
  const matrixEl=$('ratesMatrix');
  const cellRefs=[];
  const sumRefs=[];
  const rowEls=[];

  function updateZones(){
    const r=rows[activeAxis];
    const stops=[[0.10,L('Micro','Micro')],[0.25,L('Cruise','Crucero')],[0.50,L('Mid','Medio')],[1.00,L('Full','Máx.')]];
    $('ratesZonesStrip').innerHTML=stops.map(([x,tag])=>{
      const dps=evalRateDps(rType,r,x);
      return '<div class="ratesZoneCell" style="--accent:'+rateAxisColors[activeAxis]+'">'+
        '<span>'+Math.round(x*100)+'% · '+tag+'</span>'+
        '<strong>'+Math.round(dps)+' °/s</strong>'+
        '<small>'+(dps/360).toFixed(2)+' /s</small>'+
      '</div>';
    }).join('');
  }

  function updateSummaryRow(a){
    const mx=evalRateDps(rType,rows[a],1);
    const ctr=evalRateDps(rType,rows[a],0.1);
    const flipMs=Math.round(360000/Math.max(1,mx));
    sumRefs[a].innerHTML=
      '<strong style="color:'+rateAxisColors[a]+'">'+Math.round(mx)+' °/s</strong>'+
      '<small>10% '+Math.round(ctr)+'° · '+flipMs+'ms</small>';
  }

  function updateLegend(){
    $('legend').innerHTML=rows.map((a,i)=>{
      const ctr=Math.round(evalRateDps(rType,a,0.1));
      const mx=Math.round(evalRateDps(rType,a,1));
      return '<span style="color:'+rateAxisColors[i]+'">'+names[i]+'<br>'+mx+' °/s<br><small style="color:var(--dim);font-weight:500">10%: '+ctr+'°/s</small></span>';
    }).join('');
  }

  function setActiveAxisNoRebuild(nextAxis){
    if(nextAxis===activeAxis)return;
    activeAxis=nextAxis;
    rowEls.forEach((el,i)=>el.classList.toggle('activeRow',i===activeAxis));
    document.querySelectorAll('.ratesAxisSeg [data-axis]').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.axis===activeAxis)));
    for(let a=0;a<3;a++){
      for(let c=0;c<3;c++){
        const [n]=cellRefs[a][c];
        if(a===activeAxis)n.id='rates'+c;
        else if(n.id==='rates'+c)n.removeAttribute('id');
      }
      const dot=$('rateDot'+a)?.querySelector('.dot');
      if(dot)dot.setAttribute('r',a===activeAxis?'6.5':'4.8');
    }
    chart();
    updateZones();
  }

  function syncMatrixValues(){
    for(let a=0;a<3;a++){
      for(let c=0;c<3;c++){
        const [n,r,sub]=cellRefs[a][c];
        n.value=rows[a][c];
        r.value=rows[a][c];
        sub.textContent=fmtSub(model.defs[c],rows[a][c]);
      }
      updateSummaryRow(a);
    }
  }

  for(let a=0;a<3;a++){
    const rowEl=document.createElement('div');
    rowEl.className='ratesAxisRow'+(a===activeAxis?' activeRow':'');
    rowEl.style.setProperty('--accent',rateAxisColors[a]);
    const lbl=document.createElement('button');
    lbl.type='button';
    lbl.className='ratesAxisLabel';
    lbl.style.color=rateAxisColors[a];
    lbl.innerHTML='<i class="ratesAxisDot"></i>'+names[a];
    lbl.onclick=()=>setActiveAxisNoRebuild(a);
    rowEl.append(lbl);
    rowEl.addEventListener('pointerdown',()=>setActiveAxisNoRebuild(a));
    rowEl.addEventListener('focusin',()=>setActiveAxisNoRebuild(a));

    const refs=[];
    for(let c=0;c<3;c++){
      const def=model.defs[c];
      const [,min,max,step]=def;
      const val=Math.max(min,Math.min(max,Math.round(rows[a][c]??model.stock[c])));
      rows[a][c]=val;
      const cell=document.createElement('div');
      cell.className='ratesCell';
      const n=document.createElement('input');
      n.type='number';n.min=min;n.max=max;n.step=step;n.value=val;
      n.setAttribute('aria-label',names[a]+' '+def[0]);
      if(a===activeAxis)n.id='rates'+c;
      const r=document.createElement('input');
      r.type='range';r.min=min;r.max=max;r.step=step;r.value=val;
      r.style.accentColor=rateAxisColors[a];
      r.setAttribute('aria-label',names[a]+' '+def[0]+' slider');
      const sub=document.createElement('small');
      sub.className='ratesSubTag';
      sub.textContent=fmtSub(def,val);

      const applyCell=rawVal=>{
        const clamped=Math.max(min,Math.min(max,Math.round(+rawVal)));
        if(!Number.isFinite(clamped))return;
        rows[a][c]=clamped;
        sub.textContent=fmtSub(def,clamped);
        if(profile.linkRollPitch&&(a===0||a===1)){
          const peer=a===0?1:0;
          rows[peer][c]=clamped;
          const [pn,pr,psub]=cellRefs[peer][c];
          pn.value=clamped;pr.value=clamped;psub.textContent=fmtSub(def,clamped);
          updateSummaryRow(peer);
        }
        updateSummaryRow(a);
        updateZones();
        syncActiveSlot();
        persist();
        chart();
      };
      r.oninput=()=>{n.value=r.value;applyCell(+r.value)};
      n.oninput=()=>{if(n.value!==''&&n.validity.valid){r.value=n.value;applyCell(+n.value)}};
      n.onchange=()=>{n.value=r.value};
      cell.append(n,r,sub);
      rowEl.append(cell);
      refs.push([n,r,sub]);
    }
    const sum=document.createElement('div');
    sum.className='ratesRowSummary';
    rowEl.append(sum);
    matrixEl.append(rowEl);
    cellRefs.push(refs);
    sumRefs.push(sum);
    rowEls.push(rowEl);
    updateSummaryRow(a);
  }

  const linkChk=$('linkRollPitch');
  linkChk.checked=!!profile.linkRollPitch;
  linkChk.onchange=()=>{profile.linkRollPitch=linkChk.checked;persist()};

  // Rate Profile switching
  document.querySelectorAll('[data-rate-profile]').forEach(b=>b.onclick=()=>{
    const nextSlot=+b.dataset.rateProfile;
    if(nextSlot===slotIdx)return;
    syncActiveSlot();
    const target=profile.rateProfiles[nextSlot];
    profile.rateProfile=nextSlot;
    profile.rateType=Math.max(0,Math.min(4,target.rateType|0));
    profile.rates=target.rates.map(r=>r.slice());
    profile.throttleMid=Math.max(10,Math.min(90,Math.round(target.throttleMid??50)));
    profile.throttleExpo=Math.max(0,Math.min(100,Math.round(target.throttleExpo??0)));
    feel.throttleMid=profile.throttleMid;
    feel.throttleExpo=profile.throttleExpo;
    persist();
    ratesTuning(activeAxis);
  });

  // Rate System switching (preserves peak/center deg/s)
  document.querySelectorAll('[data-rate-type]').forEach(b=>b.onclick=()=>{
    const nextType=+b.dataset.rateType;
    if(nextType===rType)return;
    profile.rates=profile.rates.map(r=>convertRateRow(rType,nextType,r));
    profile.rateType=nextType;
    profile.rateProfiles[slotIdx]={
      rateType:nextType,
      rates:profile.rates.map(r=>r.slice()),
      throttleMid:profile.throttleMid,
      throttleExpo:profile.throttleExpo
    };
    persist();
    ratesTuning(activeAxis);
  });

  // Top axis selector buttons
  document.querySelectorAll('.ratesAxisSeg [data-axis]').forEach(b=>b.onclick=()=>setActiveAxisNoRebuild(+b.dataset.axis));

  // Pro FPV Presets
  document.querySelectorAll('[data-rate-preset]').forEach(b=>b.onclick=()=>{
    const preset=RATE_PRESETS.find(p=>p.id===b.dataset.ratePreset);
    if(!preset)return;
    for(let a=0;a<3;a++){
      const converted=preset.baseType===rType?preset.rows[a].slice():convertRateRow(preset.baseType,rType,preset.rows[a]);
      for(let c=0;c<3;c++){
        const [,min,max]=model.defs[c];
        rows[a][c]=Math.max(min,Math.min(max,Math.round(converted[c])));
      }
    }
    syncMatrixValues();
    updateZones();
    syncActiveSlot();
    persist();
    chart();
  });

  // Reset active axis to model stock (or Roll & Pitch together if linked)
  $('stock').onclick=()=>{
    rows[activeAxis]=model.stock.slice();
    if(profile.linkRollPitch&&(activeAxis===0||activeAxis===1)){
      rows[activeAxis===0?1:0]=model.stock.slice();
    }
    syncMatrixValues();
    updateZones();
    syncActiveSlot();
    persist();
    chart();
  };

  // Curve View Mode Toggle (0->100% default for strict backward compatibility vs ±100% S-curve)
  document.querySelectorAll('[data-rate-view]').forEach(b=>b.onclick=()=>{
    fullView=b.dataset.rateView==='full';
    document.querySelectorAll('[data-rate-view]').forEach(btn=>btn.setAttribute('aria-pressed',String(btn===b)));
    chart();
  });

  let ceiling=800;
  const mapPoint=(raw,dps)=>{
    if(fullView){
      return [230+raw*188,119-96*(dps/ceiling)];
    }
    const abs=Math.min(1,Math.abs(raw));
    return [42+abs*376,215-192*(Math.abs(dps)/ceiling)];
  };

  function chart(){
    ceiling=Math.max(200,...rows.map(a=>Math.ceil(evalRateDps(rType,a,1)/100)*100));
    const col=rateAxisColors[activeAxis];
    let grid='',labels='',areaPath='',curves='';
    if(fullView){
      // ±100% symmetric S-curve
      grid=[-1,-0.5,0,0.5,1].map(f=>{
        const y=119-f*96;
        const x=230+f*188;
        const isZero=f===0;
        return '<line x1="42" y1="'+y.toFixed(1)+'" x2="418" y2="'+y.toFixed(1)+'" stroke="'+(isZero?'var(--line2)':'var(--line)')+'" stroke-width="'+(isZero?1.2:0.9)+'" stroke-dasharray="'+(isZero?'4 3':'none')+'"/>'+
               '<line x1="'+x.toFixed(1)+'" y1="23" x2="'+x.toFixed(1)+'" y2="215" stroke="'+(isZero?'var(--line2)':'var(--line)')+'" stroke-width="'+(isZero?1.2:0.9)+'" stroke-dasharray="'+(isZero?'4 3':'none')+'"/>';
      }).join('');
      const ar=rows[activeAxis];
      const pts=Array.from({length:121},(_,i)=>{
        const raw=-1+i/60;
        const dps=evalRateDps(rType,ar,Math.abs(raw))*(raw<0?-1:1);
        const [x,y]=mapPoint(raw,dps);
        return x.toFixed(1)+','+y.toFixed(1);
      });
      areaPath='<polygon points="42,119 '+pts.join(' ')+' 418,119" fill="url(#rateAreaGrad)"/>';
      curves=rows.map((a,j)=>{
        const p=Array.from({length:121},(_,i)=>{
          const raw=-1+i/60;
          const dps=evalRateDps(rType,a,Math.abs(raw))*(raw<0?-1:1);
          const [x,y]=mapPoint(raw,dps);
          return x.toFixed(1)+','+y.toFixed(1);
        }).join(' ');
        return '<polyline points="'+p+'" stroke="'+rateAxisColors[j]+'" stroke-width="'+(j===activeAxis?3:1.8)+'" fill="none" opacity="'+(j===activeAxis?1:0.52)+'" stroke-dasharray="'+(j===activeAxis?'none':j===1?'5 5':'2 4')+'"/>';
      }).join('');
      labels=
        '<text x="42" y="236" text-anchor="start">-100%</text>'+
        '<text x="230" y="236" text-anchor="middle">0%</text>'+
        '<text x="418" y="236" text-anchor="end">+100%</text>'+
        '<text x="36" y="27" text-anchor="end">+'+ceiling+'</text>'+
        '<text x="36" y="123" text-anchor="end">0</text>'+
        '<text x="36" y="218" text-anchor="end">-'+ceiling+'</text>';
    }else{
      // 0->100% default curve (exact geometry matching smoke checks)
      grid=[0,1,2,3,4].map(i=>{
        const y=215-i*48;
        const x=42+i*94;
        return '<line x1="42" y1="'+y.toFixed(1)+'" x2="418" y2="'+y.toFixed(1)+'" stroke="'+(i===0?'var(--line2)':'var(--line)')+'" stroke-width="1"/>'+
               '<line x1="'+x.toFixed(1)+'" y1="23" x2="'+x.toFixed(1)+'" y2="215" stroke="'+(i===0?'var(--line2)':'var(--line)')+'" stroke-width="1"/>';
      }).join('')+
      [0.5,1.5,2.5,3.5].map(i=>{
        const y=215-i*48;
        return '<line x1="42" y1="'+y.toFixed(1)+'" x2="418" y2="'+y.toFixed(1)+'" stroke="var(--s3)" stroke-width="0.7" stroke-dasharray="2 4"/>';
      }).join('');
      const ar=rows[activeAxis];
      const aPts=Array.from({length:101},(_,i)=>{
        const x=42+i*3.76;
        const y=215-192*evalRateDps(rType,ar,i/100)/ceiling;
        return x.toFixed(1)+','+y.toFixed(1);
      });
      areaPath='<polygon points="42,215 '+aPts.join(' ')+' 418,215" fill="url(#rateAreaGrad)"/>';
      curves=rows.map((a,j)=>{
        const p=Array.from({length:101},(_,i)=>(42+i*3.76).toFixed(1)+','+(215-192*evalRateDps(rType,a,i/100)/ceiling).toFixed(1)).join(' ');
        return '<polyline points="'+p+'" stroke="'+rateAxisColors[j]+'" stroke-width="'+(j===activeAxis?3.2:1.8)+'" fill="none" opacity="'+(j===activeAxis?1:0.52)+'" stroke-dasharray="'+(j===activeAxis?'none':j===1?'5 5':'2 4')+'"/>';
      }).join('');
      labels=
        '<text x="42" y="236" text-anchor="start">0%</text>'+
        '<text x="136" y="236" text-anchor="middle">25%</text>'+
        '<text x="230" y="236" text-anchor="middle">50%</text>'+
        '<text x="324" y="236" text-anchor="middle">75%</text>'+
        '<text x="418" y="236" text-anchor="end">100%</text>'+
        '<text x="36" y="27" text-anchor="end">'+ceiling+'</text>'+
        '<text x="36" y="123" text-anchor="end">'+Math.round(ceiling/2)+'</text>'+
        '<text x="36" y="218" text-anchor="end">0</text>';
    }
    $('chart').innerHTML=
      '<svg viewBox="0 0 440 250">'+
        '<defs><linearGradient id="rateAreaGrad" x1="0" y1="0" x2="0" y2="1">'+
          '<stop offset="0%" stop-color="'+col+'" stop-opacity="0.28"/>'+
          '<stop offset="100%" stop-color="'+col+'" stop-opacity="0.01"/>'+
        '</linearGradient></defs>'+
        '<rect x="42" y="23" width="376" height="192" rx="4" fill="var(--bg)"/>'+
        grid+areaPath+curves+labels+
      '</svg>';
    updateLegend();
  }

  // Persistent 60 FPS overlay elements inside #ratesLiveSvg
  const liveSvg=$('ratesLiveSvg');
  liveSvg.innerHTML=
    '<defs><filter id="dotGlow" x="-80%" y="-80%" width="260%" height="260%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>'+
    '<line id="rateHoverLine" x1="42" y1="23" x2="42" y2="215" stroke="var(--dim)" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>'+
    [0,1,2].map(i=>
      '<g id="rateDot'+i+'">'+
        '<line class="chV" x1="42" y1="23" x2="42" y2="215" stroke="'+rateAxisColors[i]+'" stroke-width="1" stroke-dasharray="3 3" opacity="0.4"/>'+
        '<line class="chH" x1="42" y1="215" x2="418" y2="215" stroke="'+rateAxisColors[i]+'" stroke-width="1" stroke-dasharray="3 3" opacity="0.4"/>'+
        '<circle class="halo" cx="42" cy="215" r="10" fill="'+rateAxisColors[i]+'" opacity="0.18"/>'+
        '<circle class="dot" data-axis="'+i+'" cx="42" cy="215" r="'+(i===activeAxis?6.5:4.8)+'" fill="'+rateAxisColors[i]+'" stroke="var(--bg)" stroke-width="2" filter="url(#dotGlow)"/>'+
      '</g>'
    ).join('')+
    '<g id="rateActivePill" visibility="hidden">'+
      '<rect x="0" y="0" width="76" height="19" rx="9" fill="var(--s3)" stroke="'+rateAxisColors[activeAxis]+'" stroke-width="1.2"/>'+
      '<text x="38" y="13" text-anchor="middle" fill="var(--text)" font-size="10" font-family="inherit" font-weight="700">0 °/s</text>'+
    '</g>';

  // Interactive pointer hover inspector on rate chart
  const chartWrap=$('ratesChartWrap');
  const hoverPill=$('ratesHoverPill');
  const hoverLine=$('rateHoverLine');
  chartWrap.onpointermove=e=>{
    const rect=chartWrap.getBoundingClientRect();
    const svgX=(e.clientX-rect.left)*(440/rect.width);
    if(svgX<42||svgX>418){hoverPill.hidden=true;hoverLine.setAttribute('visibility','hidden');return;}
    const raw=fullView?Math.max(-1,Math.min(1,(svgX-230)/188)):Math.max(0,Math.min(1,(svgX-42)/376));
    const abs=Math.abs(raw);
    hoverLine.setAttribute('x1',svgX.toFixed(1));
    hoverLine.setAttribute('x2',svgX.toFixed(1));
    hoverLine.setAttribute('visibility','visible');
    hoverPill.hidden=false;
    hoverPill.innerHTML='<b>'+(raw>0&&fullView?'+':'')+Math.round(raw*100)+'%</b> '+
      [0,1,2].map(i=>'<span style="color:'+rateAxisColors[i]+'">'+names[i][0]+' '+Math.round(evalRateDps(rType,rows[i],abs)*(raw<0?-1:1))+'°</span>').join(' ');
    hoverPill.style.left=Math.min(72,Math.max(4,((svgX/440)*100)-18))+'%';
  };
  chartWrap.onpointerleave=()=>{hoverPill.hidden=true;hoverLine.setAttribute('visibility','hidden')};

  // Live 3-axis readout cards with bidirectional deflection bars
  $('ratesLiveReadout').innerHTML=[0,1,2].map(i=>
    '<div class="ratesReadoutItem" style="border-color:'+rateAxisColors[i]+'44">'+
      '<span style="color:'+rateAxisColors[i]+'">'+names[i]+'</span>'+
      '<strong id="rlv'+i+'">0% · 0 °/s</strong>'+
      '<div class="ratesDeflTrack"><i class="ratesDeflFill" id="rbar'+i+'" style="background:'+rateAxisColors[i]+'"></i></div>'+
    '</div>'
  ).join('');

  // Throttle Curve & Level Max Tilt controls
  const thrSliders=$('ratesThrottleSliders');
  thrSliders.append(
    slider(L('Throttle Mid','Gas medio'),profile.throttleMid,10,90,1,'%',v=>{
      profile.throttleMid=v;feel.throttleMid=v;syncActiveSlot();drawThrottleCurve();persist();
    },'thrMid'),
    slider(L('Throttle Expo','Expo de gas'),profile.throttleExpo,0,100,1,'%',v=>{
      profile.throttleExpo=v;feel.throttleExpo=v;syncActiveSlot();drawThrottleCurve();persist();
    },'thrExpo'),
    slider(L('Throttle Limit','Límite de gas'),feel.throttleCap??100,50,100,1,'%',v=>{
      feel.throttleCap=v;drawThrottleCurve();persist();
    },'thrLimit'),
    slider(L('Level Max Tilt','Inclinación máx.'),profile.angleLimit,15,85,1,'°',v=>{
      profile.angleLimit=v;feel.angleLimit=v;persist();
    },'angleLimit')
  );

  let thrDotX=36,thrDotY=111;
  function drawThrottleCurve(){
    const svg=$('throttleCurveSvg');
    if(!svg)return;
    const mid=profile.throttleMid,expo=profile.throttleExpo,cap=feel.throttleCap??100;
    const X0=36,Y0=111,W=308,H=92;
    const toX=u=>X0+u*W;
    const toY=us=>Y0-((us-1000)/1000)*H;
    const pts=[];
    for(let i=0;i<=100;i++){
      const u=i/100;
      const us=evalThrottleUs(u,mid,expo,cap);
      pts.push(toX(u).toFixed(1)+','+toY(us).toFixed(1));
    }
    const midUs=evalThrottleUs(mid/100,mid,expo,cap);
    const mx=toX(mid/100),my=toY(midUs);
    const grid=[0,0.25,0.5,0.75,1].map(f=>
      '<line x1="'+X0+'" y1="'+(Y0-f*H).toFixed(1)+'" x2="'+(X0+W)+'" y2="'+(Y0-f*H).toFixed(1)+'" stroke="var(--line)" stroke-width="0.8"/>'+
      '<line x1="'+(X0+f*W).toFixed(1)+'" y1="'+(Y0-H)+'" x2="'+(X0+f*W).toFixed(1)+'" y2="'+Y0+'" stroke="var(--line)" stroke-width="0.8"/>'
    ).join('');
    const labels=
      '<text x="31" y="23" text-anchor="end">100%</text>'+
      '<text x="31" y="69" text-anchor="end">50%</text>'+
      '<text x="31" y="114" text-anchor="end">0%</text>'+
      '<text x="36" y="128" text-anchor="start">0%</text>'+
      '<text x="190" y="128" text-anchor="middle">50%</text>'+
      '<text x="344" y="128" text-anchor="end">100%</text>';
    svg.innerHTML=
      '<defs><linearGradient id="thrAreaGrad" x1="0" y1="0" x2="0" y2="1">'+
        '<stop offset="0%" stop-color="var(--text)" stop-opacity="0.12"/>'+
        '<stop offset="100%" stop-color="var(--text)" stop-opacity="0.01"/>'+
      '</linearGradient></defs>'+
      '<rect x="'+X0+'" y="'+(Y0-H)+'" width="'+W+'" height="'+H+'" rx="4" fill="var(--bg)"/>'+
      grid+
      '<line x1="'+X0+'" y1="'+Y0+'" x2="'+(X0+W)+'" y2="'+(Y0-H)+'" stroke="var(--line2)" stroke-width="1" stroke-dasharray="4 4"/>'+
      '<polygon points="'+X0+','+Y0+' '+pts.join(' ')+' '+(X0+W)+','+Y0+'" fill="url(#thrAreaGrad)"/>'+
      '<polyline points="'+pts.join(' ')+'" fill="none" stroke="var(--throttle)" stroke-width="2.6"/>'+
      '<polygon points="'+mx.toFixed(1)+','+(my-5.5).toFixed(1)+' '+(mx+5.5).toFixed(1)+','+my.toFixed(1)+' '+mx.toFixed(1)+','+(my+5.5).toFixed(1)+' '+(mx-5.5).toFixed(1)+','+my.toFixed(1)+'" fill="var(--dim)" stroke="var(--bg)" stroke-width="1.3"/>'+
      '<circle id="thrLiveDot" cx="'+thrDotX.toFixed(1)+'" cy="'+thrDotY.toFixed(1)+'" r="5.5" fill="var(--throttle)" stroke="var(--bg)" stroke-width="2"/>'+
      labels;
  }

  $('resetThrottle').onclick=()=>{
    profile.throttleMid=50;
    profile.throttleExpo=0;
    profile.angleLimit=55;
    feel.throttleMid=50;
    feel.throttleExpo=0;
    feel.throttleCap=100;
    feel.angleLimit=55;
    syncActiveSlot();
    persist();
    ratesTuning(activeAxis);
  };

  function tick(){
    if(current!==2||!$('ratesLiveSvg')){window.stopRatesLoop();return;}
    const {rc,thr,source}=readLiveSticks();
    const srcEl=$('ratesSourceTag');
    if(srcEl)srcEl.textContent=source;
    for(let i=0;i<3;i++){
      const raw=rc[i];
      const abs=Math.min(1,Math.abs(raw));
      const dps=evalRateDps(rType,rows[i],abs)*(raw<0?-1:1);
      const [x,y]=mapPoint(raw,dps);
      const g=$('rateDot'+i);
      if(g){
        const v=g.querySelector('.chV'),h=g.querySelector('.chH'),c=g.querySelector('.dot'),halo=g.querySelector('.halo');
        v.setAttribute('x1',x.toFixed(1));v.setAttribute('x2',x.toFixed(1));
        h.setAttribute('y1',y.toFixed(1));h.setAttribute('y2',y.toFixed(1));
        c.setAttribute('cx',x.toFixed(1));c.setAttribute('cy',y.toFixed(1));
        halo.setAttribute('cx',x.toFixed(1));halo.setAttribute('cy',y.toFixed(1));
      }
      const ro=$('rlv'+i);
      if(ro)ro.textContent=Math.round(raw*100)+'% · '+Math.round(dps)+' °/s';
      const bar=$('rbar'+i);
      if(bar){
        const w=abs*50;
        bar.style.left=(raw>=0?50:50-w)+'%';
        bar.style.width=w+'%';
      }
    }
    const pill=$('rateActivePill');
    if(pill){
      const raw=rc[activeAxis];
      if(Math.abs(raw)>0.02){
        const dps=evalRateDps(rType,rows[activeAxis],Math.min(1,Math.abs(raw)))*(raw<0?-1:1);
        const [px,py]=mapPoint(raw,dps);
        const tx=Math.max(46,Math.min(338,px+10));
        const ty=Math.max(26,Math.min(194,py-24));
        pill.setAttribute('transform','translate('+tx.toFixed(1)+','+ty.toFixed(1)+')');
        pill.querySelector('rect').setAttribute('stroke',rateAxisColors[activeAxis]);
        pill.querySelector('text').textContent=Math.round(dps)+' °/s';
        pill.setAttribute('visibility','visible');
      }else{
        pill.setAttribute('visibility','hidden');
      }
    }
    // Live Throttle Curve Dot & Readout
    const thr01=Math.max(0,Math.min(1,Number.isFinite(thr)?thr:0));
    const thrUs=evalThrottleUs(thr01,profile.throttleMid,profile.throttleExpo,feel.throttleCap??100);
    thrDotX=36+thr01*308;
    thrDotY=111-((thrUs-1000)/1000)*92;
    const tDot=$('thrLiveDot');
    if(tDot){
      tDot.setAttribute('cx',thrDotX.toFixed(1));
      tDot.setAttribute('cy',thrDotY.toFixed(1));
    }
    const tRo=$('thrLiveReadout');
    if(tRo){
      const outPct=Math.round((thrUs-1000)/10);
      tRo.textContent='THR '+Math.round(thr01*100)+'% → OUT '+outPct+'% · '+thrUs+' µs';
    }
    ratesRafId=requestAnimationFrame(tick);
  }

  chart();
  updateZones();
  drawThrottleCurve();
  tick();
}

function tuning(pid,axis=0){
  if(pid)pidTuning(axis);
  else ratesTuning(axis);
}

let launching=false;
function launchControls(practice=false){
  return '<div class="line launchbar">'+(practice?'':'<button id="playGame" class="primary" data-action="launch">'+L('Launch PengVIn Launcher','Abrir Launcher de PengVIn')+'</button><button id="startPilot" data-action="start">'+L('Connect / restart pilot','Conectar o reiniciar piloto')+'</button>')+'<button id="stopPilot" data-action="stop">'+L('Stop pilot','Detener piloto')+'</button><span id="actionState" role="status"></span></div>';
}
async function launcher(action){
  if(launching||probeRunning)return;
  const msg=$('actionState');
  launching=true;
  const buttons=[...document.querySelectorAll('[data-action]')];
  buttons.forEach(b=>b.disabled=true);
  const headers={'X-FPVI-Client':'hangar'};
  msg.textContent=L('Please wait…','Un momento…');
  try{
    const d=Radio.list().find(p=>p.id===device?.id)||Radio.list()[0];
    // Without a press the browser does not show the controller yet: then all go, and the launcher knows
    // which one is plugged in.
    const own=(all)=>{const o=all&&typeof all==='object'?all:{};return d&&o[d.id]?{[d.id]:o[d.id]}:o};
    const payload={...profile,tunes:undefined,lang:es?'es':'en',devices:own(profile.devices),aux:own(profile.aux)};
    const r=await fetch('/launcher/'+action,{method:'POST',headers,body:action==='stop'?'':JSON.stringify(payload),signal:AbortSignal.timeout(3000)});
    if(!r.ok)throw Error();
    for(let i=0;i<100;i++){
      await new Promise(resolve=>setTimeout(resolve,200));
      const res=await fetch('/launcher',{headers,cache:'no-store',signal:AbortSignal.timeout(1500)});
      if(!res.ok)throw Error();
      const state=await res.json();
      if(state.busy)continue;
      if(!state.ok)throw Error();
      await pollMonitor();
      const fam=window.fpviFamily||'PengVIn';
      const readyMsg=action==='stop'
        ? L('Pilot stopped.','Piloto detenido.')
        : action==='launch' && fam==='PengVIn'
          ? L('PengVIn Launcher opened — click Play inside it, then press F7 in story mode.','Launcher de PengVIn abierto — pulsa Jugar en él y luego F7 en modo historia.')
          : action==='launch' && fam==='Vodka'
            ? L('Vodka Launcher opened — click Play inside it, then press '+camKey()+' in story mode.','Launcher de Vodka abierto — pulsa Jugar en él y luego '+camKey()+' en modo historia.')
            : is3D()
              ? L('Ready. Enter story mode, press '+camKey()+' and centre the throttle to arm.','Listo. Entra en modo historia, pulsa '+camKey()+' y centra el gas para armar.')
              : L('Ready. Enter story mode and press '+camKey()+'.','Listo. Entra en modo historia y pulsa '+camKey()+'.');
      msg.textContent=readyMsg;
      return;
    }
    throw Error();
  }catch{
    msg.textContent=L('Could not complete the action. Check the controller and local service.','No se pudo completar la acción. Revisa el mando y el servicio local.');
  }finally{launching=false;buttons.forEach(b=>b.disabled=b.dataset.ready==='no');pollMonitor()}
}
document.addEventListener('click',e=>{const b=e.target.closest('[data-action]');if(b)launcher(b.dataset.action)});
