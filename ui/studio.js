'use strict';
// Local installations. The launcher accepts opaque IDs only.
// Key that toggles the camera in game. PengVIn binds F7 itself; Vodka and LARP use F5-F10 for their
// own hotkeys (F7 is first person), so FPVI there uses one of the free keys.
const FREE_KEYS=['F1','F2','F3','F4','F11','F12'];
function camKey(){return window.fpviFamily&&window.fpviFamily!=='PengVIn'?(FREE_KEYS.includes(profile.cameraKey)?profile.cameraKey:'F4'):'F7'}
function buildPicker(){
 const parent=$('missionLeft')||$('panel');
 if(!parent)return;
 parent.querySelectorAll('.installations').forEach(el=>el.remove());
 const holder=document.createElement('section');
 holder.className='installations';
 holder.innerHTML=
  '<div class="line buildHead">'+
   '<div><h3>'+L('Installed builds','Builds instaladas')+'</h3></div>'+
   '<button id="scan" type="button">'+L('Scan again','Volver a buscar')+'</button>'+
  '</div>'+
  '<div class="famPills" id="famPills" hidden></div>'+
  '<div class="buildSelectRow">'+
   '<select id="buildSelect" aria-label="'+L('Select build','Seleccionar build')+'"></select>'+
  '</div>'+
  '<div class="buildMetaRow">'+
   '<span class="buildDot" id="buildDot"></span>'+
   '<small role="status" class="buildPath"></small>'+
   '<span class="camKeyInline" id="camKeyInline"></span>'+
  '</div>'+
  '<div class="dashCustomPaths" id="studioCustomPaths"></div>';
 parent.prepend(holder);
 const select=$('buildSelect'),pills=$('famPills'),dot=$('buildDot'),status=holder.querySelector('small.buildPath'),keyInline=$('camKeyInline'),play=$('playGame'),scan=$('scan');
 const reasons={
  unsafe_permissions:L('Check file permissions','Revisa los permisos'),
  not_executable:L('Not executable','Sin permiso de ejecución'),
  launcher_missing:L('Launcher missing','Falta el lanzador'),
  no_mod_support:L('No mod support detected','Sin soporte de mods detectado'),
  unreadable:L('File unavailable','Archivo inaccesible'),
  not_a_binary:L('Not a valid program','No es un programa válido'),
  host_missing:L('Build the FPVI host and plug-in first','Compila antes el anfitrión y el plugin de FPVI'),
  plugin_missing:L('Needs the FPVI plug-in','Falta el plugin FPVI'),
  launch_unverified:L('Not verified in game yet','Aún sin verificar en el juego'),
  no_fpvi_plugin:L('FPVI does not support it yet','FPVI aún no es compatible')
 };
 const why=b=>reasons[b.reason]||(/vise/i.test(b.reason)?L('Requires VISE for Windows','Requiere VISE para Windows'):/plugin|asi/i.test(b.reason)?L('Needs the FPVI plug-in','Falta el plugin FPVI'):L('FPVI compatibility unavailable','Compatibilidad FPVI no confirmada'));
 const renderCamKey=fam=>{
  keyInline.replaceChildren();
  if(!fam)return;
  if(fam==='PengVIn'){
   const badge=document.createElement('span');
   badge.className='camKeyBadge';
   badge.textContent=L('CAM ','CÁM ')+'F7';
   badge.title=L('PengVIn binds F7 automatically.','PengVIn usa F7 automáticamente.');
   keyInline.append(badge);
   return;
  }
  const wrap=document.createElement('label');
  wrap.className='camKeySelWrap';
  wrap.title=L('F5–F10 are used by Vodka (F7 is first person).','F5–F10 los usa Vodka (F7 es la primera persona).');
  const lbl=document.createElement('span');
  lbl.textContent=L('Key','Tecla');
  const keySel=document.createElement('select');
  keySel.id='buildCamKey';
  FREE_KEYS.forEach(k=>keySel.append(new Option(k,k)));
  keySel.value=camKey();
  if(profile.cameraKey!==keySel.value){profile.cameraKey=keySel.value;persist()}
  keySel.onchange=()=>{profile.cameraKey=keySel.value;persist()};
  wrap.append(lbl,keySel);
  keyInline.append(wrap);
 };
 let currentBuilds=[];
 function choose(id,save){
  const available=currentBuilds.filter(b=>b.compatible);
  const chosen=available.find(b=>b.id===id);
  if(chosen)select.value=chosen.id;
  if(play){
   play.dataset.ready=chosen?'yes':'no';
   play.disabled=!chosen||launching;
   play.textContent=(window.launchButtonLabel?window.launchButtonLabel(chosen?.family):L('Launch ','Iniciar ')+(chosen?.family||'PengVIn'));
  }
  window.fpviFamily=chosen?.family;
  renderCamKey(chosen?.family);
  dot.className='buildDot '+(chosen?'ok':'warn');
  if(chosen){
   status.textContent=chosen.path;
   status.title=chosen.path;
   if(save){profile.buildId=id;persist()}
  }else{
   status.textContent=available.length?L('Select an available build.','Elige una build disponible.'):L('No compatible builds found.','No hay builds compatibles.');
   status.title='';
  }
 }
 select.onchange=()=>choose(select.value,true);
 async function find(refresh){
  scan.disabled=true;
  if(play){play.disabled=true;play.dataset.ready='no'}
  dot.className='buildDot';
  status.textContent=L('Looking for local installations…','Buscando instalaciones locales…');
  status.title='';
  select.replaceChildren(new Option(L('Scanning…','Buscando…'),''));
  select.disabled=true;
  pills.hidden=true;
  pills.replaceChildren();
  try{
   let data;
   for(let i=0;i<80;i++){
    const response=await fetch('/launcher/builds',{method:i===0&&refresh?'POST':'GET',headers:{'X-FPVI-Client':'hangar'},cache:'no-store',signal:AbortSignal.timeout(2500)});
    if(!response.ok)throw Error();
    data=await response.json();
    if(!data.busy)break;
    await new Promise(resolve=>setTimeout(resolve,220));
    if(!holder.isConnected)return;
   }
   if(!Array.isArray(data?.builds))throw Error();
   const builds=currentBuilds=data.builds;
   const available=builds.filter(b=>b.compatible);
   const famOrder=['PengVIn','Vodka','LARP'];
   const counts={PengVIn:0,Vodka:0,LARP:0};
   const groups=new Map();
   builds.forEach(b=>{
    const f=b.family||'PengVIn';
    counts[f]=(counts[f]||0)+1;
    if(!groups.has(f))groups.set(f,[]);
    groups.get(f).push(b);
   });
   const pillFams=[...famOrder,...Object.keys(counts).filter(f=>!famOrder.includes(f))];
   pillFams.forEach(f=>{
    const n=counts[f]||0;
    const p=document.createElement('span');
    p.className='famPill'+(n>0?' has':'');
    p.innerHTML='<span>'+f+'</span><b>'+n+'</b>';
    pills.append(p);
   });
   pills.hidden=false;

   select.replaceChildren();
   const orderedFams=[...famOrder.filter(f=>groups.has(f)),...[...groups.keys()].filter(f=>!famOrder.includes(f))];
   if(!orderedFams.length){
    select.append(new Option(L('No builds found','Sin builds encontradas'),''));
    select.disabled=true;
   }else{
    orderedFams.forEach(f=>{
     const og=document.createElement('optgroup');
     og.label=f;
     groups.get(f).forEach(b=>{
      const lbl=b.compatible
       ? (b.label+(b.default?L(' (default)',' (predeterminada)'):''))
       : (b.label+' — '+why(b));
      const opt=new Option(lbl,b.id);
      opt.disabled=!b.compatible;
      opt.title=b.path||'';
      og.append(opt);
     });
     select.append(og);
    });
    select.disabled=available.length===0;
   }
   const automatic=available.find(b=>b.default)?.id;
   choose(profile.buildId||automatic||available[0]?.id,!profile.buildId&&!automatic);
   return builds;
  }catch{
   currentBuilds=[];
   select.replaceChildren(new Option(L('Scan unavailable','Búsqueda no disponible'),''));
   select.disabled=true;
   dot.className='buildDot warn';
   status.textContent=L('Build scan unavailable. Check the local service.','No se pudo buscar. Comprueba el servicio local.');
   keyInline.replaceChildren();
  }
  finally{scan.disabled=false}
 }
 scan.onclick=()=>find(true);
 if(window.mountCustomPathsUI)window.mountCustomPathsUI($('studioCustomPaths'),()=>find(true),b=>choose(b.id,true));
 find(false);
}
const modeNames=['Acro','Angle','Horizon','3D'];
function modeSelector(){
 const panel=document.createElement('div');panel.className='flightModes';
 const info=es?['Control de giro libre, sin autonivelado.','El dron se nivela al soltar los sticks.','Nivelación cerca del centro y acrobacias en los extremos.','Centro neutro. Sube para empuje normal y baja para invertirlo. Centra el gas para armar.']:['Direct rate control without self-levelling.','Release the sticks to return to level flight.','Self-levelling near centre, flips at full input.','Centre the throttle to arm. Push up for forward thrust or down for reverse thrust.'];
 const index=profile.flightMode||0;
 panel.innerHTML='<div class="kicker">'+L('Flight mode','Modo de vuelo')+'</div><div class="seg">'+modeNames.map((name,i)=>'<button data-mode="'+i+'" aria-pressed="'+(i===index)+'">'+name+'</button>').join('')+'</div><span></span>';
 panel.lastChild.textContent=info[index];
  panel.querySelectorAll('button').forEach(b=>b.onclick=()=>{
  if(window.practicing)return;
  profile.flightMode=+b.dataset.mode;persist();show(current);
 });
 return panel;
}
let inventory;
async function loadInventory(){
 return inventory??=await fetch('/catalog',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json()});
}
const groupTitles={frame:L('Frame','Chasis'),motor:L('Motors','Motores'),prop:L('Propellers','Hélices'),battery:L('Battery','Batería'),esc:'ESC'};
function partTitle(part){
 // Las etiquetas del catálogo son medidas en español; solo se traducen sus palabras.
 const words={'V/celda':'V/cell',palas:'blades','respuesta estándar':'standard response','respuesta ligera':'light response','respuesta micro':'micro response','respuesta lineal':'linear response','Micro reforzado':'Reinforced micro',inercia:'inertia'};
 return es?part.label:Object.entries(words).reduce((text,[a,b])=>text.replace(a,b),part.label);
}
// Size groups of the picker, by prop diameter in inches: upper limit, name, what they are.
const sizeGroups=[
 [1.45,'65 mm',L('Tiny whoops, 31 mm props','Tiny whoops, hélices de 31 mm')],
 [1.75,'75 mm',L('Whoops, 40 mm props','Whoops, hélices de 40 mm')],
 [2.25,'2″',L('Micro','Micro')],
 [2.75,'2.5″',L('Small ducted','Pequeños con aros')],
 [3.25,'3″',L('Toothpicks and cinewhoops','Toothpicks y cinewhoops')],
 [3.75,'3.5″',L('Light freestyle','Freestyle ligero')],
 [4.5,'4″',L('Light and efficient','Ligeros y eficientes')],
 [5.5,'5″',L('Freestyle, race and cinematic','Freestyle, carreras y cine')],
 [6.5,'6″',L('Cruisers','Cruceros')],
 [7.6,'7″',L('Long range','Largo alcance')],
 [9.4,'8″',L('Long range','Largo alcance')],
 [10.6,'10″',L('Lifters','Cargueros')],
 [11.6,'11″',L('Endurance','Autonomía')],
 [12.6,'12″',L('Endurance','Autonomía')],
 [99,'13″',L('Heavy lifters','Cargueros pesados')]
];
const sizeOf=x=>sizeGroups.findIndex(g=>x.craft.diameterIn<=g[0]);
// The craft from above: motors, props and ducts in their real places. The largest fills the box;
// the rest shrink with the square root of their size, so that a whoop is still a few pixels.
function craftIcon(x){
 const l=x.look,reach=Math.max(...l.motors.map(m=>Math.abs(m[0])),...l.motors.map(m=>Math.abs(m[2])))+l.propDiameter/2;
 const k=30*Math.sqrt(reach/377)/reach,p=v=>(v*k).toFixed(1),r=l.propDiameter/2;
 const [w,,h]=l.body;
 return '<svg class="quadIcon" viewBox="-32 -32 64 64" aria-hidden="true">'+
  l.motors.map(([a,,b])=>'<path d="M0 0L'+p(a)+' '+p(-b)+'"/>').join('')+
  l.motors.map(([a,,b])=>'<circle cx="'+p(a)+'" cy="'+p(-b)+'" r="'+p(r)+'"'+(l.ducted?' class="duct"':'')+'/>').join('')+
  '<rect x="'+p(-w/2)+'" y="'+p(-h/2)+'" width="'+p(w)+'" height="'+p(h)+'" rx="1.5"/></svg>';
}
const plain=t=>t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f″"]/g,'');
function pickCraft(models,m){
 const dialog=document.createElement('dialog');dialog.className='library';
 dialog.innerHTML='<div class="line"><h2>'+L('Choose a drone','Elige un dron')+'</h2><button aria-label="'+L('Close','Cerrar')+'">✕</button></div>'+
  '<div class="searchline"><input type="search" placeholder="'+L('Search: whoop, race, 6S, 250 g…','Buscar: whoop, carreras, 6S, 250 g…')+'"><select aria-label="'+L('Battery','Batería')+'"></select><small></small></div>'+
  '<div class="sizeBar" role="group" aria-label="'+L('Size','Tamaño')+'"></div><div class="models"></div>';
 $('panel').append(dialog);
 const input=dialog.querySelector('input'),filter=dialog.querySelector('select'),grid=dialog.querySelector('.models'),bar=dialog.querySelector('.sizeBar');
 filter.add(new Option(L('All batteries','Todas las baterías'),''));
 [...new Set(models.map(x=>x.craft.cells))].sort((a,b)=>a-b).forEach(n=>filter.add(new Option(n+'S',n)));
 const used=new Set(models.map(sizeOf));
 let size=-1;
 for(const [i,name] of [[-1,L('All sizes','Todos')],...sizeGroups.map((g,i)=>[i,g[1]]).filter(([i])=>used.has(i))]){
  const b=document.createElement('button');b.type='button';b.textContent=name;b.dataset.size=i;
  b.onclick=()=>{size=i;render()};bar.append(b);
 }
 const kg=g=>g<1000?g+' g':(g/1000).toFixed(g<10000&&g%1000?1:0).replace('.',es?',':'.')+' kg';
 function tile(x){
  const d=x.craft,b=document.createElement('button');
  b.className='modelTile'+(x.name?' sized':'');b.dataset.model=x.id;b.setAttribute('aria-pressed',String(x.id===m.id));
  b.innerHTML=(x.look?craftIcon(x):'<span class="quadIcon">✣</span>')+'<strong></strong>'+(x.name?'<em></em>':'')+'<span></span><small></small>';
  b.querySelector('strong').textContent=craftTitle(x);
  if(x.name){
   b.querySelector('em').textContent=x.use[es?1:0];
   b.querySelector('span:not(.quadIcon)').textContent=kg(d.massG)+' · '+d.cells+'S · '+L('thrust ','empuje ')+x.figures.tw.toFixed(1)+':1';
   b.querySelector('small').textContent=x.figures.topKmh+' km/h · '+Math.round(x.figures.minutes)+' min';
  }else{
   b.querySelector('span:not(.quadIcon)').textContent=d.diameterIn+'″ · '+d.cells+'S · '+kg(d.massG);
   b.querySelector('small').textContent=d.kv+' KV · '+d.capacityMah+' mAh';
   if(x.estimated)b.append(L('Estimated','Estimado'));
  }
  b.onclick=()=>{dialog.close();selectCraft(x.craft,x);workshop()};
  return b;
 }
 // Every word has to be in the text of the craft, in either language.
 const text=x=>{const d=x.craft,g=sizeGroups[sizeOf(x)];
  return ' '+plain([craftTitle(x),...(x.name||[]),...(x.use||[]),x.look?.kind,g[1],g[2],d.diameterIn+'in',d.diameterIn+' pulgadas inch',d.cells+'s',d.massG+'g',d.massG+' g',d.kv+'kv',d.kv+' kv',d.capacityMah+' mah'].join(' '))+' '};
 const texts=new Map(models.map(x=>[x,text(x)]));
 const render=()=>{
  grid.replaceChildren();let shown=0;
  const words=plain(input.value).split(/\s+/).filter(Boolean);
  // A number has to start a word: "5" must not find 1500 mAh.
  const hit=(t,w)=>/^\d/.test(w)?t.includes(' '+w):t.includes(w);
  sizeGroups.forEach((g,i)=>{
   if(size>=0&&size!==i)return;
   const list=models.filter(x=>sizeOf(x)===i&&(!filter.value||+filter.value===x.craft.cells)&&words.every(w=>hit(texts.get(x),w)));
   if(!list.length)return;
   const section=document.createElement('div');section.className='sizeGroup';section.dataset.size=i;
   section.innerHTML='<h3><b></b><span></span></h3><div class="tiles sizedTiles"></div><div class="tiles"></div>';
   section.querySelector('b').textContent=g[1];section.querySelector('span').textContent=g[2];
   const [named,older]=section.querySelectorAll('.tiles');
   for(const x of list)(x.name?named:older).append(tile(x));
   for(const box of [named,older])if(!box.children.length)box.remove();
   grid.append(section);shown+=list.length;
  });
  if(!shown)grid.innerHTML='<p>'+L('Nothing like that. Try a size, a use or a weight.','No hay nada así. Prueba con un tamaño, un uso o un peso.')+'</p>';
  dialog.querySelector('small').textContent=shown+' / '+models.length;
  for(const b of bar.children)b.setAttribute('aria-pressed',String(+b.dataset.size===size));
 };
 dialog.querySelector('button').onclick=()=>dialog.close();dialog.onclose=()=>dialog.remove();
 input.oninput=filter.onchange=render;render();dialog.showModal();
 const now=grid.querySelector('[aria-pressed=true]');
 if(now)now.scrollIntoView({block:'center'});
 input.focus({preventScroll:true});
}
async function inventoryPanel(){
 const panel=$('panel'),bench=panel.querySelector('.bench'),art=panel.querySelector('.blueprint');
 panel.prepend(modeSelector());
 if(!panel.querySelector('.garage')){
  const bar=document.createElement('div');bar.className='garage';
  bar.innerHTML='<div class="garageInfo"><div class="garageTitleRow"><h3 id="craftName">FPVI · 025</h3><span class="buildBadge">'+L('Custom build','Montaje propio')+'</span></div><div id="catalogState" role="status"></div></div><div class="garageActions"><button id="browse" type="button" class="primary" disabled>'+L('Change drone','Cambiar dron')+'</button></div>';
  panel.insertBefore(bar,bench);
 }
 const note=$('catalogState'),browse=$('browse');
 try{
  await loadInventory();
  if(!panel.contains(bench))return;
  const {models,groups}=inventory;
  const c=profile.craft;
  const m=models.find(x=>x.id===(c.modelId||25))||models[0];
  const parts=c.parts||m.parts;
  $('craftName').textContent=craftTitle(m);
  if($('craftUse'))$('craftUse').textContent=m.use?m.use[es?1:0]:'';
  note.textContent=models.length+L(' drones  /  ',' drones  /  ')+groups.reduce((sum,g)=>sum+g.items.length,0)+L(' parts',' piezas')+(m.estimated?L('  ·  Estimated geometry','  ·  Geometría estimada'):'');
  browse.disabled=false;
  browse.onclick=()=>pickCraft(models,m);
  if(window.refreshCraftStats)window.refreshCraftStats();
  catalogLimits({massG:m.craft.massG});
  for(const g of groups)catalogLimits(g.items.find(p=>p.id===parts[g.id])?.craft||{});
  const boxes=[...$('parts').children];
  const esc=document.createElement('section');esc.innerHTML='<div class="partHead"><b>05　ESC</b><small>'+L('Electronic speed controller','Variador electrónico')+'</small></div>';$('parts').append(esc);
  for(const g of groups){
   const box=({frame:boxes[0],battery:boxes[1],motor:boxes[2],prop:boxes[3],esc})[g.id];
   if(!box)continue;
   const field=document.createElement('select');field.className='part';field.dataset.part=g.id;
   field.setAttribute('aria-label',groupTitles[g.id]);
   const options=new Set(m.options[g.id]||[]);
   for(const compatible of [true,false]){
    const section=document.createElement('optgroup');section.label=compatible?L('For this drone','Para este dron'):L('Other components','Otros componentes');
    for(const p of g.items.filter(y=>options.has(y.id)===compatible))section.append(new Option(partTitle(p),p.id));
    if(section.children.length)field.append(section);
   }
   field.value=parts[g.id];
   field.onchange=()=>{
    const chosen=g.items.find(p=>p.id===+field.value);
    profile.craft={...c,...chosen.craft,modelId:m.id,parts:{...parts,[g.id]:chosen.id}};
    persist();workshop();
   };
   box.insertBefore(field,box.children[1]||null);
   if(!options.has(parts[g.id]))field.classList.add('alternate');
  }
  art.insertAdjacentHTML('beforeend','<small class="garageHint">'+L('Amber marks parts outside the stock set. Set total flying weight manually.','El ámbar marca piezas fuera del conjunto de serie. Ajusta el peso total manualmente.')+'</small>');
 }catch{note.textContent=L('Local catalogue unavailable. Manual tuning is available.','Catálogo no disponible. Puedes ajustar el dron manualmente.')}
}
function osdAttitude([w,x,y,z]){
 const deg=180/Math.PI,unit=v=>Math.min(1,Math.max(-1,v)),nose=2*(y*z-w*x),up=1-2*(x*x+z*z);
 let hx=2*(x*z+w*y),hz=1-2*(x*x+y*y);
 if(Math.hypot(hx,hz)<.05){const k=nose<0?1:-1;hx=k*2*(x*y-w*z);hz=k*2*(y*z+w*x)}
 return {heading:Math.atan2(hx,hz)*deg,tilt:Math.acos(unit(up))*deg,nose:Math.asin(unit(nose))*deg,bank:Math.atan2(-2*(x*y+w*z),up)*deg};
}
// === Clean-room 12x18 outlined bitmap OSD font & grid compositor ===
const BF_CELL_W=12,BF_CELL_H=18,BF_GLYPHS=224,BF_STYLES=4;
const BF_FONT_BASE_B64='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4ADgAOAA4ADgAGAAQABAAAAA4ADgAAAAAAAAAAAAAAAAALABsAGwAbABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2ADYANgA/AOwAbABsAH4B2ADYANgAwAAAAAAAAAAAABAAEAA8AFQA0ADwAPwAXgAWABYAFgD8AFAAEAAAAAAAAAAAAAAAAAAAAAAAIABQANAA5gBQAAwAWgAaAAwAAAAAAAAAAAAAAAAAAAA4ACQAYABgAHAAewDbAZ8BjgHOAP8AQAAAAAAAAAAAAAAAEAAQABAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAGAAYADAAMAAwADAAMAAwADAAGAAYAAwAAAAAAAAAAAAAACAAcAAwABgAGAAYABgAGAAYABgAMAAwACAAQAAAAAAAAAAAAAAAAAAQABYA/AB8AFYA0AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAQABAAPwH/AdAAEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4ADgAOAAwADAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8AHwAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOAA4ADgAAAAAAAAAAAAAAAAABgAGAAwADAAYABgAMAAwACAAYABAAMAAwAAAAAAAAAAAAAAAAAA4ACwARgDGANYA1gDGAMYAxgDsAHgAAAAAAAAAAAAAAAAAAAA4ABgAWAAYABgAGAAYABgAGAAYAD4AwAAAAAAAAAAAAAAAAAA4AEwAjgAOAA4AHAAYADgAMABgAP4AwAAAAAAAAAAAAAAAAAA8AE4AhgAMADgADAAGAAYABgAOALgAQAAAAAAAAAAAAAAAAAAcABwAPAA8AGwATADMAP4AzAAMAAwAAAAAAAAAAAAAAAAAAAA8AMAAwADAAPgAzACGAAYABgAMALgAQAAAAAAAAAAAAAAAAAA8ACAAQADAAPwA5gDGAMYAxgDmAHwAAAAAAAAAAAAAAAAAAAA+AM4ADgAMABwAGAAYADgAMAAwAGAAQAAAAAAAAAAAAAAAAAA8AG4AxgDuAPwAbgDGAMYAxgDuAPwAQAAAAAAAAAAAAAAAAAA4AEwAxgDGAMYAzgD+AEYABgAMADgAQAAAAAAAAAAAAAAAAAAAAAAAAAA4ADgAOAAAAAAAOAA4ADgAAAAAAAAAAAAAAAAAAAAAADgAOAA4AAAAAAA4ADgAOAAwADAAAAAAAAAAAAAAAAAAAAAAAAAAAgAOADwAYADgAPwATgACAAAAAAAAAAAAAAAAAAAAAAAAAAAAPgD+AMAAAAA+AP4AwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACgAPwATgAOADwAcADAAIAAAAAAAAAAAAAAAAAAAAA8AA4ARgAMABgAOAAwADAAAAAwADAAAAAAAAAAAAAAAAAAAAAAADwAJgBeAPYAsgCyALYAngDgAHwAAAAAAAAAAAAAAAAAAAA4ADgAPABsAGwAbABuAP4AxgDGAMcBwAAAAAAAAAAAAAAAAAA8AM4AxgDGAM4A/ADGAMYAxgDGAPwAwAAAAAAAAAAAAAAAAAA8ADIAYABgAMAAwADAAOAA4AByAHwAAAAAAAAAAAAAAAAAAAA4AMwAxgDGAMYAxgDGAMYAxgDMAPgAwAAAAAAAAAAAAAAAAAA+AMAAwADAAMAA/gDAAMAAwADAAP4AwAAAAAAAAAAAAAAAAAA+AOAA4ADgAOAA/gDgAOAA4ADgAOAAwAAAAAAAAAAAAAAAAAA8ACIAYADAAMAAwADOAMYA5gDmAH4AAAAAAAAAAAAAAAAAAAAGAMYAxgDGAMYA/gDGAMYAxgDGAMYAwAAAAAAAAAAAAAAAAAA+APgAOAA4ADgAOAA4ADgAOAA4AD4AwAAAAAAAAAAAAAAAAAA8AAwADAAMAAwADAAMAAwADAAMALgAQAAAAAAAAAAAAAAAAAAGAM4A3ADYAPgA+AD8AMwAzgDGAMcAwAAAAAAAAAAAAAAAAAAgAGAAYABgAGAAYABgAGAAYABgAH4AQAAAAAAAAAAAAAAAAAAAAAAALgDuAO4A/gDeANYAxgDGAMYAwAAAAAAAAAAAAAAAAAAGAOYA5gD2APYA1gDeAN4AzgDOAMYAwAAAAAAAAAAAAAAAAAA4ACwARgDGAMYAxgDGAMYAxgDsAHgAAAAAAAAAAAAAAAAAAAA8AM4AxgDGAMYAzgD8AMAAwADAAMAAwAAAAAAAAAAAADgALABGAMYAxgDGAMYAxgDGAO4AfAAOAAQAAAAAAAAAAAAAAAAAAAA8AM4AxgDGAMYAzgD8AMwAzgDGAMcAwAAAAAAAAAAAAAAAAAA8AGQAwADgAPgA/ABeAA4ABgAOALwAQAAAAAAAAAAAAAAAAAA+APgAOAA4ADgAOAA4ADgAOAA4ADgAAAAAAAAAAAAAAAAAAAAGAMYAxgDGAMYAxgDGAMYAxgDmAPwAQAAAAAAAAAAAAAAAAAAHAcYAxgDGAO4A7ABsAGwAfAB4ADgAAAAAAAAAAAAAAAAAAAAAAAAAAgDCANYA3gD+AO4AbgBsAGwAQAAAAAAAAAAAAAAAAAAHAMYA7AB8AHgAOAA4ADwAbABGAMcBwAAAAAAAAAAAAAAAAAAHAcYA7gDsAHwAeAA4ADgAOAA4ADgAAAAAAAAAAAAAAAAAAAA+AM4ADgAcABwAOAA4AHAAYADgAP8AwAAAAAAAAAAAADwAMAAwADAAMAAwADAAMAAwADAAMAAwADwAAAAAAAAAAAAAAAAAAADAAOAAYABwADAAGAAYAAwADAAGAAYAAAAAAAAAAAAAADgAWAAYABgAGAAYABgAGAAYABgAGAAYADgAQAAAAAAAAAAAAAAAOAA8AGwARgDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD8BwAAAAAAAAAAAAAAAIABwABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8AEYARgA+AEYAxgDOAP4AQAAAAAAAAAAAAAAAAAAAAMAAwAD8AO4AxgDGAMYAxgDuAPwAwAAAAAAAAAAAAAAAAAAAAAAAAAA8ACIAYADgAOAA4ADiAHwAAAAAAAAAAAAAAAAAAAAGAAYABgA+AG4AxgDGAMYAxgDuAP4AQAAAAAAAAAAAAAAAAAAAAAAAAAA8AGYAxgD+AMAAwADiAPwAQAAAAAAAAAAAAAAAAAAeADgAMAA+APAAMAAwADAAMAAwADAAAAAAAAAAAAAAAAAAAAA+AG4AxgDGAMYAxgDuAP4ARgAOADwAQAAAAAAAAAAAAAAAAAAAAMAAwAD8AO4AxgDGAMYAxgDGAMYAwAAAAAAAAAAAAAAAGAAYABgAAAA4AFgAGAAYABgAGAAYAD8AwAAAAAAAAAAAABgAGAAYAAAAOABYABgAGAAYABgAGAAYABgAGAAwAMAAAAAAAAAAAAAAAMAAwADOAMwA+AD4APwAzADOAMcAwAAAAAAAAAAAAAAAAAAwAPAAMAAwADAAMAAwADAAMAAwAB4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwA1gDWANYA1gDWANYAwAAAAAAAAAAAAAAAAAAAAAAAAAA8AO4AxgDGAMYAxgDGAMYAwAAAAAAAAAAAAAAAAAAAAAAAAAA8AG4AxgDGAMYAxgDuAPwAQAAAAAAAAAAAAAAAAAA8AO4AxgDGAMYAxgDuAPwAwADAAMAAwAAAAAAAAAAAAAAAAAA+AG4AxgDGAMYAxgDuAP4ARgAGAAYAAAAAAAAAAAAAAAAAAAAAAAAAAAA+AHAAcABgAGAAYABgAGAAQAAAAAAAAAAAAAAAAAAAAAAAAAA4AGQA4AD4AH4ADgAOALwAQAAAAAAAAAAAAAAAAAAAADAAMAA+APAAMAAwADAAMAAwAB4AAAAAAAAAAAAAAAAAAAAAAAAAAAAGAMYAxgDGAMYAxgDuAP4AQAAAAAAAAAAAAAAAAAAAAAAAAAAGAMYA5gDsAGwAfAB4ADgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAwgDWAN4AfgBsAGwAQAAAAAAAAAAAAAAAAAAAAAAAAAAGAOwAfAB4ADgAPABuAMYAwAAAAAAAAAAAAAAAAAAGAMYA7gDsAHwAfAA4ADgAOAAwACAAwAAAAAAAAAAAAAAAAAAAAAAAAAA+AM4AHAA8ADgAMABgAP4AwAAAAAAAAAAAAB4AGAAYADgAOAA4ADAAMADwADgAOAAYABgAHgAAAAAAAAAAABAAEAAQABAAEAAQABAAEAAQABAAEAAQABAAEAAQAAAAAAAAADAA8AAwADgAOAA4ABgAHgAYADgAOAAwADAAMADAAAAAAAAAAAAAAAAAAAAAAAAwAP4A3gAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAAkACQAPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPAA8AD8AwQCBAIEAgQCBAIEAgQCBAIEAgQC/AMAAAAAAAAAAPAA8AD8AwQCBAIEAgQCBAIEAgQCBAL8A/wD/AMAAAAAAAAAAPAA8AD8AwQCBAIEAgQCBAIEAvwD/AP8A/wD/AMAAAAAAAAAAPAA8AD8AwQCBAIEAgQC/AP8A/wD/AP8A/wD/AMAAAAAAAAAAPAA8AD8AwQCBAL8A/wD/AP8A/wD/AP8A/wD/AMAAAAAAAAAAPAA8AD8A/wD/AP8A/wD/AP8A/wD/AP8A/wD/AMAAAAAAAAAAAAABgMOA4wBjAGMAdgB2AD4APAA8ABgAGAAAAAAAAAAAAAAAAAAYABgAPAA8ADwAPAAmAH4AfgBnAMMAwwDAAAAAAAAAAAAAJACqAO4A6gCqAIAAAAAAACgAKAA4ACgAKAAAAAAAAAAAAAAAAAAAAAAAAAAoACgAOAA4ACgAAAAAAAAAAAAAAAAAAAAAAAAAAAAYADwAPgBYABgAGAAYABgAGAAYABgAPwDAAAAAAAAAAAAAAAAAAAAAGAA8AD4AfwD/gfwAPAA8ADwAPAAAAAAAAAAAAAAAAAA8ADwAPAA8ADwAP4H/AP4AfAAYAAAAAAAAAAAAAAAAAAAAKgCOAM4AigDqAIAAAAAAACgAKAA4ACgAKAAAAAAAAAAAAAAALgCqAO4A6ACoAIAAAAAAACgAKAA4ACgAKAAAAAAAAAAAAAAAAAAAAAAAAAAoADgAOAAoACgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAuAMQAhADEAIQAgAAAAAAAAAAAAAAAAAAAAAAAKAA4ADgAKAAoAAAAAAAAADgAIAA4AAgAOAAAAAAAAAAAAAAALgDEAIQAxACEAIAAAAAAADgAIAA4AAgAOAAAAAAAAAAAAAAAAAAYADwAPgB/AP+B/wD/AP8A5wDnAOcA5wDAAAAAAAAAAAAAAAA/gOOA4wB2ABwAPAAcAD4ANgA3AGMAf4DAAAAAAAAAAAAAGAAYABgAGAAYABgAAQCBAIEAgQCDAP8A/gBAAAAAAAAAAAAAPgBCAEIAQgBCAH8A/gB+AH4AfgB+AH4AfgB+AEAAAAAAAAAAAAAAAAOA4wB/ADwAPAA8ADwANgAzAMGAwAAAAAAAAAAAAAAAAAAAAAAAAAA4ACAAKAAoADgAAAAAAAAAAAAAAAAAAAAAAAAAAAA/AP8A6wD1AP8A/wDAAMAAwADAAMAAwADAAAAAAAAAAAAAAAAAAAIAAQA+AMAAAAAAAD8BwIABAAAAAAAAAAAAAAAAAAAAAAAAAAMAAwADAAMAGwAbABsAGwDbANsA2wDAAAAAAAAAAAAAAAAAAAAAAAAOAIoAigCOAKIAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOAGgAiABIAA4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD8AwQCRAJEAkQCfAIEAgQCBAL8AwAAAAAAAAAAAAAAAPAAkACQAJAA0ADQANAA0AD4AfgB+AH4AfgBAAAAAAAAAAAAAAAAMAD4APgA/AEwADAAMAAwADAAMAAwAAAAAAAAAAAAAAAAAAAAAAB4ANwBPAA8ADYAYABgAGAAwADAAAAAAAAAAAAAAAAAAAAAAAAAAH4ADgAeAD4ANgDgAMAAgAEAAAAAAAAAAAAAAAAAAAAAAAAAADAAHgAHAD8A9gCMAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHAAOAP8HBgAMABgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACMA/4APgAHAAwAOAAAAAAAAAAAAAAAAAAAAAAAAAAAAIABwAFgAHYANgAeAA4AfgAAAAAAAAAAAAAAAAAAAAAAAADAAMAA4ABgAHAANgA+ADwA/AE4AAAAAAAAAAAAAAAAAAAAAAAwADAAMAAwADAAMAAwALwB/AB4ADAAAAAAAAAAAAAAAAAAAAAYABgAMAAwADAAYAPgA+AB/AHwAAAAAAAAAAAAAAAAAAAAAAAAAAwAHAAwAHADYAPAA4AD8AMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACOAfwDwAMAB8AD4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwACAA/8HAAPAA8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAOAAwAMAB+AHPAOOAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPADgAPAA+ADYAM4ABgADAAAAAAAAAAAAAAAAAAAAAAAAADwAPwA4AFgA3ADMAAwADAAOAAYAAAAAAAAAAAAAAD/D/8PAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/w//DwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8P/w8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/D/8PAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/w//DwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8P/w8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/D/8PAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/w//DwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD/D/8PAAAAAAAAAAAAAAAAAAAAAP8D/wMAAgACAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAG8Pbw8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPwP/A8EAAQAAAAAAAAAAAAAAAAAAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGBgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYABgAGAAYAAAYABgAGAAYABgAGAAYABuAH4AcABgAGAAYABgAGAAYABgAGBgAGAAYABgAGAAYABgAGAH4AfgAGAAYABgAGAAYABgAGAAYAAAAAAAAAAAD/AwACAAIAAgACAAIAAgACAAL/AwAAAAAAAAAAAAAAAAAAAAD/DwAA/w//D/8P/w//D/8PAAD/DwAAAAAAAAAAAAAAAAAAAAD/DwAAwA/AD8APwA/AD8APAAD/DwAAAAAAAAAAAAAAAAAAAAD/DwAAAAAAAAAAAAAAAAAAAAD/DwAAAAAAAAAAAAAAAAAAAAD8DwQABAAEAAQABAAEAAQABAD8DwAAAAAAAAAAAAAAAAAAAAD8DwQA/A/8D/wP/A/8D/wPBAD8DwAAAAAAAAAAAAAAAAAAAAAAAAAAoADgAOAA4ACgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4ACAAOAAIADgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA4ACAAMAAgADgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAoACgAOAA4ACgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAQABAAEAA/w9AAEAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAEAA/w9AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP4H/gcABAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAGcOYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP4H/gcCAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADwAPAA8ADwAAAAAAAAAAAAAAAAAAAAAAAAAAAA/gcCBAIEAgQCBAIEAgQCBAIEAgQCBP4HAAAAAAAAAAAAAAAAAAAAAAAAAADwAPAA8ADwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAP8B/wEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAYABgAGAAYAAAAGAAYAAAAGAAYABgAGAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPgP+A8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAYABgAPAAkACYAZgBnAOcA/4HngefD/8PAAAAAAAAAAAAAAAA+AEIAQgBCAH8A/wD/AOcA5wD/AP8A/wDAAAAAAAAAAAAAAAAAAAAAJwD/gf+B/wD+AHwAGAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAEAPwD/AMEAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAvwD/AMAAgABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/wMBAgECAQIBAv8DAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/w8AAAAAAAAAAP8PAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/A8ECAQIBAgECPwPAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAdwdSAlICUgJyAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVwJUBVUHVQUnBQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAJQVVB3IHVQVVBQAAAAAAAAAAAAAAAAAA';
const BF_FONT_DIG_B64='AAAAAPgB/AMMAwwDDAMMAwQCBAIMAwwDDAMMA/wD+AEAAAAAAAAAAAAABAAMAAwADAAMAAQABAAMAAwADAAMAAQAAAAAAAAAAAAAAPgB/AEMAAwADAAMAPwB+AMAAwADAAMAA/gD+AEAAAAAAAAAAPgB/AEMAAwADAAMAPwB/AEMAAwADAAMAPwB+AEAAAAAAAAAAAAABAIMAwwDDAMMA/wD/AEMAAwADAAMAAQAAAAAAAAAAAAAAPgB+AMAAwADAAMAA/gD/AEMAAwADAAMAPwB+AEAAAAAAAAAAPgB+AMAAwADAAMAA/gD/AMMAwwDDAMMA/wD+AEAAAAAAAAAAPgB/AEMAAwADAAMAAQABAAMAAwADAAMAAQAAAAAAAAAAAAAAPgB/AMMAwwDDAMMA/wD/AMMAwwDDAMMA/wD+AEAAAAAAAAAAPgB/AMMAwwDDAMMA/wD/AEMAAwADAAMAPwB+AEAAAAA';
const BF_FMT_DIMS=[[53,20],[30,16],[30,13]];
const BF_FMT_NAMES=['HD (53×20)','PAL (30×16)','NTSC (30×13)'];
const BF_FONT_NAMES=['Default','Bold','Clarity','Digital'];
const BF_CROSS_NAMES=es?['Alas','Cruz','Punto']:['Wings','Plus','Dot'];
const BF_COLORS=['#ffffff','#ffb830','#ff4040','#46e07d','#78ffef','#c0c8d4'];

const SYM={
 DEG:0x7F,BATT_EMPTY:0x80,VOLT:0x86,AMP:0x87,MAH:0x88,WATT:0x89,ALT:0x8A,
 VARIO_UP:0x8B,VARIO_DN:0x8C,KMH:0x8D,MPH:0x8E,M:0x8F,FT:0x90,MS:0x91,FTS:0x92,
 HOME:0x93,FLY:0x94,ON:0x95,THR:0x96,RPM:0x97,GFORCE:0x98,TRIP:0x99,WIND:0x9A,
 RSSI:0x9B,ARROW_BASE:0xA0,AH_BAR_BASE:0xB0,AH_CL:0xB9,AH_CC:0xBA,AH_CR:0xBB,
 AH_L:0xBC,AH_R:0xBD,AH_TL:0xBE,AH_TR:0xBF,PB_S:0xC0,PB_F:0xC1,PB_H:0xC2,
 PB_E:0xC3,PB_END:0xC4,PB_CL:0xC5,HDG_N:0xC6,HDG_S:0xC7,HDG_E:0xC8,HDG_W:0xC9,
 HDG_DIV:0xCA,HDG_LINE:0xCB,CR_L:0xCC,CR_C:0xCD,CR_R:0xCE,CR_DOT:0xCF,
 STICK_BOX:0xD0,CRP_L:0xD2,CRP_C:0xD3,CRP_R:0xD4
};

// 32 elements matching include/fpv/betaflight_osd.hpp
const BF_ELEM_NAMES=es?[
 'Voltaje batería','Voltaje por celda','Corriente','mAh consumidos','Potencia (W)','Barra batería',
 'Señal RSSI','Tiempo ON','Tiempo FLY','Modo de vuelo','Nombre del dron','Nombre del piloto',
 'Posición gas','Retícula','Horizonte artificial','Barras laterales','Brújula',
 'Rumbo numérico','Variómetro','Altitud','Velocidad','Flecha a inicio',
 'Distancia inicio','Distancia total','RPM medias','Fuerza G','Ángulo cámara',
 'Velocidad viento','Visor de sticks','Choques','Debug','Avisos'
]:[
 'Main battery voltage','Avg cell voltage','Current draw','mAh drawn','Power (W)','Battery usage bar',
 'RSSI signal','ON timer','FLY timer','Fly mode','Craft name','Pilot name',
 'Throttle pos','Crosshairs','Artificial horizon','Horizon sidebars','Compass bar',
 'Numerical heading','Numerical vario','Altitude','Speed display','Home direction',
 'Home distance','Flight distance','ESC RPM','G-force','Camera angle',
 'Wind speed','Stick viewer','Crash count','Debug info','Warnings'
];

const BF_CATEGORIES=[
 [L('Power & Battery','Energía y batería'),[0,1,2,3,4,5]],
 [L('Timers & Craft','Tiempos y dron'),[6,7,8,9,10,11,12]],
 [L('Navigation & Speed','Navegación y velocidad'),[16,17,18,19,20,21,22,23,27]],
 [L('Attitude & Crosshair','Actitud y retícula'),[13,14,15]],
 [L('Diagnostics & Alerts','Diagnóstico y avisos'),[24,25,26,28,29,30,31]]
];

const BF_DEF_HD=[
 [2,16,7,0],[2,17,7,0],[2,18,3,0],[9,18,3,0],[2,15,0,0],[2,2,1,0],
 [2,1,7,0],[45,16,1,0],[45,17,7,0],[47,18,7,0],[22,18,7,0],[24,17,1,0],
 [2,14,1,0],[25,9,7,0],[22,9,1,0],[19,9,1,0],[22,1,1,0],[24,2,1,0],
 [45,8,1,0],[45,9,3,0],[45,10,7,0],[26,3,1,0],[45,1,3,0],[45,2,1,0],
 [2,4,0,0],[45,4,0,0],[2,5,0,0],[45,5,0,0],[22,13,0,0],[2,3,0,0],
 [15,16,0,0],[18,12,7,0]
];

const BF_DEF_PAL=[
 [1,12,7,0],[1,13,3,0],[1,14,3,0],[8,14,3,0],[1,11,0,0],[1,2,1,0],
 [1,1,3,0],[22,12,1,0],[22,13,7,0],[24,14,7,0],[10,14,7,0],[12,13,1,0],
 [1,10,1,0],[13,7,7,0],[10,7,1,0],[7,7,1,0],[10,1,1,0],[13,2,1,0],
 [22,6,1,0],[22,7,3,0],[22,8,3,0],[14,3,1,0],[22,1,3,0],[22,2,1,0],
 [1,4,0,0],[22,4,0,0],[1,5,0,0],[22,5,0,0],[12,11,0,0],[1,3,0,0],
 [6,12,0,0],[7,10,7,0]
];

const BF_ELEM_BOX=[[7,1],[7,1],[6,1],[6,1],[5,1],[8,1],[3,1],[6,1],[6,1],[4,1],[10,1],[6,1],[4,1],[3,1],[9,7],[15,7],[9,1],[4,1],[6,1],[7,1],[5,1],[1,1],[5,1],[5,1],[6,1],[4,1],[7,1],[5,1],[9,3],[5,1],[10,1],[15,1]];

// Element 28 is a graphic: 9x3 cells in HD, 6x2 in PAL and NTSC, where cells are bigger.
const BF_STICKS=28;
function bfElemBox(id,fmt){return id===BF_STICKS&&fmt?[6,2]:BF_ELEM_BOX[id]||[4,1]}
// The place of the horizon and of its side bars is their middle row: they reach three rows further up.
function bfElemUp(id){return id===14||id===15?3:0}

let _bfFontBase,_bfFontDig,_bfAtlasCache={};
function _bfDecodeU16(b64){
 const bin=atob(b64),out=new Uint16Array(bin.length>>1);
 for(let i=0;i<out.length;i++)out[i]=bin.charCodeAt(i*2)|(bin.charCodeAt(i*2+1)<<8);
 return out;
}
function _bfFillRow(style,g,y){
 if(!_bfFontBase){_bfFontBase=_bfDecodeU16(BF_FONT_BASE_B64);_bfFontDig=_bfDecodeU16(BF_FONT_DIG_B64)}
 if(g>=BF_GLYPHS||y<0||y>=BF_CELL_H)return 0;
 const base=(style===3&&g>=48&&g<=57)?_bfFontDig[(g-48)*BF_CELL_H+y]:_bfFontBase[g*BF_CELL_H+y];
 if(g>=0x80)return base;
 if(style===1)return (base|(base>>1))&0xFFF;
 return base&0xFFF;
}
const BF_ATLAS=4;
function _bfGetAtlas(style,colorIdx){
 const key=style+'_'+colorIdx;
 if(_bfAtlasCache[key])return _bfAtlasCache[key];
 const cols=32,rows=7,cv=document.createElement('canvas');
 cv.width=cols*BF_CELL_W;cv.height=rows*BF_CELL_H;
 const ctx=cv.getContext('2d'),img=ctx.createImageData(cv.width,cv.height),d=img.data;
 const hex=BF_COLORS[colorIdx]||'#ffffff';
 const fr=parseInt(hex.slice(1,3),16),fg=parseInt(hex.slice(3,5),16),fb=parseInt(hex.slice(5,7),16);
 for(let g=0;g<BF_GLYPHS;g++){
  const ox=(g%cols)*BF_CELL_W,oy=Math.floor(g/cols)*BF_CELL_H;
  for(let y=0;y<BF_CELL_H;y++){
   const cur=_bfFillRow(style,g,y),up=y>0?_bfFillRow(style,g,y-1):0,dn=y<BF_CELL_H-1?_bfFillRow(style,g,y+1):0;
   for(let x=0;x<BF_CELL_W;x++){
    const bit=1<<(BF_CELL_W-1-x),idx=((oy+y)*cv.width+(ox+x))*4;
    if(cur&bit){d[idx]=fr;d[idx+1]=fg;d[idx+2]=fb;d[idx+3]=255;continue}
    if(g===0||g===32)continue;
    const lb=x>0?(bit<<1):0,rb=x<BF_CELL_W-1?(bit>>1):0;
    let ol=((cur&(lb|rb))||(up&bit)||(dn&bit));
    if(!ol&&style===2)ol=((up&(lb|rb))||(dn&(lb|rb)));
    if(ol){d[idx]=0;d[idx+1]=0;d[idx+2]=0;d[idx+3]=216}
   }
  }
 }
 ctx.putImageData(img,0,0);
 // Four times as big with hard edges, so that any size on screen is a clean reduction of it.
 const big=document.createElement('canvas'),bc=big.getContext('2d');
 big.width=cv.width*BF_ATLAS;big.height=cv.height*BF_ATLAS;
 bc.imageSmoothingEnabled=false;bc.drawImage(cv,0,0,big.width,big.height);
 return (_bfAtlasCache[key]=big);
}

function ensureBf(cam){
 if(!cam.bf||!Array.isArray(cam.bf.elems)||cam.bf.elems.length!==32){
  cam.bf={
   format:0,profile:0,imperial:false,font:0,postStats:true,groundSpeed:false,
   stickMode:2,crossStyle:0,warnCell:350,critCell:330,warnMah:0,warnFly:0,
   craft:'FPVI CRAFT',pilot:'PILOT',previewStats:false,showGrid:true,showSafe:false,
   layoutV2:true,sticksV2:true,sidesV2:true,
   elems:BF_DEF_HD.map(e=>e.slice())
  };
 }
 if(!cam.bf.layoutV2){
  if((cam.bf.format|0)===0&&cam.bf.elems[10]?.[0]===20&&cam.bf.elems[9]?.[0]===45){
   cam.bf.elems=BF_DEF_HD.map(e=>e.slice());
  }
  cam.bf.layoutV2=true;
 }
 if(!cam.bf.sticksV2){
  // The stick viewer outgrew its old place: move it once if nobody had moved it. Keeps its profiles.
  const fmt=cam.bf.format|0,e=cam.bf.elems[BF_STICKS],[col,row]=fmt===0?[21,15]:[10,11];
  if(e?.[0]===col&&e[1]===row)[e[0],e[1]]=bfDefaultsFor(fmt)[BF_STICKS];
  cam.bf.sticksV2=true;
 }
 if(!cam.bf.sidesV2){
  // The side bars are wider now: the same once for them.
  const e=cam.bf.elems[15];
  if(!(cam.bf.format|0)&&e?.[0]===18&&e[1]===9)e[0]=19;
  cam.bf.sidesV2=true;
 }
 if(typeof cam.bf.showSafe!=='boolean')cam.bf.showSafe=false;
 return cam.bf;
}
function bfDefaultsFor(fmt){
 const elems=(fmt===0?BF_DEF_HD:BF_DEF_PAL).map(e=>e.slice());
 if(fmt===2)elems[BF_STICKS]=[22,10,0,0]; // no two free rows in the middle of NTSC
 return elems;
}
function bfOsdPayload(cam){
 const bf=ensureBf(cam);
 return {
  bf:1,hud:!!cam.hud,cross:!!cam.cross,
  format:bf.format|0,profile:bf.profile|0,imperial:!!bf.imperial,
  font:bf.font|0,postStats:!!bf.postStats,groundSpeed:!!bf.groundSpeed,
  stickMode:bf.stickMode||2,
  warnCell:Math.max(250,Math.min(420,bf.warnCell|0)),
  critCell:Math.max(250,Math.min(420,bf.critCell|0)),
  warnMah:Math.max(0,Math.min(20000,bf.warnMah|0)),
  warnFly:Math.max(0,Math.min(3600,bf.warnFly|0)),
  craft:String(bf.craft||'').slice(0,16),pilot:String(bf.pilot||'').slice(0,16),
  elems:bf.elems.map(e=>[e[0]|0,e[1]|0,e[2]|0,e[3]|0])
 };
}

function _bfCompose(cam,s,throttle,nowMs){
 const bf=ensureBf(cam),[cols,rows]=BF_FMT_DIMS[bf.format]||BF_FMT_DIMS[0];
 const glyph=new Uint8Array(cols*rows),color=new Uint8Array(cols*rows);
 const put=(c,r,g,cl=0)=>{if(c>=0&&r>=0&&c<cols&&r<rows){glyph[r*cols+c]=g;color[r*cols+c]=cl}};
 const print=(c,r,str,cl=0)=>{
  for(let i=0;i<str.length;i++){
   const code=str.charCodeAt(i);
   put(c+i,r,code===0xB0?SYM.DEG:(code>=32&&code<=126?code:32),cl);
  }
 };
 const center=(r,str,cl=0)=>print(Math.floor((cols-str.length)/2),r,str,cl);
 const mmss=sec=>{const t=Math.max(0,Math.floor(sec||0));return String(Math.min(99,Math.floor(t/60))).padStart(2,'0')+':'+String(t%60).padStart(2,'0')};
 const imp=!!bf.imperial,dk=imp?1/0.3048:1,sk=imp?2.23693629:3.6;
 const spdSym=imp?SYM.MPH:SYM.KMH,distSym=imp?SYM.FT:SYM.M,varSym=imp?SYM.FTS:SYM.MS;
 if(bf.previewStats){
  const sr=Math.max(1,Math.floor((rows-9)/2)),lc=Math.max(2,Math.floor((cols-22)/2)),vc=lc+13;
  center(sr,'--- STATS ---',4);
  let r=sr+2;
  print(lc,r,'FLY TIME',5);print(vc,r,mmss(s.time??94),0);r++;
  print(lc,r,'MAX SPEED',5);print(vc,r,'122 '+(imp?'MPH':'KM/H'),0);r++;
  print(lc,r,'MAX DIST',5);print(vc,r,Math.round(120*dk)+' '+(imp?'FT':'M'),0);r++;
  print(lc,r,'MAX ALT',5);print(vc,r,(45*dk).toFixed(1)+' '+(imp?'FT':'M'),0);r++;
  print(lc,r,'MIN CELL',5);print(vc,r,'3.65',0);put(vc+4,r,SYM.VOLT,5);r++;
  print(lc,r,'MAX AMPS',5);print(vc,r,'48.2',0);put(vc+4,r,SYM.AMP,5);r++;
  print(lc,r,'MAH USED',5);print(vc,r,String(Math.round(s.usedMah??420)),0);put(vc+3,r,SYM.MAH,5);r++;
  print(lc,r,'MAX G',5);print(vc,r,'5.4G',0);
  return {cols,rows,glyph,color};
 }
 const pbit=1<<(bf.profile|0),on=i=>(bf.elems[i][2]&pbit)!==0;
 const cells=profile?.craft?.cells||6,volt=s.voltage??(3.98*cells),avg=volt/cells;
 const pct=Math.max(0,Math.min(100,s.batteryPct??85));
 const bg=pct<=10?0:pct<=25?1:pct<=45?2:pct<=65?3:pct<=85?4:5;
 const batCol=avg<=bf.critCell/100?2:avg<=bf.warnCell/100?1:0;
 const att=osdAttitude(s.quaternion||[1,0,0,0]);
 const [vx=0,vy=0,vz=0]=s.velocity||[0,0,0],[X=0,Y=0,Z=0]=s.position||[0,0,0];
 const spd=bf.groundSpeed?Math.hypot(vx,vz):Math.hypot(vx,vy,vz);
 if(cam.hud){
  if(on(0)){const [c,r]=bf.elems[0],t=volt.toFixed(1);put(c,r,SYM.BATT_EMPTY+bg,batCol);print(c+1,r,t,batCol);put(c+1+t.length,r,SYM.VOLT,batCol)}
  if(on(1)){const [c,r]=bf.elems[1],t=avg.toFixed(2);put(c,r,SYM.BATT_EMPTY+bg,batCol);print(c+1,r,t,batCol);put(c+1+t.length,r,SYM.VOLT,batCol)}
  if(on(2)){const [c,r]=bf.elems[2],t=(s.current??18.3).toFixed(1);print(c,r,t);put(c+t.length,r,SYM.AMP)}
  if(on(3)){const [c,r]=bf.elems[3],t=String(Math.round(s.usedMah??191));print(c,r,t);put(c+t.length,r,SYM.MAH)}
  if(on(4)){const [c,r]=bf.elems[4],t=String(Math.round(volt*(s.current??18.3)));print(c,r,t);put(c+t.length,r,SYM.WATT)}
  if(on(5)){const [c,r]=bf.elems[5],bc=batCol||3;put(c,r,SYM.PB_S);for(let k=0;k<6;k++){const lo=k*(100/6);put(c+1+k,r,pct>=lo+100/6?SYM.PB_F:pct>=lo+50/6?SYM.PB_H:SYM.PB_E,bc)}put(c+7,r,pct>=99?SYM.PB_CL:SYM.PB_END)}
  if(on(6)){const [c,r]=bf.elems[6];put(c,r,SYM.RSSI);print(c+1,r,'99')}
  if(on(7)){const [c,r]=bf.elems[7];put(c,r,SYM.ON);print(c+1,r,mmss((s.time??94)+31))}
  if(on(8)){const [c,r]=bf.elems[8];put(c,r,SYM.FLY);print(c+1,r,mmss(s.time??94))}
  if(on(9)){const [c,r]=bf.elems[9];print(c,r,['ACRO','ANGL','HORZ',' 3D '][profile?.flightMode||0]||'ACRO',4)}
  if(on(10)){const [c,r]=bf.elems[10];print(c,r,String(bf.craft||'').slice(0,16))}
  if(on(11)){const [c,r]=bf.elems[11];print(c,r,String(bf.pilot||'').slice(0,16))}
  if(on(12)){const [c,r]=bf.elems[12],t=Math.round((throttle??0)*100)+'%';put(c,r,SYM.THR);print(c+1,r,t)}
  if(on(15)){
   const [c,r]=bf.elems[15];
   for(let dy=-3;dy<=3;dy++){put(c,r+dy,45,5);put(c+14,r+dy,45,5)}
   put(c+1,r,0xD8);put(c+13,r,0xD9);
  }
  if(on(16)){const [c,r]=bf.elems[16];for(let i=-4;i<=4;i++){const d=((Math.round((att.heading+i*15)/15)*15)%360+360)%360;put(c+4+i,r,d===0?SYM.HDG_N:d===90?SYM.HDG_E:d===180?SYM.HDG_S:d===270?SYM.HDG_W:d%45===0?SYM.HDG_DIV:SYM.HDG_LINE,d%45===0?0:5)}}
  if(on(17)){const [c,r]=bf.elems[17],h=((Math.round(att.heading)%360)+360)%360;print(c,r,String(h).padStart(3,'0')+'°')}
  if(on(18)){const [c,r]=bf.elems[18],t=Math.abs(vy*dk).toFixed(1);put(c,r,vy>=0?SYM.VARIO_UP:SYM.VARIO_DN);print(c+1,r,t);put(c+1+t.length,r,varSym,5)}
  if(on(19)){const [c,r]=bf.elems[19],t=(Y*dk).toFixed(1);put(c,r,SYM.ALT);print(c+1,r,t);put(c+1+t.length,r,distSym)}
  if(on(20)){const [c,r]=bf.elems[20],t=String(Math.round(spd*sk));print(c,r,t);put(c+t.length,r,spdSym)}
  if(on(21)){const [c,r]=bf.elems[21],rel=((Math.atan2(-X,-Z)*180/Math.PI-att.heading)%360+360)%360;put(c,r,SYM.ARROW_BASE+(Math.round(rel/22.5)&15))}
  if(on(22)){const [c,r]=bf.elems[22],t=String(Math.round(Math.hypot(X,Z)*dk));put(c,r,SYM.HOME);print(c+1,r,t);put(c+1+t.length,r,distSym)}
  if(on(23)){const [c,r]=bf.elems[23],t=String(Math.round((s.trip??379)*dk));put(c,r,SYM.TRIP);print(c+1,r,t);put(c+1+t.length,r,distSym)}
  if(on(24)){const [c,r]=bf.elems[24],avgR=((s.rpm||[15200]).reduce((a,b)=>a+b,0)/((s.rpm?.length)||1))*0.001,t=avgR.toFixed(1);put(c,r,SYM.RPM);print(c+1,r,t);put(c+1+t.length,r,'K',5)}
  if(on(25)){const [c,r]=bf.elems[25],t=(s.gForce??1.4).toFixed(1);put(c,r,SYM.GFORCE);print(c+1,r,t)}
  if(on(26)){const [c,r]=bf.elems[26];print(c,r,'CAM ',5);print(c+4,r,Math.round(cam.tilt??10)+'°')}
  if(on(27)){const [c,r]=bf.elems[27],t=String(Math.round((s.wind??3.2)*sk));put(c,r,SYM.WIND);print(c+1,r,t);put(c+1+t.length,r,spdSym)}
  if(on(29)){const [c,r]=bf.elems[29];print(c,r,'CR ',5);print(c+3,r,String(s.crashes??2))}
  if(on(30)){const [c,r]=bf.elems[30];print(c,r,'G'+(s.groundEffect??1.02).toFixed(1)+' E'+(s.esc?.[0]??0.31).toFixed(2),4)}
  if(on(31)&&s.waitingForGas&&Math.floor(nowMs/200)%2===0){const [,r]=bf.elems[31];center(r,profile?.flightMode===3?'CENTER THROTTLE':'THROTTLE',1)}
 }
 if(cam.cross&&on(13)){
  const [c,r]=bf.elems[13],cx=c+1;
  if(bf.crossStyle===1){put(cx-1,r,SYM.CRP_L);put(cx,r,SYM.CRP_C);put(cx+1,r,SYM.CRP_R)}
  else if(bf.crossStyle===2){put(cx,r,SYM.CR_DOT)}
  else{put(cx-1,r,SYM.CR_L);put(cx,r,SYM.CR_C);put(cx+1,r,SYM.CR_R)}
 }
 return {cols,rows,glyph,color};
}

function bfSticksOn(cam){
 const bf=ensureBf(cam);
 return !!cam.hud&&!bf.previewStats&&(bf.elems[BF_STICKS][2]&1<<(bf.profile|0))!==0;
}

// Same rectangles as render_sticks_to_canvas() in include/fpv/betaflight_osd.hpp: change both together.
function bfSticksRects(W,H,fmt,elemCol,elemRow,mode,rc,is3d){
 const [cols,rows]=BF_FMT_DIMS[fmt]||BF_FMT_DIMS[0],[bw,bh]=bfElemBox(BF_STICKS,fmt);
 const gw=cols*BF_CELL_W,gh=rows*BF_CELL_H,sc=Math.min(W/gw,H/gh),px=v=>Math.floor(v+.5);
 let panel=px((fmt?33:50)*sc);
 const gap=px((fmt?6:8)*sc),line=Math.max(1,px(panel*.02)),odd=v=>(v-line)&1;
 panel-=odd(panel);
 if(panel<11)return [];
 const border=Math.max(1,px(panel*.027));
 let dot=Math.max(line,px(panel*.036));dot+=odd(dot);
 let cursor=Math.max(dot+2*border+2,px(panel*.13));cursor+=odd(cursor);
 const col=Math.min(elemCol,cols-bw),row=Math.min(elemRow,rows-bh),total=2*panel+gap;
 const cx=(W-gw*sc)*.5+(col+bw*.5)*BF_CELL_W*sc,cy=(H-gh*sc)*.5+(row+bh*.5)*BF_CELL_H*sc;
 const x0=Math.max(0,Math.min(px(cx-total*.5),Math.floor(W)-total)),y0=Math.max(0,Math.min(px(cy-panel*.5),Math.floor(H)-panel));
 const axis=(v,lo,rest)=>Number.isFinite(v)?Math.max(lo,Math.min(1,v)):rest;
 const roll=axis(rc?.[0],-1,0),pitch=axis(rc?.[1],-1,0),yaw=axis(rc?.[2],-1,0),thr=axis(rc?.[3],0,is3d?.5:0)*2-1;
 const pos=mode===1?[[yaw,pitch],[roll,thr]]:mode===3?[[roll,pitch],[yaw,thr]]:mode===4?[[roll,thr],[yaw,pitch]]:[[yaw,thr],[roll,pitch]];
 const mid=(panel-line)/2,hub=line+2*Math.max(1,px(panel*.018)),travel=(panel-cursor)/2,hole=cursor-2*border;
 const move=v=>Math.sign(v)*Math.round(Math.abs(v)*travel);
 const P='rgba(90,90,90,.345)',D='rgba(255,255,255,.847)',C='#fff',out=[];
 const rect=(x,y,w,h,ink)=>{if(w>0&&h>0)out.push([x,y,w,h,ink])};
 pos.forEach(([sx,sy],i)=>{
  const x=x0+i*(panel+gap);
  const cl=x+travel+move(sx),ct=y0+travel-move(sy),inset=(cursor-dot)/2;
  // The cross stops at the cursor, so the dot stays clear.
  const onH=ct<y0+mid+line&&ct+cursor>y0+mid,onV=cl<x+mid+line&&cl+cursor>x+mid;
  const cut=(from,to,edge,on)=>!on?[from,to]:from<edge?[from,Math.min(to,edge)]:[Math.max(from,edge+cursor),to];
  const dash=(a,len)=>{
   const [h0,h1]=cut(x+a,x+a+len,cl,onH),[v0,v1]=cut(y0+a,y0+a+len,ct,onV);
   rect(h0,y0+mid,h1-h0,line,D);rect(x+mid,v0,line,v1-v0,D);
  };
  rect(x,y0,panel,panel,P);
  for(const [from,to] of [[.015,.13],[.185,.3],[.35,.41]]){
   const a=px(panel*from),len=px(panel*to)-a;
   dash(a,len);dash(panel-a-len,len);
  }
  dash((panel-hub)/2,hub);
  rect(cl,ct,cursor,border,C);rect(cl,ct+cursor-border,cursor,border,C);
  rect(cl,ct+border,border,hole,C);rect(cl+cursor-border,ct+border,border,hole,C);
  rect(cl+inset,ct+inset,dot,dot,C);
 });
 return out;
}

// Column, row and glyph of the bars of the horizon line: render_horizon() of betaflight_osd.hpp.
function horizonBars(bf,s,cam,cols,rows){
 if(!(bf.elems[14][2]&1<<(bf.profile|0))||!cam.hud||bf.previewStats)return [];
 const [w,x,y,z]=s.quaternion||[1,0,0,0],[col,row]=bf.elems[14],out=[];
 const [x0,y0]=bf.elems[13],crossed=cam.cross&&(bf.elems[13][2]&1<<(bf.profile|0)),half=bf.crossStyle===2?0:1; // it lies over the line
 const tenths=(rad,most)=>Math.max(-most,Math.min(most,Math.round(rad*1800/Math.PI)));
 const bank=tenths(Math.atan2(-2*(x*y+w*z),1-2*(x*x+z*z)),400),climb=tenths(Math.asin(Math.max(-1,Math.min(1,2*(y*z-w*x)))),200);
 for(let i=-4;i<=4;i++){
  const ninth=40+Math.trunc(climb/8)-Math.trunc(bank*i/64),c=col+4+i,r=row+Math.floor(ninth/9)-4;
  if(ninth<0||ninth>81||c<0||c>=cols||r<0||r>=rows||(crossed&&r===y0&&Math.abs(c-x0-1)<=half))continue;
  out.push([c,r,SYM.AH_BAR_BASE+ninth%9]);
 }
 return out;
}
function drawOSD(c,s,throttle,rc,cam){
 const bf=ensureBf(cam),W=1280,H=720;
 const grid=_bfCompose(cam,s,throttle,performance.now());
 const gpxW=grid.cols*BF_CELL_W,gpxH=grid.rows*BF_CELL_H;
 const sc=Math.min(W/gpxW,H/gpxH),cw=BF_CELL_W*sc,ch=BF_CELL_H*sc;
 const ox=(W-gpxW*sc)*0.5,oy=(H-gpxH*sc)*0.5;
 // Cells begin and end on whole pixels of the screen, as in the game.
 const k=c.canvas.width/W,aw=BF_CELL_W*BF_ATLAS,ah=BF_CELL_H*BF_ATLAS;
 const glyph=(g,ink,x,y)=>{
  const x0=Math.round(x*k),y0=Math.round(y*k);
  c.drawImage(_bfGetAtlas(bf.font|0,ink),(g%32)*aw,Math.floor(g/32)*ah,aw,ah,x0,y0,Math.round((x+cw)*k)-x0,Math.round((y+ch)*k)-y0);
 };
 c.save();
 c.setTransform(1,0,0,1,0,0);
 c.imageSmoothingEnabled=true;c.imageSmoothingQuality='high';
 for(let r=0;r<grid.rows;r++)for(let col=0;col<grid.cols;col++){
  const g=grid.glyph[r*grid.cols+col];
  if(g&&g!==32&&g<BF_GLYPHS)glyph(g,grid.color[r*grid.cols+col],ox+col*cw,oy+r*ch);
 }
 for(const [col,r,g] of horizonBars(bf,s,cam,grid.cols,grid.rows))glyph(g,0,ox+col*cw,oy+r*ch);
 c.restore();
 if(bfSticksOn(cam)){
  const [col,row]=bf.elems[BF_STICKS];
  for(const [x,y,w,h,ink] of bfSticksRects(W,H,bf.format|0,col,row,bf.stickMode,rc,profile?.flightMode===3)){c.fillStyle=ink;c.fillRect(x,y,w,h)}
 }
}

function hudStudio(cam,draw,publish){
 const bf=ensureBf(cam);
 let selected=0;
 let elemFilter='';
 const panel=$('panel');

 const BF_PRESETS={
  freestyle:[0,1,2,3,6,8,9,10,13,19,20,21,22,31],
  full:[0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,31],
  minimal:[0,1,8,9,13,31],
  clean:[13,31]
 };

 panel.innerHTML=
  '<div class="bfTopBar">'+
   '<div class="bfTopLeft">'+
    '<div class="bfProfileSeg" role="group" aria-label="'+L('OSD Profile','Perfil OSD')+'">'+
     [0,1,2].map(p=>'<button type="button" data-bf-profile="'+p+'" aria-pressed="'+(bf.profile===p)+'">P'+(p+1)+'</button>').join('')+
    '</div>'+
    '<div class="bfPresetSeg" role="group" aria-label="'+L('Quick presets','Presets rápidos')+'">'+
     '<button type="button" data-bf-preset="freestyle">'+L('Freestyle','Freestyle')+'</button>'+
     '<button type="button" data-bf-preset="full">'+L('Full HUD','HUD completo')+'</button>'+
     '<button type="button" data-bf-preset="minimal">'+L('Minimal','Mínimo')+'</button>'+
     '<button type="button" data-bf-preset="clean">'+L('Clean','Limpio')+'</button>'+
    '</div>'+
   '</div>'+
   '<div class="bfTopRight">'+
    '<button type="button" id="bfGridBtn">'+L('Grid','Cuadrícula')+'</button>'+
    '<button type="button" id="bfSafeBtn">'+L('Safe','Margen')+'</button>'+
    '<button type="button" id="bfStatsBtn">'+L('Stats','Stats')+'</button>'+
    '<button type="button" id="resetOSD">'+L('Reset','Restablecer')+'</button>'+
    '<button type="button" id="practice">'+L('Practice →','Práctica →')+'</button>'+
    '<button type="button" class="primary" id="sendOSD">'+L('Apply to game','Aplicar en el juego')+'</button>'+
   '</div>'+
  '</div>'+
  '<div class="bfWorkbench">'+
   '<aside class="bfCol bfElemPanel">'+
    '<div class="bfElemFilterRow">'+
     '<input type="search" id="bfElemSearch" placeholder="'+L('Search elements…','Filtrar elementos…')+'" aria-label="'+L('Search elements','Filtrar elementos')+'">'+
     '<span class="bfCountBadge" id="bfActiveCount">0/32</span>'+
    '</div>'+
    '<div class="bfElemHead" id="bfElemHead"><b class="kicker">'+L('Elements','Elementos')+'</b><span>P1</span><span>P2</span><span>P3</span></div>'+
    '<div id="bfElemList"></div>'+
   '</aside>'+
   '<div class="bfPreviewCol">'+
    '<div class="visual"><canvas id="screen" width="1280" height="720"></canvas><div id="bfTargets"></div></div>'+
    '<div class="bfInspector">'+
     '<div class="bfInspTop">'+
      '<div class="bfActiveInfo"><b id="bfSelName"></b><small id="bfSelCoord"></small></div>'+
      '<div class="bfSelProfPills" id="bfSelProfPills" role="group" aria-label="'+L('Selected element visibility','Visibilidad del elemento')+'">'+
       [0,1,2].map(p=>'<button type="button" data-bf-sel-prof="'+p+'" title="P'+(p+1)+'">P'+(p+1)+'</button>').join('')+
      '</div>'+
     '</div>'+
     '<div class="bfInspControls">'+
      '<label class="bfStepPair"><span>'+L('Col','Col')+'</span><input type="number" id="bfStepCol" min="0" max="52" step="1"></label>'+
      '<label class="bfStepPair"><span>'+L('Row','Fila')+'</span><input type="number" id="bfStepRow" min="0" max="19" step="1"></label>'+
      '<div class="bfNudgePad" role="group" aria-label="'+L('Nudge element','Mover elemento')+'">'+
       '<button type="button" id="bfNudgeL" title="'+L('Left','Izquierda')+'">←</button>'+
       '<button type="button" id="bfNudgeU" title="'+L('Up','Arriba')+'">↑</button>'+
       '<button type="button" id="bfNudgeD" title="'+L('Down','Abajo')+'">↓</button>'+
       '<button type="button" id="bfNudgeR" title="'+L('Right','Derecha')+'">→</button>'+
      '</div>'+
      '<button type="button" id="bfCenterH" class="bfCenterBtn">'+L('Center H','Centrar H')+'</button>'+
     '</div>'+
     '<p id="osdStatus" class="bfStatus" role="status">'+L('Drag elements on the grid or nudge with arrow keys.','Arrastra elementos en la cuadrícula o ajusta con las flechas.')+'</p>'+
    '</div>'+
    '<div class="bfBottomDock">'+
     '<div class="bfDockCard" id="bfOpticsCard"></div>'+
     '<div class="bfDockCard" id="bfAlarmsCard"></div>'+
    '</div>'+
   '</div>'+
   '<aside class="bfCol bfSettings" id="bfSettings"></aside>'+
  '</div>';

 $('sendOSD').onclick=publish;
 $('practice').onclick=()=>show(5);

 function sampleState(){
  const w=(profile.wind&&+profile.wind.speed>0)?+profile.wind.speed:3.2;
  return {position:[4,14.2,12],velocity:[7,1.8,12],quaternion:[0.99,0.06,0.08,0.04],voltage:3.90*(profile.craft.cells||6),current:18.3,usedMah:420,trip:379,batteryPct:72,wind:w,crashes:2,gForce:1.4,groundEffect:1.02,esc:[0.31,0.29,0.28,0.32],rpm:[15400,15200,15300,15500],time:94.25,waitingForGas:false};
 }
 function bfRenderedWidth(id){
  const s=sampleState();
  const cells=profile?.craft?.cells||6,volt=s.voltage??(3.90*cells),avg=volt/cells;
  if(id===0)return volt.toFixed(1).length+2;
  if(id===1)return avg.toFixed(2).length+2;
  if(id===2)return (s.current??18.3).toFixed(1).length+1;
  if(id===3)return String(Math.round(s.usedMah??191)).length+1;
  if(id===4)return String(Math.round(volt*(s.current??18.3))).length+1;
  if(id===5)return 8;
  if(id===6)return 3;
  if(id===7||id===8)return 6;
  if(id===9)return 4;
  if(id===10)return Math.max(1,String(bf.craft||'').slice(0,16).length);
  if(id===11)return Math.max(1,String(bf.pilot||'').slice(0,16).length);
  if(id===12)return 4;
  if(id===13)return bf.crossStyle===2?1:3;
  if(id===14||id===16)return 9;
  if(id===15)return 11;
  if(id===17)return 4;
  if(id===20)return String(Math.round(Math.hypot(...s.velocity)*(bf.imperial?2.23693629:3.6))).length+1;
  if(id===31)return profile?.flightMode===3?15:8;
  return bfElemBox(id,bf.format)[0];
 }
 function centerElemH(id){
  const [cols]=BF_FMT_DIMS[bf.format]||BF_FMT_DIMS[0];
  const w=bfRenderedWidth(id);
  const targetCol=Math.max(0,Math.min(cols-1,Math.round((cols-w)/2)));
  bf.elems[id][0]=targetCol;
  persist();
  refresh();
 }
 function gridRect(){
  const [cols,rows]=BF_FMT_DIMS[bf.format]||BF_FMT_DIMS[0];
  const gpxW=cols*BF_CELL_W,gpxH=rows*BF_CELL_H,sc=Math.min(1280/gpxW,720/gpxH);
  const w=(gpxW*sc)/1280*100,h=(gpxH*sc)/720*100;
  return {cols,rows,ox:(100-w)*0.5,oy:(100-h)*0.5,w,h};
 }
 function syncProfileHighlight(){
  const p=bf.profile|0;
  document.querySelectorAll('[data-bf-profile]').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.bfProfile===p)));
  const headSpans=$('bfElemHead')?.querySelectorAll('span');
  if(headSpans)headSpans.forEach((sp,idx)=>sp.classList.toggle('activeProf',idx===p));
  document.querySelectorAll('.bfProfCell').forEach(cell=>cell.classList.toggle('activeProf',+cell.dataset.prof===p));
 }
 // Stick viewer preview: the connected radio when it is mapped, otherwise a slow demo movement.
 const screen=$('screen'),still=matchMedia('(prefers-reduced-motion: reduce)');
 let stickFrame=0,dragging=-1;
 new ResizeObserver((_,seen)=>screen.isConnected?drawPreview():seen.disconnect()).observe(screen);
 function previewSticks(){
  if(!bfSticksOn(cam))return [.18,-.22,.08,.42];
  try{
   for(const d of Radio.list()){
    const map=profile.devices?.[d.id],axes=Radio.read(d.index)?.axes;
    if(!axes||map?.length!==4)continue;
    const rc=map.map(m=>Radio.normalize(axes[m.axis],m.min,Number.isFinite(m.center)?m.center:(m.min+m.max)/2,m.max,m.invert,m.deadband??0));
    rc[3]=(rc[3]+1)/2;
    if(rc.every(Number.isFinite))return rc;
   }
  }catch{/* a half set up radio: show the demo */}
  if(still.matches)return [.18,-.22,.08,.42];
  const t=performance.now()/1000;
  return [.6*Math.sin(t*1.3),.5*Math.sin(t*.9+1),.4*Math.sin(t*.7),.45+.25*Math.sin(t*1.1)];
 }
 function drawPreview(){
  const rc=previewSticks();
  draw(sampleState(),rc[3],rc);
  if(bf.showGrid)drawGrid();
  if(!stickFrame&&bfSticksOn(cam))stickFrame=requestAnimationFrame(()=>{stickFrame=0;if(screen.isConnected)drawPreview()});
 }
 // The cells, on whole pixels, the two middle lines clearer; while something is dragged, its row and column.
 function drawGrid(){
  const c=screen.getContext('2d'),{cols,rows,ox,oy,w,h}=gridRect(),W=screen.width,H=screen.height;
  const at=(i,n,o,l,size)=>Math.min(size-1,Math.round((o+l*i/n)/100*size));
  const x=i=>at(i,cols,ox,w,W),y=i=>at(i,rows,oy,h,H);
  c.save();c.setTransform(1,0,0,1,0,0);
  if(dragging>=0){
   const [bw,bh]=bfElemBox(dragging,bf.format),col=bf.elems[dragging][0],row=bf.elems[dragging][1]-bfElemUp(dragging);
   c.fillStyle='rgba(255,155,94,.13)';
   c.fillRect(x(col),y(0),x(col+bw)-x(col),y(rows)-y(0));c.fillRect(x(0),y(row),x(cols)-x(0),y(row+bh)-y(row));
  }
  c.fillStyle='rgba(255,255,255,.09)';
  for(let i=0;i<=cols;i++)c.fillRect(x(i),y(0),1,y(rows)-y(0));
  for(let i=0;i<=rows;i++)c.fillRect(x(0),y(i),x(cols)-x(0),1);
  c.fillStyle='rgba(255,255,255,.3)';
  c.fillRect(Math.round(W/2),y(0),1,y(rows)-y(0));c.fillRect(x(0),Math.round(H/2),x(cols)-x(0),1);
  c.restore();
 }
 function refresh(){
  drawPreview();
  const [cols,rows]=BF_FMT_DIMS[bf.format]||BF_FMT_DIMS[0];
  const tgt=$('bfTargets');
  const g=gridRect();
  tgt.classList.toggle('safe-on',!!bf.showSafe);
  $('bfGridBtn').setAttribute('aria-pressed',String(!!bf.showGrid));
  $('bfSafeBtn').setAttribute('aria-pressed',String(!!bf.showSafe));
  $('bfStatsBtn').setAttribute('aria-pressed',String(!!bf.previewStats));
  const [ec,er]=bf.elems[selected];
  $('bfSelName').textContent=BF_ELEM_NAMES[selected];
  $('bfSelCoord').textContent='COL '+ec+' · ROW '+er+'  ('+cols+'×'+rows+')';
  const scEl=$('bfStepCol'),srEl=$('bfStepRow');
  if(scEl){scEl.max=cols-1;scEl.value=ec}
  if(srEl){srEl.max=rows-1;srEl.value=er}
  document.querySelectorAll('[data-bf-sel-prof]').forEach(b=>{
   const p=+b.dataset.bfSelProf;
   b.setAttribute('aria-pressed',String(!!(bf.elems[selected][2]&(1<<p))));
  });
  const pbit=1<<(bf.profile|0);
  const activeCount=bf.elems.filter(e=>(e[2]&pbit)!==0).length;
  const cnt=$('bfActiveCount');
  if(cnt)cnt.textContent=activeCount+'/32';
  for(const row of document.querySelectorAll('.bfElemRow'))row.classList.toggle('selected',+row.dataset.id===selected);
  syncProfileHighlight();
  for(const b of tgt.children){
   const id=+b.dataset.id,[bw,bh]=bfElemBox(id,bf.format);
   let [col,row]=bf.elems[id];
   if(id===BF_STICKS){col=Math.min(col,cols-bw);row=Math.min(row,rows-bh)} // drawn whole, like in the game
   b.style.left=(g.ox+(col/cols)*g.w)+'%';
   b.style.top=(g.oy+((row-bfElemUp(id))/rows)*g.h)+'%';
   b.style.width=((bw/cols)*g.w)+'%';
   b.style.height=((bh/rows)*g.h)+'%';
   b.classList.toggle('picked',id===selected);
  }
 }
 function moveElem(id,col,row){
  const [cols,rows]=BF_FMT_DIMS[bf.format]||BF_FMT_DIMS[0];
  const up=bfElemUp(id),[bw,bh]=up||id===BF_STICKS?bfElemBox(id,bf.format):[1,1];
  bf.elems[id][0]=Math.max(0,Math.min(cols-bw,Math.round(col)));
  bf.elems[id][1]=Math.max(up,Math.min(rows-bh+up,Math.round(row)));
  refresh();
 }
 function buildTargets(){
  const tgt=$('bfTargets');tgt.replaceChildren();
  if(bf.previewStats||!cam.hud){refresh();return}
  const pbit=1<<(bf.profile|0);
  for(let i=0;i<32;i++){
   if(!(bf.elems[i][2]&pbit))continue;
   if(i===13&&!cam.cross)continue;
   const b=document.createElement('button');
   b.dataset.id=i;b.title=BF_ELEM_NAMES[i];b.setAttribute('aria-label',BF_ELEM_NAMES[i]);
   b.style.zIndex=i===14||i===15?0:1; // the big ones do not cover what is inside
   if(i===15)b.style.clipPath='polygon(0 0,13.4% 0,13.4% 100%,86.6% 100%,86.6% 0,100% 0,100% 100%,0 100%)'; // only its two sides
   const cell=e=>{
    const r=tgt.getBoundingClientRect(),g=gridRect();
    return [(((e.clientX-r.left)/r.width)*100-g.ox)/g.w*g.cols,(((e.clientY-r.top)/r.height)*100-g.oy)/g.h*g.rows];
   };
   let grab=[0,0]; // it stays under the point where it was picked up
   b.onpointerdown=e=>{
    if(e.button)return;
    const [x,y]=cell(e),[bw,bh]=bfElemBox(i,bf.format),g=gridRect(),big=i===BF_STICKS;
    grab=[x-(big?Math.min(bf.elems[i][0],g.cols-bw):bf.elems[i][0]),y-(big?Math.min(bf.elems[i][1],g.rows-bh):bf.elems[i][1])];
    selected=dragging=i;b.setPointerCapture(e.pointerId);refresh();
   };
   b.onpointermove=e=>{
    if(!b.hasPointerCapture(e.pointerId))return;
    const [x,y]=cell(e),[c0,r0]=bf.elems[i];
    if(Math.round(x-grab[0])!==c0||Math.round(y-grab[1])!==r0)moveElem(i,x-grab[0],y-grab[1]);
   };
   b.onlostpointercapture=()=>{dragging=-1;refresh();persist()};
   b.onkeydown=e=>{
    if(!e.key.startsWith('Arrow'))return;
    e.preventDefault();selected=i;
    const [col,row]=bf.elems[i];
    moveElem(i,col+(e.key==='ArrowRight')-(e.key==='ArrowLeft'),row+(e.key==='ArrowDown')-(e.key==='ArrowUp'));
    persist();
   };
   tgt.append(b);
  }
  refresh();
 }
 function buildElemList(){
  const list=$('bfElemList');list.replaceChildren();
  const q=elemFilter.trim().toLowerCase();
  BF_CATEGORIES.forEach(([cat,ids])=>{
   const filtered=q?ids.filter(id=>BF_ELEM_NAMES[id].toLowerCase().includes(q)||cat.toLowerCase().includes(q)):ids;
   if(!filtered.length)return;
   const h=document.createElement('div');h.className='bfCat';h.textContent=cat;list.append(h);
   filtered.forEach(id=>{
    const row=document.createElement('div');row.className='bfElemRow';row.dataset.id=id;
    const btn=document.createElement('button');btn.type='button';btn.textContent=BF_ELEM_NAMES[id];
    btn.title=BF_ELEM_NAMES[id];
    btn.onclick=()=>{selected=id;refresh()};
    row.append(btn);
    for(let p=0;p<3;p++){
     const cell=document.createElement('span');cell.className='bfProfCell';cell.dataset.prof=p;
     const cb=document.createElement('input');cb.type='checkbox';
     cb.checked=!!(bf.elems[id][2]&(1<<p));
     cb.setAttribute('aria-label',BF_ELEM_NAMES[id]+' P'+(p+1));
     cb.dataset.elem=id;cb.dataset.prof=p;
     cb.onchange=()=>{bf.elems[id][2]^=(1<<p);persist();buildTargets()};
     cell.append(cb);
     row.append(cell);
    }
    list.append(row);
   });
  });
  syncProfileHighlight();
 }
 function selRow(parent,label,items,val,id,onChange){
  const r=document.createElement('label');r.className='bfFieldRow';r.textContent=label;
  const s=document.createElement('select');s.id=id;
  items.forEach((t,i)=>s.add(new Option(t,i)));s.value=val;
  s.onchange=()=>onChange(+s.value);r.append(s);parent.append(r);
 }
 function chkRow(parent,label,val,id,onChange){
  const r=document.createElement('label');r.className='bfFieldRow';r.textContent=label;
  const i=document.createElement('input');i.type='checkbox';i.id=id;i.checked=!!val;
  i.onchange=()=>onChange(i.checked);r.append(i);parent.append(r);
 }
 function txtRow(parent,label,val,id,onChange){
  const r=document.createElement('label');r.className='bfFieldRow';r.textContent=label;
  const i=document.createElement('input');i.type='text';i.id=id;i.maxLength=16;i.value=val||'';
  i.oninput=()=>onChange(i.value.toUpperCase().slice(0,16));r.append(i);parent.append(r);
 }
 function buildDock(){
  const optics=$('bfOpticsCard');optics.innerHTML='<span class="bfGroupLabel">'+L('Camera Optics','Óptica de cámara')+'</span>';
  for(const [key,name,a,b] of [['fov','FOV',65,155],['tilt',L('Tilt','Inclinación'),0,65]]){
   optics.append(slider(name,cam[key],a,b,1,'°',v=>{cam[key]=v;persist();refresh()},key));
  }
  const alarms=$('bfAlarmsCard');alarms.innerHTML='<span class="bfGroupLabel">'+L('Alarms','Alarmas')+'</span><div class="bfAlarmsGrid" id="bfAlarmsGrid"></div>';
  const grid=$('bfAlarmsGrid');
  const alarmCell=(label,val,min,max,step,id,fmtBadge,onChange)=>{
   const wrap=document.createElement('label');wrap.className='bfAlarmCell';
   const head=document.createElement('div');head.className='bfAlarmHead';
   const sp=document.createElement('span');sp.textContent=label;
   const badge=document.createElement('small');badge.className='bfVoltBadge';badge.textContent=fmtBadge(val);
   head.append(sp,badge);
   const inp=document.createElement('input');inp.type='number';inp.id=id;inp.min=min;inp.max=max;inp.step=step;inp.value=val;
   inp.onchange=()=>{const v=Math.max(min,Math.min(max,+inp.value||0));inp.value=v;badge.textContent=fmtBadge(v);onChange(v)};
   inp.oninput=()=>{if(inp.value!=='')badge.textContent=fmtBadge(Math.max(min,Math.min(max,+inp.value||0)))};
   wrap.append(head,inp);grid.append(wrap);
  };
  alarmCell(L('Warn cell (cV)','Alerta celda (cV)'),bf.warnCell,250,420,5,'bf-warn-cell',v=>(v/100).toFixed(2)+' V',v=>{bf.warnCell=v;persist();refresh()});
  alarmCell(L('Crit cell (cV)','Crítico celda (cV)'),bf.critCell,250,420,5,'bf-crit-cell',v=>(v/100).toFixed(2)+' V',v=>{bf.critCell=v;persist();refresh()});
  alarmCell(L('Warn mAh','Alerta mAh'),bf.warnMah,0,20000,50,'bf-warn-mah',v=>v>0?v+' mAh':'OFF',v=>{bf.warnMah=v;persist();refresh()});
  alarmCell(L('Warn time (s)','Alerta tiempo (s)'),bf.warnFly,0,3600,10,'bf-warn-fly',v=>v>0?v+' s':'OFF',v=>{bf.warnFly=v;persist();refresh()});
 }
 function buildSettings(){
  const box=$('bfSettings');box.replaceChildren();
  const group=title=>{const d=document.createElement('div');d.className='bfGroup';d.innerHTML='<span class="bfGroupLabel">'+title+'</span>';box.append(d);return d};

  const gfmt=group(L('Display & Font','Formato y fuente'));
  selRow(gfmt,L('Video format','Formato'),BF_FMT_NAMES,bf.format,'bf-format',v=>{
   bf.format=v;bf.elems=bfDefaultsFor(v);persist();buildElemList();buildTargets();
  });
  selRow(gfmt,L('Font style','Fuente'),BF_FONT_NAMES,bf.font,'bf-font',v=>{bf.font=v;persist();refresh()});
  selRow(gfmt,L('Units','Unidades'),[L('Metric','Métrico'),L('Imperial','Imperial')],bf.imperial?1:0,'bf-units',v=>{bf.imperial=!!v;persist();refresh()});
  selRow(gfmt,L('Crosshair','Retícula'),BF_CROSS_NAMES,bf.crossStyle,'bf-cross-style',v=>{bf.crossStyle=v;persist();refresh()});

  const gvis=group(L('Visibility & Speed','Visibilidad y velocidad'));
  chkRow(gvis,L('Show OSD','Mostrar OSD'),cam.hud,'hud-hud',v=>{cam.hud=v;persist();buildTargets()});
  chkRow(gvis,L('Show crosshair','Mostrar retícula'),cam.cross,'hud-cross',v=>{cam.cross=v;persist();buildTargets()});
  chkRow(gvis,L('Ground speed','Velocidad suelo'),bf.groundSpeed,'bf-ground',v=>{bf.groundSpeed=v;persist();refresh()});
  chkRow(gvis,L('Post-flight stats','Stats post-vuelo'),bf.postStats,'bf-post-stats',v=>{bf.postStats=v;persist()});

  const gid=group(L('Identity','Identidad'));
  txtRow(gid,L('Craft name','Nombre dron'),bf.craft,'bf-craft',v=>{bf.craft=v;persist();refresh()});
  txtRow(gid,L('Pilot name','Piloto'),bf.pilot,'bf-pilot',v=>{bf.pilot=v;persist();refresh()});
  const cBtn=document.createElement('button');cBtn.type='button';cBtn.id='bfCenterCraft';cBtn.className='bfCenterCraftBtn';
  cBtn.textContent=''+L('Center craft name','Centrar nombre dron');
  cBtn.onclick=()=>{selected=10;centerElemH(10)};
  gid.append(cBtn);
 }

 // Wire top toolbar profile switcher & quick layout presets
 document.querySelectorAll('[data-bf-profile]').forEach(b=>{
  b.onclick=()=>{
   bf.profile=+b.dataset.bfProfile;
   persist();
   buildTargets();
  };
 });
 document.querySelectorAll('[data-bf-preset]').forEach(b=>{
  b.onclick=()=>{
   const preset=BF_PRESETS[b.dataset.bfPreset];
   if(!preset)return;
   const pbit=1<<(bf.profile|0);
   const onSet=new Set(preset);
   for(let i=0;i<32;i++){
    if(onSet.has(i))bf.elems[i][2]|=pbit;
    else bf.elems[i][2]&=~pbit;
   }
   persist();
   buildElemList();
   buildTargets();
   $('osdStatus').textContent=L('Preset applied to P','Preset aplicado en P')+(bf.profile+1)+': '+b.textContent;
  };
 });

 // Wire element filter input
 $('bfElemSearch').oninput=e=>{
  elemFilter=e?.target?.value??$('bfElemSearch')?.value??'';
  buildElemList();
  refresh();
 };

 // Wire inspector controls
 $('bfStepCol').onchange=e=>{moveElem(selected,+(e?.target?.value??$('bfStepCol').value),bf.elems[selected][1]);persist()};
 $('bfStepRow').onchange=e=>{moveElem(selected,bf.elems[selected][0],+(e?.target?.value??$('bfStepRow').value));persist()};
 $('bfNudgeL').onclick=()=>{moveElem(selected,bf.elems[selected][0]-1,bf.elems[selected][1]);persist()};
 $('bfNudgeR').onclick=()=>{moveElem(selected,bf.elems[selected][0]+1,bf.elems[selected][1]);persist()};
 $('bfNudgeU').onclick=()=>{moveElem(selected,bf.elems[selected][0],bf.elems[selected][1]-1);persist()};
 $('bfNudgeD').onclick=()=>{moveElem(selected,bf.elems[selected][0],bf.elems[selected][1]+1);persist()};
 $('bfCenterH').onclick=()=>centerElemH(selected);
 document.querySelectorAll('[data-bf-sel-prof]').forEach(b=>{
  b.onclick=()=>{
   const p=+b.dataset.bfSelProf;
   bf.elems[selected][2]^=(1<<p);
   persist();
   buildElemList();
   buildTargets();
  };
 });

 $('bfGridBtn').onclick=()=>{bf.showGrid=!bf.showGrid;persist();refresh()};
 $('bfSafeBtn').onclick=()=>{bf.showSafe=!bf.showSafe;persist();refresh()};
 $('bfStatsBtn').onclick=()=>{bf.previewStats=!bf.previewStats;persist();buildTargets()};
 $('resetOSD').onclick=()=>{bf.elems=bfDefaultsFor(bf.format);persist();buildElemList();buildTargets()};

 buildElemList();
 buildDock();
 buildSettings();
 buildTargets();
}
