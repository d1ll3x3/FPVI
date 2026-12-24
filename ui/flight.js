'use strict';
(()=>{
const cam=profile.camera??={fov:110,tilt:10,hud:true,cross:true};
const keys=new Set();
let session=0,active=false,gas=0,record=[],lastRecord=[],padKey;

window.endFlight=()=>{
  if(record.length>1)lastRecord=record.slice();
  session++;window.practicing=active=false;keys.clear();gas=0;
  renderBlackbox();
};
function pause(message){
  window.endFlight();
  if($('runstate')){$('runstate').textContent=message;$('run').textContent=L("Restart flight",'Reiniciar vuelo')}
}
window.addEventListener('blur',()=>{if(active)pause(L("Paused · Window inactive",'En pausa · Ventana inactiva'))});
window.addEventListener('keydown',e=>{
  if(!active)return;
  if(e.code==='Escape'){pause(L("Flight stopped",'Vuelo detenido'));return}
  if(e.code.startsWith('Arrow'))e.preventDefault();
  keys.add(e.code);
});
window.addEventListener('keyup',e=>keys.delete(e.code));

function input(dt){
  if(padKey){
    const d=Radio.list().find(p=>p.id===padKey&&p.index===device.index);
    const sample=d&&Radio.read(d.index);
    if(!sample)throw Error(L("Radio disconnected",'Emisora desconectada'));
    const map=profile.devices[padKey];
    if(!map||new Set(map.map(m=>m.axis)).size!==4)throw Error(L("Assign four different axes under Radio",'Asigna cuatro ejes distintos en Receptor'));
    const rc=map.map(m=>{
      const v=sample.axes[m.axis];
      if(!Number.isFinite(v))throw Error(L("Missing radio axis",'Falta un eje en Receptor'));
      const ctr=Number.isFinite(m.center)?m.center:(m.min+m.max)/2;
      return Radio.normalize(v,m.min,ctr,m.max,m.invert,m.deadband??0);
    });
    rc[3]=(rc[3]+1)/2;return rc;
  }
  const axis=(a,b)=>Number(keys.has(a))-Number(keys.has(b));
  gas=Math.min(1,Math.max(0,gas+dt*.35*axis('KeyW','KeyS')));
  return [.32*axis('ArrowRight','ArrowLeft'),.32*axis('ArrowUp','ArrowDown'),.32*axis('KeyD','KeyA'),gas];
}

async function post(path,data){
  const isJson=!Array.isArray(data)&&data&&typeof data==='object';
  const r=await fetch('/'+path,{
    method:'POST',
    headers:isJson?{'Content-Type':'application/json','X-FPVI-Client':'practice'}:{'X-FPVI-Client':'practice'},
    body:isJson?JSON.stringify(data):data.join(' '),
    signal:AbortSignal.timeout(1500)
  });
  if(r.status===409)throw Error(L("Stop the game pilot before practice",'Detén el piloto antes de iniciar la práctica'));
  if(!r.ok)throw Error(L("Flight error at ",'Error del núcleo en ')+path+' ('+r.status+')');
  return r.json();
}

async function run(){
  if(active){pause(L("Flight stopped",'Vuelo detenido'));return}
  const id=++session;window.practicing=active=true;record=[];
  const mode=profile.flightMode||0,reverse=is3D(mode),modeButtons=[...document.querySelectorAll('[data-mode]')];
  gas=reverse?.5:0;modeButtons.forEach(b=>b.disabled=true);
  padKey=$('source').value==='radio'?device?.id:null;
  $('run').textContent=L("Stop",'Detener');
  try{
    if(!padKey&&$('source').value==='radio')throw Error(L("Select a device under Radio",'Selecciona el dispositivo en Receptor'));
    const throttle=input(0)[3];
    if(reverse&&Math.abs(throttle-.5)>.05)throw Error(L("Centre the throttle before arming",'Centra el gas antes de armar'));
    if(!reverse&&throttle>.06)throw Error(L("Lower throttle before arming",'Baja el gas antes de armar'));
    await post('craft',craftValues());
    if(id!==session)return;
    await post('profile',[...profile.pid.flatMap(row=>row.slice(0,3)),...profile.rates.flat(),Number(!!profile.doubleRotation),...(profile.tuned?profile.pid.flatMap(row=>row.slice(3,5)):[])]);
    if(id!==session)return;
    if(mode)await post('mode',[mode]);
    if(id!==session)return;
    if(typeof buildLivePayload==='function'){
      try{await post('live',buildLivePayload());}catch{}
      if(id!==session)return;
    }
    let prev=performance.now(),carry=0,first=true,lastReadout=-Infinity;
    while(session===id){
      await new Promise(requestAnimationFrame);
      if(session!==id)return;
      const t=performance.now(),dt=Math.min(.1,(t-prev)/1000);prev=t;
      carry+=dt*400;const ticks=Math.floor(carry);carry-=ticks;
      if(!ticks)continue;
      const rc=input(dt), state=await post('step',[ticks,...rc,+first]);first=false;
      if(session!==id)return;
      draw(state,rc[3],rc);
      if(record.length<72000)record.push([state.time,...rc,...state.position,...state.velocity,...state.quaternion,...state.rpm,state.voltage,state.current]);
      if(t-lastReadout<100)continue;
      lastReadout=t;
      $('runstate').textContent=modeNames[mode].toUpperCase()+'  /  '+['BF','ACTUAL','QUICK','KISS','RACE'][profile.rateType|0]+'  /  '+state.time.toFixed(2)+' s  ·  '+state.rpm.map(Math.round).join(' / ')+' RPM'+((profile.wind?.speed||0)>0?'  ·  '+Number(profile.wind.speed).toFixed(1)+' m/s':'');
    }
  }catch(e){if(session===id)pause(e.message)}
  finally{if(!active)modeButtons.forEach(b=>b.disabled=false)}
}

function drawPlot(canvas,data,series,minVal,maxVal){
  if(!canvas)return;
  const ctx=canvas.getContext('2d');
  const w=canvas.width,h=canvas.height;
  ctx.clearRect(0,0,w,h);
  ctx.fillStyle=cssColour('bg');
  ctx.fillRect(0,0,w,h);
  ctx.strokeStyle=cssColour('line');
  ctx.lineWidth=1;
  for(let i=0;i<=4;i++){
    const y=10+(h-22)*(i/4);
    ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();
  }
  if(!data.length){
    ctx.fillStyle=cssColour('dim');
    ctx.font='12px system-ui';
    ctx.fillText(L('Fly a practice run to populate blackbox traces.','Haz un vuelo de práctica para ver las curvas.'),16,h*0.5);
    return;
  }
  const span=Math.max(1e-6,maxVal-minVal);
  const step=Math.max(1,Math.floor(data.length/w));
  series.forEach(([idx,color])=>{
    ctx.strokeStyle=color;
    ctx.lineWidth=1.8;
    ctx.beginPath();
    let first=true;
    for(let i=0;i<data.length;i+=step){
      const x=(i/Math.max(1,data.length-1))*w;
      const y=h-12-((data[i][idx]-minVal)/span)*(h-22);
      if(first){ctx.moveTo(x,y);first=false;}else ctx.lineTo(x,y);
    }
    ctx.stroke();
  });
}

function renderBlackbox(){
  const stats=$('bbStats');
  const data=lastRecord.length?lastRecord:record;
  if(stats){
    const dur=data.length?(data[data.length-1][0]-data[0][0]):0;
    let peakRpm=0,peakThr=0,maxAlt=0,maxSpd=0;
    for(const r of data){
      peakThr=Math.max(peakThr,r[4]*100);
      maxAlt=Math.max(maxAlt,r[6]);
      maxSpd=Math.max(maxSpd,Math.hypot(r[8],r[9],r[10])*3.6);
      peakRpm=Math.max(peakRpm,r[15],r[16],r[17],r[18]);
    }
    stats.innerHTML=[
      [L('Samples','Muestras'),data.length],
      [L('Duration','Duración'),dur.toFixed(1)+' s'],
      [L('Peak throttle','Gas máx.'),Math.round(peakThr)+'%'],
      [L('Peak RPM','RPM máx.'),Math.round(peakRpm)],
      [L('Top altitude','Alt. máx.'),maxAlt.toFixed(1)+' m'],
      [L('Top speed','Vel. máx.'),maxSpd.toFixed(1)+' km/h']
    ].map(([k,v])=>'<div>'+k+'<b>'+v+'</b></div>').join('');
  }
  drawPlot($('bbRcCanvas'),data,channelColors.map((c,i)=>[i+1,c]),-1,1);
  let rpmMax=30000;
  for(const r of data)rpmMax=Math.max(rpmMax,r[15],r[16],r[17],r[18]);
  drawPlot($('bbRpmCanvas'),data,channelColors.map((c,i)=>[i+15,c]),0,Math.ceil(rpmMax/5000)*5000);
}

function osdSettings(){
  if(typeof bfOsdPayload==='function')return bfOsdPayload(cam);
  return [Number(cam.hud),Number(cam.cross),...cam.positions.flat(),...(cam.layout?.length===32?cam.layout:[])];
}
async function publishOSD(){
  const result=$('osdStatus');
  try{
    await post('osd',osdSettings());
    if(result)result.textContent=L("OSD sent to bridge. Ready for game overlay.",'OSD enviado al puente. Listo para el juego.');
  }catch{
    if(result)result.textContent=L("Saved locally. The OSD service is unavailable.",'Ajustes locales guardados. El servidor aún no admite el OSD.');
  }
}
function cameraMenu(){hudStudio(cam,draw,publishOSD)}

window.flightTab=i=>{
  if(i===4)return cameraMenu();
  $('panel').innerHTML=launchControls(true)+
    L('<canvas id="screen" width="1280" height="720"></canvas><div class="line"><select id="source"><option value="keys">Keyboard</option><option value="radio">Radio / gamepad</option></select><button class="primary" id="run">Start flight</button><button id="full">Full screen</button><button id="log">Flight log CSV</button></div><p id="runstate">Practice course · Ground collisions only</p><small>W/S throttle · A/D yaw · Arrows roll and pitch · Esc stops flight. Each start resets the drone and applies your settings.</small>',
      '<canvas id="screen" width="1280" height="720"></canvas><div class="line"><select id="source"><option value="keys">Teclado</option><option value="radio">Emisora / mando</option></select><button class="primary" id="run">Iniciar vuelo</button><button id="full">Pantalla completa</button><button id="log">Telemetría CSV</button></div><p id="runstate">Circuito de prueba · Solo el suelo tiene colisión</p><small>W/S gas · A/D yaw · Flechas para roll y pitch · Esc detiene el vuelo. Cada inicio reinicia el dron y aplica el perfil.</small>')+
    '<details id="blackboxPanel" class="blackboxPanel">'+
      '<summary><b>'+L('Blackbox Flight Analyzer','Analizador Blackbox')+'</b> · <small>'+L('Roll / Pitch / Yaw / Throttle & Motor RPM 1–4','Roll / Pitch / Yaw / Gas y RPM Motores 1–4')+'</small></summary>'+
      '<div class="bbStats" id="bbStats"></div>'+
      '<div class="bbCharts">'+
        '<div class="bbCard"><div class="bbLegend"><span style="color:var(--roll)">Roll</span><span style="color:var(--pitch)">Pitch</span><span style="color:var(--yaw)">Yaw</span><span style="color:var(--throttle)">'+L('Throttle','Gas')+'</span></div><canvas id="bbRcCanvas" width="520" height="170"></canvas></div>'+
        '<div class="bbCard"><div class="bbLegend"><span style="color:var(--roll)">M1</span><span style="color:var(--pitch)">M2</span><span style="color:var(--yaw)">M3</span><span style="color:var(--throttle)">M4</span></div><canvas id="bbRpmCanvas" width="520" height="170"></canvas></div>'+
      '</div>'+
    '</details>';
  $('panel').prepend(modeSelector());
  if(is3D())$('panel').querySelector('small:last-of-type').insertAdjacentHTML('beforebegin','<p class="notice">'+L('3D: centre is neutral. W pushes up, S past the centre reverses the thrust.','3D: el centro es neutro. W empuja hacia arriba y S, pasado el centro, invierte el empuje.')+'</p>');
  if(device)$('source').value='radio';
  $('source').onchange=()=>pause(L("Input changed",'Entrada cambiada'));
  $('run').onclick=run;
  $('full').onclick=()=>$('screen').requestFullscreen();
  $('log').onclick=()=>download('FPVI-flight.csv',['time,roll,pitch,yaw,throttle,x,y,z,vx,vy,vz,qw,qx,qy,qz,rpm0,rpm1,rpm2,rpm3,V,A',...(record.length?record:lastRecord).map(row=>row.join(','))].join('\n'));
  $('blackboxPanel').ontoggle=()=>renderBlackbox();
  renderBlackbox();
  mountSection('recorderPanel',window.mountBlackbox);
  draw({position:[0,.03,0],quaternion:[1,0,0,0],velocity:[0,0,0],voltage:0,time:0},0);
};

function draw(s,throttle,rc=[0,0,0,throttle]){
  // Drawn in 1280 x 720 units on as many pixels as the screen gives it: shrinking a finished picture
  // would chew its small letters.
  const screen=$('screen'),wide=Math.max(320,Math.min(2560,Math.round((screen.clientWidth||1280)*devicePixelRatio)));
  if(screen.width!==wide){screen.width=wide;screen.height=Math.round(wide*9/16)}
  const c=screen.getContext('2d'),[w,x,y,z]=s.quaternion,[X,Y,Z]=s.position;
  c.setTransform(wide/1280,0,0,wide/1280,0,0);
  const f=640/Math.tan(cam.fov*Math.PI/360),a=cam.tilt*Math.PI/180,C=Math.cos(a),S=Math.sin(a);
  function view(i,j,k){
    i-=X;j-=Y+.06;k-=Z;
    const u=(1-2*y*y-2*z*z)*i+2*(x*y+w*z)*j+2*(x*z-w*y)*k;
    const v=2*(x*y-w*z)*i+(1-2*x*x-2*z*z)*j+2*(y*z+w*x)*k;
    const d=2*(x*z+w*y)*i+2*(y*z-w*x)*j+(1-2*x*x-2*y*y)*k;
    return [u,C*v-S*d,S*v+C*d];
  }
  function line(p,q,color,width=2){
    if(p[2]<.05&&q[2]<.05)return;
    if(q[2]<.05)[p,q]=[q,p];
    if(p[2]<.05)p=p.map((v,i)=>v+(q[i]-v)*(.05-p[2])/(q[2]-p[2]));
    if(color)c.beginPath();
    c.moveTo(640+f*p[0]/p[2],360-f*p[1]/p[2]);c.lineTo(640+f*q[0]/q[2],360-f*q[1]/q[2]);
    if(color){c.strokeStyle=color;c.lineWidth=width;c.stroke()}
  }
  if(!c.sky){
    const sky=c.sky=c.createLinearGradient(0,0,0,720);
    sky.addColorStop(0,'#22303c');sky.addColorStop(.55,'#64798a');sky.addColorStop(1,'#c7ad93');
  }
  c.fillStyle=c.sky;c.fillRect(0,0,1280,720);
  const up=view(X,Y+1,Z);
  c.save();c.translate(640,360);c.rotate(Math.atan2(up[0],up[1]));
  const h=f*up[2]/Math.max(.00001,Math.hypot(up[0],up[1]));
  if(h>-900&&h<1000){c.fillStyle='#efe2cb';c.beginPath();c.arc(335,h-36,90,0,Math.PI*2);c.fill()}
  c.fillStyle='#23282a';c.fillRect(-900,Math.max(-900,h),1800,2000);c.restore();
  const bx=Math.floor(X/4)*4,bz=Math.floor(Z/4)*4;
  c.beginPath();
  for(let n=-140;n<=140;n+=4){
    line(view(bx+n,0,bz-140),view(bx+n,0,bz+140));
    line(view(bx-140,0,bz+n),view(bx+140,0,bz+n));
  }
  c.strokeStyle='#465054';c.lineWidth=1;c.stroke();
  for(let n=10;n>=1;n--){
    const d=n*12,l=n<3?0:Math.sin(n)*6;
    const pts=[[-2,0],[-2,4],[2,4],[2,0]].map(([u,v])=>view(l+u,v,d));
    for(let k=1;k<4;k++)line(pts[k-1],pts[k],n%2?'#ff9b5e':'#eceef0',Math.min(50,Math.max(1,80/Math.max(1,pts[k][2]))));
  }
  drawOSD(c,s,throttle,rc,cam);
}
})();
