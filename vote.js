/* Group voting for the moto trips overview and road pages.
   Votes are shared via the moto-trips-votes Worker. This browser keeps a random
   token in localStorage and sends only that token. The page shows counts, not names. */
(function(){
var API='https://moto-trips-votes.jay-d31.workers.dev';
var TRIPS=[['big-bend','Big Bend'],['moab-telluride','Moab–Telluride'],['italy','Italy'],['vietnam','Vietnam'],['nepal','Nepal']];
var TOKEN_KEY='motoVoteToken';
var state=null, mine={trip:{},road:{}}, online=true, pending={};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function getToken(){
  try{
    var t=localStorage.getItem(TOKEN_KEY)||'';
    if(/^[0-9a-f]{64}$/.test(t))return t;
    var bytes=new Uint8Array(32);
    crypto.getRandomValues(bytes);
    var hex='';
    for(var i=0;i<bytes.length;i++){var h=bytes[i].toString(16);hex+=h.length===1?'0'+h:h}
    localStorage.setItem(TOKEN_KEY,hex);
    return hex;
  }catch(e){return ''}
}
function setMine(j){
  mine={trip:{},road:{}};
  if(!j)return;
  ['trip','road'].forEach(function(k){
    var list=j[k];
    if(!Array.isArray(list))return;
    list.forEach(function(id){if(typeof id==='string')mine[k][id]=true});
  });
}

/* ---------- voter bar ---------- */
var bars=[];
function buildBar(host){
  var d=host;d.classList.add('voterbar');
  d.innerHTML='<div class="in"><form class="voterform" novalidate>'+
    '<span class="vhint">Your vote is saved in this browser. Tap again to take it back.</span>'+
    '<span class="vstatus" role="status" aria-live="polite"></span></form></div>';
  bars.push(d);
}
function status(msg,bad){bars.forEach(function(b){var s=b.querySelector('.vstatus');s.textContent=msg||'';s.classList.toggle('bad',!!bad)})}
function renderBars(){}

/* ---------- data helpers ---------- */
function item(kind,id){return state&&state[kind]&&state[kind][id]?state[kind][id]:{count:0,voters:[]}}
function hasVoted(kind,id){return !!(mine[kind]&&mine[kind][id])}
function applyLocal(kind,id,vote){
  if(!state)return;
  var it=item(kind,id);
  var had=hasVoted(kind,id);
  if(vote&&!had){it.count++;mine[kind][id]=true}
  if(!vote&&had){it.count=Math.max(0,it.count-1);delete mine[kind][id]}
  state.totals[kind]=Object.keys(state[kind]).reduce(function(a,x){return a+(state[kind][x].count||0)},0);
}

/* ---------- vote buttons ---------- */
function btnHTML(kind,id){return '<div class="votewrap"><button type="button" class="votebtn" data-kind="'+kind+'" data-item="'+id+'" aria-pressed="false"><span class="vico" aria-hidden="true">♡</span><span class="vtxt">Vote</span><span class="vcount">0</span></button></div>'}
function renderButtons(){
  document.querySelectorAll('.votebtn').forEach(function(b){
    var kind=b.getAttribute('data-kind'),id=b.getAttribute('data-item'),it=item(kind,id),voted=hasVoted(kind,id);
    b.querySelector('.vcount').textContent=state?String(it.count):'–';
    b.querySelector('.vico').textContent=voted?'♥':'♡';
    b.querySelector('.vtxt').textContent=voted?'Voted':'Vote';
    b.classList.toggle('mine',voted);
    b.setAttribute('aria-pressed',String(voted));
    b.disabled=!online&&!state;
    b.title=voted?'Remove your vote':'Vote for this';
  });
}
document.addEventListener('click',function(e){
  var b=e.target.closest&&e.target.closest('.votebtn');if(!b)return;
  var token=getToken();
  if(!token){status('Voting needs local storage in this browser.',true);return}
  if(!state){status('Votes are not available right now. Try again in a moment.',true);load();return}
  var kind=b.getAttribute('data-kind'),id=b.getAttribute('data-item'),pk=kind+':'+id;
  if(pending[pk])return;
  var want=!hasVoted(kind,id);
  pending[pk]=true;
  applyLocal(kind,id,want);renderAll();
  fetch(API+'/vote',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token,kind:kind,item:id,vote:want})})
    .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j})})
    .then(function(j){
      state=j;online=true;status('');
      return fetch(API+'/mine',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token})})
        .then(function(r){return r.json().then(function(m){if(r.ok)setMine(m)})})
        .catch(function(){});
    })
    .catch(function(err){applyLocal(kind,id,!want);status('Could not save your vote'+(err&&err.message&&!/fetch|network/i.test(err.message)?': '+err.message:'. The vote service is not reachable right now.'),true);})
    .then(function(){delete pending[pk];renderAll();});
});

/* ---------- totals ---------- */
function renderTotals(){
  document.querySelectorAll('.votetotals').forEach(function(sec){
    var kind=sec.getAttribute('data-kind'),list=sec.querySelector('.vtlist');
    var items=kind==='trip'?TRIPS:Object.keys((state&&state.road)||{}).map(function(id){return [id,null]});
    if(kind==='road'){
      items=roadOrder.map(function(r){return r});
    }
    var rows=items.map(function(p,i){var it=item(kind,p[0]);return {id:p[0],name:p[1],count:it.count,order:i}});
    rows.sort(function(a,b){return b.count-a.count||a.order-b.order});
    var max=Math.max(1,rows.length?rows[0].count:0);
    var html=rows.map(function(r,i){
      return '<li class="vtrow'+(r.count&&i===0?' lead':'')+'"><span class="vtrank">'+(i+1)+'</span><a class="vtname" href="'+esc(r.href||'#')+'">'+esc(r.name)+'</a>'+
        '<span class="vtbar" aria-hidden="true"><i style="width:'+(r.count/max*100)+'%"></i></span>'+
        '<span class="vtcount">'+r.count+'<small> '+(r.count===1?'vote':'votes')+'</small></span>'+
        btnHTML(kind,r.id).replace('class="votewrap"','class="votewrap compact"')+'</li>';
    }).join('');
    list.innerHTML=state?html:'<li class="vtmsg">'+(online?'Loading votes…':'Votes are not available right now. The vote service could not be reached.')+'</li>';
    var t=sec.querySelector('.vttotal');
    t.textContent=state?String(state.totals[kind]):'–';
    renderButtons();
  });
}
var roadOrder=[];
function renderAll(){renderBars();renderTotals();renderButtons();}

function load(){
  var token=getToken();
  if(!token){online=false;renderAll();status('Voting needs local storage in this browser.',true);return Promise.resolve()}
  return Promise.all([
    fetch(API+'/votes',{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()}),
    fetch(API+'/mine',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:token})}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()})
  ]).then(function(pair){state=pair[0];setMine(pair[1]);online=true;status('');renderAll()})
    .catch(function(){online=false;renderAll();status('Votes are not available right now. The vote service could not be reached.',true)});
}

/* ---------- setup ---------- */
function totalsSection(kind){
  var s=document.createElement('section');s.className='votetotals';s.id=kind==='trip'?'trip-votes':'road-votes';s.setAttribute('data-kind',kind);
  var label=kind==='trip'?'trip':'road';
  s.innerHTML='<h2>Vote totals: '+(kind==='trip'?'the 2027 trips':'the legendary roads')+'</h2>'+
    '<div class="vtsum"><div class="big vttotal">–</div><div class="lab">Total '+label+' votes so far. '+(kind==='trip'?'Trip votes are counted separately from Legendary Roads votes.':'Road votes are counted separately from trip votes.')+'</div></div>'+
    '<ol class="vtlist"><li class="vtmsg">Loading votes…</li></ol>';
  return s;
}
function initOverview(){
  var vb=document.getElementById('viewbar');
  var vbar=document.createElement('div');vb.parentNode.insertBefore(vbar,vb.nextSibling);
  buildBar(vbar);
  var tv=document.getElementById('view-trips'),rv=document.getElementById('view-roads');
  tv.insertBefore(totalsSection('trip'),tv.firstChild);
  rv.insertBefore(totalsSection('road'),rv.firstChild);
  // trip cards
  var map={'big-bend-moto-2027':'big-bend','moab-telluride-moto-2027':'moab-telluride','italy-moto-2027':'italy','vietnam-moto-2027':'vietnam','nepal-moto-2027':'nepal'};
  tv.querySelectorAll('#trips article.trip').forEach(function(card){
    var id=null;card.querySelectorAll('a[href]').forEach(function(a){var h=a.getAttribute('href')||'';for(var k in map){if(!id&&h.indexOf('https://'+k+'.onrender.com')===0)id=map[k]}});
    if(!id)return;
    card.querySelector('.body').insertAdjacentHTML('beforeend',btnHTML('trip',id));
  });
  // road cards
  rv.querySelectorAll('#roads article.trip').forEach(function(card){
    var a=card.querySelector('a.btn[href^="roads/"]');if(!a)return;
    var id=a.getAttribute('href').replace('roads/','').replace('.html','');
    var name=card.querySelector('h3').textContent.split(' · ')[0];
    roadOrder.push([id,name,'roads/'+id+'.html']);
    card.querySelector('.body').insertAdjacentHTML('beforeend',btnHTML('road',id));
  });
  // totals rows link to cards' detail pages
  TRIPS.forEach(function(t,i){t.href={'big-bend':'https://big-bend-moto-2027.onrender.com','moab-telluride':'https://moab-telluride-moto-2027.onrender.com',italy:'https://italy-moto-2027.onrender.com',vietnam:'https://vietnam-moto-2027.onrender.com',nepal:'https://nepal-moto-2027.onrender.com'}[t[0]]});
  roadOrder.forEach(function(r){r.href=r[2]});
}
function initRoad(){
  var id=location.pathname.split('/').pop().replace('.html','');
  var main=document.querySelector('main');
  var bar=document.createElement('div');
  var nav=document.querySelector('nav');nav.parentNode.insertBefore(bar,nav);
  buildBar(bar);bar.className='voterbar roadpage';
  var name=(document.querySelector('h1')||{}).textContent||'this road';
  var box=document.createElement('div');box.className='roadvote';
  box.innerHTML='<div class="rvtxt"><strong>Like '+esc(name)+' for the group?</strong> <span>Vote here or on the Legendary Roads overview.</span></div>'+btnHTML('road',id);
  var g=document.getElementById('glance');g.appendChild(box);
  roadOrder=[[id,name,location.pathname]];
}
if(document.getElementById('view-trips'))initOverview();else if(document.getElementById('glance')&&/\/roads\//.test(location.pathname))initRoad();
renderBars();
load();
setInterval(function(){if(!document.hidden)load()},60000);
document.addEventListener('visibilitychange',function(){if(!document.hidden)load()});
window.addEventListener('storage',function(e){if(e.key===TOKEN_KEY)load()});
})();
