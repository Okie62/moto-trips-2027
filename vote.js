/* Group voting for the moto trips overview and road pages. Votes are shared via the moto-trips-votes Worker (Cloudflare D1). */
(function(){
var API='https://moto-trips-votes.jay-d31.workers.dev';
var TRIPS=[['big-bend','Big Bend'],['moab-telluride','Moab–Telluride'],['italy','Italy'],['vietnam','Vietnam'],['nepal','Nepal']];
var KEY='motoVoteName';
var state=null, online=true, pending={};
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function getName(){try{return localStorage.getItem(KEY)||''}catch(e){return ''}}
function setName(n){try{if(n)localStorage.setItem(KEY,n);else localStorage.removeItem(KEY)}catch(e){}}
function nkey(n){return String(n||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLocaleLowerCase('en-US')}
function cleanName(raw){var n=String(raw||'').normalize('NFKC').replace(/\s+/g,' ').trim();if(n.length<1||n.length>24)return null;if(!/^[\p{L}\p{M}][\p{L}\p{M} .''-]*$/u.test(n))return null;return n}

/* ---------- voter bar ---------- */
var bars=[];
function buildBar(host){
  var d=host;d.classList.add('voterbar');
  d.innerHTML='<div class="in"><form class="voterform" novalidate>'+
    '<label class="vl">Voting as:</label>'+
    '<span class="vname" hidden></span>'+
    '<input class="vinput" type="text" maxlength="24" placeholder="Your first name" autocomplete="given-name" aria-label="Your first name">'+
    '<button class="vsave" type="submit">Save</button>'+
    '<button class="vchange" type="button" hidden>Change</button>'+
    '<span class="vhint">One vote per person for each trip or road. Tap again to take it back.</span>'+
    '<span class="vstatus" role="status" aria-live="polite"></span></form></div>';
  bars.push(d);
  var form=d.querySelector('form'),inp=d.querySelector('.vinput');
  form.addEventListener('submit',function(e){e.preventDefault();var n=cleanName(inp.value);
    if(!n){status('Please enter a first name (letters only, up to 24).',true);inp.focus();return}
    setName(n);status('');renderAll();});
  d.querySelector('.vchange').addEventListener('click',function(){setName('');renderAll();inp.focus();});
}
function status(msg,bad){bars.forEach(function(b){var s=b.querySelector('.vstatus');s.textContent=msg||'';s.classList.toggle('bad',!!bad)})}
function renderBars(){
  var n=getName();
  bars.forEach(function(b){
    b.querySelector('.vname').textContent=n;b.querySelector('.vname').hidden=!n;
    b.querySelector('.vinput').hidden=!!n;b.querySelector('.vsave').hidden=!!n;
    b.querySelector('.vchange').hidden=!n;
  });
}

/* ---------- data helpers ---------- */
function item(kind,id){return state&&state[kind]&&state[kind][id]?state[kind][id]:{count:0,voters:[]}}
function hasVoted(kind,id){var me=nkey(getName());if(!me)return false;return item(kind,id).voters.some(function(v){return nkey(v)===me})}
function applyLocal(kind,id,vote){
  var me=getName(),k=nkey(me),it=item(kind,id);
  var had=it.voters.some(function(v){return nkey(v)===k});
  if(vote&&!had)it.voters.push(me);
  if(!vote&&had)it.voters=it.voters.filter(function(v){return nkey(v)!==k});
  it.count=it.voters.length;
  state.totals[kind]=Object.keys(state[kind]).reduce(function(a,x){return a+state[kind][x].count},0);
}

/* ---------- vote buttons ---------- */
function btnHTML(kind,id){return '<div class="votewrap"><button type="button" class="votebtn" data-kind="'+kind+'" data-item="'+id+'" aria-pressed="false"><span class="vico" aria-hidden="true">♡</span><span class="vtxt">Vote</span><span class="vcount">0</span></button><span class="vwho"></span></div>'}
function renderButtons(){
  var me=getName();
  document.querySelectorAll('.votebtn').forEach(function(b){
    var kind=b.getAttribute('data-kind'),id=b.getAttribute('data-item'),it=item(kind,id),mine=hasVoted(kind,id);
    b.querySelector('.vcount').textContent=state?String(it.count):'–';
    b.querySelector('.vico').textContent=mine?'♥':'♡';
    b.querySelector('.vtxt').textContent=mine?'Voted':'Vote';
    b.classList.toggle('mine',mine);
    b.setAttribute('aria-pressed',String(mine));
    b.disabled=!online&&!state;
    var who=b.parentNode.querySelector('.vwho');
    if(who)who.textContent=it.voters.length?it.voters.join(', '):'';
    b.title=me?(mine?'Remove your vote':'Vote for this'):'Enter your name at the top to vote';
  });
}
document.addEventListener('click',function(e){
  var b=e.target.closest&&e.target.closest('.votebtn');if(!b)return;
  var me=getName();
  if(!me){status('Enter your first name here first, then vote.',true);var bar=bars.filter(function(x){return x.offsetParent})[0]||bars[0];if(bar){bar.scrollIntoView({block:'center',behavior:'smooth'});bar.querySelector('.vinput').focus({preventScroll:true})}return}
  if(!state){status('Votes are not available right now. Try again in a moment.',true);load();return}
  var kind=b.getAttribute('data-kind'),id=b.getAttribute('data-item'),pk=kind+':'+id+':'+nkey(me);
  if(pending[pk])return;
  var want=!hasVoted(kind,id);
  pending[pk]=true;
  applyLocal(kind,id,want);renderAll();
  fetch(API+'/vote',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:me,kind:kind,item:id,vote:want})})
    .then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||('HTTP '+r.status));return j})})
    .then(function(j){state=j;online=true;status('');})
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
    var rows=items.map(function(p,i){var it=item(kind,p[0]);return {id:p[0],name:p[1],count:it.count,voters:it.voters,order:i}});
    rows.sort(function(a,b){return b.count-a.count||a.order-b.order});
    var max=Math.max(1,rows.length?rows[0].count:0);
    var html=rows.map(function(r,i){
      return '<li class="vtrow'+(r.count&&i===0?' lead':'')+'"><span class="vtrank">'+(i+1)+'</span><a class="vtname" href="'+esc(r.href||'#')+'">'+esc(r.name)+'</a>'+
        '<span class="vtbar" aria-hidden="true"><i style="width:'+(r.count/max*100)+'%"></i></span>'+
        '<span class="vtcount">'+r.count+'<small> '+(r.count===1?'vote':'votes')+'</small></span>'+
        '<span class="vtvoters">'+(r.voters.length?esc(r.voters.join(', ')):'<em>No votes yet</em>')+'</span>'+
        btnHTML(kind,r.id).replace('class="votewrap"','class="votewrap compact"').replace(/<span class="vwho"><\/span>/,'')+'</li>';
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
  return fetch(API+'/votes',{cache:'no-store'}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json()})
    .then(function(j){state=j;online=true;renderAll()})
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
window.addEventListener('storage',function(e){if(e.key===KEY)renderAll()});
})();
