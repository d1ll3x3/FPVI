'use strict';
// Flight recorder: list, plot and export. Loaded before menu.js: use its globals (profile, persist, show, $) only inside functions.
(()=>{
const [ROLL,PITCH,YAW,GAS]=channelColors,GYRO=cssColour('text'),SETPOINT=cssColour('accent');
const MOTORS=channelColors;
const BLOCK=32;       // steps per entry of the min/max index
const MIN_STEPS=20;   // deepest zoom
const HEIGHT=112;     // css px of each plot

// Signs are Betaflight's, except the yaw stick, which is shown as the pilot moves it.
// scale turns a logged number into the unit of the plot.
const PLOTS=[
  {title:()=>L('Roll · right +','Roll · derecha +'),unit:'°/s',series:[['setpoint',0,SETPOINT,()=>'Setpoint'],['gyroADC',0,GYRO,()=>'Gyro']]},
  {title:()=>L('Pitch · nose down +','Pitch · morro abajo +'),unit:'°/s',series:[['setpoint',1,SETPOINT,()=>'Setpoint'],['gyroADC',1,GYRO,()=>'Gyro']]},
  {title:()=>L('Yaw · nose left +','Yaw · morro a la izquierda +'),unit:'°/s',series:[['setpoint',2,SETPOINT,()=>'Setpoint'],['gyroADC',2,GYRO,()=>'Gyro']]},
  {title:()=>L('Motors','Motores'),unit:'%',min:0,max:100,scale:v=>(v-48)/19.99,series:[
    ['motor',0,MOTORS[0],()=>L('1 rear right','1 tras. der.')],['motor',1,MOTORS[1],()=>L('2 front right','2 del. der.')],
    ['motor',2,MOTORS[2],()=>L('3 rear left','3 tras. izq.')],['motor',3,MOTORS[3],()=>L('4 front left','4 del. izq.')]]},
  {title:()=>L('Sticks','Palancas'),unit:'%',min:-100,max:100,scale:v=>v/5,series:[
    ['rcCommand',0,ROLL,()=>'Roll'],['rcCommand',1,PITCH,()=>'Pitch'],['rcCommand',2,YAW,()=>'Yaw',-1]]},
  {title:()=>L('Throttle · after the curve','Gas · tras la curva'),unit:'%',min:0,max:100,scale:v=>(v-1000)/10,series:[['rcCommand',3,GAS,()=>L('Throttle','Gas')]]}
];

const clock=(s,digits=0)=>{
  const whole=Math.floor(s/60),rest=(s-whole*60).toFixed(digits);
  return whole+':'+(+rest<10?'0':'')+rest;
};
const node=(tag,className,text)=>{
  const e=document.createElement(tag);
  if(className)e.className=className;
  if(text!==undefined)e.textContent=text;
  return e;
};

// Reads the records of /blackbox/<id>.bin where the list says each field is.
function openFlight(buffer,layout,rate){
  const stride=layout.sampleBytes,steps=Math.floor(buffer.byteLength/stride);
  const views={i16:new Int16Array(buffer,0,steps*stride/2),u16:new Uint16Array(buffer,0,steps*stride/2),
    i32:new Int32Array(buffer,0,steps*stride/4),u8:new Uint8Array(buffer,0,steps*stride)};
  const size={i16:2,u16:2,i32:4,u8:1};
  const field=(name,index=0)=>{
    const [offset,type]=layout.fields[name];
    const data=views[type],step=stride/size[type],at=offset/size[type]+index;
    return {data,step,at,get:i=>data[i*step+at]};
  };
  const flight={steps,rate,field,plots:[]};
  for(const plot of PLOTS){
    let peak=0;
    const series=plot.series.map(([name,index,color,label,sign=1])=>{
      const f=field(name,index),blocks=Math.ceil(steps/BLOCK);
      const low=new Int16Array(blocks),high=new Int16Array(blocks);
      for(let b=0,i=0;b<blocks;b++){
        let lo=32767,hi=-32768;
        for(const end=Math.min(steps,i+BLOCK);i<end;i++){
          const v=f.data[i*f.step+f.at];
          if(v<lo)lo=v;
          if(v>hi)hi=v;
        }
        low[b]=lo;high[b]=hi;peak=Math.max(peak,hi,-lo);
      }
      return {f,low,high,color,label,sign};
    });
    const nice=Math.max(50,Math.ceil(peak/(peak>400?200:50))*(peak>400?200:50));
    flight.plots.push({series,scale:plot.scale||(v=>v),min:plot.min??-nice,max:plot.max??nice});
  }
  return flight;
}

// Lowest and highest logged value of steps [from, to).
function range(s,from,to,out){
  const {data,step,at}=s.f;
  let lo=32767,hi=-32768,i=from;
  const raw=end=>{for(;i<end;i++){const v=data[i*step+at];if(v<lo)lo=v;if(v>hi)hi=v}};
  const first=Math.ceil(from/BLOCK),last=Math.floor(to/BLOCK);
  if(last>first){
    raw(first*BLOCK);
    for(let b=first;b<last;b++){if(s.low[b]<lo)lo=s.low[b];if(s.high[b]>hi)hi=s.high[b]}
    i=last*BLOCK;
  }
  raw(to);
  out[0]=lo;out[1]=hi;
}

window.mountBlackbox=el=>{
  let list=null,shown=null,flight=null,from=0,to=0,cursor=-1,painting=0,loading=0;
  el.replaceChildren();
  el.className='flightRecorder';
  const head=node('div','frHead');
  const title=node('div');
  title.append(node('h3','',L('Flight recorder','Caja negra')),
    node('p','',L('Every flight since the bridge started, step by step: in the game or in practice. It lives in memory, so download what you want to keep.',
      'Todos los vuelos desde que arrancó el puente, paso a paso: en el juego o en práctica. Está en memoria: descarga lo que quieras conservar.')));
  const memory=node('small','frMemory');
  head.append(title,memory);
  const message=node('p','frMessage');message.setAttribute('role','status');
  const table=node('div','frList');
  const viewer=node('div','frViewer');viewer.hidden=true;
  el.append(head,message,table,viewer);

  // ---- Viewer
  const bar=node('div','frBar'),name=node('b','frName'),window_=node('span','frWindow');
  const button=(text,label,action)=>{
    const b=node('button','',text);b.type='button';b.title=label;b.setAttribute('aria-label',label);b.onclick=action;return b;
  };
  const tools=node('div','seg');
  tools.append(button('−',L('Zoom out','Alejar'),()=>zoom(2)),button('+',L('Zoom in','Acercar'),()=>zoom(.5)),
    button(L('Whole flight','Vuelo entero'),L('Whole flight','Vuelo entero'),()=>view(0,flight.steps)));
  bar.append(name,window_,tools);
  const overview=node('canvas','frOverview');
  const state=node('div','frState');
  const stack=node('div','frStack');stack.tabIndex=0;
  stack.setAttribute('role','group');
  stack.setAttribute('aria-label',L('Flight plots. Arrow keys move the cursor, plus and minus zoom, 0 shows the whole flight.',
    'Gráficas del vuelo. Las flechas mueven el cursor, más y menos cambian el zoom, 0 muestra el vuelo entero.'));
  const line=node('i','frCursor'),area=node('i','frArea');line.hidden=area.hidden=true;
  const rows=PLOTS.map(plot=>{
    const row=node('div','frPlot'),legend=node('div','frLegend'),values=[];
    legend.append(node('b','',plot.title()));
    for(const [,,color,label] of plot.series){
      const item=node('span'),key=node('i'),value=node('output','','–');
      key.style.background=color;
      item.append(key,label()+' ',value);legend.append(item);values.push(value);
    }
    legend.append(node('small','',plot.unit));
    const canvas=node('canvas');
    row.append(legend,canvas);stack.append(row);
    return {canvas,values,plot};
  });
  const axis=node('canvas','frAxis');
  stack.append(axis,line,area);
  viewer.append(bar,overview,state,stack,node('small','frHint',
    L('Drag across the plots to zoom in · Ctrl + wheel zooms · Shift + drag moves · double click: whole flight',
      'Arrastra sobre las gráficas para ampliar · Ctrl + rueda: zoom · Mayús + arrastrar: mover · doble clic: vuelo entero')));

  function context(canvas,height){
    const ratio=window.devicePixelRatio||1,w=canvas.clientWidth;
    const W=Math.max(1,Math.round(w*ratio)),H=Math.round(height*ratio);
    if(canvas.width!==W||canvas.height!==H){canvas.width=W;canvas.height=H}
    const c=canvas.getContext('2d');
    c.setTransform(ratio,0,0,ratio,0,0);c.clearRect(0,0,w,height);
    return [c,w];
  }
  // One envelope per pixel column, or the steps themselves once they are far enough apart.
  function trace(c,w,h,s,plot,a,b){
    const pad=4,k=(h-2*pad)/(plot.max-plot.min),y=v=>h-pad-(plot.scale(v)*s.sign-plot.min)*k;
    const steps=b-a,x=w/steps;
    c.beginPath();c.strokeStyle=s.color;c.lineWidth=1.4;c.lineJoin='round';
    if(x>=.5){
      const last=Math.min(flight.steps-1,Math.ceil(b));
      for(let i=Math.max(0,Math.floor(a)),n=0;i<=last;i++,n++){
        const px=(i+.5-a)*x,py=y(s.f.get(i));
        n?c.lineTo(px,py):c.moveTo(px,py);
      }
    }else{
      const out=[0,0];let before=0;
      for(let px=0;px<w;px++){
        const i=Math.floor(a+px/x),end=Math.min(flight.steps,Math.max(i+1,Math.floor(a+(px+1)/x)));
        if(i>=end)break;
        range(s,i,end,out);
        const top=y(out[1]),bottom=y(out[0]);
        // Leave each column on the side nearest to where the previous one ended.
        const [one,two]=Math.abs(before-top)<Math.abs(before-bottom)?[top,bottom]:[bottom,top];
        px?c.lineTo(px+.5,one):c.moveTo(px+.5,one);
        c.lineTo(px+.5,two);before=two;
      }
    }
    c.stroke();
  }
  const ticks=()=>{  // seconds between vertical lines
    const span=(to-from)/flight.rate;
    return [.005,.01,.02,.05,.1,.2,.5,1,2,5,10,20,30,60,120,300,600].find(s=>span/s<=9)||1200;
  };
  function verticals(w,draw){
    const every=ticks(),first=Math.ceil(from/flight.rate/every);
    for(let n=first;n*every*flight.rate<=to;n++)draw((n*every*flight.rate-from)/(to-from)*w,n*every);
  }
  function paint(){
    painting=0;
    if(!flight||!el.isConnected||viewer.hidden||!stack.clientWidth)return;
    rows.forEach(({canvas},p)=>{
      const [c,w]=context(canvas,HEIGHT),plot=flight.plots[p];
      c.lineWidth=1;c.strokeStyle=cssColour('s2');c.beginPath();
      verticals(w,x=>{c.moveTo(Math.round(x)+.5,0);c.lineTo(Math.round(x)+.5,HEIGHT)});
      c.stroke();
      c.strokeStyle=cssColour('line');c.beginPath();
      const zero=Math.round(HEIGHT-4-(0-plot.min)/(plot.max-plot.min)*(HEIGHT-8))-.5;
      c.moveTo(0,zero);c.lineTo(w,zero);c.stroke();
      for(const s of plot.series)trace(c,w,HEIGHT,s,plot,from,to);
      c.font='600 11px system-ui';c.textAlign='left';
      for(const [text,y] of [[plot.max,12],[plot.min,HEIGHT-5]]){
        const wide=c.measureText(text).width;
        c.fillStyle=cssColour('bg')+'cc';c.fillRect(2,y-10,wide+6,13);
        c.fillStyle=cssColour('dim');c.fillText(text,5,y);
      }
    });
    {
      const [c,w]=context(axis,18);
      c.font='600 11px system-ui';c.fillStyle=cssColour('dim');c.textAlign='center';
      const every=ticks(),digits=every<.01?3:every<.1?2:every<1?1:0;
      verticals(w,(x,s)=>{if(x>16&&x<w-16)c.fillText(clock(s+first(),digits),x,12)});
    }
    {
      const [c,w]=context(overview,34),gas=flight.plots[5];
      trace(c,w,34,gas.series[0],gas,0,flight.steps);
      const a=from/flight.steps*w,b=Math.max(a+2,to/flight.steps*w);
      c.fillStyle=cssColour('bg')+'b0';c.fillRect(0,0,a,34);c.fillRect(b,0,w-b,34);
      c.strokeStyle=cssColour('dim');c.lineWidth=1;c.strokeRect(a+.5,.5,Math.max(1,b-a-1),33);
    }
    window_.textContent=clock(from/flight.rate+first(),2)+' – '+clock(to/flight.rate+first(),2);
    readout();
  }
  const first=()=>shown.firstSecond;
  const refresh=()=>{if(!painting)painting=requestAnimationFrame(paint)};
  function view(a,b){
    if(!flight)return;
    const span=Math.min(flight.steps,Math.max(Math.min(MIN_STEPS,flight.steps),b-a));
    from=Math.min(Math.max(0,a+(b-a-span)/2),flight.steps-span);to=from+span;
    refresh();
  }
  function zoom(factor,at=cursor>=from&&cursor<=to?cursor:(from+to)/2){
    view(at-(at-from)*factor,at+(to-at)*factor);
  }
  function readout(){
    const on=flight&&cursor>=from&&cursor<=to;
    line.hidden=!on;
    if(!on){
      rows.forEach(r=>r.values.forEach(v=>v.textContent='–'));
      state.textContent=L('Move the pointer over the plots to read the values.','Pasa el puntero por las gráficas para leer los valores.');
      return;
    }
    const i=Math.max(0,Math.min(flight.steps-1,Math.floor(cursor)));
    line.style.transform='translateX('+((i+.5-from)/(to-from)*stack.clientWidth)+'px)';
    rows.forEach((r,p)=>{
      const plot=flight.plots[p];
      r.values.forEach((v,n)=>{const s=plot.series[n];v.textContent=(plot.scale(s.f.get(i))*s.sign+0).toFixed(0)});
    });
    const at=(name,index)=>flight.field(name,index).get(i);
    const speed=Math.hypot(at('fpviVelocity',0),at('fpviVelocity',1),at('fpviVelocity',2))*.036;
    const rpm=[0,1,2,3].reduce((sum,m)=>sum+at('eRPM',m),0)/4*200/list.motorPoles;
    state.textContent=[clock(i/flight.rate+first(),3),(at('vbatLatest')/100).toFixed(2)+' V',(at('amperageLatest')/100).toFixed(1)+' A',
      speed.toFixed(0)+' km/h',(at('baroAlt')/100).toFixed(1)+' m',Math.round(rpm/100)*100+' RPM',
      ['ACRO','ANGLE','HORIZON','3D'][at('mode')]].join('  ·  ');
  }

  const stepAt=e=>{
    const box=stack.getBoundingClientRect();
    return from+Math.min(1,Math.max(0,(e.clientX-box.left)/box.width))*(to-from);
  };
  let drag=null;
  stack.onpointerdown=e=>{
    if(!flight||e.button)return;
    stack.setPointerCapture(e.pointerId);
    drag={x:e.clientX,step:stepAt(e),pan:e.shiftKey,from,to};
  };
  stack.onpointermove=e=>{
    if(!flight)return;
    if(drag?.pan){
      const by=(drag.x-e.clientX)/stack.clientWidth*(drag.to-drag.from);
      return view(drag.from+by,drag.to+by);
    }
    cursor=stepAt(e);
    if(drag&&Math.abs(e.clientX-drag.x)>4){
      const box=stack.getBoundingClientRect(),clamp=x=>Math.min(box.width,Math.max(0,x-box.left));
      const a=clamp(Math.min(e.clientX,drag.x)),b=clamp(Math.max(e.clientX,drag.x));
      area.hidden=false;area.style.left=a+'px';area.style.width=(b-a)+'px';
    }
    readout();
  };
  stack.onpointerup=e=>{
    if(drag&&!drag.pan&&Math.abs(e.clientX-drag.x)>4){const end=stepAt(e);view(Math.min(drag.step,end),Math.max(drag.step,end))}
    drag=null;area.hidden=true;
  };
  stack.onpointercancel=()=>{drag=null;area.hidden=true};
  stack.onpointerleave=()=>{if(!drag){cursor=-1;readout()}};
  stack.ondblclick=()=>view(0,flight.steps);
  stack.addEventListener('wheel',e=>{
    if(!flight||!e.ctrlKey)return;  // a pinch on a touchpad arrives like this too
    e.preventDefault();cursor=stepAt(e);zoom(Math.exp(Math.max(-60,Math.min(60,e.deltaY))/150));
  },{passive:false});
  stack.onkeydown=e=>{
    if(!flight||e.altKey||e.ctrlKey||e.metaKey)return;
    const jump=Math.max(1,(to-from)/(e.shiftKey?10:100));
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
      if(cursor<0)cursor=(from+to)/2;
      cursor=Math.min(flight.steps-1,Math.max(0,cursor+(e.key==='ArrowLeft'?-jump:jump)));
      if(cursor<from)view(cursor,cursor+to-from);else if(cursor>to)view(cursor-(to-from),cursor);
      readout();
    }else if(e.key==='+'||e.key==='=')zoom(.5);
    else if(e.key==='-')zoom(2);
    else if(e.key==='0')view(0,flight.steps);
    else return;
    e.preventDefault();e.stopPropagation();
  };
  const jumpTo=e=>{
    const box=overview.getBoundingClientRect(),at=(e.clientX-box.left)/box.width*flight.steps,half=(to-from)/2;
    view(at-half,at+half);
  };
  overview.onpointerdown=e=>{if(flight){overview.setPointerCapture(e.pointerId);jumpTo(e)}};
  overview.onpointermove=e=>{if(flight&&e.buttons)jumpTo(e)};
  new ResizeObserver(refresh).observe(stack);

  async function load(f){
    const ticket=++loading;
    message.textContent=L('Loading flight ','Cargando el vuelo ')+f.id+'…';
    try{
      const r=await fetch('/blackbox/'+f.id+'.bin');
      if(!r.ok)throw Error((await r.json().catch(()=>({}))).error||r.status);
      const data=await r.arrayBuffer();
      if(ticket!==loading||!el.isConnected)return;
      const next=openFlight(data,list,f.rate);
      if(!next.steps)throw Error('0');
      const keep=shown?.id===f.id&&flight&&to-from<flight.steps;
      flight=next;shown={id:f.id,firstSecond:Math.max(0,f.firstSecond||0)};
      viewer.hidden=false;name.textContent=L('Flight ','Vuelo ')+f.id;
      cursor=-1;message.textContent='';
      keep?view(from,to):view(0,flight.steps);
      render();
    }catch{
      if(ticket===loading)message.textContent=L('This flight could not be read. It may have left the memory.','No se ha podido leer este vuelo. Puede que ya no esté en memoria.');
    }
  }

  // ---- List
  function render(){
    const signature=JSON.stringify([list.flights,shown?.id]);
    if(render.last===signature)return;
    render.last=signature;
    const minutes=list.maxSamples/((list.flights[0]?.rate)||400)/60;
    memory.textContent=L('Memory ','Memoria ')+Math.round(list.usedSamples/list.maxSamples*100)+' % · '+
      L('room for about ','caben unos ')+Math.round(minutes)+' min';
    if(!list.flights.length){
      table.replaceChildren(node('p','frEmpty',L('No flights yet. Arm and fly for two seconds or more, in the game or here in practice.',
        'Aún no hay vuelos. Arma y vuela dos segundos o más, en el juego o aquí en práctica.')));
      return;
    }
    const focused=table.contains(document.activeElement)?document.activeElement.dataset.key:null;
    const grid=node('table'),top=node('tr');
    for(const text of [L('Flight','Vuelo'),L('Start','Inicio'),L('Duration','Duración'),L('Samples','Muestras'),L('Top speed','Vel. máx.'),L('Download','Descargar')])top.append(node('th','',text));
    grid.append(node('thead'),node('tbody'));grid.tHead.append(top);
    for(const f of list.flights){
      const row=node('tr',shown?.id===f.id&&!viewer.hidden?'on':'');
      const cell=(...what)=>{const td=node('td');td.append(...what);row.append(td)};
      const open=button(L('View ','Ver ')+f.id,L('Plot flight ','Ver las gráficas del vuelo ')+f.id,()=>load(f));
      open.dataset.key='view'+f.id;open.setAttribute('aria-pressed',row.className==='on');
      cell(open);
      cell(new Date(f.start).toLocaleTimeString(es?'es':'en-GB'));
      const length=node('span','',clock(f.duration,1));
      cell(length);
      if(f.recording)length.after(node('em','rec',L('recording','grabando')));
      if(f.truncated)length.after(node('em','',L('last part','parte final')));
      if(f.retuned)length.after(node('em','',L('tuned in flight','ajustado en vuelo')));
      cell(f.samples.toLocaleString(es?'es':'en-GB')+' · '+f.rate+' Hz');
      cell((f.topSpeed*3.6).toFixed(0)+' km/h');
      const stamp=new Date(f.start-new Date(f.start).getTimezoneOffset()*6e4).toISOString().slice(0,19).replace('T','_').replaceAll(':','-');
      cell(...[['csv','CSV',L('Same columns as blackbox_decode','Las mismas columnas que blackbox_decode')],
        ['bbl','BBL',L('Binary log for Betaflight Blackbox Explorer','Registro binario para Betaflight Blackbox Explorer')],
        ['headers.csv',L('Settings','Ajustes'),L('PIDs, rates and looptime of this flight','PID, rates y looptime de este vuelo')]].map(([ext,text,tip])=>{
        const a=node('a','frGet',text);
        a.href='/blackbox/'+f.id+'.'+ext;a.download='FPVI_'+stamp+'.'+ext;a.title=tip;a.dataset.key=ext+f.id;
        return a;
      }));
      grid.tBodies[0].append(row);
    }
    table.replaceChildren(grid);
    if(focused)table.querySelector('[data-key="'+focused+'"]')?.focus();
  }
  async function poll(){
    if(!el.isConnected)return;
    try{
      if(!document.hidden||!list){
        const r=await fetch('/blackbox');
        if(!r.ok)throw Error(r.status);
        list=await r.json();
        for(const f of list.flights)f.firstSecond=f.truncated?f.flown-f.duration:0;
        if(!el.isConnected)return;
        if(message.dataset.offline){message.textContent='';delete message.dataset.offline}
        render();
        const now=shown&&list.flights.find(f=>f.id===shown.id);
        if(now&&!now.recording&&now.samples!==flight.steps)load(now);  // it has landed since: show it whole
      }
    }catch{
      message.dataset.offline='1';
      message.textContent=L('The bridge does not answer.','El puente no responde.');
    }
    setTimeout(poll,1500);
  }
  readout();
  poll();
};
})();
