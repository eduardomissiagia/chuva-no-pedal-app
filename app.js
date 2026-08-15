const USER_MINUTES=30;
const WEATHER_URL="https://api.open-meteo.com/v1/forecast";
const GEOCODE_URL="https://geocoding-api.open-meteo.com/v1/search";
const NOMINATIM_URL="https://nominatim.openstreetmap.org/search";
const ROUTE_URL="https://router.project-osrm.org/route/v1/driving/";
let map, routeLayer, markers=[], routePoints=[], forecasts=[];

const $=id=>document.getElementById(id);
const toast=msg=>{const t=$("toast");t.textContent=msg;t.classList.add("show");setTimeout(()=>t.classList.remove("show"),2300)};

function routeAddresses(){
  return {origin:$("origin").value.trim(),destination:$("destination").value.trim()};
}

function restoreAddresses(){
  try{
    const saved=JSON.parse(localStorage.getItem("chuva-no-pedal-addresses"));
    if(saved?.origin) $("origin").value=saved.origin;
    if(saved?.destination) $("destination").value=saved.destination;
  }catch(_){/* mantém os valores padrão */}
}

function esc(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]));}

async function geocode(address){
  const query=address.includes("Brasil")?address:address+", Brasil";
  const nominatimUrl=NOMINATIM_URL+"?format=jsonv2&limit=1&addressdetails=1&countrycodes=br&accept-language=pt-BR&q="+encodeURIComponent(query);
  try{
    const r=await fetch(nominatimUrl,{headers:{"Accept-Language":"pt-BR"}});
    if(r.ok){
      const results=await r.json();
      if(results?.length) return {lat:+results[0].lat,lon:+results[0].lon,name:results[0].display_name};
    }
  }catch(_){/* tenta o serviço alternativo abaixo */}

  const fallbackUrl=GEOCODE_URL+"?name="+encodeURIComponent(address)+"&count=5&language=pt&format=json&countryCode=BR";
  const fallback=await fetch(fallbackUrl);
  if(!fallback.ok) throw new Error("Não foi possível consultar o endereço.");
  const data=await fallback.json();
  if(!data.results?.length) throw new Error("Endereço não encontrado. Informe rua, número, cidade e estado.");
  const result=data.results[0];
  return {lat:+result.latitude,lon:+result.longitude,name:result.name};
}

async function getRoute(a,b){
  const url=ROUTE_URL+`${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&steps=false`;
  const r=await fetch(url); if(!r.ok) throw new Error("Falha ao calcular rota");
  const j=await r.json(); if(j.code!=="Ok"||!j.routes?.[0]) throw new Error("Não foi possível encontrar uma rota de bicicleta.");
  return j.routes[0];
}

function sampleLine(coords,n=7){
  const out=[]; for(let i=0;i<n;i++){const idx=Math.round(i*(coords.length-1)/(n-1));out.push(coords[idx]);} return out;
}

async function getWeather(points,departure){
  const lats=points.map(p=>p[1]).join(",");
  const lons=points.map(p=>p[0]).join(",");
  const url=WEATHER_URL+"?latitude="+lats+"&longitude="+lons+
    "&hourly=precipitation_probability,precipitation,rain,showers,weather_code,temperature_2m,wind_speed_10m"+
    "&forecast_days=16&timezone=America%2FSao_Paulo";
  const r=await fetch(url); if(!r.ok) throw new Error("Falha na previsão meteorológica");
  const raw=await r.json();
  const arr=Array.isArray(raw)?raw:[raw];
  const [date,time]=departure.split("T");
  const [year,month,day]=date.split("-").map(Number);
  const [hh,mm]=time.split(":").map(Number);
  const dep=new Date(year,month-1,day,hh,mm,0,0);
  const result=[];
  for(let i=0;i<points.length;i++){
    const w=arr[i];
    let best=0,bestDiff=Infinity;
    w.hourly.time.forEach((t,k)=>{const d=Math.abs(new Date(t).getTime()-dep.getTime()-((USER_MINUTES*i/(points.length-1))*60000));if(d<bestDiff){bestDiff=d;best=k;}});
    result.push({
      pct:w.hourly.precipitation_probability[best]??0,
      precip:w.hourly.precipitation[best]??0,
      rain:w.hourly.rain[best]??0,
      showers:w.hourly.showers[best]??0,
      code:w.hourly.weather_code[best]??0,
      temp:w.hourly.temperature_2m[best],
      wind:w.hourly.wind_speed_10m[best]
    });
  }
  return result;
}

function riskClass(p){return p>=70?"vhigh":p>=50?"high":p>=25?"med":"low"}
function riskLabel(p){return p>=70?"Muito alto":p>=50?"Alto":p>=25?"Moderado":"Baixo"}
function weatherIcon(code,p){
  if(p>=50||[61,63,65,80,81,82,95,96,99].includes(code)) return "🌧️";
  if([51,53,55,56,57].includes(code)) return "🌦️";
  if([1,2,3].includes(code)) return "⛅";
  return "☀️";
}
function timeAt(i){
  const base=$("departure").value.split(":").map(Number);
  const [year,month,day]=$("travelDate").value.split("-").map(Number);
  const d=new Date(year,month-1,day,base[0],base[1]+Math.round(USER_MINUTES*i/(forecasts.length-1)),0,0);
  return d.toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"});
}

function renderForecast(){
  const max=Math.max(...forecasts.map(x=>x.pct),0);
  $("riskPct").textContent=max+"%";
  $("riskLabel").textContent=riskLabel(max);
  $("riskSub").textContent=max<25?"Probabilidade baixa":max<50?"Probabilidade moderada": "Probabilidade elevada";
  $("weatherIcon").textContent=weatherIcon(forecasts[Math.floor(forecasts.length/2)].code,max);
  $("riskText").textContent=max>=70?"Chuva forte provável em parte importante do percurso. Evite sair nesse horário.":max>=50?"Chuva provável no trajeto. Se precisar sair, leve proteção.":max>=25?"Há chance de chuva em parte do trajeto. Vale levar capa de chuva.":"Baixa chance de chuva durante o percurso.";
  $("timeline").innerHTML=forecasts.map((x,i)=>`<div class="row">
    <div><div class="time">${timeAt(i)}</div><div class="place">${i===0?"Saída":i===forecasts.length-1?"Chegada":"Trecho "+i}</div></div>
    <div class="bar ${riskClass(x.pct)}"></div>
    <div class="chance">${x.pct}%</div>
    <div class="detail">${Math.round(x.temp)}°C<br>${Math.round(x.wind)} km/h</div>
  </div>`).join("");
  $("recommendation").textContent=max>=70?"Evite este horário":max>=50?"Leve capa de chuva":"Pode sair sem preocupação com chuva";
  $("riskSummary").textContent="Risco de chuva: "+riskLabel(max)+" (até "+max+"% no trajeto)";
  $("bestTime").textContent="Previsão baseada no horário escolhido e nos pontos do trajeto.";
  $("updated").textContent="Atualizado "+new Date().toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"});
}

function renderMap(route){
  if(!map) map=L.map("map",{zoomControl:false});
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",{maxZoom:19,attribution:"© OpenStreetMap contributors"}).addTo(map);
  if(routeLayer) routeLayer.clearLayers();
  markers.forEach(m=>m.remove());markers=[];
  const coords=route.geometry.coordinates.map(c=>[c[1],c[0]]);
  routeLayer=L.layerGroup().addTo(map);
  for(let i=0;i<coords.length-1;i++){
    const a=coords[i],b=coords[i+1];
    const risk=forecasts[Math.min(forecasts.length-1,Math.floor(i/(coords.length-1)*forecasts.length))]?.pct??0;
    L.polyline([a,b],{color:risk>=70?"#ed4c4c":risk>=50?"#f27822":risk>=25?"#f0ad18":"#19b976",weight:6,opacity:.9}).addTo(routeLayer);
  }
  const start=coords[0],end=coords[coords.length-1];
  const {origin,destination}=routeAddresses();
  markers.push(L.marker(start).addTo(map).bindPopup("<b>Saída</b><br>"+esc(origin)));
  markers.push(L.marker(end).addTo(map).bindPopup("<b>Chegada</b><br>"+esc(destination)));
  map.fitBounds(L.latLngBounds(coords),{padding:[20,20]});
  $("mapStatus").textContent=(route.distance/1000).toFixed(1)+" km";
}

async function load(){
  try{
    const {origin,destination}=routeAddresses();
    if(!origin||!destination) throw new Error("Informe os endereços de saída e chegada.");
    $("refresh").disabled=true;$("routeUpdate").disabled=true;$("refresh").textContent="Consultando…";$("routeUpdate").textContent="Calculando trajeto…";
    const [a,b]=await Promise.all([geocode(origin),geocode(destination)]);
    const route=await getRoute(a,b);
    $("distance").textContent=(route.distance/1000).toFixed(1)+" km";
    routePoints=sampleLine(route.geometry.coordinates,7);
    forecasts=await getWeather(routePoints,$("travelDate").value+"T"+$("departure").value);
    renderForecast();renderMap(route);
    localStorage.setItem("chuva-no-pedal-addresses",JSON.stringify({origin,destination}));
    toast("Previsão e trajeto atualizados.");
  }catch(e){
    console.error(e);toast(e.message||"Não foi possível atualizar.");
    $("timeline").innerHTML=`<div class="loading">Erro ao atualizar. Verifique sua conexão e tente novamente.</div>`;
  }finally{$("refresh").disabled=false;$("routeUpdate").disabled=false;$("refresh").textContent="↻ Atualizar";$("routeUpdate").textContent="Atualizar trajeto";}
}

$("refresh").addEventListener("click",load);
$("routeUpdate").addEventListener("click",load);
$("origin").addEventListener("keydown",e=>{if(e.key==="Enter") load()});
$("destination").addEventListener("keydown",e=>{if(e.key==="Enter") load()});
$("departure").addEventListener("change",load);
$("travelDate").addEventListener("change",load);
$("mapNav").addEventListener("click",()=>document.querySelector(".map-card").scrollIntoView({behavior:"smooth"}));
$("bestNav").addEventListener("click",()=>toast("Na V2, o horário escolhido é avaliado; a busca automática de melhor janela será a próxima evolução."));
$("reloadNav").addEventListener("click",load);
$("settingsBtn").addEventListener("click",()=>$("origin").focus());
const today=new Date();
const isoDate=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
const lastForecastDay=new Date(today);lastForecastDay.setDate(today.getDate()+15);
$("travelDate").min=isoDate(today);
$("travelDate").max=isoDate(lastForecastDay);
$("travelDate").value=isoDate(today);
restoreAddresses();
load();
