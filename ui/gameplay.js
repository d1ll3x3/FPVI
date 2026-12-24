'use strict';
// Freestyle and damage settings and live score. Loaded before menu.js: use its globals (profile, persist, show, $) only inside functions.
(()=>{
// id, points, extra per unit, limit, name (en, es), how to do it (en, es).
// Same numbers as kFreestyleTricks in include/fpv/freestyle.hpp; tests/test_freestyle.cpp compares them.
const TRICKS=[
  ['roll',100,0,0,'Roll','Roll','Full turn about the nose, either way','Vuelta completa sobre el morro, a cualquier lado'],
  ['front_flip',120,0,0,'Front flip','Flip frontal','Full turn, nose down first','Vuelta completa empezando por bajar el morro'],
  ['back_flip',100,0,0,'Back flip','Flip atrás','Full turn, nose up first','Vuelta completa empezando por subir el morro'],
  ['diagonal_flip',180,0,0,'Diagonal flip','Flip diagonal','Pitch and roll at the same time','Pitch y roll a la vez'],
  ['yaw_spin',60,0,0,'Yaw spin','Giro de yaw','Fast full yaw while the path stays straight','Vuelta rápida de yaw sin que gire la trayectoria'],
  ['split_s',200,0,0,'Split-S','Split-S','Half roll, then half a loop down','Medio roll y medio looping hacia abajo'],
  ['immelmann',250,0,0,'Immelmann','Immelmann','Half a loop up, then half roll','Medio looping hacia arriba y medio roll'],
  ['power_loop',300,0,0,'Power loop','Power loop','Pull a whole vertical loop, climbing over the top','Looping vertical completo pasando por arriba'],
  ['inverted_hang',150,100,400,'Inverted hang','Vuelo invertido','At least 1 s upside down without turning','Al menos 1 s boca abajo sin girar'],
  ['dive',200,5,500,'Dive','Picado','Nose down for at least 12 m, then pull out','Morro abajo al menos 12 m y recuperar'],
  ['proximity',80,80,400,'Proximity','Proximidad','Over 1 s within 2 m of a surface at 30 km/h or more','Más de 1 s a menos de 2 m de una superficie, a 30 km/h o más'],
  ['matty_flip',350,0,0,'Matty flip','Matty flip','Fly over something, pitch back, float upside down until you come back under it, and finish the flip. Or a loop flown backwards','Pasa por encima de algo, tira de pitch, flota boca abajo hasta volver por debajo y acaba el flip. O un looping volando hacia atrás'],
  ['half_matty',250,0,0,'Half matty','Medio matty','Like the matty flip, but come back with half a roll. Also called reverse split-S','Como el matty flip, pero sales con medio roll. También se llama split-S inverso'],
  ['inverted_spin',200,0,0,'Inverted spin','Yaw invertido','Full yaw while upside down','Vuelta completa de yaw boca abajo'],
  ['rubiks_cube',350,0,0,"Rubik's cube",'Cubo de Rubik','Half roll or flip, half a yaw upside down, and half roll or flip to come out','Medio roll o flip, media vuelta de yaw boca abajo y medio roll o flip para salir'],
  ['barani',450,0,0,'Barani','Barani','Half a loop up, half a yaw on top, and down the other way','Medio looping hacia arriba, media vuelta de yaw en lo alto y bajada al revés'],
  ['juicy_flick',250,0,0,'Juicy flick','Juicy flick','Half flip and half roll in one go, with some yaw, in under 2 s','Medio flip y medio roll seguidos, con algo de yaw, en menos de 2 s'],
  ['vanny_roll',250,0,0,'Vanny roll','Vanny roll','Half a yaw, a roll flying backwards, and half a yaw the same way. The roll pays too','Media vuelta de yaw, un roll volando hacia atrás y otra media al mismo lado. El roll también puntúa'],
  ['stall_turn',200,0,0,'Stall turn','Stall turn','Climb nose up, half a yaw at the top, and down nose first','Sube con el morro arriba, media vuelta de yaw en lo alto y baja de morro'],
  ['orbit',150,0,0,'Orbit','Órbita','A full circle with the nose towards its centre','Un círculo completo con el morro hacia el centro'],
  ['trippy_spin',300,0,0,'Trippy spin','Trippy spin','A full turn round the vertical while tilted beyond the side','Una vuelta completa sobre la vertical, inclinado más allá de estar de lado'],
  ['knife_edge',100,100,300,'Knife edge','A cuchillo','At least 0.7 s flying on your side','Al menos 0,7 s volando de lado'],
];
const UNIT={inverted_hang:'s',dive:'m',proximity:'s',knife_edge:'s'};
const damageName=mode=>[L('Off','Desactivados'),L('Light','Leves'),L('Realistic','Realistas')][mode]||'—';
const number=v=>Math.max(0,Math.round(Number(v)||0)).toLocaleString(es?'es-ES':'en-US');

function pointsText([id,points,per,max]){
  return per?points+' + '+per+'/'+UNIT[id]+' · '+L('max ','máx. ')+max:String(points);
}

function liveText(){
  const live=window.liveState,g=live&&live.gameplay;
  if(!g||typeof serverState==='undefined'||!serverState)return L('Simulator not connected','Simulador sin conexión');
  const parts=[L('Damage: ','Daños: ')+damageName(g.damage),'Freestyle: '+(g.freestyle?L('on','activado'):L('off','desactivado'))];
  // Score of the run, for bridges that send it.
  const run=live.gameplayLive;
  if(g.freestyle&&run&&typeof run==='object'){
    parts.push(L('Score ','Puntos ')+number(run.score));
    if(run.combo>0)parts.push('Combo '+number(run.combo)+' · +'+number(run.pending)+' ×'+(Number(run.multiplier)||1).toFixed(1));
    if(run.best>0)parts.push(L('Best ','Mejor ')+number(run.best));
  }
  return parts.join('   ·   ');
}

window.mountGameplay=el=>{
  const set=change=>{profile.gameplay={...profile.gameplay,...change};persist();refresh()};
  el.className='gpPanel feelCard';
  el.innerHTML=
    '<div class="feelHead">'+
      '<div><h3>'+L('Damage and freestyle','Daños y freestyle')+'</h3>'+
      '<small>'+L('Both are off by default and can also be changed in flight: F8, FEEL tab.','Las dos opciones vienen desactivadas y también se cambian en vuelo: F8, pestaña FEEL.')+'</small></div>'+
      '<span class="gpLive" id="gpLive" role="status"></span>'+
    '</div>'+
    '<div class="gpSettings">'+
      '<div class="gpSetting"><b>'+L('Damage','Daños')+'</b>'+
        '<div class="seg" id="gpDamage" role="group" aria-label="'+L('Damage','Daños')+'">'+
          [0,1,2].map(v=>'<button type="button" data-val="'+v+'">'+damageName(v)+'</button>').join('')+
        '</div><small id="gpDamageNote"></small></div>'+
      '<div class="gpSetting"><b>Freestyle</b>'+
        '<label class="soundToggle"><input type="checkbox" id="gpFreestyle"><span>'+L('Score my tricks','Puntuar mis trucos')+'</span></label>'+
        '<small>'+L('Score, combo and trick names on screen while you fly.','Puntos, combo y nombre de cada truco en pantalla durante el vuelo.')+'</small></div>'+
    '</div>'+
    '<details class="gpTricks" id="gpTricks"><summary>'+L('Tricks and points','Trucos y puntos')+'</summary>'+
      '<table class="gpTable"><thead><tr><th>'+L('Trick','Truco')+'</th><th>'+L('How','Cómo')+'</th><th>'+L('Points','Puntos')+'</th></tr></thead><tbody>'+
        TRICKS.map(t=>'<tr data-trick="'+t[0]+'"><td>'+L(t[4],t[5])+'</td><td>'+L(t[6],t[7])+'</td><td>'+pointsText(t)+'</td></tr>').join('')+
      '</tbody></table>'+
      '<ul class="gpRules">'+
        '<li>'+L('Flips, rolls, yaw spins and power loops without stopping: double ×2.4, triple ×4.2, quad ×6.5.','Flips, rolls, giros de yaw y power loops sin parar: doble ×2,4, triple ×4,2, cuádruple ×6,5.')+'</li>'+
        '<li>'+L('Up to +50% close to a surface and up to +50% for speed. Repeating a trick pays 70, 50, 35 and then 25%.','Hasta +50% cerca de una superficie y hasta +50% por velocidad. Repetir un truco paga 70, 50, 35 y luego 25%.')+'</li>'+
        '<li>'+L('Each new trick within 3 s raises the combo multiplier, up to ×5. After 3 calm seconds the combo is banked; a crash loses it.','Cada truco nuevo antes de 3 s sube el multiplicador del combo, hasta ×5. Tras 3 s de calma se guarda; un choque lo pierde.')+'</li>'+
      '</ul>'+
    '</details>';
  const q=selector=>el.querySelector(selector);
  const refresh=()=>{
    const mode=Math.max(0,Math.min(2,profile.gameplay?.damage|0));
    el.querySelectorAll('#gpDamage button').forEach(b=>b.setAttribute('aria-pressed',String(+b.dataset.val===mode)));
    q('#gpDamageNote').textContent=[
      L('Crashes cost nothing.','Los choques no rompen nada.'),
      L('Hits weaken the props, but the quad always flies.','Los golpes debilitan las hélices, pero el dron siempre vuela.'),
      L('Props can break and a hard crash ends the flight until you reset.','Las hélices se rompen y un choque fuerte acaba el vuelo hasta que reinicies.')
    ][mode];
    q('#gpFreestyle').checked=!!profile.gameplay?.freestyle;
  };
  el.querySelectorAll('#gpDamage button').forEach(b=>b.onclick=()=>set({damage:+b.dataset.val}));
  q('#gpFreestyle').onchange=e=>set({freestyle:e.target.checked});
  refresh();
  // menu.js polls /live twice a second; this only shows what arrived, until the panel goes away.
  const status=()=>{const text=liveText(),out=q('#gpLive');if(out.textContent!==text)out.textContent=text};
  status();
  const timer=setInterval(()=>{if(el.isConnected)status();else clearInterval(timer)},500);
};
})();
