/* Route map: Leaflet + OpenStreetMap tiles; geometry comes from a local GeoJSON file (no router calls on the live page). */
(function(){
var COLORS=['#d7301f','#1f78b4','#2e9e44','#f08a00','#7b3fa0','#a8541a','#e0338f','#00897b','#5c6bc0','#9e9d24'];
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
function init(el){
  var src=el.getAttribute('data-src');
  el.innerHTML='<div class="rm-map" role="img" aria-label="Route map"></div><div class="rm-bar"></div><ul class="rm-legend"></ul><div class="rm-key"></div><p class="rm-note"></p>';
  var mapEl=el.querySelector('.rm-map'),bar=el.querySelector('.rm-bar'),leg=el.querySelector('.rm-legend'),key=el.querySelector('.rm-key'),note=el.querySelector('.rm-note');
  if(!window.L){mapEl.innerHTML='<p style="padding:1rem">The map could not load (Leaflet unavailable).</p>';return}
  var map=L.map(mapEl,{scrollWheelZoom:false,zoomSnap:0.25});map.setView([30,-100],4);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:17,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'}).addTo(map);
  map.on('click',function(){map.scrollWheelZoom.enable()});
  mapEl.addEventListener('mouseleave',function(){map.scrollWheelZoom.disable()});
  fetch(src).then(function(r){if(!r.ok)throw new Error(r.status);return r.json()}).then(function(d){draw(d)}).catch(function(e){mapEl.innerHTML='<p style="padding:1rem">The route map could not load ('+esc(e.message)+').</p>'});
  function draw(d){
    var u=d.units||'mi',days={},order=[],feats=d.features;
    feats.forEach(function(f){var p=f.properties;if(f.geometry.type==='LineString'&&(p.type==='day'||p.type==='return')){
      if(!days[p.day]){days[p.day]={len:0,approx:false};order.push(p.day)} days[p.day].len+=p.len||0; if(p.approx)days[p.day].approx=true}});
    order.sort(function(a,b){return a-b});
    var color={};order.forEach(function(dn,i){color[dn]=COLORS[i%COLORS.length]});
    var layers={},alt=L.layerGroup(),truck=L.layerGroup(),all=L.featureGroup(),rideB=L.featureGroup(),has={truck:0,alt:0,approx:0,ret:0,paved:0};
    order.forEach(function(dn){layers[dn]=L.featureGroup().addTo(map)});
    function popup(p){
      var t=p.type,h='<div class="rm-pop"><b>'+esc(p.type==='truck'?'Ride from London rental pickup to the start':p.type==='alt'?(p.label||'Alternate')+' · paved alternate':(p.label||('Day '+p.day)))+'</b>'+esc(p.name);
      var m=[];
      if(p.dist)m.push('Plan: '+esc(p.dist));
      if(p.len)m.push('this line: ~'+p.len+' '+u);
      if((t==='day'||t==='return')&&days[p.day])m.push('mapped day total: ~'+Math.round(days[p.day].len)+' '+u);
      if(m.length)h+='<br><small>'+m.join(' · ')+'</small>';
      if(p.approx)h+='<br><small><b style="display:inline">Approximate.</b> '+esc(p.note||'Traced from OpenStreetMap roads and tracks, not a surveyed GPX. Check the real route and current conditions before riding.')+'</small>';
      return h+'</div>'}
    function line(f){
      var p=f.properties,ll=f.geometry.coordinates.map(function(c){return [c[1],c[0]]}),c=color[p.day]||'#777',group,ls=[];
      if(p.type==='truck'){has.truck=1;ls.push(L.polyline(ll,{color:'#7c7c7c',weight:3,opacity:.85}));group=truck}
      else if(p.type==='alt'){has.alt=1;ls.push(L.polyline(ll,{color:c,weight:4,opacity:.95,dashArray:'1 8',lineCap:'round'}));group=alt}
      else if(p.type==='return'){has.ret=1;ls.push(L.polyline(ll,{color:'#fff',weight:6,opacity:.7}),L.polyline(ll,{color:c,weight:3,opacity:1,dashArray:'1 7',lineCap:'round'}));group=layers[p.day]}
      else{
        ls.push(L.polyline(ll,{color:'#fff',weight:8,opacity:.85}));
        if(p.approx){has.approx=1;ls.push(L.polyline(ll,{color:c,weight:5,opacity:1,dashArray:'10 8'}))}else{has.paved=1;ls.push(L.polyline(ll,{color:c,weight:5,opacity:1}))}
        group=layers[p.day]}
      ls.forEach(function(l){l.bindPopup(popup(p));group.addLayer(l);all.addLayer(l);if(p.type!=='truck')rideB.addLayer(l)});
    }
    feats.filter(function(f){return f.geometry.type==='LineString'}).forEach(line);
    truck.addTo(map);alt.addTo(map);
    // stops
    feats.filter(function(f){return f.geometry.type==='Point'}).forEach(function(f){
      var p=f.properties,ll=[f.geometry.coordinates[1],f.geometry.coordinates[0]],m;
      if(p.type==='poi'){m=L.circleMarker(ll,{radius:4,color:'#fff',weight:1.5,fillColor:'#444',fillOpacity:.95}).bindTooltip(esc(p.name),{direction:'top',className:'rm-lbl rm-poi'})}
      else{m=L.marker(ll,{icon:L.divIcon({className:'',html:'<div class="rm-pin'+(p.type==='base'?' base':'')+'">'+esc(p.n)+'</div>',iconSize:[26,26],iconAnchor:[13,13]}),zIndexOffset:500}).bindTooltip(esc(p.name),{permanent:!p.nolabel,direction:p.n==='B'?'bottom':'right',offset:p.n==='B'?[0,12]:[12,0],className:'rm-lbl'}).bindPopup('<div class="rm-pop"><b>'+esc(p.n)+' · '+esc(p.name)+'</b><small>'+(p.type==='base'?'Start, finish or pickup · ':'Stage area · ')+esc(p.nights)+'</small></div>')}
      m.addTo(map);if(p.type!=='poi'){all.addLayer(m);if(!p.far)rideB.addLayer(m)}
    });
    // controls
    var rideBounds=rideB.getBounds(),allBounds=all.getBounds();
    function fit(b){map.fitBounds(b,{padding:[34,34],animate:false})}
    fit(rideBounds);
    var html='<button type="button" data-a="ride">Zoom to the rally corridor</button>';
    if(has.truck)html+='<button type="button" data-a="all">Zoom to whole trip incl. London leg</button><label><input type="checkbox" data-t="truck" checked> London → Lizard Point leg</label>';
    if(has.alt)html+='<label><input type="checkbox" data-t="alt" checked> Paved alternates (dotted)</label>';
    bar.innerHTML=html;
    bar.addEventListener('click',function(e){var a=e.target.getAttribute&&e.target.getAttribute('data-a');if(a==='ride')fit(rideBounds);if(a==='all')fit(allBounds)});
    bar.addEventListener('change',function(e){var t=e.target.getAttribute('data-t');if(!t)return;var g=t==='truck'?truck:alt;if(e.target.checked)g.addTo(map);else map.removeLayer(g)});
    // legend
    var sel=null;
    leg.innerHTML=order.map(function(dn){var f=feats.filter(function(x){return x.properties.day===dn&&x.properties.label})[0];var lab=f?f.properties.label:'Day '+dn;
      return '<li data-d="'+dn+'" style="--c:'+color[dn]+'" title="Click to zoom to this day"><i></i><span><b>'+esc(lab)+'</b>'+(d.days&&d.days[dn]?' · '+esc(d.days[dn]):'')+' · ~'+Math.round(days[dn].len)+' '+esc(u)+'</span></li>'}).join('');
    leg.addEventListener('click',function(e){var li=e.target.closest('li');if(!li)return;var dn=li.getAttribute('data-d');
      if(sel===dn){sel=null;order.forEach(function(k){layers[k].eachLayer(function(l){l.setStyle({opacity:l.options._o})})});[].forEach.call(leg.children,function(c){c.classList.remove('off')});fit(rideBounds);return}
      sel=dn;order.forEach(function(k){layers[k].eachLayer(function(l){if(l.options._o==null)l.options._o=l.options.opacity;l.setStyle({opacity:String(k)===dn?l.options._o:.12})})});
      [].forEach.call(leg.children,function(c){c.classList.toggle('off',c!==li)});fit(layers[dn].getBounds())});
    // key
    var k=[];
    if(has.paved)k.push('<span><b style="border-top:5px solid #555"></b>Solid: paved or main road</span>');
    if(has.approx)k.push('<span><b style="border-top:5px dashed #555"></b>Dashed: approximate stage corridor (rally route is secret)</span>');
    if(has.alt)k.push('<span><b style="border-top:4px dotted #555"></b>Dotted: paved alternate</span>');
    if(has.ret)k.push('<span><b style="border-top:3px dotted #555"></b>Fine dots: post-rally ride to Inverness</span>');
    if(has.truck)k.push('<span><b style="border-top:3px solid #7c7c7c"></b>Gray: optional ride from the London rental pickup to Lizard Point</span>');
    k.push('<span><span class="rm-pin" style="display:inline-block;width:18px;height:18px;line-height:14px;font-size:11px;vertical-align:middle">1</span> Stage corridor point</span>');
    if(feats.some(function(f){return f.properties.type==='base'}))k.push('<span><span class="rm-pin base" style="display:inline-block;width:18px;height:18px;line-height:14px;font-size:11px;vertical-align:middle">1</span> Base, start or end</span>');
    key.innerHTML=k.join('');
    note.textContent=d.note||'Click a line or marker for details. Click the map to enable scroll-wheel zoom. Dashed sections are approximate: traced from OpenStreetMap, not a surveyed route.';
    setTimeout(function(){map.invalidateSize();fit(rideBounds)},200);
    window.__rmReady=true;
  }
}
function go(){var n=document.querySelectorAll('.rm[data-src]');for(var i=0;i<n.length;i++)init(n[i])}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',go);else go();
})();
