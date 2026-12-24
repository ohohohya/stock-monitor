'use strict';
/* 股票儀表板公開版 — 訪客瀏覽器直接抓公開來源，無伺服器、無私人資料。
   快照（SNAP）為建置時查核過的歷史/慢變資料，開啟先顯示並標時間，背景抓即時更新。 */
const CFG = window.__DASHBOARD_CONFIG__ || {mode:'public'};
const SNAP = window.__DASHBOARD_SNAP__ || {};
const FC = window.FinanceCore;
const DEFAULT_WATCH = [
  {code:'TAIEX',name:'加權指數',kind:'index',tv:'TWSE:IX0001',fm:'TAIEX',dec:2},
  {code:'TX',name:'台指期近月',kind:'futures',dec:0},
  {code:'TPEX',name:'櫃買指數',kind:'index',tv:'TPEX:IX0043',fm:'TPEx',dec:2},
  {code:'USDTWD',name:'台匯 USD/TWD',kind:'fx',tv:'FX_IDC:USDTWD',dec:3},
  {code:'2330',name:'台積電',kind:'stock',tv:'TWSE:2330',dec:0},
  {code:'2454',name:'聯發科',kind:'stock',tv:'TWSE:2454',dec:0},
  {code:'3037',name:'欣興',kind:'stock',tv:'TWSE:3037',dec:1},
  {code:'5274',name:'信驊',kind:'stock',tv:'TPEX:5274',dec:0},
  {code:'2317',name:'鴻海',kind:'stock',tv:'TWSE:2317',dec:1},
  {code:'0050',name:'元大台灣50',kind:'etf',tv:'TWSE:0050',dec:2},
  {code:'0052',name:'富邦科技',kind:'etf',tv:'TWSE:0052',dec:2},
  {code:'00935',name:'野村臺灣新科技50',kind:'etf',tv:'TWSE:00935',dec:2},
  {code:'00631L',name:'元大台灣50正2',kind:'etf',tv:'TWSE:00631L',dec:2},
  {code:'00685L',name:'群益台灣加權正2',kind:'etf',tv:'TWSE:00685L',dec:2},
  {code:'00981A',name:'主動統一台股增長',kind:'etf',tv:'TWSE:00981A',dec:2},
  {code:'00403A',name:'主動統一升級50',kind:'etf',tv:'TWSE:00403A',dec:2},
  {code:'00642U',name:'元大S&P石油',kind:'etf',tv:'TWSE:00642U',dec:2},
  {code:'00632R',name:'元大台灣50反1',kind:'etf',tv:'TWSE:00632R',dec:2},
];
/* 期貨夜盤資格：期交所盤後交易股票類官方清單（2026-12-14 查證 6 檔）→ 現股代號。
   官方頁面瀏覽器端 CORS 不通，資格表隨建置快照更新；新增股票依此表自動判定。 */
const NIGHT_MAP = SNAP.nightMap || {'2330':{fut:'CDF',label:'台積電期貨'},'2303':{fut:'CCF',label:'聯電期貨'},
  '0050':{fut:'NYF',label:'元大台灣50ETF期貨'},'00679B':{fut:'RZF',label:'元大美債20年ETF期貨'}};
const LS_KEY=CFG.storageKey || 'tw-stock-dashboard-public-v2';
const PREF_KEY=LS_KEY+'-prefs';
function normalizeProxyUrl(raw){
  const s=String(raw||'').trim().replace(/\/+$/,'');
  if(!s)return '';
  if(/^https:\/\/[a-zA-Z0-9._-]+(:\d+)?(\/.*)?$/.test(s))return s;
  if(/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/.*)?$/.test(s))return s;
  return '';
}
function urlProxyParam(){
  try{return normalizeProxyUrl(new URLSearchParams(location.search).get('proxy'));}catch(e){return '';}
}
function isTrustedDefaultProxy(u){
  if(!u)return false;
  const def=normalizeProxyUrl(CFG.proxyBase||'');
  if(def&&u===def)return true;
  if(/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/.*)?$/.test(u))return true;
  try{return sessionStorage.getItem('tw-stock-approved-proxy')===u;}catch(e){return false;}
}
function loadPrefs(){try{return JSON.parse(localStorage.getItem(PREF_KEY)||'{}');}catch(e){return {};}}
function savePrefs(){try{localStorage.setItem(PREF_KEY,JSON.stringify({gridCols:state.gridCols,cardScale:state.cardScale,proxyBase:state.proxyBase}));}catch(e){}}
const _p0=loadPrefs();
const _urlProxyRaw=urlProxyParam();
const _pendingUrlProxy=_urlProxyRaw&&!isTrustedDefaultProxy(_urlProxyRaw)?_urlProxyRaw:'';
const state = {
  watch: loadWatch(), cards:{}, risk:{}, night:{}, flash:null, sector:SNAP.sector, chip:SNAP.chip||{},
  etfDetail:SNAP.etf||{}, intraday5m:{...(SNAP.intraday5m||{})}, intraday5mAt:{},
  margin:SNAP.margin||null, foreignOi:SNAP.foreignOi||[], instTotal:SNAP.instTotal||[], instDetail:SNAP.instDetail||null, marketStats:SNAP.marketStats||null,
  intervalSec:15, filter:'all', sort:'default', tab:'cards', flipped:new Set(), colorMode:'tw',
  gridCols:_p0.gridCols||'auto', cardScale:_p0.cardScale||'1', proxyBase:normalizeProxyUrl(_p0.proxyBase||''),
  pendingUrlProxy:_pendingUrlProxy,
  lastQuoteAt:null, lastQuoteCheckAt:null, lastFullAt:null, lastRelayAt:0, errors:{}, sourceStatus:{}, directory:null, tdcc:null,
  sectorKind:'official', sectorPeriod:'5', sectorZoom:1, openAux:{compare:false,etf:false,news:true,verify:false,portfolio:!!CFG.defaultPortfolioOpen},
  undo:null, editMode:false, scenario:null, verifyOpen:false, riskDetail:false,
};
function proxyBase(){
  const u=urlProxyParam();
  if(u&&isTrustedDefaultProxy(u))return u;
  return normalizeProxyUrl(state.proxyBase)||normalizeProxyUrl(CFG.proxyBase||'');
}
function loadWatch(){
  try{const raw=localStorage.getItem(LS_KEY);if(raw){const j=JSON.parse(raw);
    if(Array.isArray(j.watch)&&j.watch.length){
      const meta=new Map(DEFAULT_WATCH.map(w=>[w.code,w]));
      return j.watch.filter(w=>w&&w.code).map(w=>({...meta.get(w.code),...w,
        kind:w.kind||meta.get(w.code)?.kind||'stock',tv:w.tv||meta.get(w.code)?.tv||'',
        fm:w.fm||meta.get(w.code)?.fm||w.code,dec:w.dec??meta.get(w.code)?.dec??2}));
    }}}catch(e){}
  return DEFAULT_WATCH.map(w=>({...w}));
}
function saveWatch(){try{localStorage.setItem(LS_KEY,JSON.stringify({watch:state.watch}))}catch(e){}}
/* ---------- utils ---------- */
const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function safeUrl(u){const s=String(u||'').trim();return /^https?:\/\//i.test(s)?s:'#';}
const num=v=>{if(v==null||v==='')return null;const n=Number(String(v).replace(/,/g,''));return Number.isFinite(n)?n:null};
const r2=n=>n==null?null:Math.round(n*100)/100;
function fmt(v,dec=2){if(v==null||!Number.isFinite(v))return '—';
  return v.toLocaleString('zh-TW',{minimumFractionDigits:dec,maximumFractionDigits:dec});}
function signed(v,dec=2){if(v==null||!Number.isFinite(v))return '—';return (v>0?'+':v<0?'−':'')+fmt(Math.abs(v),dec);}
function dirClass(v){if(v==null||v===0)return 'flat';
  const up=v>0;return (state.colorMode==='tw'?up:!up)?'up':'down';}
const TP_FORMATTER=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Taipei',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',weekday:'short'});
function tpParts(ms=Date.now()){
  const p=Object.fromEntries(TP_FORMATTER.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
  return {year:+p.year,month:+p.month,day:+p.day,hour:+p.hour,minute:+p.minute,second:+p.second,weekday:p.weekday};
}
function tpNow(){const p=tpParts();return new Date(p.year,p.month-1,p.day,p.hour,p.minute,p.second);}
function tpDateStr(d=tpNow()){return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
function latestRefDate(){return state.cards['TAIEX']?.quoteDate||expectedLatestTradeDay()||tpDateStr();}
function normDateStr(v){if(!v)return '';const s=String(v).trim();if(/^\d{8}/.test(s))return `${s.slice(0,4)}-${s.slice(4,6)}-${s.slice(6,8)}`;return s.slice(0,10);}
function dateSpan(v,label,opts){
  const d=normDateStr(v),txt=label!=null?String(label):(d||'暫缺'),ref=latestRefDate();
  if(!d)return `<span class="date-stale">${esc(txt)}</span>`;
  if(opts?.kind==='tdcc'){
    const age=(Date.parse(ref+'T00:00:00Z')-Date.parse(d+'T00:00:00Z'))/864e5;
    if(Number.isFinite(age)&&age<=7)return esc(txt);
    return `<span class="date-stale">${esc(txt)}</span>`;
  }
  let effRef=ref;
  if(opts?.kind==='postclose'||opts?.kind==='margin'){
    const ses=sessionInfo();
    const cutoffMins=opts.kind==='margin'?1260:900;
    if(ses.isTradingDay&&ses.mins<cutoffMins&&ref===ses.today){
      effRef=FC.prevTradingDay(ses.today,SNAP.calendar||null)||ref;
    }
  }
  if(d<effRef)return `<span class="date-stale">${esc(txt)}</span>`;
  return esc(txt);
}
function stampOf(ms){const p=tpParts(ms);return `${p.year}-${String(p.month).padStart(2,'0')}-${String(p.day).padStart(2,'0')} ${String(p.hour).padStart(2,'0')}:${String(p.minute).padStart(2,'0')}:${String(p.second).padStart(2,'0')}`;}
function hmOf(ms){return stampOf(ms).slice(11,16);}
async function fetchTO(url,ms=12000,opts={}){
  const ctl=new AbortController();const t=setTimeout(()=>ctl.abort(),ms);
  try{const r=await fetch(url,{...opts,signal:ctl.signal});
    if(!r.ok){const e=new Error('HTTP '+r.status);e.httpStatus=r.status;throw e;}return r;}
  catch(e){if(e&&e.name==='AbortError'&&!e.httpStatus)e.httpStatus=504;throw e;}
  finally{clearTimeout(t);}
}
async function fetchJson(url,ms){return (await fetchTO(url,ms)).json();}
async function fetchText(url,ms){return (await fetchTO(url,ms)).text();}
function setSource(key,label,okOrStatus,detail,meta={}){
  const rec=FC.createSourceRecord(state.sourceStatus[key],{
    source:meta.primarySource||meta.source||label,
    label,
    status:okOrStatus,
    detail,
    marketTimeZone:meta.marketTimeZone,
    marketTimestamp:meta.marketTimestamp,
    fetchedAt:meta.fetchedAt??Date.now(),
    dataDate:meta.dataDate,
    lastSuccessAt:meta.lastSuccessAt,
    fallbackSuccessAt:meta.fallbackSuccessAt,
    effectiveData:meta.effectiveData,
    fallbackSource:meta.fallbackSource,
    httpStatus:meta.httpStatus,
    error:meta.error,
  });
  state.sourceStatus[key]=rec;
  return rec;
}
const fmCache=new Map();
const fmInFlight=new Map();
function normalizeFmQuery(q){
  const sp=new URLSearchParams(String(q||''));
  const out=new URLSearchParams();
  for(const k of [...sp.keys()].sort()){
    const v=sp.get(k);
    if(k==='token'||v==null||v==='')continue;
    out.set(k,v.trim());
  }
  return out.toString();
}
async function FM(q){
  const canon=normalizeFmQuery(q);
  const now=Date.now();
  const cached=fmCache.get(canon);
  if(cached&&cached.exp>now)return cached.data;
  if(now<finmindBlockedUntil){
    const err=new Error('FinMind 冷卻中（先前限流）');
    err.httpStatus=429;
    throw err;
  }
  if(fmInFlight.has(canon))return fmInFlight.get(canon);
  const base=typeof proxyBase==='function'?proxyBase():'';
  const targetUrl=base?`${base}/api/finmind?${canon}`:`https://api.finmindtrade.com/api/v4/data?${canon}`;
  const job=(async()=>{
    try{
      const j=await fetchJson(targetUrl,20000);
      const st=Number(j?.httpStatus??j?.status??(j?.ok===false?502:200));
      if(j?.ok===false||st!==200||!Array.isArray(j?.data)){
        if(st===402||st===403||st===429){
          finmindBlockedUntil=Date.now()+600000;
        }
        const err=new Error(j?.error||j?.msg||`FinMind HTTP ${st}`);
        err.httpStatus=st;
        throw err;
      }
      fmCache.set(canon,{exp:Date.now()+1800000,data:j.data});
      return j.data;
    }catch(e){
      if(e?.httpStatus===402||e?.httpStatus===403||e?.httpStatus===429){
        finmindBlockedUntil=Date.now()+600000;
      }
      throw e;
    }finally{
      fmInFlight.delete(canon);
    }
  })();
  fmInFlight.set(canon,job);
  return job;
}
const TVF='close,open,high,low,volume,change,change_abs,update_time,description,SMA5,SMA10,SMA20,Stoch.K,Stoch.D,MACD.macd,MACD.signal,BB.upper,BB.lower,High.3M,Low.3M';
const tvQuote=sym=>fetchJson(`https://scanner.tradingview.com/symbol?symbol=${encodeURIComponent(sym)}&fields=${TVF}`,10000);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
/* 批量報價：全部卡片+夜盤期貨+風險代號一次 POST global/scan，避免約27個平行請求被限流全滅。
   Content-Type 必須 text/plain：該端點 CORS preflight 只允許 Referer,Accept，
   用 application/json 會觸發 preflight 被擋；text/plain 為簡單請求不需 preflight。 */
const TV_COLS=['close','open','high','low','volume','change','change_abs','update_time','SMA5','SMA10','SMA20','Stoch.K','Stoch.D','MACD.macd','MACD.signal','BB.upper','BB.lower','High.3M','Low.3M'];
async function tvBatch(symbols){
  const tickers=[...new Set(symbols)];
  const r=await fetchTO('https://scanner.tradingview.com/global/scan?_='+Date.now(),12000,{
    cache:'no-store',
    method:'POST',headers:{'Content-Type':'text/plain'},
    body:JSON.stringify({symbols:{tickers},columns:TV_COLS})});
  const j=await r.json();
  if(!j||!Array.isArray(j.data))throw new Error('批量回應格式異常');
  const map=new Map();
  for(const row of j.data){
    if(!row||!row.s||!Array.isArray(row.d))continue;
    const q={};TV_COLS.forEach((k,i)=>{q[k]=row.d[i]??null;});
    if(q.close!=null)map.set(row.s,q);
  }
  if(!map.size)throw new Error('批量回應無有效報價');
  return map;
}
async function tvQuoteRetry(sym){
  try{return await tvQuote(sym);}
  catch(e){await sleep(800);return tvQuote(sym);} // 失敗重試1次（退避800ms）
}
/* ---------- session & contract (official TWSE calendar aware) ---------- */
function sessionInfo(){
  return FC.sessionInfo(Date.now(),SNAP.calendar||null);
}
function nearContract(){
  return FC.nearContract(Date.now(),SNAP.calendar||null);
}
/* ---------- indicators (delegated to FinanceCore) ---------- */
const sma=(vals,p)=>FC.sma(vals,p);
const ema=(vals,p)=>FC.ema(vals,p);
const indicators=(bars,opts)=>FC.indicators(bars,opts);
const lastOf=a=>a.length?a[a.length-1]:null, prevOf=a=>a.length>1?a[a.length-2]:null;
const judge=(bars,ind)=>FC.judge(bars,ind);
/* ---------- card data assembly ---------- */
const judgeFromTv=q=>FC.judgeFromTv(q);
function initCardsFromSnap(){
  const snapFetchedMs=SNAP.builtAt&&Number.isFinite(Date.parse(SNAP.builtAt))?Date.parse(SNAP.builtAt):null;
  for(const w of state.watch){
    const s=SNAP.cards[w.code]||{};
    const dayBarDate=s.bars?.at(-1)?.[0];
    const dayFallbackAt=dayBarDate?Date.parse(dayBarDate+'T13:45:00+08:00'):null;
    const initFrontAt=w.kind==='futures'
      ?(s.quote?.update_time?s.quote.update_time*1000:(isNightStamp(s.futQuote,'futures')?dayFallbackAt:(s.futQuote?.update_time?s.futQuote.update_time*1000:dayFallbackAt)))
      :(s.quote?.update_time?s.quote.update_time*1000:dayFallbackAt);
    const instArr=(s.inst||[]).map(x=>[...x]);
    if(SNAP.allInst?.map?.[w.code]&&SNAP.allInst.date){
      const dInst=SNAP.allInst.date,row=[dInst,...SNAP.allInst.map[w.code]];
      if(!instArr.length||instArr.at(-1)[0]<dInst)instArr.push(row);
      else if(instArr.at(-1)[0]===dInst)instArr[instArr.length-1]=row;
    }
    const snapInst=instArr;
    const rawNav=s.etfNav||(w.kind==='etf'?SNAP.allEtfNav?.[w.code]||null:null);
    const snapNav=rawNav?{...rawNav,fromRelay:Boolean(rawNav.fromRelay),fetchedAt:rawNav.fetchedAt||snapFetchedMs,source:rawNav.source||'證交所 MIS（快照）'}:null;
    const todayStr=tpDateStr();
    const rawEx=s.exDiv&&(String(s.exDiv.date||'')>=todayStr)?s.exDiv:null;
    state.cards[w.code]={watch:w,bars:s.bars||[],quote:s.quote||null,futQuote:s.futQuote||null,
      inst:snapInst,news:s.news||[],bigHolder:s.bigHolder||null,exDiv:rawEx,
      etfNav:snapNav,quoteAt:initFrontAt,frontQuoteAt:initFrontAt,
      marketTimestamp:initFrontAt,fetchedAt:snapFetchedMs,
      quoteSource:s.quote?.source||(s.quote?'TradingView（快照）':(w.kind==='futures'?'日盤K線（快照）':'歷史日線（快照）')),
      error:null,cross:null,freshnessStatus:'RECENT',freshnessReason:''};
    deriveCard(w.code);
  }
  state.risk={...(SNAP.risk||{})};
}
function isNightStamp(q,kind){
  if(!q?.update_time)return false;
  const tp=tpParts(q.update_time*1000);
  const mins=tp.hour*60+tp.minute;
  const start=kind==='futures'?900:1045;
  return mins>=start||mins<=300;
}
function deriveCard(code){
  const c=state.cards[code];if(!c)return;
  const w=c.watch;
  const ses0=sessionInfo();
  const futIsNight=isNightStamp(c.futQuote,'futures');
  const txKeepDayFront=w.kind==='futures'&&futIsNight;
  const txNightFront=txKeepDayFront;
  let q=w.kind==='futures'?(txKeepDayFront?(c.quote?.close!=null?c.quote:null):c.futQuote):c.quote;
  const taiexDate=w.kind==='futures'?state.cards['TAIEX']?.quoteDate:null;
  const frontDate=q?.update_time?stampOf(q.update_time*1000).slice(0,10):(c.bars[c.bars.length-1]?.[0]||null);
  if(w.kind==='futures'&&ses0.night&&futIsNight&&taiexDate&&(!frontDate||frontDate<taiexDate)&&c.futQuote?.close!=null&&c.futQuote?.change_abs!=null){
    const dayRef=Math.round(c.futQuote.close-c.futQuote.change_abs);
    const tsMs=Date.parse(taiexDate+'T13:45:00+08:00');
    q={close:dayRef,open:null,high:null,low:null,volume:null,change:null,change_abs:null,ref_price:null,update_time:Math.round(tsMs/1000)};
    c.frontQuoteAt=tsMs;c.quoteAt=tsMs;c.marketTimestamp=tsMs;c.quoteSource='日盤結算基準（夜盤反推）';
  }
  const rawQDate=q?.update_time
    ?(w.kind==='us'?FC.dateStrInTimeZone(q.update_time*1000,'America/New_York'):stampOf(q.update_time*1000).slice(0,10))
    :null;
  const qDate=(w.kind==='futures'&&rawQDate&&ses0.calendarStatus==='confirmed'&&!FC.isTradingDay(rawQDate,SNAP.calendar||null))
    ?null
    :rawQDate;
  const bars=FC.mergeDailyAndLiveBar(c.bars,q,w.kind,qDate);
  c.barsEff=bars;
  c.ind=bars.length>=10?indicators(bars):null;
  c.judge=c.ind?judge(bars,c.ind):judgeFromTv(q);
  const lastBar=bars[bars.length-1],prevBar=bars[bars.length-2];
  c.symbol=w.code;
  c.price=q?.close??lastBar?.[4]??null;
  c.prevClose=q&&q.change_abs!=null&&q.close!=null?q.close-q.change_abs:(q?.ref_price!=null?q.ref_price:(q&&q.change==null&&q.change_abs==null?null:(prevBar?.[4]??null)));
  c.change=c.price!=null&&c.prevClose!=null?c.price-c.prevClose:null;
  c.changePct=q?.change??(c.change!=null&&c.prevClose?c.change/c.prevClose*100:null);
  c.open=q?.open??lastBar?.[1]??null;c.high=q?.high??lastBar?.[2]??null;c.low=q?.low??lastBar?.[3]??null;
  c.volume=q?.volume??lastBar?.[5]??null;
  c.tradingDate=qDate||lastBar?.[0]||null;
  c.quoteDate=c.tradingDate;
  const mktTs=q?.update_time?q.update_time*1000:((w.kind==='futures'&&txKeepDayFront&&lastBar?.[0])?Date.parse(lastBar[0]+'T13:45:00+08:00'):(c.marketTimestamp??(lastBar?.[0]?Date.parse(lastBar[0]+'T13:30:00+08:00'):null)));
  c.marketTimestamp=mktTs;
  if(w.kind==='futures'&&txKeepDayFront)c.frontQuoteAt=mktTs;
  c.quoteAt=mktTs;
  c.source=c.quoteSource||'';
  const fresh=FC.classifyFreshness({
    kind:w.kind,price:c.price,marketTimestamp:mktTs,
    fetchedAt:c.fetchedAt||Date.now(),tradingDate:c.tradingDate,
    session:ses0,lastTradingDate:latestRefDate(),error:c.error,
    sessionType:(w.kind==='futures'&&txKeepDayFront)?'day':'auto',
  });
  c.freshnessStatus=fresh.freshnessStatus;
  c.freshnessReason=fresh.reason;
  c.freshnessAgeSec=fresh.ageSec;
  c.checks=verifyCard(c);
}
function etfPremiumOf(c){
  if(!c||c.watch?.kind!=='etf')return null;
  return FC.computeEtfPremium({
    price:c.price,priceTimestamp:c.marketTimestamp,priceDate:c.quoteDate,
    priceSource:'tv',
    etfNav:c.etfNav,fetchedAt:c.etfNav?.fetchedAt||c.fetchedAt||Date.now(),
    session:sessionInfo(),lastTradingDate:latestRefDate(),
    fromRelay:Boolean(c.etfNav?.fromRelay),
  });
}
function verifyCard(c){
  const checks=[];const ses=sessionInfo();
  const push=(label,ok,detail)=>checks.push({label,ok,detail});
  if(c.price==null){push('報價',false,'暫缺：'+(c.error||'來源無回應'));return checks;}
  if(c.change!=null&&c.prevClose!=null){
    const recon=Math.abs((c.price-c.change)-c.prevClose);
    push('漲跌對帳',recon<Math.max(0.51,c.price*0.001),
      `價 ${fmt(c.price,c.watch.dec)} − 漲跌 ${signed(c.change,c.watch.dec)} = 昨收/基準 ${fmt(c.prevClose,c.watch.dec)}`);
  }
  if(c.open!=null&&c.high!=null&&c.low!=null)
    push('開高低合理性',c.high>=Math.max(c.open,c.low)&&c.low<=Math.min(c.open,c.high),
      `開 ${fmt(c.open,c.watch.dec)}／高 ${fmt(c.high,c.watch.dec)}／低 ${fmt(c.low,c.watch.dec)}`);
  if(c.cross&&c.cross.price!=null){
    const diffPct=Math.abs(c.price-c.cross.price)/c.price*100;
    const tol=c.watch.kind==='index'?0.2:c.watch.kind==='fx'?0.15:0.5;
    push('雙來源核對',diffPct<=tol?true:null,
      `${c.quoteSource||'主來源'} ${fmt(c.price,c.watch.dec)} vs ${c.cross.source} ${fmt(c.cross.price,c.watch.dec)}（${c.cross.time||''}），差 ${diffPct.toFixed(2)}%${diffPct>tol?'（時間差或延遲，標警告不硬判）':''}`);
  }else push('雙來源核對','info','第二來源暫不可用，僅採主來源（不計入異常）');
  const fs=c.freshnessStatus||'UNAVAILABLE';
  const isTxDayFront=c.watch.kind==='futures'&&ses.night&&isNightStamp(c.futQuote,'futures');
  const intraday=(ses.twOpen&&['stock','etf','index'].includes(c.watch.kind))||(c.watch.kind==='futures'&&(ses.futDay||(ses.night&&!isTxDayFront)));
  const okFresh=fs==='UNAVAILABLE'||c.error?false:(fs==='STALE'?(intraday?false:null):true);
  push('時效（'+fs+'）',okFresh,
    `狀態 ${fs}・成交時間 ${c.marketTimestamp?stampOf(c.marketTimestamp):(c.tradingDate||'暫缺')}・抓取 ${c.fetchedAt?stampOf(c.fetchedAt):'快照'}（${c.freshnessReason||''}）`);
  if(isTxDayFront&&c.futQuote?.close!=null){
    const nTs=c.futQuote.update_time?c.futQuote.update_time*1000:null;
    const nDate=nTs?stampOf(nTs).slice(0,10):null;
    const nf=FC.classifyFreshness({
      kind:'futures',sessionType:'night',price:c.futQuote.close,
      marketTimestamp:nTs,fetchedAt:c.fetchedAt||Date.now(),
      tradingDate:nDate,session:ses,lastTradingDate:latestRefDate(),
    });
    push('夜盤時效（'+nf.freshnessStatus+'）',nf.freshnessStatus!=='UNAVAILABLE'&&nf.freshnessStatus!=='STALE',
      `狀態 ${nf.freshnessStatus}・成交時間 ${nTs?stampOf(nTs):'暫缺'}（${nf.reason||''}）`);
  }
  if(c.watch.code==='TPEX'){
    const t5=state.intraday5m?.['TPEX']||SNAP.intraday5m?.['TPEX'];
    if(t5)push('TPEX 分時K完整度',t5.ohlcMode==='close-only'?null:true,
      t5.ohlcMode==='close-only'?'僅有收盤價走勢（證交所 MIS 降級，無上下影線）':'真實 5分K OHLC（'+esc(t5.source||'')+'）');
  }
  if(c.judge&&c.judge.k!=null)push('KD 範圍',c.judge.k>=0&&c.judge.k<=100,`K ${c.judge.k.toFixed(1)}／D ${c.judge.d?.toFixed(1)}`);
  if(c.bigHolder)push('千張大戶範圍',c.bigHolder.pct>=0&&c.bigHolder.pct<=100,`${c.bigHolder.pct}%（${c.bigHolder.date}）`);
  if(c.watch.kind==='etf'&&c.etfNav&&c.price!=null){
    const ep=etfPremiumOf(c);
    if(ep&&ep.isDisplayable){
      const matchFile=c.etfNav.premiumFile==null||Math.abs(ep.premiumPct-c.etfNav.premiumFile)<0.6;
      push('ETF 折溢價重算（'+ep.statusLabel+'）',matchFile,
        `市價(${ep.priceDate||'—'})/預估淨值(${ep.navDate||'—'} ${ep.navTime||''})−1 = ${signed(ep.premiumPct,2)}%・來源 ${ep.source}`);
    }else if(ep){
      const hardFail=ep.navStatus==='UNAVAILABLE'||ep.timeSyncStatus==='DATE_MISMATCH'||(ses.twOpen&&ep.navStatus==='STALE');
      push('ETF 折溢價狀態（'+ep.statusLabel+'）',hardFail?false:null,
        `${ep.reason}（市價 ${ep.priceDate||'暫缺'} vs 淨值 ${ep.navDate||'暫缺'} ${ep.navTime||''}・${ep.source}）`);
    }
  }
  return checks;
}
function verifyStatus(c){
  if(!c.checks||c.price==null)return 'fail';
  if(c.checks.some(x=>x.ok===false))return 'fail';
  if(c.checks.some(x=>x.ok===null))return 'warn';
  return 'pass';
}

/* ---------- sparkline / charts (hand-authored SVG) ---------- */
function sparkSVG(bars,dec,w=260,h=56){
  const closes=bars.slice(-60).map(b=>b[4]);if(closes.length<2)return '';
  const ma=sma(bars.map(b=>b[4]),20).slice(-60);
  const all=[...closes,...ma.filter(v=>v!=null)];
  const mn=Math.min(...all),mx=Math.max(...all),rg=(mx-mn)||1;
  const X=i=>i/(closes.length-1)*w,Y=v=>h-4-(v-mn)/rg*(h-8);
  const line=closes.map((v,i)=>`${i?'L':'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
  const maLine=ma.map((v,i)=>v==null?'':`${ma[i-1]==null?'M':'L'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
  const up=closes.at(-1)>=closes[0];
  const col=state.colorMode==='tw'?(up?'#d92d20':'#079455'):(up?'#079455':'#d92d20');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" aria-label="近60日走勢，收盤 ${fmt(closes.at(-1),dec)}">
    <path d="${maLine}" fill="none" stroke="#98a4b8" stroke-width="1.2" stroke-dasharray="3 3"/>
    <path d="${line}" fill="none" stroke="${col}" stroke-width="1.8"/></svg>`;
}
function lineChartSVG(seriesList,w=520,h=180){
  const all=seriesList.flatMap(s=>s.values.filter(v=>v!=null));
  if(all.length<2)return '<p class="dim small">資料暫缺</p>';
  const mn=Math.min(...all),mx=Math.max(...all),rg=(mx-mn)||1;
  const n=Math.max(...seriesList.map(s=>s.values.length));
  const X=i=>34+i/(n-1)*(w-44),Y=v=>10+(mx-v)/rg*(h-34);
  const paths=seriesList.map(s=>{
    let d='';s.values.forEach((v,i)=>{if(v!=null)d+=`${d===''||s.values[i-1]==null?'M':'L'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`;});
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width||1.6}"/>`;}).join('');
  return `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img">
    <text x="2" y="${Y(mx)+4}" font-size="10" fill="var(--dim)">${fmt(mx,Math.abs(mx)<10?2:0)}</text>
    <text x="2" y="${Y(mn)+4}" font-size="10" fill="var(--dim)">${fmt(mn,Math.abs(mn)<10?2:0)}</text>${paths}</svg>
    <div class="legend">${seriesList.map(s=>`<span><i style="display:inline-block;width:14px;height:3px;background:${s.color};vertical-align:middle"></i> ${esc(s.label)}</span>`).join('')}</div>`;
}
/* ---------- risk strip + scenario ---------- */
const RISK_DEFS=[
  {key:'taiex',name:'加權指數',dec:2},{key:'txNight',name:'台指期夜盤',dec:0},
  {key:'sox',name:'費城半導體指數',dec:2},{key:'ixic',name:'那斯達克指數',dec:2},{key:'vix',name:'恐慌指數 VIX',dec:2},
  {key:'foreignOi',name:'外資台指期未平倉',dec:0,unit:'口'},
  {key:'cnnFg',name:'CNN 恐懼貪婪指數',dec:1},
  {key:'y2',name:'美債2年殖利率',dec:3,unit:'%'},{key:'y10',name:'美債10年殖利率',dec:3,unit:'%'},
  {key:'y30',name:'美債30年殖利率',dec:3,unit:'%'},{key:'spread',name:'美債10Y−2Y利差',dec:3,unit:'%'},
];
function riskCells(){
  const cells={};
  const taiex=state.cards['TAIEX'],tx=state.cards['TX'];
  if(taiex)cells.taiex={value:taiex.price,change:taiex.change,changePct:taiex.changePct,
    time:taiex.quoteAt?stampOf(taiex.quoteAt):null,source:taiex.quoteSource||'TradingView',
    detail:'與股票卡片加權指數同源'};
  const nq=tx?.futQuote;
  if(nq)cells.txNight={value:nq.close,change:nq.change_abs,changePct:nq.change,
    time:nq.update_time?stampOf(nq.update_time*1000):null,source:'TradingView 特定合約 '+(nq.symbol||''),
    detail:`合約 ${nq.contract||''} 到期 ${nq.expiry||''}；漲跌基準為日盤結算價`};
  for(const k of ['sox','ixic','vix','y2','y10','y30']){
    const q=state.risk[k];if(!q)continue;
    const prev=q.close!=null&&q.change!=null?q.close/(1+q.change/100):null;
    cells[k]={value:q.close,change:prev!=null?q.close-prev:null,changePct:q.change,
      time:q.update_time?stampOf(q.update_time*1000):null,source:'TradingView（可能延遲）',
      detail:k==='vix'?'VIX 上升代表避險需求升溫（偏空語意）':k.startsWith('y')?'殖利率上升對股市估值偏空':'美股時段更新，非美股時段為最後收盤'};
  }
  if(cells.y10&&cells.y2)cells.spread={value:cells.y10.value-cells.y2.value,
    change:(cells.y10.change??0)-(cells.y2.change??0),changePct:null,
    time:cells.y10.time,source:'由 10Y/2Y 計算',detail:'利差倒掛（負值）為衰退警訊之一'};
  const oi=state.foreignOi;
  if(oi.length){const last=oi.at(-1),prev=oi.at(-2);
    cells.foreignOi={value:last.net,change:prev?last.net-prev.net:null,changePct:null,
      time:last.date,source:'期交所 OpenAPI',detail:last.net<0?'外資淨空單，避險/看空部位':'外資淨多單'};}
  if(state.cnn||SNAP.cnn){const cnn=state.cnn||SNAP.cnn;cells.cnnFg={value:cnn.score,change:null,changePct:null,
    time:cnn.timestamp?stampOf(Date.parse(cnn.timestamp)):null,
    source:cnn.live?'CNN（即時中繼）':'CNN（建置快照）',detail:cnn.rating||''};}
  return cells;
}
function renderRisk(){
  const cells=riskCells();
  $('#riskgrid').innerHTML=RISK_DEFS.map(d=>{
    const c=cells[d.key];
    if(!c||c.value==null)return `<div class="riskcell"><div class="nm">${d.name}</div>
      <div class="vl dim">暫缺</div><div class="ch dim">來源未回應</div>
      ${state.riskDetail?'<div class="dt">抓不到不捏造，見資料查核來源狀態</div>':''}</div>`;
    const dirV=c.changePct??c.change;
    return `<div class="riskcell"><div class="nm">${d.name}</div>
      <div class="vl num">${fmt(c.value,d.dec)}${d.unit?`<span class="tiny dim"> ${d.unit}</span>`:''}</div>
      <div class="ch num ${dirClass(dirV)}">${c.change!=null?signed(c.change,d.dec):'—'}${c.changePct!=null?`（${signed(c.changePct,2)}%）`:''}</div>
      ${state.riskDetail?`<div class="dt">${esc(c.time||'時間暫缺')}・${esc(c.source)}<br>${esc(c.detail||'')}</div>`:''}</div>`;
  }).join('');
  renderScenario();
  renderPrevDay();
}
function renderPrevDay(){
  const box=$('#prevday');if(!box)return;
  const m=state.margin,oi=state.foreignOi||[],oiLast=oi.at(-1),oiPrev=oi.at(-2),oiDiff=oiLast&&oiPrev?oiLast.net-oiPrev.net:null;
  const id=state.instDetail;
  const instLast=state.instTotal?.at(-1);
  const instDate=id?.date||instLast?.[0]||'—';
  const instSum=id?.totalYi??instLast?.[1]??null;
  const instSub=id?`外資 ${signed(id.foreignYi,1)}・投信 ${signed(id.trustYi,1)}・自營 ${signed(id.dealerYi,1)} 億`:'';
  const taiex=state.cards['TAIEX'],bars=taiex?.barsEff||taiex?.bars||[];
  const prevBar=bars.at(-1);
  const prevPrev=bars.at(-2);
  const prevChg=taiex?.change??(prevBar&&prevPrev?prevBar[4]-prevPrev[4]:null);
  const prevChgPct=taiex?.changePct??(prevChg!=null&&prevPrev?.[4]?prevChg/prevPrev[4]*100:null);
  box.innerHTML=`
    <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:6px">
      <h3 style="margin:0;font-size:15px">前一日市場與籌碼風控總覽</h3>
      <span class="tiny dim">整合三大法人買賣超、外資未平倉、融資維持率與加權前收參考（依官方揭露日期標示）</span>
    </div>
    <div class="prevday-grid">
      <div class="prevday-cell">
        <div class="tiny dim">三大法人買賣超（上市・${dateSpan(instDate,null,{kind:'postclose'})}）</div>
        <div class="num ${dirClass(instSum)}" style="font-size:17px;font-weight:800">${instSum!=null?`${signed(instSum,2)} 億`:'暫缺'}</div>
        <div class="tiny dim">${instSub?esc(instSub):'來源 FinMind / 證交所'}</div>
      </div>
      <div class="prevday-cell">
        <div class="tiny dim">外資台指期未平倉（${dateSpan(oiLast?.date,null,{kind:'postclose'})}）</div>
        <div class="num ${dirClass(oiLast?.net)}" style="font-size:17px;font-weight:800">${oiLast?`${signed(oiLast.net,0)} 口`:'暫缺'}</div>
        <div class="tiny ${dirClass(oiDiff)}">${oiDiff!=null?`較前日 ${signed(oiDiff,0)} 口`:'來源 FinMind / 期交所'}</div>
      </div>
      <div class="prevday-cell">
        <div class="tiny dim">融資餘額（${dateSpan(m?.date,null,{kind:'margin'})}）</div>
        <div class="num" style="font-size:17px;font-weight:800">${m?.balanceYi!=null?`${fmt(m.balanceYi,0)} 億`:'暫缺'}</div>
        <div class="tiny ${dirClass(m?.balanceChg1Yi)}">${m?.balanceChg1Yi!=null?`較前日 ${signed(m.balanceChg1Yi,1)} 億`:'來源 FinMind'}</div>
      </div>
      <div class="prevday-cell">
        <div class="tiny dim">大盤融資維持率（上市實算・${dateSpan(m?.date,null,{kind:'margin'})}）</div>
        <div class="num" style="font-size:17px;font-weight:800;color:${m?.maintenancePct!=null&&m.maintenancePct<140?'var(--status-err)':'var(--text)'}">${m?.maintenancePct!=null?`${fmt(m.maintenancePct,1)}%`:'暫缺'}</div>
        <div class="tiny dim">${m?.method==='twse-exact'?'Σ(個股資餘額×收盤)÷融資餘額（140%↓警戒）':'上市融資維持率（非官方；140%↓警戒）'}</div>
      </div>
      <div class="prevday-cell">
        <div class="tiny dim">融券餘額（${dateSpan(m?.date,null,{kind:'margin'})}）</div>
        <div class="num" style="font-size:17px;font-weight:800">${m?.shortLots!=null?`${fmt(m.shortLots,0)} 張`:'暫缺'}</div>
        <div class="tiny dim">來源 FinMind / 證交所信用交易</div>
      </div>
      <div class="prevday-cell">
        <div class="tiny dim">加權最近交易日收盤（${dateSpan(prevBar?.[0])}）</div>
        <div class="num ${dirClass(prevChg)}" style="font-size:17px;font-weight:800">${prevBar?fmt(prevBar[4],2):'暫缺'} <span class="tiny">${prevChg!=null?`${signed(prevChg,2)} (${signed(prevChgPct,2)}%)`:''}</span></div>
        <div class="tiny dim">${prevBar?`高 ${fmt(prevBar[2],0)} / 低 ${fmt(prevBar[3],0)}`:''}</div>
      </div>
    </div>`;
}
const MODEL={version:1,calibratedAt:'2026-12-15',trainStart:'2019-01-02',trainEnd:'2026-12-11',sampleN:1915,
  baseRates:[0.259,0.4935,0.2475],
  mu:[0.0726,-0.0625,0.1343,0.1581,10.5988,0.1936,20.0097,0.0074,0.0041,-0.1577,-0.7575,-0.0747,-37.8311,0.1151,0.705,0.3989,1.0183,1.1266],
  sd:[0.9227,1.0071,1.5519,2.4404,7.162,8.4117,7.3296,0.4177,0.3935,8.1696,3.6514,3.1708,307.9981,5.8313,3.2396,2.9512,0.2048,0.61],
  W:[[-0.546,-0.08,0.626],[-0.4,0.057,0.344],[-0.057,0.193,-0.136],[-0.132,0.026,0.106],[-0.15,-0.077,0.227],
     [0.077,-0.016,-0.062],[0.134,-0.148,0.014],[0.16,-0.003,-0.157],[-0.019,-0.05,0.068],[-0.19,0.055,0.135],
     [-0.296,0.099,0.197],[-0.047,-0.046,0.094],[-0.143,-0.01,0.153],[0.113,-0.015,-0.098],[-0.138,-0.009,0.148],
     [0.154,-0.016,-0.138],[-0.116,-0.067,0.182],[-0.03,0.171,-0.141]],
  b:[-0.309,0.695,-0.386],alpha:0.1,
  oos:{period:'2022–2026',n:1186,acc:57.8,baseAcc:45.7,brier:0.531,baseBrier:0.653}};
const MODEL_V2={"active":[true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true],"baseRates":[0.258233,0.495557,0.24621],"bmu":[0.391297,0.232799,0.179443,0.103324,0.108352,-0.061124,-0.004154,-0.05873,-0.027238,0.086057,0.120796,0.042896,0.05491,-0.013256,0.022025,-0.114425,0.060631,0.016084,0.074114],"bsg":[0.260153,0.14658,0.016938,0.06506,0.011351,0.05991,0.057076,0.019146,0.099239,-0.206517],"classMeanRet":[-1.456981,0.267349,1.314174],"h2Keys":["txNight","txSpreadSpot","cdfNight","soxRet","adrGap","vixRet","vixLevel","dxyRet","fxRet","oilRet","oiNet","oiChange","instTotal","tnxBp","bias20","ret5","volRatioPrev","realVol20","absTxNight","absTxSpreadSpot","absSoxRet","absAdrGap","txNightOverVol","absTxNightOverVol","upGapVolInt","gapDays","isMon","settleDay","settleWeek","vol5Ratio","logVolRatioPrev","nightVolRatio","upGapNightVol","rvRatio"],"h2act":[true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true,true],"h2b":1.381243,"h2mu":[0.075427,-0.05518,0.150132,0.162696,10.741989,0.19673,20.007381,0.007692,0.002218,-0.106318,-0.851071,-0.080576,-37.96958,0.112598,0.704441,0.38985,1.009687,1.133329,0.617447,0.686935,1.766052,10.776427,0.059731,0.558241,0.354337,1.504966,0.198641,0.048615,0.144799,1.006132,-0.00434,1.022625,0.367673,0.997116],"h2sd":[0.934409,1.019955,1.556072,2.450874,7.175655,8.426005,7.335145,0.418039,0.393562,7.647696,3.6411,3.134534,311.44486,5.828156,3.265055,2.988962,0.172932,0.624684,0.705385,0.755959,1.707136,7.123831,0.749117,0.503101,0.727787,1.126175,0.398977,0.215061,0.351898,0.108301,0.166105,0.4204,0.897905,0.337338],"h2w":[-0.032509,-0.05981,-0.047348,0.043469,0.013131,0.108126,-0.083174,-0.080235,-0.027132,-0.102688,0.135349,0.045584,0.297538,-0.001477,0.277574,0.106937,0.344491,-0.342069,0.014826,0.057353,0.150527,0.017989,0.081142,0.125806,0.055804,0.155588,-0.169596,0.120832,-0.03289,0.391757,0.430661,0.074879,0.02603,-0.197189],"halfLifeDays":500.0,"lamH2":100.0,"lamMu":50.0,"lamSig":5.0,"mu":[0.075427,-0.05518,0.150132,0.162696,10.741989,0.19673,20.007381,0.007692,0.002218,-0.106318,-0.851071,-0.080576,-37.96958,0.112598,0.704441,0.38985,1.009687,1.133329],"muKeys":["txNight","txSpreadSpot","cdfNight","soxRet","adrGap","vixRet","vixLevel","dxyRet","fxRet","oilRet","oiNet","oiChange","instTotal","tnxBp","bias20","ret5","volRatioPrev","realVol20"],"name":"A-logistic","sact":[true,true,true,true,true,true,true,true,true],"sampleN":1913,"sc":1.064278,"sd":[0.934409,1.019955,1.556072,2.450874,7.175655,8.426005,7.335145,0.418039,0.393562,7.647696,3.6411,3.134534,311.44486,5.828156,3.265055,2.988962,0.172932,0.624684],"sigKeys":["realVol20","vixLevel","absTxNight","absTxSpreadSpot","absSoxRet","absAdrGap","gapDays","rvRatio","nightVolRatio"],"smu":[1.133329,20.007381,0.617447,0.686935,1.766052,10.776427,1.504966,0.997116,1.022625],"ssd":[0.624684,7.335145,0.705385,0.755959,1.707136,7.123831,1.126175,0.337338,0.4204],"trainEnd":"2026-12-18","trainStart":"2019-02-11","version":2};
const P3B_VALIDATION_REF={
  verifiedAt:'2026-12-19',
  dataCutoff:'2026-12-18',
  horizon:'Asia/Taipei 08:30 盤前 → 下一個台股交易日收盤（盤中重算無盤中歷史回測驗證）',
  statusLabel:'歷史回測與 2026 盲測優化版（2027 實盤每日追蹤中）',
  statusText:'歷史 Walk-Forward 回測結果，尚未完成正式模型驗證。',
  calibrationPassed:false,
  v1ClaimedOosNote:'已升級為 V2 A-logistic 可重現雙頭模型；原 V1 MODEL.oos（57.8% / 0.531）維持未驗證僅供對照。',
  overconfidence:{
    period:'2026 Final Holdout（N=233）',
    bin:'70%–80%',
    meanPredPct:74.56,
    observedHitPct:48.78,
    count:41,
  },
  v2Highlight:'V2（Opus 5.5 A-logistic）：WF 2022–2025 命中率 62.58%（Brier 0.4921, ECE 0.0111）；2026 Holdout 盲測 60.52%（BalAcc 60.70%, Brier 0.5276, 70%–80% 實測 70.6% / 80%–90% 實測 71.9% / 90%–100% 實測 81.0%）。高波動 80%–90% 區間仍建議保守判讀。',
  calibratedNote:'波動率校準（僅以 2022–2025 OOF 擬合 t_hv=1.2，未碰 2026）將舊版 18F 的 2026 Brier 降至 0.5506、LogLoss 降至 0.8952、ECE 降至 0.0425。',
  wfPeriod:'2022–2025（N=970）',
  holdoutPeriod:'2026 Final Holdout（N=233，2026-01-02～2026-12-18）',
  models:[
    {name:'V2 Opus 5.5 A-logistic（目前啟用）',role:'異質波動雙頭模型（100% 可重現）',
      wf:{n:970,acc:62.58,balAcc:58.36,brier:0.4921,logLoss:0.8097},
      ho:{n:233,acc:60.52,balAcc:60.7,brier:0.5276,logLoss:0.8914}},
    {name:'原有 V1 凍結模型 (18F 重建)',role:'舊版歷史對照（含樣本重疊疑慮）',
      wf:{n:970,acc:61.34,balAcc:55.09,brier:0.5014,logLoss:0.8285},
      ho:{n:233,acc:55.79,balAcc:54.67,brier:0.5313,logLoss:0.8624}},
    {name:'P3-B Candidate 18F (波動校準)',role:'2022–2025 OOF t_hv=1.2（無 2026 洩漏）',
      wf:{n:970,acc:56.91,balAcc:48.3,brier:0.5327,logLoss:0.8698},
      ho:{n:233,acc:55.79,balAcc:54.39,brier:0.5506,logLoss:0.8952}},
    {name:'P3-B Candidate 18F（未校準對照）',role:'嚴格 expanding 回測（未替換）',
      wf:{n:970,acc:57.11,balAcc:48.56,brier:0.5339,logLoss:0.8704},
      ho:{n:233,acc:55.79,balAcc:54.39,brier:0.5587,logLoss:0.9096}},
    {name:'P3-B Candidate 12F（研究對照）',role:'僅 A 類 12 特徵（不含夜盤/籌碼）',
      wf:{n:970,acc:52.37,balAcc:41.99,brier:0.5788,logLoss:0.9482},
      ho:{n:233,acc:52.79,balAcc:48.36,brier:0.5799,logLoss:0.9482}},
    {name:'簡單基準：Expanding Base-Rate',role:'僅依歷史基準機率（Majority Acc 同此）',
      wf:{n:970,acc:47.32,balAcc:33.33,brier:0.6424,logLoss:1.0641},
      ho:{n:233,acc:40.77,balAcc:33.33,brier:0.6714,logLoss:1.1038}},
    {name:'簡單基準：SOX 單因子邏輯迴歸',role:'只用美股費半報酬率',
      wf:{n:970,acc:50.93,balAcc:39.11,brier:0.5866,logLoss:0.9628},
      ho:{n:233,acc:48.93,balAcc:44.52,brier:0.5956,logLoss:0.9786}},
  ],
};
const FEATURES=[['txNight','台指期夜盤漲跌','%'],['txSpreadSpot','台指期夜盤相對現貨收盤價差','%'],
  ['cdfNight','台積電期貨夜盤漲跌','%'],['soxRet','費城半導體漲跌','%'],
  ['adrGap','台積電ADR換算溢價（相對現股昨收）','%'],['vixRet','VIX 漲跌','%'],['vixLevel','VIX 水準',''],
  ['dxyRet','美元指數 DXY 漲跌','%'],['fxRet','美元兌台幣變化（正=台幣貶）','%'],['oilRet','國際油價（WTI）漲跌','%'],
  ['oiNet','外資台指期未平倉淨口數','萬口'],['oiChange','外資未平倉較前日增減','千口'],
  ['instTotal','三大法人買賣超合計（上市）','億'],['tnxBp','美債10年殖利率日變化','bp'],
  ['bias20','加權 MA20 乖離','%'],['ret5','加權近5日漲跌','%'],['volRatioPrev','加權昨日量比（對20日均量）','倍'],
  ['realVol20','加權20日波動（日報酬標準差）','%']];
function scenarioFactors(ses = sessionInfo()){
  const tx=state.cards['TX'],taiex=state.cards['TAIEX'],tsmc=state.cards['2330'],fx=state.cards['USDTWD'];
  const nq=isNightStamp(tx?.futQuote,'futures')?tx.futQuote:(isNightStamp(tx?.lastNightQuote,'futures')?tx.lastNightQuote:null);
  const cdf=isNightStamp(tsmc?.futQuote,'stock')?tsmc.futQuote:(isNightStamp(tsmc?.lastNightQuote,'stock')?tsmc.lastNightQuote:null);
  const v={};const meta={};
  const ncNow=nearContract();
  const isSessionClosed=Boolean(ses.calendarStatus==='confirmed'&&ses.isTradingDay===true&&ses.mins>=815);
  const completedTaiex=(taiex?.bars||[]).filter(b=>Array.isArray(b)&&b[0]&&b[4]!=null&&(isSessionClosed?b[0]<=ses.today:b[0]<ses.today)).sort((a,b)=>a[0].localeCompare(b[0]));
  const prevTwDate=completedTaiex.at(-1)?.[0]||null;
  const targetDate=(ses.isTradingDay&&!isSessionClosed)?ses.today:FC.nextTradingDay(ses.today,SNAP.calendar||null);
  const completedSpotClose=completedTaiex.at(-1)?.[4]??taiex?.price??null;
  const pickNightRow=(code)=>{
    const p=SNAP.nightPrev?.[code];
    const aftList=Array.isArray(p?.after)?p.after:(p?.after?[p.after]:[]);
    const posList=Array.isArray(p?.position)?p.position:(p?.position?[p.position]:[]);
    const matched=aftList.filter(r=>r&&r.contract===ncNow.ym&&r.date&&(!targetDate||(r.targetDate||r.date)===targetDate));
    const a=matched.at(-1);
    if(!a)return null;
    const posMatch=posList.filter(r=>r&&r.date<a.date).at(-1)||posList.at(-2)||posList.at(-1);
    const settle=posMatch?.settlement||posMatch?.close||null;
    return {a,settle,aftList};
  };
  const prevNightChange=(code)=>{
    const hit=pickNightRow(code);
    return hit&&hit.settle?(hit.a.close/hit.settle-1)*100:null;
  };
  const txPrev=pickNightRow('TX');
  const computeNightVolRatio=()=>{
    const p=SNAP.nightPrev?.TX;
    const rawList=Array.isArray(p?.history)&&p.history.length?p.history:(Array.isArray(p?.after)?p.after:(p?.after?[p.after]:[]));
    const aftList=rawList
      .map(r=>r?{...r,volume:r.volume??r.vol}:null)
      .filter(r=>r&&r.date&&r.volume!=null&&Number.isFinite(Number(r.volume))&&Number(r.volume)>0)
      .sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    const curVol=nq?.volume!=null&&Number(nq.volume)>0?Number(nq.volume):(txPrev?.a?.volume!=null&&Number(txPrev.a.volume)>0?Number(txPrev.a.volume):null);
    if(curVol==null)return null;
    const curDate=targetDate||txPrev?.a?.date||ses.today;
    const hist=aftList.filter(r=>(r.targetDate||r.date)<curDate).slice(-20);
    if(hist.length<5)return null;
    const avg=hist.reduce((s,r)=>s+Number(r.volume),0)/hist.length;
    return avg>0?(curVol/avg):null;
  };
  const nightVolRatio=computeNightVolRatio();
  v.txNight=nq?nq.change:prevNightChange('TX');
  v.txSpreadSpot=nq&&completedSpotClose?(nq.close/completedSpotClose-1)*100
    :(txPrev&&completedSpotClose?(txPrev.a.close/completedSpotClose-1)*100:null);
  v.cdfNight=cdf?cdf.change:prevNightChange('CDF');
  v.soxRet=state.risk.sox?.change??null;
  const tsm=state.risk.tsm;
  const completed2330=(tsmc?.bars||[]).filter(b=>Array.isArray(b)&&b[0]&&b[4]!=null&&(isSessionClosed?b[0]<=ses.today:b[0]<ses.today)).sort((a,b)=>a[0].localeCompare(b[0])).at(-1);
  let tsmcCompleted=completed2330?{completedClose:completed2330[4],date:completed2330[0],marketTimestampMs:Date.parse(completed2330[0]+'T13:30:00+08:00')}:null;
  const canUse2330LiveClose=Boolean(tsmc?.price!=null&&tsmc?.tradingDate&&(isSessionClosed?(tsmc.tradingDate<=ses.today):(tsmc.tradingDate<ses.today)));
  if(canUse2330LiveClose&&(!tsmcCompleted||tsmc.tradingDate>=tsmcCompleted.date)){
    tsmcCompleted={completedClose:tsmc.price,date:tsmc.tradingDate,marketTimestampMs:tsmc.marketTimestamp||Date.parse(tsmc.tradingDate+'T13:30:00+08:00')};
  }
  const adrRes=FC.computeAdrGap({
    tsm:tsm?{price:tsm.close,marketTimestampMs:tsm.update_time?tsm.update_time*1000:null}:null,
    fx:fx?{price:fx.price,marketTimestampMs:fx.marketTimestamp??(fx.quote?.update_time?fx.quote.update_time*1000:null),date:fx.tradingDate}:null,
    tsmc2330:tsmcCompleted,
    cutoffMs:Date.now()+60000,
    maxAgeDays:10,
  });
  v.adrGap=adrRes.value;
  meta.adrGap=adrRes;
  v.vixRet=state.risk.vix?.change??null;v.vixLevel=state.risk.vix?.close??null;
  v.dxyRet=state.risk.dxy?.change??null;
  v.fxRet=fx?.changePct??null;
  v.oilRet=state.risk.wti?.change??null;
  const oi=(state.foreignOi||[]).filter(r=>r&&r.date&&r.net!=null).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  v.oiNet=oi.length?oi.at(-1).net/10000:null;
  if(oi.length>1){
    const lastOi=oi.at(-1),prevOi=oi.at(-2);
    const expectedPrev=SNAP.calendar?FC.prevTradingDay(lastOi.date,SNAP.calendar):null;
    const adjOk=expectedPrev?(prevOi.date===expectedPrev):((Date.parse(lastOi.date+'T00:00:00Z')-Date.parse(prevOi.date+'T00:00:00Z'))/864e5<=4);
    v.oiChange=adjOk?(lastOi.net-prevOi.net)/1000:null;
  }else v.oiChange=null;
  v.instTotal=state.instTotal.length?state.instTotal.at(-1)[1]:null;
  const y10=state.risk.y10;
  v.tnxBp=y10&&y10.change!=null?(y10.close-y10.close/(1+y10.change/100))*100:null;
  const vrRes=FC.computeVolRatioPrev({dailyBars:taiex?.bars||[],todayYmd:ses.today,isSessionClosed});
  v.volRatioPrev=vrRes.value;
  meta.volRatioPrev=vrRes;
  const compCloses=completedTaiex.map(b=>b[4]);
  if(compCloses.length>=20){
    const ma20=compCloses.slice(-20).reduce((a,b)=>a+b,0)/20;
    v.bias20=ma20>0?(compCloses.at(-1)/ma20-1)*100:null;
  }else v.bias20=null;
  if(compCloses.length>6){
    v.ret5=compCloses.at(-6)>0?(compCloses.at(-1)/compCloses.at(-6)-1)*100:null;
    const rets=[];for(let i=Math.max(1,compCloses.length-20);i<compCloses.length;i++)if(compCloses[i-1])rets.push((compCloses[i]/compCloses[i-1]-1)*100);
    if(rets.length){const mean=rets.reduce((a,b)=>a+b,0)/rets.length;
      v.realVol20=Math.sqrt(rets.reduce((a,b)=>a+(b-mean)**2,0)/rets.length);}
  }
  v.__meta=meta;
  return FC.deriveScenarioFeaturesV2(v,{targetDate,prevTwDate,taiexCompletedBars:completedTaiex,nightVolRatio});
}
function predictScenario(values,extraShrink=0){
  return FC.predictScenarioV2(values,MODEL_V2,extraShrink);
}
const EVENTS=[['2027-01-08','美國非農就業','BLS 公布時程'],['2027-01-14','美國 CPI','BLS 公布時程'],
  ['2027-01-15','台積電法說會（預估）','財報行事曆預估，未經公司確認'],
  ['2027-01-28','FOMC 利率決策','Federal Reserve 官方行事曆'],
  ['2027-02-25','NVIDIA 財報（預估）','財報行事曆預估，未經公司確認']];
function keyLevels(){
  const taiex=state.cards['TAIEX'];if(!taiex?.judge)return null;
  const bars=taiex.barsEff,price=taiex.price,j=taiex.judge;
  const w20=bars.slice(-20),w60=bars.slice(-60);
  const pts=[
    ['MA5',j.ma5],['MA10',j.ma10],['MA20',j.ma20],['MA60',j.ma60],
    ['近20日高',Math.max(...w20.map(b=>b[2]))],['近20日低',Math.min(...w20.map(b=>b[3]))],
    ['近60日高',Math.max(...w60.map(b=>b[2]))],['近60日低',Math.min(...w60.map(b=>b[3]))],
    ['前日高',bars.at(-2)?.[2]],['前日低',bars.at(-2)?.[3]],
  ].filter(([,v])=>v!=null);
  if(bars.length>=20){const w=bars.slice(-20).map(b=>b[4]);const mean=w.reduce((a,b)=>a+b,0)/20;
    const sd=Math.sqrt(w.reduce((a,b)=>a+(b-mean)**2,0)/20);
    pts.push(['布林上軌',mean+2*sd],['布林下軌',mean-2*sd]);}
  const supports=pts.filter(([,v])=>v<price).sort((a,b)=>b[1]-a[1]);
  const resistances=pts.filter(([,v])=>v>price).sort((a,b)=>a[1]-b[1]);
  const dedup=arr=>{const out=[];for(const p of arr){if(!out.some(o=>Math.abs(o[1]-p[1])/price<0.0015))out.push(p);}return out;};
  return {supports:dedup(supports).slice(0,3),resistances:dedup(resistances).slice(0,3)};
}
const SCEN_LOCK_KEY=CFG.scenarioLockStorageKey||'tw-stock-scenario-locks-v2';
function loadScenarioLocks(){try{const raw=localStorage.getItem(SCEN_LOCK_KEY);return raw?JSON.parse(raw):[];}catch(e){return [];}}
function saveScenarioLocks(list){try{localStorage.setItem(SCEN_LOCK_KEY,JSON.stringify(list.slice(-90)));}catch(e){}}
function actualScenarioForBar(bar,avg20Vol){
  if(!bar||bar[4]==null)return null;
  const bars=state.cards['TAIEX']?.barsEff||[];
  const idx=bars.findIndex(b=>b[0]===bar[0]);
  if(idx<=0)return null;
  const prevC=bars[idx-1][4];
  if(!prevC)return null;
  const ret=(bar[4]/prevC-1)*100;
  if(ret<=-0.5)return 0;
  if(ret>=0.5&&(!avg20Vol||(bar[5]||0)>=0.9*avg20Vol))return 2;
  return 1;
}
function syncScenarioLocks(today,pred,ses){
  const lockEval=FC.evaluateScenarioLockState({
    nowMs:Date.now(),
    cal:SNAP.calendar||null,
    locks:CFG.enableScenarioLock?loadScenarioLocks():[],
    taiexBars:state.cards['TAIEX']?.barsEff||[],
    pred,
    enableScenarioLock:!!CFG.enableScenarioLock,
    allowAutoLock:state.lastQuoteAt!=null,
    stampFn:stampOf,
  });
  if(CFG.enableScenarioLock&&lockEval.changed)saveScenarioLocks(lockEval.locks);
  return lockEval;
}
const FACTOR_REASON_META={
  txNight:{label:'台指期夜盤',up:'夜盤走強，反映開盤偏多預期，推升上漲機率。',down:'夜盤走弱，反映開盤偏空壓力，提高回測風險。'},
  txSpreadSpot:{label:'夜盤對現貨價差',up:'夜盤相對現貨正價差，期貨領先反映樂觀預期。',down:'夜盤相對現貨逆價差，短線追價動能偏弱。'},
  cdfNight:{label:'台積電期貨夜盤',up:'權王期貨同步轉強，對加權指數具撐盤帶動效果。',down:'權王期貨走弱，權值股易拖累指數表現。'},
  soxRet:{label:'費城半導體',up:'美股費半走強，有利台灣半導體與電子權值情緒。',down:'美股費半拉回，電子權值開盤承壓。'},
  adrGap:{label:'台積電 ADR 溢價',up:'ADR 換算溢價偏高，對現股開盤具向上牽引。',down:'ADR 換算溢價偏低／折價，現股追價力道減弱。'},
  vixRet:{label:'VIX 漲跌',up:'恐慌指數回落，市場避險情緒降溫，有利多方。',down:'恐慌指數升溫，避險情緒提高，壓抑風險資產。'},
  vixLevel:{label:'VIX 水準',up:'恐慌指標水位溫和，市場波動風險相對可控。',down:'恐慌指標水位偏高，震盪與回測壓力較大。'},
  dxyRet:{label:'美元指數 DXY',up:'美元走弱，資金較有利回流新興市場與台股。',down:'美元轉強，易對亞幣與外資資金動能造成壓力。'},
  fxRet:{label:'美元兌台幣',up:'台幣相對強勢／升值，有利外資匯入與權值買盤。',down:'台幣走貶，短線不利外資資金留存。'},
  oilRet:{label:'WTI 原油',up:'油價走強（歷史樣本與風險偏好正相關），略為推升。',down:'油價轉弱（歷史樣本與風險偏好正相關），略為壓抑。'},
  oiNet:{label:'外資期貨未平倉',up:'外資淨空單水位偏低或偏多，籌碼壓力減輕。',down:'外資期貨淨空單水位偏高，易壓抑指數上攻續航力。'},
  oiChange:{label:'外資未平倉增減',up:'外資空單回補／多單加碼，短線籌碼面轉佳。',down:'外資增持空單／減碼多單，短線籌碼面偏空。'},
  instTotal:{label:'三大法人買賣超',up:'三大法人現貨同步偏多，提供指數籌碼支撐。',down:'三大法人現貨偏賣超，籌碼賣壓牽制漲勢。'},
  tnxBp:{label:'美債10年殖利率',up:'美債殖利率回落，減輕科技與高估值股折現壓力。',down:'美債殖利率走升，壓抑科技股與風險偏好。'},
  bias20:{label:'加權 MA20 乖離',up:'站穩月線之上且乖離正向，維持多方趨勢延續加分。',down:'跌破月線或負乖離偏大，短線結構仍偏保守。'},
  ret5:{label:'加權近 5 日漲跌',up:'近 5 日漲幅不大或偏弱，模型計入短線均值回歸支撐。',down:'近 5 日漲幅已大，模型依均值回歸壓抑隔日續漲預期。'},
  volRatioPrev:{label:'昨日量比',up:'前日量能放大，有利多方換手與動能延續。',down:'前日量能偏縮，市場觀望氣氛較濃、推力不足。'},
  realVol20:{label:'近 20 日波動',up:'近期波動率環境對預期報酬具正向統計貢獻。',down:'近期波動率環境略壓抑預期報酬。'},
};
function explainFactorReason(key,val,eff){
  const m=FACTOR_REASON_META[key];
  const feat=FEATURES.find(([fk])=>fk===key);
  const label=m?.label||feat?.[1]||key;
  const unit=feat?.[2]||'';
  const dir=eff>=0?'up':'down';
  const valStr=val==null?'暫缺':`${val>0&&/漲跌|價差|增減|買賣超|變化|乖離/.test(feat?.[1]||'')?'+':''}${fmt(val,Math.abs(val)<10?2:1)}${unit==='%'?'%':(unit?' '+unit:'')}`;
  return {key,label,valStr,dir,reason:m?m[dir]:(dir==='up'?'推升隔日期望報酬。':'壓抑隔日期望報酬。'),effect:eff};
}
function buildScenarioNarrative(pred,sig,rangePct,topUp,topDn,volRatio,bandPts){
  const upNames=topUp.slice(0,2).map(x=>`<b>${esc(x.label)}</b>`).join('與');
  const dnNames=topDn.slice(0,2).map(x=>`<b>${esc(x.label)}</b>`).join('與');
  const bandNote=bandPts!=null?`，收盤盤整區間約 ±${fmt(bandPts,0)} 點`:'';
  if(sig.upPct>=sig.downPct+10){
    const lead=upNames?`目前主要由${upNames}帶動偏多（收漲 <b>${sig.upPct}%</b>）`:`目前模型評估收漲機率達 <b>${sig.upPct}%</b>`;
    const drag=dnNames?`，但${dnNames}形成上檔壓抑`:'';
    let tail='。';
    if(sig.phPct!=null&&sig.phPct<70){
      tail=`；加上預估補量達標率僅 <b>${sig.phPct}%</b>，約${sig.phPct<55?'半數以上':'部分'}上漲機率被歸入「區間震盪（${rangePct}%）」${bandNote}。`;
    }else if(sig.phPct!=null){
      tail=`；且預估補量達標率達 <b>${sig.phPct}%</b>，量能條件相對充裕${bandNote}。`;
    }
    return lead+drag+tail;
  }
  if(sig.downPct>=sig.upPct+10){
    const lead=dnNames?`目前主要由${dnNames}形成壓力（收跌 <b>${sig.downPct}%</b>）`:`目前模型評估收跌機率達 <b>${sig.downPct}%</b>`;
    const sup=upNames?`，僅${upNames}提供部分緩衝`:'';
    return `${lead}${sup}，短線須留意下方支撐與回測風險${bandNote}。`;
  }
  const clash=(upNames&&dnNames)?`${upNames}偏多與${dnNames}偏空力道拉鋸`:'多空因子方向分歧';
  const volTail=sig.phPct!=null&&sig.phPct<60?`，且補量達標率僅 <b>${sig.phPct}%</b>`:'';
  return `目前${clash}（收漲 ${sig.upPct}% vs 收跌 ${sig.downPct}%）${volTail}，以區間震盪為主（${rangePct}%）${bandNote}。`;
}
function renderScenario(){
  const ses=sessionInfo();
  const values=scenarioFactors(ses);
  const today=ses.today;
  const eventToday=EVENTS.some(([d])=>d===today);
  const pred=predictScenario(values,eventToday?0.1:0);
  state.scenario={values,pred,at:stampOf(Date.now())};
  const lockState=syncScenarioLocks(today,pred,ses);
  const locks=lockState.locks;
  const todayLock=lockState.todayLock;
  const [pull,range,adv]=pred.probs.map(p=>Math.round(p*1000)/10);
  const phase=ses.twOpen||ses.futDay?'今日收盤':'下一個交易日';
  const targetLabel=lockState.targetDate?`目標 ${lockState.targetDate}`:'交易日狀態待確認';
  const conf=pred.completeness>=0.85?'中（上限）':pred.completeness>=0.6?'中低':'低';
  const lv=keyLevels();
  const inLockWin=lockState.inLockWindow;
  const verified=locks.filter(x=>x.actual!=null);
  const hits=verified.filter(x=>x.probs.indexOf(Math.max(...x.probs))===x.actual).length;
  const brier=verified.length?verified.reduce((s,x)=>s+[0,1,2].reduce((a,k)=>a+((x.probs[k]/100)-(x.actual===k?1:0))**2,0),0)/verified.length:null;
  const scenNames=['弱勢回測','區間震盪','補量上攻'];
  const EXTRA_FEAT_LABELS={nightVolRatio:'夜盤量比（對20晚均量）',upGapNightVol:'夜盤跳空×夜盤量比',vol5Ratio:'近5日量比',rvRatio:'近5日/20日波動比',logVolRatioPrev:'昨日量比對數'};
  const missingNames=pred.missingKeys.map(k=>FEATURES.find(([fk])=>fk===k)?.[1]||EXTRA_FEAT_LABELS[k]||k);
  const vrMeta=values.__meta?.volRatioPrev;
  const adrMeta=values.__meta?.adrGap;
  const oc=P3B_VALIDATION_REF.overconfidence;
  const sig=FC.summarizeScenarioSignal(pred,values);
  const isSessionClosed=Boolean(ses.calendarStatus==='confirmed'&&ses.isTradingDay===true&&ses.mins>=815);
  const completedTaiexBars=(state.cards['TAIEX']?.bars||[]).filter(b=>Array.isArray(b)&&b[0]&&b[4]!=null&&(isSessionClosed?b[0]<=ses.today:b[0]<ses.today)).sort((a,b)=>a[0].localeCompare(b[0]));
  const refCloseForBand=completedTaiexBars.length?completedTaiexBars.at(-1)[4]:(state.cards['TAIEX']?.prevClose??state.cards['TAIEX']?.price??null);
  const bandPts=refCloseForBand!=null&&Number.isFinite(Number(refCloseForBand))?Math.round(Number(refCloseForBand)*0.005):null;
  const activeContribs=pred.contributions
    .filter(c=>c&&c.value!=null&&c.effect!=null&&Math.abs(c.effect)>=0.01)
    .map(c=>explainFactorReason(c.key,c.value,c.effect))
    .sort((a,b)=>Math.abs(b.effect)-Math.abs(a.effect));
  const topFactors=activeContribs.slice(0,3);
  const topUp=activeContribs.filter(c=>c.effect>0);
  const topDn=activeContribs.filter(c=>c.effect<0);
  const narrativeHtml=buildScenarioNarrative(pred,sig,range,topUp,topDn,values.volRatioPrev,bandPts);
  const volNoteParts=[];
  if(values.volRatioPrev!=null&&Number.isFinite(Number(values.volRatioPrev)))volNoteParts.push(`昨日量比 ${fmt(values.volRatioPrev,2)} 倍`);
  if(pred.sigma!=null&&Number.isFinite(Number(pred.sigma)))volNoteParts.push(`波動 σ=${fmt(pred.sigma,1)}%`);
  if(eventToday)volNoteParts.push('今日事件額外收縮');
  $('#scenario').innerHTML=`
    <div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:4px 8px">
      <h3 style="margin:0;font-size:15px">大盤${phase}情境機率 <span class="tiny dim">（${targetLabel}）</span></h3>
      <span class="tiny dim">${CFG.enableScenarioLock
        ?(todayLock?`已鎖定開盤前正式預測（${todayLock.lockedAt}：上攻 ${todayLock.probs[2]}% / 震盪 ${todayLock.probs[1]}% / 回測 ${todayLock.probs[0]}%）`:`即時推估 ${state.scenario.at}（正式鎖定窗口：官方交易日 08:30–08:59）`)
        :`即時推估 ${state.scenario.at}・公開版非私人版 08:30–08:59 鎖定值`}</span>
    </div>
    <div class="scenbar" role="img" aria-label="情境機率：補量上攻 ${adv}%、區間震盪 ${range}%、弱勢回測 ${pull}%">
      <div data-scen="adv" style="background:var(--up);width:${adv}%">${adv>=7?`${adv>=16?'<span class="scen-lbl">補量上攻 </span>':''}${adv}%`:''}</div>
      <div data-scen="range" style="background:#e8a100;width:${range}%">${range>=7?`${range>=16?'<span class="scen-lbl">區間震盪 </span>':''}${range}%`:''}</div>
      <div data-scen="pull" style="background:var(--down);width:${pull}%">${pull>=7?`${pull>=16?'<span class="scen-lbl">弱勢回測 </span>':''}${pull}%`:''}</div>
    </div>
    <div class="legend" style="font-size:13px;color:var(--text);font-weight:700">
      <span><i style="display:inline-block;width:12px;height:12px;border-radius:3px;background:var(--up)"></i> 補量上攻 ${adv}%</span>
      <span><i style="display:inline-block;width:12px;height:12px;border-radius:3px;background:#e8a100"></i> 區間震盪 ${range}%</span>
      <span><i style="display:inline-block;width:12px;height:12px;border-radius:3px;background:var(--down)"></i> 弱勢回測 ${pull}%</span>
    </div>
    <div id="scen-dir-summary" class="scen-reason-box small">
      <div class="scen-sig-top">
        <span class="tag ${sig.tone}">訊號：${esc(sig.label)}</span>
        ${bandPts!=null?`<span class="tiny dim num">盤整 ±0.5% ≈ ±${fmt(bandPts,0)} 點</span>`:''}
      </div>
      <div class="scen-dir-line">純方向：<b class="num ${dirClass(1)}">收漲 ${sig.upPct}%</b>・<span class="dim">盤整 ${sig.flatPct}%</span>・<b class="num ${dirClass(-1)}">收跌 ${sig.downPct}%</b>${sig.phPct!=null?` <span class="tiny dim">（補量率 ${sig.phPct}%）</span>`:''}</div>
      <div class="scen-narr">${narrativeHtml}</div>
      ${topFactors.length?`<div class="scen-reason-head">主要推估依據（前 ${topFactors.length} 大影響因子）</div>
      <div class="scen-factor-list">${topFactors.map(f=>`<div class="scen-factor">
        <div class="scen-factor-top">
          <span class="scen-factor-left"><span class="${f.dir==='up'?'scen-pill-up':'scen-pill-dn'}">${f.dir==='up'?'推升':'壓抑'}</span><b>${esc(f.label)} <span class="num">${esc(f.valStr)}</span></b></span>
          <span class="num ${dirClass(f.effect)}" style="font-weight:700">${signed(f.effect,2)}%</span>
        </div>
        <div class="scen-factor-desc">${esc(f.reason)}</div>
      </div>`).join('')}</div>`:'<div class="tiny dim" style="margin-top:6px">暫無足夠有效因子可顯示細部影響說明。</div>'}
      <div class="scen-vol-note">${volNoteParts.length?`量能／波動：${volNoteParts.join('・')}・`:''}依即時因子自動產生，非人工撰寫・非投資建議。</div>
    </div>
    <div class="scen-model-slim">
      <div><b>V2 A-logistic</b>・2026 盲測 <b>60.52%</b>・特徵 <b>${pred.presentCount}/${pred.totalCount}</b>${missingNames.length?` <span style="color:var(--status-warn)">(缺 ${missingNames.length})</span>`:''}・尚未正式驗證</div>
      ${lv?`<div class="dim">支撐 ${lv.supports.map(([n,v])=>`${n} ${fmt(v,0)}`).join(' / ')||'—'}・壓力 ${lv.resistances.map(([n,v])=>`${n} ${fmt(v,0)}`).join(' / ')||'—'}</div>`:''}
    </div>
    ${CFG.enableScenarioLock?`<div class="toolbar" style="margin-top:8px">
      <button class="btn" id="lock-scen-btn">${todayLock?'今日已鎖定':(inLockWin?'鎖定今日 08:35 正式預測':'非鎖定窗口（休市/非08:30–08:59）')}</button>
      <button class="btn" id="export-scen-btn">匯出鎖定紀錄 JSON</button>
      <span class="tiny dim">${inLockWin?`目前在官方交易日 08:30–08:59 鎖定窗口內（目標 ${lockState.targetDate}）`:esc(lockState.lockBlockedReason||'非 08:30–08:59 鎖定窗口')}・已核對 ${verified.length} 日${verified.length?`（命中 ${fmt(hits/verified.length*100,1)}%、Brier ${fmt(brier,3)}）`:''}</span>
    </div>`:''}
    <details style="margin-top:8px"><summary>模型驗證對照與 18 因子明細（含 V1 過度自信提醒${CFG.enableScenarioLock?'・每日鎖定紀錄':''}）</summary>
      <div class="small" style="margin:8px 0;padding:8px 10px;border-radius:8px;border:1px solid rgba(56,189,248,.35);background:rgba(56,189,248,.07);line-height:1.65">
        <div><strong>模型主引擎：V2 Opus 5.5 A-logistic（version ${MODEL_V2.version}）｜狀態：${P3B_VALIDATION_REF.statusLabel}</strong></div>
        <div>${esc(P3B_VALIDATION_REF.v2Highlight)}</div>
        <div class="tiny dim">${P3B_VALIDATION_REF.statusText}回測區間：Walk-Forward ${P3B_VALIDATION_REF.wfPeriod}、Holdout ${P3B_VALIDATION_REF.holdoutPeriod}｜資料截止：${P3B_VALIDATION_REF.dataCutoff}｜最後驗證：${P3B_VALIDATION_REF.verifiedAt}</div>
        <div class="tiny" style="color:var(--status-warn)">舊版 V1 對照提醒：${oc.period} ${oc.bin} 區間舊版曾出現過度自信（平均 ${oc.meanPredPct}% vs 實際 ${oc.observedHitPct}%，${oc.count} 筆），V2 已大幅改善至 70.6%；惟高波動 80%–90% 區間（71.9%）與實盤每日追蹤仍建議搭配技術面判讀。</div>
        <div class="tiny dim" style="margin-top:4px">訓練 ${MODEL_V2.trainStart}～${MODEL_V2.trainEnd}（n=${MODEL_V2.sampleN}，可由 <code>scripts/model_backtest.py</code> 100% 重現；${P3B_VALIDATION_REF.v1ClaimedOosNote}）。預估期望報酬：<strong>${pred.mu!=null?signed(pred.mu,2)+'%':'—'}</strong>（條件波動 σ=${pred.sigma!=null?fmt(pred.sigma,2)+'%':'—'}・上漲補量率=${pred.ph!=null?Math.round(pred.ph*100)+'%':'—'}）。目標與範圍：${P3B_VALIDATION_REF.horizon}；有效特徵 <strong>${pred.presentCount}/${pred.totalCount}</strong>（完整度 ${Math.round(pred.completeness*100)}%・信心 ${conf}）${missingNames.length?`；缺失特徵：${esc(missingNames.join('、'))}`:'；目前無缺失特徵'}。定義：弱勢回測＝收盤跌 ≥0.5%；補量上攻＝漲 ≥0.5% 且量 ≥ 前 20 日均量 0.9 倍；其餘震盪。</div>
      </div>
      <h4>P3-B / V2 模型驗證比較（Strictly Separated；Brier 值域 [0,2] 越低越佳；V2 已正式啟用）</h4>
      <div class="tscroll"><table class="tbl"><thead><tr><th>模型組別</th><th>定位與限制</th><th>WF 2022–2025 (N=970)<br>Acc / BalAcc / Brier / LogLoss</th><th>Final Holdout 2026 (N=233)<br>Acc / BalAcc / Brier / LogLoss</th></tr></thead>
      <tbody>${P3B_VALIDATION_REF.models.map(m=>`<tr><td>${esc(m.name)}</td><td class="tiny">${esc(m.role)}</td>
        <td class="num">${m.wf.acc}% / ${m.wf.balAcc}% / ${m.wf.brier} / ${m.wf.logLoss}</td>
        <td class="num">${m.ho.acc}% / ${m.ho.balAcc}% / ${m.ho.brier} / ${m.ho.logLoss}</td></tr>`).join('')}</tbody></table></div>
      <p class="tiny dim">重要限制：V1 凍結模型在 2022–2025 雖得 61.34%，但因原係數 trainEnd=${MODEL.trainEnd} 存在全期滲漏疑慮，至完全未觸碰之 2026 Holdout 則與嚴格樣本外 Candidate 18F 同落於 55.79%，且高信心區間（70%–80%）校準失準（74.56% vs 48.78%），故目前皆標示為尚未通過正式驗證。昨日量比口徑：${esc(vrMeta?.reason||'—')}${vrMeta?.numeratorDate?`（分子 ${vrMeta.numeratorDate}）`:''}；ADR溢價口徑：${esc(adrMeta?.reason||'—')}。</p>
      <div class="tscroll"><table class="tbl"><thead><tr><th>因子</th><th>目前值</th><th>標準化 z</th><th>對期望報酬 μ 影響</th></tr></thead>
      <tbody>${pred.contributions.map((c,i)=>`<tr><td>${FEATURES[i][1]}</td>
        <td class="num">${c.value==null?`暫缺${c.meta?.availability?` (${esc(c.meta.availability)})`:''}`:fmt(c.value,Math.abs(c.value)<10?2:1)+' '+FEATURES[i][2]}</td>
        <td class="num">${c.z??'—'}</td>
        <td class="num ${dirClass(c.effect)}">${c.effect==null?'—':signed(c.effect,3)}</td></tr>`).join('')}</tbody></table></div>
      ${CFG.enableScenarioLock?`<h4>每日鎖定與收盤核對紀錄（近 ${locks.length} 筆）</h4>
      <div class="tscroll"><table class="tbl"><thead><tr><th>鎖定日</th><th>目標日</th><th>鎖定時間</th><th>上攻%</th><th>震盪%</th><th>回測%</th><th>實際結果</th></tr></thead>
      <tbody>${locks.slice(-15).reverse().map(x=>`<tr><td>${esc(x.date)}</td><td>${esc(x.targetDate||x.date)}</td><td>${esc(String(x.lockedAt||'').slice(11))}</td>
        <td class="num">${esc(x.probs?.[2])}%</td><td class="num">${esc(x.probs?.[1])}%</td><td class="num">${esc(x.probs?.[0])}%</td>
        <td>${x.actual!=null?esc(scenNames[x.actual]):'待收盤核對'}</td></tr>`).join('')||'<tr><td colspan="7" class="dim">尚無官方交易日 08:30–08:59 鎖定紀錄</td></tr>'}</tbody></table></div>`:''}
      <p class="tiny dim">缺失因子以 z=0 代入（不代表中性實測）並觸發完整度懲罰收縮 α=min(0.5, 0.1+0.25×(1−completeness)) 向歷史基準率（回測 25.9%／震盪 49.4%／上攻 24.8%）靠攏；上述研究對照亦未將 Candidate 係數取代正式 V1。</p>
    </details>`;
  if(CFG.enableScenarioLock){
    $('#lock-scen-btn').onclick=()=>{
      const curCheck=FC.evaluateScenarioLockState({
        nowMs:Date.now(),cal:SNAP.calendar||null,locks:loadScenarioLocks(),
        taiexBars:state.cards['TAIEX']?.barsEff||[],pred,enableScenarioLock:true,stampFn:stampOf,
      });
      if(!curCheck.inLockWindow){toast(curCheck.lockBlockedReason||'僅限官方交易日 08:30–08:59 鎖定正式預測');return;}
      if(curCheck.todayLock&&loadScenarioLocks().some(x=>x.date===curCheck.session.today)){toast('今日已鎖定正式預測，不可重複覆寫');return;}
      saveScenarioLocks(curCheck.locks);renderScenario();toast('已鎖定今日開盤前正式預測');
    };
    $('#export-scen-btn').onclick=()=>{
      const a=document.createElement('a');
      a.href=URL.createObjectURL(new Blob([JSON.stringify(loadScenarioLocks(),null,2)],{type:'application/json'}));
      a.download='scenario-locks.json';a.click();URL.revokeObjectURL(a.href);
    };
  }
}

/* ---------- cards ---------- */
function isFlippable(w){return w.kind==='futures'||!!NIGHT_MAP[w.code];}
function ratingPill(j){
  if(!j)return '<span class="pill dim">評級暫缺</span>';
  const col=j.rating==='偏多'?(state.colorMode==='tw'?'var(--up)':'var(--down)')
    :j.rating==='偏空'?(state.colorMode==='tw'?'var(--down)':'var(--up)'):'var(--dim)';
  return `<span class="pill" style="color:${col}">綜合評級 ${j.rating}（${signed(j.score,1)}）</span>`;
}
function signalPill(j){
  if(!j||j.signal==='none')return '<span class="pill dim">無顯著反轉信號</span>';
  return `<span class="pill" style="background:rgba(245,179,1,.22)">${j.signalText}</span>`;
}
function cardFront(c){
  const w=c.watch,j=c.judge,ses=sessionInfo();
  const frontAt=w.kind==='futures'&&ses.night?c.frontQuoteAt:c.quoteAt;
  const frontTickSig=`${c.price??''}|${frontAt??''}|${state.lastQuoteCheckAt??''}`;
  const freshSt=c.freshnessStatus||'UNAVAILABLE';
  const stale=freshSt==='STALE'&&((ses.twOpen&&['stock','etf','index'].includes(w.kind))||(w.kind==='futures'&&(ses.futDay||ses.night)));
  const instLast=c.inst.at(-1);
  const etfNav=c.etfNav;
  const ep=w.kind==='etf'?etfPremiumOf(c):null;
  const premium=ep&&ep.isDisplayable?ep.premiumPct:null;
  const premTitle=ep?(ep.canShowLivePremium?'即時折溢價':(ep.navStatus==='DELAYED'?'延遲折溢價':(ep.isDisplayable?'收盤折溢價':'折溢價（暫缺）'))):'折溢價';
  const news=c.news?.[0];
  const extra=[];
  if(w.kind==='index'&&w.code==='TAIEX'&&SNAP.marketStats)extra.push('成交/漲跌家數見查核區大盤統計');
  if(w.kind==='fx')extra.push(c.change>0?'美元升值（台幣貶）':c.change<0?'美元貶值（台幣升）':'匯率持平');
  if(w.kind==='futures'&&c.futQuote){const unconf=c.futQuote.calendarConfirmed===false?'（待確認）':'';extra.push(`合約 ${c.futQuote.contract||''}・到期 ${c.futQuote.expiry||''}${unconf}・基準結算價 ${fmt(c.prevClose,0)}`);}
  return `<div class="card stockcard">
    ${state.editMode?`<button class="delbtn" data-del="${esc(w.code)}" aria-label="刪除 ${esc(w.code)} ${esc(w.name)}">✕</button>`:''}
    <h2><span class="drag-grip" title="拖曳可調整卡片順序">⠿</span><span class="dim num">${esc(w.code==='TAIEX'||w.code==='TPEX'||w.code==='USDTWD'?'':w.code)}</span> ${esc(w.name)}
      ${w.kind==='etf'?'<span class="pill">ETF</span>':''}</h2>
    <div class="tiny dim">${stale?`<span style="color:var(--status-err);font-weight:800">⚠ 盤中行情過時（${esc(c.freshnessReason||c.quoteDate||'暫缺')}）</span>・`:''}
      <span class="fresh-tag" title="${esc(c.freshnessReason||'')}">${esc(freshSt)}</span>・
      ${c.quoteAt?dateSpan(c.quoteDate,stampOf(c.quoteAt)):'<span class="date-stale">成交時間暫缺</span>'}・${esc(c.quoteSource||'快照')}${c.error?`・<span style="font-weight:600">${esc(c.error)}</span>`:''}</div>
    <div class="price num js-front-price ${dirClass(c.change)}" data-tick-sig="${esc(frontTickSig)}">${fmt(c.price,w.dec)}
      <span style="font-size:16px">${signed(c.change,w.dec)}（${signed(c.changePct,2)}%）</span></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap">${ratingPill(j)}${signalPill(j)}
      ${w.kind==='etf'&&premium!=null?`<span class="pill ${dirClass(premium)}">${esc(premTitle)} ${signed(premium,2)}%（${premium>=0?'溢價':'折價'}）</span>`:''}
      ${c.exDiv?`<span class="pill">除息 ${esc(String(c.exDiv.date||'').slice(5))}${c.exDiv.cash!=null?' $'+esc(c.exDiv.cash):''}</span>`:''}</div>
    ${sparkSVG(c.barsEff||[],w.dec)}
    <div class="kv num">
      <div><span>開/高/低</span><span>${fmt(c.open,w.dec)} / ${fmt(c.high,w.dec)} / ${fmt(c.low,w.dec)}</span></div>
      <div><span>昨收/基準</span><span>${fmt(c.prevClose,w.dec)}</span></div>
      <div><span>KD</span><span>${j&&j.k!=null?`K ${j.k.toFixed(0)}・D ${j.d.toFixed(0)}`:'暫缺'}</span></div>
      <div><span>MACD柱</span><span class="${dirClass(j?.hist)}">${j?fmt(j.hist,Math.abs(j.hist)<1?3:2):'暫缺'}</span></div>
      <div><span>MA排列</span><span>${j?.arrangement||'暫缺'}</span></div>
      <div><span>MA20乖離</span><span class="${dirClass(j?.bias20)}">${j?signed(j.bias20,1)+'%':'暫缺'}</span></div>
      <div><span>60日高/低</span><span>${j&&j.hi60!=null?fmt(j.hi60,w.dec)+' / '+fmt(j.lo60,w.dec):'暫缺'}</span></div>
      <div><span>%B</span><span>${j&&j.pctB!=null?fmt(j.pctB,2):'暫缺'}</span></div>
      ${(w.kind==='stock'||w.kind==='etf')?`
      <div><span>外資/投信</span><span>${instLast?`${signed(instLast[1],0)} / ${signed(instLast[2],0)} 張`:'暫缺'}</span></div>
      <div><span>法人日期</span><span>${instLast?dateSpan(instLast[0],null,{kind:'postclose'}):'<span class="date-stale">暫缺</span>'}</span></div>
      <div><span>千張大戶</span><span>${c.bigHolder?fmt(c.bigHolder.pct,2)+'%':'暫缺'}</span></div>
      <div><span>大戶日期</span><span>${c.bigHolder?dateSpan(c.bigHolder.date,String(c.bigHolder.date).replace(/(\d{4})(\d{2})(\d{2})/,'$1-$2-$3'),{kind:'tdcc'}):'<span class="date-stale">暫缺</span>'}</span></div>`:''}
      ${w.kind==='etf'?`
      <div><span>預估淨值</span><span>${ep&&ep.nav!=null?`${fmt(ep.nav,2)} <span class="fresh-tag">${esc(ep.statusLabel)}</span>`:'暫缺'}</span></div>
      <div><span>${esc(premTitle)}</span><span class="${dirClass(premium)}">${premium!=null?`${signed(premium,2)}%（${premium>=0?'溢':'折'}）`:`<span class="date-stale">暫缺${ep?.reason?`・${esc(ep.reason)}`:''}</span>`}</span></div>
      <div style="grid-column:1/-1"><span>淨值基準時間</span><span>${ep&&ep.navDate?`${dateSpan(ep.navDate)} ${esc(ep.navTime||'')} vs 市價 ${esc(ep.priceDate||'暫缺')}（${esc(ep.source)}）`:'<span class="date-stale">暫缺</span>'}</span></div>`:''}
      ${extra.map(e=>`<div style="grid-column:1/-1"><span></span><span class="dim" style="font-weight:400">${esc(e)}</span></div>`).join('')}
    </div>
    ${news?`<div class="small" style="margin-top:8px;line-height:1.5">📰 <a href="${esc(safeUrl(news.link))}" target="_blank" rel="noopener">${esc(news.title)}</a>
      <span class="tiny dim">${esc(news.date?.slice(0,10)||'')}・${esc(news.source||'FinMind')}</span></div>`:''}
    <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
      <button class="btn" data-detail="${esc(w.code)}">點看詳情</button>
      ${state.editMode?`<button class="btn" data-up="${esc(w.code)}" aria-label="上移 ${esc(w.code)}">↑</button>
      <button class="btn" data-down="${esc(w.code)}" aria-label="下移 ${esc(w.code)}">↓</button>
      <button class="btn" data-rename="${esc(w.code)}">改名</button>`:''}
    </div>
  </div>`;
}
function nightDerived(c){
  const w=c.watch;
  const q=w.kind==='futures'?c.futQuote:c.futQuote;
  if(!q||q.close==null)return null;
  const spot=w.kind==='futures'?state.cards['TAIEX']?.price:c.price;
  const ref=q.change_abs!=null?q.close-q.change_abs:null;
  const rangePos=q.high!=null&&q.low!=null&&q.high>q.low?(q.close-q.low)/(q.high-q.low)*100:null;
  const prev=SNAP.nightPrev?.[w.kind==='futures'?'TX':NIGHT_MAP[w.code]?.fut];
  const prevAfter=prev?.after?.at(-1);
  return {q,spot,ref,rangePos,
    spotDiff:spot!=null?q.close-spot:null,
    spotDiffPct:spot!=null?(q.close/spot-1)*100:null,
    amplitude:q.high!=null&&q.low!=null?q.high-q.low:null,
    amplitudePct:q.high!=null&&q.low!=null&&spot?(q.high-q.low)/spot*100:null,
    distHigh:q.high!=null?q.high-q.close:null,distLow:q.low!=null?q.close-q.low:null,
    prevAfter,volRatio:prevAfter?.volume&&q.volume!=null?q.volume/prevAfter.volume:null};
}
function cardBack(c){
  const w=c.watch,ses=sessionInfo(),nc=nearContract();
  const nd0=nightDerived(c);
  const futLabel=w.kind==='futures'?'台指期':(NIGHT_MAP[w.code]?.label||'期貨');
  const inNight=w.kind==='futures'?ses.night:ses.stockNight;
  const qTp=nd0?.q?.update_time?tpParts(nd0.q.update_time*1000):null;
  const qMins=qTp?qTp.hour*60+qTp.minute:null;
  const nightStart=w.kind==='futures'?900:1045;
  const isNightQuote=qMins!=null&&(qMins>=nightStart||qMins<300);
  const nd=isNightQuote?nd0:null;
  const checkStr=state.lastQuoteCheckAt?stampOf(state.lastQuoteCheckAt).slice(11):'—';
  if(!nd)return `<div class="flip-face flip-back">
    <h2>${esc(w.name)}・${futLabel}夜盤</h2>
    <div class="tiny" style="color:#98a4b8">最近刷新檢查 ${checkStr}</div>
    <p style="line-height:1.8">${inNight?'今晚夜盤即時價暫缺（已試 TradingView 特定合約；期交所 MIS 瀏覽器端 CORS 不通）。主數字留空，不拿上一夜盤冒充今晚價。'
      :'目前非夜盤時段（夜盤 '+(w.kind==='futures'?'15:00':'17:25')+'–次日05:00），今晚開盤後自動更新。'}
    ${nd0?.q?`<br>日盤最後成交參考：${fmt(nd0.q.close,w.dec)}（${nd0.q.update_time?stampOf(nd0.q.update_time*1000):'時間暫缺'}，非夜盤價）`:''}</p>
    ${prevNightHtml(c)}</div>`;
  const q=nd.q;
  const qDate=q.update_time?stampOf(q.update_time*1000):null;
  const staleMin=q.update_time?(Date.now()-q.update_time*1000)/60000:null;
  const reconOk=nd.ref!=null&&nd.ref>0&&q.change!=null?Math.abs(((q.close-nd.ref)/nd.ref*100)-q.change)<=0.12:(nd.ref!=null);
  return `<div class="flip-face flip-back">
    <h2>${esc(w.name)}・${futLabel}夜盤</h2>
    <div class="tiny js-night-meta" style="color:#98a4b8">${inNight?'夜盤時段':'非夜盤時段（最後成交）'}・合約 ${q.contract||nc.ym}（${nc.taifexCode}碼）・到期 ${q.expiry||nc.expiry}${(q.calendarConfirmed===false||(!q.expiry&&nc.calendarConfirmed===false))?'（待確認）':''}
      ・成交 ${qDate||'時間暫缺'}・檢查 ${checkStr}${staleMin!=null&&staleMin>10?`・最後成交已過時 ${Math.round(staleMin)} 分`:''}・TradingView 特定合約</div>
    <div class="price num js-night-price ${dirClass(q.change_abs)}" data-tick-sig="${esc(`${q.close??''}|${q.update_time??''}|${state.lastQuoteCheckAt??''}`)}">${fmt(q.close,w.dec)}
      <span style="font-size:16px">${signed(q.change_abs,w.dec)}（${signed(q.change,2)}%）</span></div>
    <div class="kv num" style="color:var(--night-text)">
      <div><span style="color:#98a4b8">開/高/低</span><span>${fmt(q.open,w.dec)} / ${fmt(q.high,w.dec)} / ${fmt(q.low,w.dec)}</span></div>
      <div><span style="color:#98a4b8">結算基準</span><span>${reconOk?`${fmt(nd.ref,w.dec)} <span class="recon-ok">✓相符</span>`:'<span class="recon-bad">⚠異常（隱藏）</span>'}</span></div>
      <div><span style="color:#98a4b8">成交量</span><span>${q.volume!=null?fmt(q.volume,0)+' 口':'暫缺'}</span></div>
      <div><span style="color:#98a4b8">量能熱度</span><span>${nd.volRatio!=null?fmt(nd.volRatio,2)+' 倍':'暫缺'}</span></div>
      <div><span style="color:#98a4b8">與現股收盤價差</span><span class="${dirClass(nd.spotDiff)}">${signed(nd.spotDiff,w.dec)}（${signed(nd.spotDiffPct,2)}%）</span></div>
      <div><span style="color:#98a4b8">推估明日開盤跳空</span><span class="${dirClass(nd.spotDiff)}">${signed(nd.spotDiff,w.dec)}</span></div>
      <div><span style="color:#98a4b8">夜盤振幅</span><span>${fmt(nd.amplitude,w.dec)}（${fmt(nd.amplitudePct,2)}%）</span></div>
      <div><span style="color:#98a4b8">距夜盤高/低</span><span>${fmt(nd.distHigh,w.dec)} / ${fmt(nd.distLow,w.dec)}</span></div>
    </div>
    ${nd.rangePos!=null?`<div class="small" style="margin-top:10px">夜盤區間位置 ${fmt(nd.rangePos,1)}%（低 ${fmt(q.low,w.dec)} — 高 ${fmt(q.high,w.dec)}）</div>
    <div class="rangebar" role="img" aria-label="現價位於夜盤區間 ${fmt(nd.rangePos,1)}% 位置"><i style="left:${Math.min(100,Math.max(0,nd.rangePos))}%"></i></div>`:''}
    <p class="tiny night-note">推估・非保證：跳空＝夜盤價減現股收盤；量能＝今晚累計 ÷ 上一夜盤全程${nd.prevAfter?`（${nd.prevAfter.date} ${fmt(nd.prevAfter.volume,0)} 口）`:'（量暫缺）'}・夜盤 ${w.kind==='futures'?'15:00':'17:25'}–05:00。</p>
    ${prevNightHtml(c)}
  </div>`;
}
function prevNightHtml(c){
  const w=c.watch;
  const prev=SNAP.nightPrev?.[w.kind==='futures'?'TX':NIGHT_MAP[w.code]?.fut];
  const a=prev?.after?.at(-1);if(!a)return '';
  return `<div class="tiny prev-night">上一夜盤參考（${a.date}，非今晚價）：收 ${fmt(a.close,w.dec)}・高 ${fmt(a.high,w.dec)}・低 ${fmt(a.low,w.dec)}・量 ${fmt(a.volume,0)} 口</div>`;
}
function visibleCards(){
  let list=state.watch.map(w=>state.cards[w.code]).filter(Boolean);
  const f=state.filter;
  if(f==='bull')list=list.filter(c=>c.judge?.rating==='偏多');
  else if(f==='neutral')list=list.filter(c=>c.judge?.rating==='中性');
  else if(f==='bear')list=list.filter(c=>c.judge?.rating==='偏空');
  else if(f==='revbull')list=list.filter(c=>['bull','both'].includes(c.judge?.signal));
  else if(f==='revbear')list=list.filter(c=>['bear','both'].includes(c.judge?.signal));
  if(state.sort==='chgDesc')list=[...list].sort((a,b)=>(b.changePct??-999)-(a.changePct??-999));
  else if(state.sort==='chgAsc')list=[...list].sort((a,b)=>(a.changePct??999)-(b.changePct??999));
  return list;
}
function flipBtnMeta(code,flipped){
  return {cls:'flipbtn'+(flipped?' is-night':''),label:flipped?'☀ 日盤':'☾ 夜盤',ariaLabel:`${code} ${flipped?'切換回日盤':'切換至夜盤'}`};
}
function patchCardsInPlace(visible){
  const grid=$('#cardgrid');
  for(const c of visible){
    const scene=grid.querySelector(`[data-card="${CSS.escape(c.watch.code)}"]`);if(!scene)continue;
    const front=scene.querySelector('.js-front-wrap'),back=scene.querySelector('.js-back-wrap');
    const oldFront=front?.querySelector('.js-front-price');
    if(front){front.innerHTML=cardFront(c);const fresh=front.querySelector('.js-front-price');
      if(fresh&&oldFront?.dataset.tickSig!==fresh.dataset.tickSig){fresh.classList.add('tick-flash');setTimeout(()=>fresh.classList.remove('tick-flash'),950);}}
    if(back){const oldBack=back.querySelector('.js-night-price'),tpl=document.createElement('template');tpl.innerHTML=cardBack(c).trim();
      back.innerHTML=tpl.content.firstElementChild?.innerHTML||'';const fresh=back.querySelector('.js-night-price');
      if(fresh&&oldBack?.dataset.tickSig!==fresh.dataset.tickSig){fresh.classList.add('tick-flash');setTimeout(()=>fresh.classList.remove('tick-flash'),950);}}
    const flippable=isFlippable(c.watch),flipped=state.flipped.has(c.watch.code)&&flippable;
    scene.querySelector('.flip-inner')?.classList.toggle('flipped',flipped);
    const fbEl=scene.querySelector(`.flipbtn[data-flip="${CSS.escape(c.watch.code)}"]`);
    if(fbEl){const fb=flipBtnMeta(c.watch.code,flipped);fbEl.className=fb.cls;fbEl.textContent=fb.label;
      fbEl.setAttribute('aria-pressed',String(flipped));fbEl.setAttribute('aria-label',fb.ariaLabel);}
  }
}
function renderCards(){
  const ses=sessionInfo();
  const all=state.watch.map(w=>state.cards[w.code]).filter(Boolean);
  const up=all.filter(c=>c.change>0).length,down=all.filter(c=>c.change<0).length;
  const sig=all.filter(c=>c.judge&&c.judge.signal!=='none').length;
  $('#summary').innerHTML=`<b>自選 ${all.length} 檔</b>
    <span>上漲 <b class="num ${dirClass(1)}">${up}</b></span>
    <span>下跌 <b class="num ${dirClass(-1)}">${down}</b></span>
    <span>反轉信號 <b class="num">${sig}</b> 檔</span>
    <span class="small dim">${ses.label}・${state.lastQuoteAt?'最後更新 '+stampOf(state.lastQuoteAt):'快照 '+stampOf(Date.parse(SNAP.builtAt))}</span>`;
  const stale=ses.twOpen?all.filter(c=>['stock','etf','index'].includes(c.watch.kind)&&c.freshnessStatus==='STALE'):[];
  const calWarn=ses.calendarStatus==='unconfirmed'?`<div class="alert" role="status">⚠ 交易日狀態待確認（${esc(ses.calendarReason||'缺少官方休市日曆')}），請先執行完整建置取得官方休市行事曆。</div>`:'';
  $('#stalebanner').innerHTML=calWarn+(stale.length?`<div class="alert" role="alert">⚠ 報價異常：${stale.length} 張卡過時（${stale.map(c=>c.watch.code).join('、')}），非即時盤中價，請勿以舊價判斷。
    <span class="sub">原因：${esc([...new Set(stale.map(c=>c.freshnessReason||c.error).filter(Boolean))].join('；')||'來源尚未回傳即時價')}。系統依刷新間隔自動重試。</span></div>`:'');
  const flippable=all.filter(c=>isFlippable(c.watch));
  const nightCount=flippable.filter(c=>state.flipped.has(c.watch.code)).length;
  const btn=$('#allnight');
  btn.textContent=nightCount===flippable.length&&flippable.length?'☀ 一鍵全部切換：日盤':`☾ 一鍵全部切換：夜盤（${flippable.length} 張有夜盤）`;
  btn.className='btn'+(nightCount>0?' dark':'');
  const visible=visibleCards();
  const gridSig=JSON.stringify([visible.map(c=>c.watch.code),state.filter,state.sort,state.editMode]);
  if(gridSig===lastGridSignature){patchCardsInPlace(visible);return;}
  lastGridSignature=gridSig;
  $('#cardgrid').innerHTML=visible.map(c=>{
    const flippable=isFlippable(c.watch);
    const flipped=state.flipped.has(c.watch.code)&&flippable;
    const fb=flippable?flipBtnMeta(c.watch.code,flipped):null;
    const back=flippable?cardBack(c):'';
    const tpl=document.createElement('template');if(back)tpl.innerHTML=back.trim();
    const backInner=tpl.content.firstElementChild?.innerHTML||'';
    return `<div class="flip-scene${flippable?' has-flip':''}" draggable="true" data-card="${esc(c.watch.code)}">
      ${fb?`<button class="${fb.cls}" data-flip="${esc(c.watch.code)}" aria-pressed="${flipped?'true':'false'}" aria-label="${esc(fb.ariaLabel)}">${fb.label}</button>`:''}
      <div class="flip-inner${flipped?' flipped':''}">
        <div class="flip-face"><div class="js-front-wrap">${cardFront(c)}</div></div>
        ${back?`<div class="flip-face flip-back"><div class="js-back-wrap">${backInner}</div></div>`:''}
      </div></div>`;
  }).join('')||'<p class="dim">此篩選下無卡片。</p>';
}
/* ---------- detail drawer & interactive K-line chart ---------- */
const twseDailyFetched=new Set();
async function fetchTwseDailyOnDemand(code){
  const c=state.cards[code];if(!c||twseDailyFetched.has(code))return false;
  const w=c.watch;if(!['stock','etf'].includes(w.kind)||(w.tv||'').startsWith('TPEX:'))return false;
  twseDailyFetched.add(code);
  const now=tpNow(),months=[];
  for(let i=3;i>=0;i--){const d=new Date(now.getFullYear(),now.getMonth()-i,1);
    months.push(`${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}01`);}
  try{
    const res=await Promise.all(months.map(dt=>fetchJson(`https://www.twse.com.tw/exchangeReport/STOCK_DAY?response=json&date=${dt}&stockNo=${encodeURIComponent(code)}`,8000).catch(()=>null)));
    const byDate=new Map((c.bars||[]).map(b=>[b[0],b]));
    const pnum=s=>{const v=parseFloat(String(s||'').replace(/,/g,''));return Number.isFinite(v)?v:null;};
    for(const j of res){
      if(!j||j.stat!=='OK'||!Array.isArray(j.data))continue;
      for(const r of j.data){
        const m=String(r[0]||'').trim().match(/^(\d{2,3})\/(\d{2})\/(\d{2})$/);if(!m)continue;
        const dt=`${Number(m[1])+1911}-${m[2]}-${m[3]}`;
        const o=pnum(r[3]),h=pnum(r[4]),l=pnum(r[5]),cl=pnum(r[6]),v=pnum(r[1]);
        if(cl!=null&&o!=null&&h!=null&&l!=null)byDate.set(dt,[dt,o,h,l,cl,v??0]);
      }
    }
    const merged=[...byDate.values()].sort((a,b)=>a[0].localeCompare(b[0]));
    if(merged.length>(c.bars||[]).length){c.bars=merged;deriveCard(code);renderCards();return true;}
  }catch(e){}
  return false;
}
function isoWeekKey(dateStr){
  const [y,m,d]=dateStr.split('-').map(Number);
  const dt=new Date(Date.UTC(y,m-1,d));
  const day=dt.getUTCDay()||7;dt.setUTCDate(dt.getUTCDate()+4-day);
  const ys=new Date(Date.UTC(dt.getUTCFullYear(),0,1));
  const wk=Math.ceil((((dt-ys)/864e5)+1)/7);
  return `${dt.getUTCFullYear()}-W${String(wk).padStart(2,'0')}`;
}
function formatVol(v){
  if(v==null||!Number.isFinite(v))return '暫缺';
  const av=Math.abs(v);
  if(av>=1e8)return (v/1e8).toFixed(2)+'億';
  if(av>=1e4)return (v/1e4).toFixed(1)+'萬';
  return fmt(v,0);
}
function aggregateBars(code,tf){
  const c=state.cards[code];if(!c)return {bars:[],source:'資料暫缺',closeOnly:false};
  if(tf==='5m'||tf==='15m'||tf==='60m'){
    const snap5=state.intraday5m?.[code]||SNAP.intraday5m?.[code];
    const raw=snap5?.bars||[];
    if(!raw.length)return {bars:[],source:'此標的暫無 5分／15分／60分 資料（請確認中繼連線，或切換日K／週K／月K／即時TV圖）',closeOnly:false};
    const isCloseOnly=snap5.ohlcMode==='close-only'||snap5.completeness==='close-only'||raw.every(r=>r[1]==null||r[2]==null||r[3]==null);
    const step=tf==='5m'?300:tf==='15m'?900:3600;
    const out=[];let cur=null;
    for(const r of raw){
      const [ts,o,h,l,cl,v]=r;if(cl==null)continue;
      const bSec=Math.floor((ts+28800)/step)*step-28800;
      if(!cur||cur.bSec!==bSec){
        const st=stampOf(bSec*1000);
        cur={bSec,t:st.slice(0,16),label:st.slice(5,16),o:isCloseOnly?null:o,h:isCloseOnly?null:h,l:isCloseOnly?null:l,c:cl,v:v||0};
        out.push(cur);
      }else{
        if(!isCloseOnly&&h!=null&&l!=null){
          cur.h=cur.h!=null?Math.max(cur.h,h):h;
          cur.l=cur.l!=null?Math.min(cur.l,l):l;
        }
        cur.c=cl;cur.v+=(v||0);
      }
    }
    const at=snap5.fetchedAt?stampOf(Date.parse(snap5.fetchedAt)).slice(5,16):'';
    const compTag=isCloseOnly?'【僅收盤價走勢・非完整 OHLC】':'【真實 OHLC】';
    return {bars:out,closeOnly:isCloseOnly,source:`${snap5.source||'即時 5分K'}${at?'（'+at+'）':''} ${compTag}`};
  }
  const daily=c.barsEff||[];
  if(tf==='1d')return {bars:daily.map(b=>({t:b[0],label:b[0].slice(2),o:b[1],h:b[2],l:b[3],c:b[4],v:b[5]??null})),closeOnly:false,source:'日K：歷史K線 + 即時合併'};
  const out=[],keyFn=tf==='1w'?isoWeekKey:(d=>d.slice(0,7));
  let curKey=null,cur=null;
  for(const b of daily){
    if(b[4]==null)continue;
    const k=keyFn(b[0]);
    if(k!==curKey){curKey=k;cur={t:b[0],label:tf==='1w'?k.slice(2):b[0].slice(0,7),o:b[1],h:b[2],l:b[3],c:b[4],v:b[5]||0};out.push(cur);}
    else{cur.t=b[0];if(tf==='1w')cur.label=b[0].slice(2);cur.h=Math.max(cur.h,b[2]);cur.l=Math.min(cur.l,b[3]);cur.c=b[4];cur.v+=(b[5]||0);}
  }
  return {bars:out,closeOnly:false,source:`${tf==='1w'?'週K':'月K'}：由日K自動彙總`};
}
async function fetchLiveKline5m(code,force=false){
  const base=proxyBase();const c=state.cards[code];if(!base||!c)return false;
  if(!force&&Date.now()-(state.intraday5mAt[code]||0)<15000)return false;
  const nc=nearContract();
  const cCode=`TXF${nc.taifexCode}${String(nc.y).slice(-1)}`;
  const url=`${base}/api/kline5m?code=${encodeURIComponent(code)}&tv=${encodeURIComponent(c.watch.tv||'')}&contract=${encodeURIComponent(cCode)}`;
  try{
    const j=await fetchJson(url,12000);
    if(Array.isArray(j?.bars)&&j.bars.length){
      if(code==='TX'){
        const prev=(state.intraday5m['TX']?.bars||[]);
        const newestTs=j.bars.at(-1)[0];
        const cutoff=newestTs-2*86400;
        const mp=new Map();
        for(const b of prev)if(b[0]>=cutoff)mp.set(b[0],b);
        for(const b of j.bars)mp.set(b[0],b);
        state.intraday5m['TX']={bars:[...mp.values()].sort((a,b)=>a[0]-b[0]),source:j.source||'台指期即時 5分K',
          ohlcMode:j.ohlcMode||'ohlc',completeness:j.completeness||'complete',fetchedAt:j.fetchedAt||new Date().toISOString()};
      }else{
        state.intraday5m[code]={bars:j.bars,source:j.source||'即時 5分K',
          ohlcMode:j.ohlcMode||'ohlc',completeness:j.completeness||'complete',fetchedAt:j.fetchedAt||new Date().toISOString()};
      }
      state.intraday5mAt[code]=Date.now();
      return true;
    }
  }catch(e){}
  return false;
}
function klineIndicators(bars,opts={}){
  return FC.klineIndicators(bars,opts);
}
let detailChartCleanup=null,detailChartRefreshFn=null;
function computeTechAnalysis(vis){
  if(!vis||vis.length<6)return null;
  let hiIdx=0,loIdx=0,hiBar=-Infinity,loBar=Infinity;
  for(let i=0;i<vis.length;i++){
    if(vis[i].h>hiBar){hiBar=vis[i].h;hiIdx=i;}
    if(vis[i].l<loBar){loBar=vis[i].l;loIdx=i;}
  }
  const span=hiBar-loBar,refPrice=vis[vis.length-1].c;
  if(!(span>0)||!Number.isFinite(refPrice))return null;
  const isDownFib=hiIdx<loIdx;
  const fib={
    dir:isDownFib?'rebound':'pullback',
    p382:isDownFib?loBar+span*0.382:hiBar-span*0.382,
    p500:isDownFib?loBar+span*0.5:hiBar-span*0.5,
    p618:isDownFib?loBar+span*0.618:hiBar-span*0.618
  };
  const rad=vis.length>=30?3:2;
  const swingH=[],swingL=[];
  for(let i=1;i<vis.length-1;i++){
    let isH=true,isL=true;
    for(let d=1;d<=rad;d++){
      if(i-d>=0){if(vis[i-d].h>vis[i].h)isH=false;if(vis[i-d].l<vis[i].l)isL=false;}
      if(i+d<vis.length){if(vis[i+d].h>vis[i].h)isH=false;if(vis[i+d].l<vis[i].l)isL=false;}
    }
    if(isH)swingH.push(i);
    if(isL)swingL.push(i);
  }
  const minGapBars=Math.max(4,Math.floor(vis.length*0.14));
  const isDownTrend=hiIdx<loIdx||refPrice<loBar+span*0.62;
  let trend=null;
  if(isDownTrend){
    const cands=swingH.filter(j=>j>=hiIdx+minGapBars&&j<vis.length-1&&vis[j].h<hiBar);
    const fallback=cands.length?cands:[...Array(vis.length-1).keys()].filter(j=>j>=hiIdx+minGapBars&&vis[j].h<hiBar&&vis[j].h>=vis[j-1].h&&vis[j].h>=vis[j+1].h);
    let best=null,bestScore=Infinity;
    for(const j of fallback){
      const p1=hiBar,p2=vis[j].h,slope=(p2-p1)/(j-hiIdx);
      const endP=p1+slope*(vis.length-1-hiIdx);
      if(endP<loBar-span*0.25)continue;
      let viol=0,overshoot=0;
      for(let k=hiIdx+1;k<vis.length;k++){
        const lv=p1+slope*(k-hiIdx);
        if(vis[k].h>lv+span*0.015){viol++;overshoot+=(vis[k].h-lv)/span;}
      }
      const sc=viol*10+overshoot*25-(j-hiIdx)*0.08;
      if(sc<bestScore){bestScore=sc;best={type:'down',label:'下降趨勢線',sub:'連接兩個波段高點',i1:hiIdx,p1,i2:j,p2,extIdx:vis.length-1};}
    }
    trend=best;
  }else{
    const cands=swingL.filter(j=>j>=loIdx+minGapBars&&j<vis.length-1&&vis[j].l>loBar);
    const fallback=cands.length?cands:[...Array(vis.length-1).keys()].filter(j=>j>=loIdx+minGapBars&&vis[j].l>loBar&&vis[j].l<=vis[j-1].l&&vis[j].l<=vis[j+1].l);
    let best=null,bestScore=Infinity;
    for(const j of fallback){
      const p1=loBar,p2=vis[j].l,slope=(p2-p1)/(j-loIdx);
      const endP=p1+slope*(vis.length-1-loIdx);
      if(endP>hiBar+span*0.25)continue;
      let viol=0,overshoot=0;
      for(let k=loIdx+1;k<vis.length;k++){
        const lv=p1+slope*(k-loIdx);
        if(vis[k].l<lv-span*0.015){viol++;overshoot+=(lv-vis[k].l)/span;}
      }
      const sc=viol*10+overshoot*25-(j-loIdx)*0.08;
      if(sc<bestScore){bestScore=sc;best={type:'up',label:'上升趨勢線',sub:'連接兩個波段低點',i1:loIdx,p1,i2:j,p2,extIdx:vis.length-1};}
    }
    trend=best;
  }
  const tol=span*0.018,minSep=span*0.09,pts=[];
  const hSet=new Set(swingH),lSet=new Set(swingL);
  for(let i=0;i<vis.length;i++){
    const b=vis[i],rec=0.6+0.7*(i/Math.max(1,vis.length-1));
    if(hSet.has(i))pts.push({p:b.h,w:2.5*rec});
    if(lSet.has(i))pts.push({p:b.l,w:2.5*rec});
    pts.push({p:Math.max(b.o,b.c),w:0.9*rec});
    pts.push({p:Math.min(b.o,b.c),w:0.9*rec});
  }
  pts.sort((a,b)=>a.p-b.p);
  const clusters=[];
  for(const pt of pts){
    const last=clusters[clusters.length-1];
    if(last&&Math.abs(pt.p-last.mid)<=tol*1.4){
      const nw=last.w+pt.w;
      last.mid=(last.mid*last.w+pt.p*pt.w)/nw;
      last.w=nw;last.min=Math.min(last.min,pt.p);last.max=Math.max(last.max,pt.p);
    }else{
      clusters.push({mid:pt.p,w:pt.w,min:pt.p,max:pt.p});
    }
  }
  const pickZones=(cands,isRes)=>{
    const sorted=[...cands].sort((a,b)=>b.w-a.w);
    const chosen=[];
    for(const z of sorted){
      if(chosen.every(o=>Math.abs(z.mid-o.mid)>=minSep)){chosen.push(z);if(chosen.length===2)break;}
    }
    chosen.sort((a,b)=>isRes?(a.mid-b.mid):(b.mid-a.mid));
    const maxHalf=span*0.024,minHalf=span*0.008;
    return chosen.map((z,idx)=>{
      const halfLo=Math.max(minHalf,Math.min(maxHalf,z.mid-z.min||tol*0.7));
      const halfHi=Math.max(minHalf,Math.min(maxHalf,z.max-z.mid||tol*0.7));
      const label=isRes?(idx===0?'近端壓力區':'上方壓力區'):(idx===0?'短線支撐區':'實體下緣支撐');
      return {low:z.mid-halfLo,high:z.mid+halfHi,mid:z.mid,label};
    });
  };
  const resCands=clusters.filter(z=>z.mid>refPrice+span*0.014&&z.mid<hiBar-span*0.03);
  const supCands=clusters.filter(z=>z.mid<refPrice-span*0.014&&z.mid>loBar+span*0.025);
  const resistances=pickZones(resCands,true);
  const supports=pickZones(supCands,false);
  if(supports.length<2){
    const lowBodies=vis.map(b=>Math.min(b.o,b.c)).filter(v=>v<refPrice-span*0.014&&v>loBar+span*0.015&&supports.every(s=>Math.abs(v-s.mid)>=minSep));
    if(lowBodies.length){
      lowBodies.sort((a,b)=>a-b);
      const mid=lowBodies[Math.min(lowBodies.length-1,Math.floor(lowBodies.length*0.25))];
      const half=span*0.01;
      supports.push({low:mid-half,high:mid+half,mid,label:supports.length?'實體下緣支撐':'短線支撐區'});
      supports.sort((a,b)=>b.mid-a.mid);
    }
  }
  return {hiBar,hiIdx,loBar,loIdx,span,refPrice,fib,trend,resistances,supports};
}
function mountKlineChart(host,code){
  if(detailChartCleanup){detailChartCleanup();detailChartCleanup=null;}
  const c=state.cards[code];if(!c||!host)return;
  const w=c.watch;
  const maCfg=[{n:5,color:'#f59e0b'},{n:10,color:'#38bdf8'},{n:20,color:'#a855f7'},{n:60,color:'#94a3b8'},{n:120,color:'#ec4899'}];
  const st={tf:'1d',sub:'both',count:60,offset:0,hoverIdx:null,mas:{5:true,10:true,20:true,60:true,120:false},layers:{trend:true,res:true,sup:true,fib:true},dragX:null,dragOff:0};
  const TFS=[['5m','5分'],['15m','15分'],['60m','60分'],['1d','日K'],['1w','週K'],['1M','月K'],['tv','即時TV圖']];
  const SUBS=[['both','KD+MACD'],['kd','KD'],['macd','MACD'],['none','無副圖']];
  const LAYERS=[['trend','趨勢線','kl-line'],['res','壓力區','kl-res'],['sup','支撐區','kl-sup'],['fib','黃金分割','kl-fib']];
  host.innerHTML=`<div class="kchart-box">
    <div class="kchart-toolbar">
      <div class="kchart-tabs" role="group" aria-label="K線週期">${TFS.map(([k,l])=>`<button type="button" class="kchart-tab" data-ktf="${k}" aria-pressed="${k===st.tf}">${l}</button>`).join('')}</div>
      <div class="kchart-tabs">
        ${SUBS.map(([k,l])=>`<button type="button" class="kchart-tab" data-ksub="${k}" aria-pressed="${k===st.sub}">${l}</button>`).join('')}
        <button type="button" class="kchart-tab" data-kzoom="in" title="放大">＋</button>
        <button type="button" class="kchart-tab" data-kzoom="out" title="縮小">－</button>
        <button type="button" class="kchart-tab" data-kzoom="reset" title="重置視窗">重置</button>
      </div>
    </div>
    <div class="kchart-ohlc num" data-kohlc></div>
    <div class="kchart-mas num" data-kmas></div>
    <div class="kchart-layers" data-klayers>${LAYERS.map(([k,l,cls])=>`<button type="button" class="kchart-layer-btn" data-klayer="${k}" aria-pressed="${st.layers[k]}"><i class="kchart-layer-ico ${cls}"></i>${l}</button>`).join('')}</div>
    <div class="kchart-canvas-wrap" data-kwrap></div>
    <div class="kchart-footnote"><span>自動演算法推估（依當前可視區間波段計算）・非投資建議</span><span>拖曳平移・滾輪縮放</span></div>
  </div>`;
  const ohlcEl=host.querySelector('[data-kohlc]'),masEl=host.querySelector('[data-kmas]'),layersEl=host.querySelector('[data-klayers]'),wrapEl=host.querySelector('[data-kwrap]'),footEl=host.querySelector('.kchart-footnote');
  let dataset={bars:[],source:''},ind=null,canvas=null,curPadR=64;
  const tvSymbol=()=>code==='TX'?(c.futQuote?.symbol?'TAIFEX:'+c.futQuote.symbol:'TAIFEX:TXF1!'):(w.tv||(w.kind==='us'?code:'TWSE:'+code));
  const sliceBounds=()=>{
    const n=dataset.bars.length,cnt=Math.max(20,Math.min(180,Math.min(st.count,Math.max(20,n))));
    const maxOff=Math.max(0,n-cnt);st.offset=Math.max(0,Math.min(maxOff,st.offset));
    const end=n-st.offset,start=Math.max(0,end-cnt);
    return {start,end,len:Math.max(1,end-start)};
  };
  const renderReadouts=()=>{
    const isTv=st.tf==='tv';
    if(layersEl)layersEl.style.display=isTv?'none':'flex';
    if(footEl)footEl.style.display=isTv?'none':'flex';
    if(isTv){ohlcEl.innerHTML=`<span class="dim">TradingView 即時互動圖表（${esc(tvSymbol())}・台北時間）</span>`;masEl.innerHTML='';return;}
    const n=dataset.bars.length;
    if(!n){ohlcEl.innerHTML=`<span class="dim">${esc(dataset.source)}</span>`;masEl.innerHTML='';return;}
    const idx=st.hoverIdx!=null&&st.hoverIdx>=0&&st.hoverIdx<n?st.hoverIdx:n-1;
    const b=dataset.bars[idx],prev=idx>0?dataset.bars[idx-1]:null;
    const chg=prev?b.c-prev.c:(b.o!=null?b.c-b.o:null),base=prev?prev.c:b.o,pct=chg!=null&&base?chg/base*100:null;
    ohlcEl.innerHTML=dataset.closeOnly
      ?`<b>${esc(b.t)}</b>
      <span>僅收盤價 <b class="${dirClass(chg)}">${fmt(b.c,w.dec)}</b></span>
      ${chg!=null?`<span class="${dirClass(chg)}">${signed(chg,w.dec)}（${pct!=null?signed(pct,2)+'%':'—'}）</span>`:''}
      <span>量 <b>${formatVol(b.v)}</b></span>
      <span class="tiny dim" style="margin-left:auto">${esc(dataset.source)}</span>`
      :`<b>${esc(b.t)}</b>
      <span>開 <b>${fmt(b.o,w.dec)}</b></span><span>高 <b class="${dirClass(1)}">${fmt(b.h,w.dec)}</b></span>
      <span>低 <b class="${dirClass(-1)}">${fmt(b.l,w.dec)}</b></span><span>收 <b class="${dirClass(chg)}">${fmt(b.c,w.dec)}</b></span>
      <span class="${dirClass(chg)}">${signed(chg,w.dec)}（${pct!=null?signed(pct,2)+'%':'—'}）</span>
      <span>量 <b>${formatVol(b.v)}</b></span>
      <span class="tiny dim" style="margin-left:auto">${esc(dataset.source)}</span>`;
    masEl.innerHTML=maCfg.map(({n:p,color})=>{
      const arr=ind.ma[p],val=arr[idx],pv=idx>0?arr[idx-1]:null;
      const arrow=val!=null&&pv!=null?(val>pv?' ↑':val<pv?' ↓':''):'';
      return `<button type="button" class="kchart-ma-btn" data-kma="${p}" aria-pressed="${st.mas[p]}">
        <i class="kchart-ma-dot" style="background:${color}"></i>MA${p} ${val!=null?fmt(val,w.dec):'—'}${arrow}</button>`;
    }).join('');
  };
  const draw=()=>{
    renderReadouts();
    if(st.tf==='tv')return;
    if(!dataset.bars.length){wrapEl.innerHTML=`<div class="kchart-empty">${esc(dataset.source)}</div>`;canvas=null;return;}
    if(!canvas){wrapEl.innerHTML='<canvas class="kchart-canvas" aria-label="互動K線與成交量圖表"></canvas>';canvas=wrapEl.firstElementChild;}
    canvas.classList.toggle('has-both',st.sub==='both');
    const css=getComputedStyle(document.documentElement);
    const colText=css.getPropertyValue('--text').trim()||'#111827';
    const colDim=css.getPropertyValue('--dim').trim()||'#6b7280';
    const colBorder=css.getPropertyValue('--border').trim()||'#d1d5db';
    const colSurf=css.getPropertyValue('--surface').trim()||'#ffffff';
    const colUp=css.getPropertyValue('--up').trim()||'#d92d20';
    const colDown=css.getPropertyValue('--down').trim()||'#079455';
    const isDark=window.matchMedia('(prefers-color-scheme:dark)').matches;
    const colGold=isDark?'#f5b301':'#d97706';
    const colFib=isDark?'rgba(148,163,184,0.68)':'rgba(100,116,139,0.62)';
    const dpr=window.devicePixelRatio||1,W=Math.max(280,wrapEl.clientWidth||320),H=canvas.clientHeight||(st.sub==='both'?520:420);
    if(canvas.width!==Math.round(W*dpr)||canvas.height!==Math.round(H*dpr)){canvas.width=Math.round(W*dpr);canvas.height=Math.round(H*dpr);}
    const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,W,H);
    const anyLayer=st.layers.trend||st.layers.res||st.layers.sup||st.layers.fib;
    const isCompactAxis=W<520;
    const padL=8,padR=anyLayer?(isCompactAxis?114:158):64,padT=14,padB=22,plotW=W-padL-padR,totalH=H-padT-padB;
    curPadR=padR;
    const {start,end,len}=sliceBounds();
    const vis=dataset.bars.slice(start,end);
    const ta=anyLayer&&!dataset.closeOnly?computeTechAnalysis(vis):null;
    const gap=12;
    let p1H,p2Top,p2H,p3Top=0,p3H=0,p4Top=0,p4H=0;
    if(st.sub==='both'){
      p1H=Math.round(totalH*0.49);
      p2Top=padT+p1H+gap;p2H=Math.round(totalH*0.14);
      p3Top=p2Top+p2H+gap;p3H=Math.round(totalH*0.16);
      p4Top=p3Top+p3H+gap;p4H=Math.max(36,padT+totalH-p4Top);
    }else if(st.sub==='none'){
      p1H=Math.round(totalH*0.68);
      p2Top=padT+p1H+gap;p2H=totalH-p1H-gap;
    }else{
      p1H=Math.round(totalH*0.56);
      p2Top=padT+p1H+gap;p2H=Math.round(totalH*0.20);
      p3Top=p2Top+p2H+gap;p3H=Math.max(38,padT+totalH-p3Top);
    }
    const step=plotW/len,cw=Math.max(2,Math.min(18,step*0.68));
    const cx=i=>padL+(i+0.5)*step;
    const axisX=W-padR;
    let pMin=Infinity,pMax=-Infinity,hiIdx=0,loIdx=0,hiBar=-Infinity,loBar=Infinity;
    vis.forEach((b,i)=>{
      const hiVal=dataset.closeOnly?b.c:(b.h??b.c);
      const loVal=dataset.closeOnly?b.c:(b.l??b.c);
      pMax=Math.max(pMax,hiVal);pMin=Math.min(pMin,loVal);
      if(hiVal>hiBar){hiBar=hiVal;hiIdx=i;}
      if(loVal<loBar){loBar=loVal;loIdx=i;}
      maCfg.forEach(({n})=>{if(st.mas[n]){const v=ind.ma[n][start+i];if(v!=null){pMax=Math.max(pMax,v);pMin=Math.min(pMin,v);}}});
    });
    if(ta){
      if(st.layers.res)ta.resistances.forEach(z=>{pMax=Math.max(pMax,z.high);pMin=Math.min(pMin,z.low);});
      if(st.layers.sup)ta.supports.forEach(z=>{pMax=Math.max(pMax,z.high);pMin=Math.min(pMin,z.low);});
    }
    const pPad=(pMax-pMin)*0.08||Math.max(1,pMax*0.01);pMin-=pPad;pMax+=pPad;
    const yP=v=>padT+(pMax-v)/((pMax-pMin)||1)*p1H;
    // Right Y-axis separator line
    ctx.strokeStyle=colBorder;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(Math.round(axisX)+0.5,padT);ctx.lineTo(Math.round(axisX)+0.5,padT+totalH);ctx.stroke();
    ctx.font='11px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
    for(let g=0;g<=4;g++){
      const v=pMin+(pMax-pMin)*g/4,y=Math.round(yP(v))+0.5;
      ctx.save();ctx.setLineDash([3,3]);ctx.strokeStyle=colBorder;ctx.globalAlpha=ta?0.55:1;ctx.beginPath();ctx.moveTo(padL,y);ctx.lineTo(axisX,y);ctx.stroke();ctx.restore();
      if(!ta){ctx.fillStyle=colDim;ctx.textAlign='left';ctx.fillText(fmt(v,w.dec),axisX+6,y+4);}
    }
    // Layer 2: Support & Resistance Zones
    if(ta){
      const drawZones=(list,isRes)=>{
        const strokeCol=isRes?'rgba(217,45,32,0.65)':'rgba(7,148,85,0.65)';
        const fillCol=isRes?'rgba(217,45,32,0.16)':'rgba(7,148,85,0.16)';
        list.forEach(z=>{
          const yTop=Math.max(padT,yP(z.high)),yBot=Math.min(padT+p1H,yP(z.low));
          if(yBot<=yTop)return;
          ctx.fillStyle=fillCol;ctx.fillRect(padL,yTop,plotW,Math.max(4,yBot-yTop));
          ctx.strokeStyle=strokeCol;ctx.lineWidth=1;
          ctx.beginPath();ctx.moveTo(padL,Math.round(yTop)+0.5);ctx.lineTo(axisX,Math.round(yTop)+0.5);
          ctx.moveTo(padL,Math.round(yBot)+0.5);ctx.lineTo(axisX,Math.round(yBot)+0.5);ctx.stroke();
        });
      };
      if(st.layers.res)drawZones(ta.resistances,true);
      if(st.layers.sup)drawZones(ta.supports,false);
      // Layer 3: Fibonacci Retracement dashed lines + 50% badge inside left edge
      if(st.layers.fib){
        [[ta.fib.p618,'61.8%'],[ta.fib.p500,'50%'],[ta.fib.p382,'38.2%']].forEach(([val,pctLbl])=>{
          const y=Math.round(yP(val))+0.5;
          if(y<padT+4||y>padT+p1H-4)return;
          ctx.save();ctx.setLineDash([4,4]);ctx.strokeStyle=colFib;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(padL,y);ctx.lineTo(axisX,y);ctx.stroke();ctx.restore();
          if(pctLbl==='50%'){
            const txt=`50%  ${fmt(val,w.dec)}`;
            ctx.font='600 10.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
            const bw=ctx.measureText(txt).width+12;
            ctx.fillStyle=isDark?'rgba(30,41,59,0.92)':'rgba(241,245,249,0.94)';
            ctx.strokeStyle=colFib;ctx.lineWidth=1;
            ctx.fillRect(padL+8,y-9,bw,18);ctx.strokeRect(padL+8,y-9,bw,18);
            ctx.fillStyle=colText;ctx.textAlign='left';ctx.fillText(txt,padL+14,y+3.5);
          }
        });
      }
      // Layer 4: Reference price horizontal gold line
      const yRef=Math.round(yP(ta.refPrice))+0.5;
      ctx.strokeStyle=colGold;ctx.lineWidth=1.2;ctx.beginPath();ctx.moveTo(padL,yRef);ctx.lineTo(axisX,yRef);ctx.stroke();
    }
    // Layer 5: Candles (when real OHLC) OR Close-only Line (when closeOnly) & MA curves
    if(dataset.closeOnly){
      ctx.save();
      ctx.strokeStyle=colText;ctx.lineWidth=2;ctx.beginPath();
      vis.forEach((b,i)=>{const x=cx(i),y=yP(b.c);if(i===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);});
      ctx.stroke();
      ctx.fillStyle=isDark?'rgba(56,189,248,0.12)':'rgba(14,165,233,0.10)';
      ctx.lineTo(cx(vis.length-1),padT+p1H);ctx.lineTo(cx(0),padT+p1H);ctx.closePath();ctx.fill();
      ctx.restore();
    }else{
      vis.forEach((b,i)=>{
        if(b.c==null||!Number.isFinite(b.c))return;
        const o=b.o!=null&&Number.isFinite(b.o)?b.o:b.c;
        const h=b.h!=null&&Number.isFinite(b.h)?Math.max(b.h,o,b.c):Math.max(o,b.c);
        const l=b.l!=null&&Number.isFinite(b.l)?Math.min(b.l,o,b.c):Math.min(o,b.c);
        const x=cx(i),up=b.c>=o,col=up?colUp:colDown;
        const yH=yP(h),yL=yP(l),yO=yP(o),yC=yP(b.c);
        ctx.strokeStyle=col;ctx.lineWidth=1.2;ctx.beginPath();ctx.moveTo(Math.round(x)+0.5,yH);ctx.lineTo(Math.round(x)+0.5,yL);ctx.stroke();
        const top=Math.min(yO,yC),bh=Math.max(1.5,Math.abs(yC-yO));
        ctx.fillStyle=col;ctx.fillRect(x-cw/2,top,cw,bh);
      });
    }
    maCfg.forEach(({n,color})=>{
      if(!st.mas[n])return;
      ctx.strokeStyle=color;ctx.lineWidth=1.35;ctx.beginPath();let started=false;
      for(let i=0;i<vis.length;i++){const v=ind.ma[n][start+i];if(v==null){started=false;continue;}
        const x=cx(i),y=yP(v);if(!started){ctx.moveTo(x,y);started=true;}else ctx.lineTo(x,y);}
      ctx.stroke();
    });
    // Layer 6: Auto Trendline + hollow circles + callout
    if(ta&&st.layers.trend&&ta.trend){
      const tr=ta.trend,x1=cx(tr.i1),y1=yP(tr.p1),x2=cx(tr.i2),y2=yP(tr.p2);
      const slope=(tr.p2-tr.p1)/(tr.i2-tr.i1);
      const pEnd=tr.p1+slope*(tr.extIdx-tr.i1);
      const xEnd=cx(tr.extIdx),yEnd=Math.max(padT+4,Math.min(padT+p1H-4,yP(pEnd)));
      ctx.save();
      ctx.strokeStyle=colGold;ctx.lineWidth=1.8;
      ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.stroke();
      ctx.setLineDash([5,4]);ctx.beginPath();ctx.moveTo(x2,y2);ctx.lineTo(xEnd,yEnd);ctx.stroke();
      ctx.setLineDash([]);
      [[x1,y1],[x2,y2]].forEach(([ax,ay])=>{
        ctx.fillStyle=colSurf;ctx.beginPath();ctx.arc(ax,ay,4.2,0,Math.PI*2);ctx.fill();
        ctx.strokeStyle=colGold;ctx.lineWidth=1.7;ctx.beginPath();ctx.arc(ax,ay,4.2,0,Math.PI*2);ctx.stroke();
      });
      const midX=(x1+x2)/2,midY=(y1+y2)/2;
      ctx.font='700 11px system-ui,-apple-system,"Microsoft JhengHei",sans-serif';
      const lblW=ctx.measureText(tr.label).width+12;
      const onRight=midX<axisX-lblW-28;
      const boxX=onRight?Math.min(axisX-lblW-6,midX+16):Math.max(padL+6,midX-lblW-16);
      const boxY=tr.type==='down'?Math.max(padT+18,midY-16):Math.min(padT+p1H-18,midY+16);
      ctx.strokeStyle=colGold;ctx.lineWidth=1;ctx.globalAlpha=0.8;
      ctx.beginPath();ctx.moveTo(midX,midY);ctx.lineTo(onRight?boxX-2:boxX+lblW+2,boxY);ctx.stroke();
      ctx.globalAlpha=0.92;ctx.fillStyle=isDark?'rgba(15,23,42,0.88)':'rgba(255,255,255,0.92)';
      ctx.fillRect(boxX,boxY-10,lblW,20);
      ctx.strokeStyle=colGold;ctx.strokeRect(boxX,boxY-10,lblW,20);
      ctx.globalAlpha=1;ctx.fillStyle=colGold;ctx.textAlign='left';ctx.fillText(tr.label,boxX+6,boxY+4);
      ctx.restore();
    }
    // Extreme high/low badges inside main chart when layers off (when layers on, they live 1:1 on right Y axis)
    if(!ta){
      const drawExtreme=(label,val,idx,above,col)=>{
        const x=cx(idx),y=yP(val),txt=`${label} ${fmt(val,w.dec)}`,tw=ctx.measureText(txt).width;
        const tx=Math.max(padL+2,Math.min(axisX-tw-2,x-tw/2));
        const ty=above?Math.max(padT+11,y-5):Math.min(padT+p1H-4,y+12);
        ctx.fillStyle=col;ctx.textAlign='left';ctx.fillText(txt,tx,ty);
      };
      drawExtreme('高',hiBar,hiIdx,true,colUp);drawExtreme('低',loBar,loIdx,false,colDown);
    }
    // Layer 7: 1:1 Y-Aligned Right-Axis Technical Levels OR plain close pill
    const fmtRange=(z)=>`${fmt(z.low,w.dec)}–${fmt(z.high,w.dec)}`;
    if(ta){
      const rawItems=[];
      rawItems.push({rawY:yP(ta.hiBar),title:'波段高點',val:fmt(ta.hiBar,w.dec),col:colText,prio:4});
      if(st.layers.fib)rawItems.push({rawY:yP(ta.fib.p618),title:'回撤 61.8%',val:fmt(ta.fib.p618,w.dec),col:colDim,prio:2});
      if(st.layers.res)ta.resistances.forEach(z=>rawItems.push({rawY:yP(z.mid),title:z.label,val:isCompactAxis?fmt(z.mid,w.dec):fmtRange(z),col:colUp,prio:3}));
      if(st.layers.fib)rawItems.push({rawY:yP(ta.fib.p382),title:'回撤 38.2%',val:fmt(ta.fib.p382,w.dec),col:colDim,prio:2});
      rawItems.push({rawY:yP(ta.refPrice),title:'參考價',val:fmt(ta.refPrice,w.dec),col:colGold,prio:5,isRef:true});
      if(st.layers.sup)ta.supports.forEach(z=>rawItems.push({rawY:yP(z.mid),title:z.label,val:isCompactAxis?fmt(z.mid,w.dec):fmtRange(z),col:colDown,prio:3}));
      rawItems.push({rawY:yP(ta.loBar),title:'波段低點',val:fmt(ta.loBar,w.dec),col:colText,prio:4});
      const minY=padT+12,maxY=padT+p1H-14,minGap=isCompactAxis?23:25;
      const maxSlots=Math.max(2,Math.floor((maxY-minY)/minGap)+1);
      let active=[...rawItems];
      while(active.length>maxSlots){
        let dropIdx=-1,minP=99;
        for(let i=0;i<active.length;i++){if(active[i].prio<minP){minP=active[i].prio;dropIdx=i;}}
        if(dropIdx>=0)active.splice(dropIdx,1);else break;
      }
      active.sort((a,b)=>a.rawY-b.rawY);
      active.forEach(it=>{it.y=Math.max(minY,Math.min(maxY,it.rawY));});
      for(let i=1;i<active.length;i++){if(active[i].y<active[i-1].y+minGap)active[i].y=active[i-1].y+minGap;}
      if(active.length&&active[active.length-1].y>maxY){
        active[active.length-1].y=maxY;
        for(let i=active.length-2;i>=0;i--){if(active[i].y>active[i+1].y-minGap)active[i].y=active[i+1].y-minGap;}
      }
      active.forEach(it=>{
        const py=Math.max(minY,Math.min(maxY,it.y)),ry=Math.max(padT+2,Math.min(padT+p1H-2,it.rawY));
        if(Math.abs(py-ry)>1.5){
          ctx.strokeStyle=it.isRef?colGold:colBorder;ctx.lineWidth=1;
          ctx.beginPath();ctx.moveTo(axisX,ry);ctx.lineTo(axisX+5,py);ctx.stroke();
        }
        if(it.isRef){
          const boxH=20,boxW=padR-6;
          ctx.fillStyle=colGold;ctx.fillRect(axisX+4,py-boxH/2,boxW,boxH);
          ctx.fillStyle='#111827';ctx.textAlign='left';
          ctx.font=`700 ${isCompactAxis?'9.5':'10.5'}px system-ui,-apple-system,"Microsoft JhengHei",sans-serif`;
          ctx.fillText('參考價',axisX+8,py+3.5);
          ctx.font=`700 ${isCompactAxis?'10':'11'}px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;
          ctx.textAlign='right';ctx.fillText(it.val,W-6,py+4);
        }else{
          ctx.textAlign='left';
          ctx.font=`700 ${isCompactAxis?'9.5':'10'}px system-ui,-apple-system,"Microsoft JhengHei",sans-serif`;
          ctx.fillStyle=it.col;ctx.fillText(it.title,axisX+7,py-2);
          ctx.font=`700 ${isCompactAxis?'10':'10.5'}px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;
          ctx.fillStyle=colText;ctx.fillText(it.val,axisX+7,py+9);
        }
      });
    }else{
      const lastB=vis.at(-1),prevLast=vis.length>1?vis.at(-2):null;
      if(lastB){const yLast=Math.max(padT+9,Math.min(padT+p1H-9,yP(lastB.c)));
        ctx.fillStyle=(prevLast?lastB.c>=prevLast.c:lastB.c>=lastB.o)?colUp:colDown;
        ctx.fillRect(axisX+2,yLast-9,padR-4,18);ctx.fillStyle='#fff';ctx.textAlign='left';ctx.fillText(fmt(lastB.c,w.dec),axisX+5,yLast+4);}
    }
    // Pane 2: Volume + Volume MA5/MA20
    ctx.strokeStyle=colBorder;ctx.beginPath();ctx.moveTo(padL,Math.round(p2Top)+0.5);ctx.lineTo(axisX,Math.round(p2Top)+0.5);ctx.stroke();
    let vMax=1;
    vis.forEach((b,i)=>{vMax=Math.max(vMax,b.v||0,ind.vma[5][start+i]||0,ind.vma[20][start+i]||0);});
    const yV=v=>p2Top+p2H-(v/vMax)*(p2H-14);
    vis.forEach((b,i)=>{
      const x=cx(i),vh=((b.v||0)/vMax)*(p2H-14);
      ctx.fillStyle=b.c>=b.o?colUp:colDown;ctx.globalAlpha=0.78;
      ctx.fillRect(x-cw/2,p2Top+p2H-vh,cw,Math.max(1,vh));ctx.globalAlpha=1;
    });
    [[5,'#f59e0b'],[20,'#38bdf8']].forEach(([n,color])=>{
      ctx.strokeStyle=color;ctx.lineWidth=1.2;ctx.beginPath();let s=false;
      for(let i=0;i<vis.length;i++){const v=ind.vma[n][start+i];if(v==null){s=false;continue;}
        const x=cx(i),y=yV(v);if(!s){ctx.moveTo(x,y);s=true;}else ctx.lineTo(x,y);}
      ctx.stroke();
    });
    const aIdx=st.hoverIdx!=null&&st.hoverIdx>=start&&st.hoverIdx<end?st.hoverIdx:end-1;
    const vCur=dataset.bars[aIdx]?.v,v5=ind.vma[5][aIdx],v20=ind.vma[20][aIdx];
    ctx.font=`${isCompactAxis?'10':'10.5'}px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;
    ctx.fillStyle=colDim;ctx.textAlign='left';
    const volTitle=isCompactAxis?`量 ${formatVol(vCur)}  MA5 ${formatVol(v5)}`:`成交量 ${formatVol(vCur)}  MA5 ${formatVol(v5)}  MA20 ${formatVol(v20)}`;
    ctx.save();ctx.beginPath();ctx.rect(padL,p2Top,Math.max(40,plotW-2),p2H);ctx.clip();
    ctx.fillText(volTitle,padL+2,p2Top+11);ctx.restore();
    ctx.fillText(formatVol(vMax),axisX+7,p2Top+12);ctx.fillText('0',axisX+7,p2Top+p2H);
    const drawMacdPane=(top,h)=>{
      ctx.strokeStyle=colBorder;ctx.beginPath();ctx.moveTo(padL,Math.round(top)+0.5);ctx.lineTo(axisX,Math.round(top)+0.5);ctx.stroke();
      let mAbs=0.01;for(let i=start;i<end;i++)mAbs=Math.max(mAbs,Math.abs(ind.dif[i]||0),Math.abs(ind.dea[i]||0),Math.abs(ind.hist[i]||0));
      const midY=top+14+(h-14)/2,halfH=(h-18)/2,yM=v=>midY-(v/mAbs)*halfH;
      ctx.save();ctx.setLineDash([2,3]);ctx.strokeStyle=colBorder;ctx.beginPath();ctx.moveTo(padL,Math.round(midY)+0.5);ctx.lineTo(axisX,Math.round(midY)+0.5);ctx.stroke();ctx.restore();
      for(let i=0;i<vis.length;i++){const hv=ind.hist[start+i];if(hv==null)continue;const x=cx(i),y=yM(hv);
        ctx.fillStyle=hv>=0?colUp:colDown;ctx.globalAlpha=0.72;ctx.fillRect(x-cw/2,Math.min(midY,y),cw,Math.max(1,Math.abs(y-midY)));ctx.globalAlpha=1;}
      [[ind.dif,'#f59e0b'],[ind.dea,'#38bdf8']].forEach(([arr,color])=>{
        ctx.strokeStyle=color;ctx.lineWidth=1.3;ctx.beginPath();let s=false;
        for(let i=0;i<vis.length;i++){const v=arr[start+i];if(v==null){s=false;continue;}
          const x=cx(i),y=yM(v);if(!s){ctx.moveTo(x,y);s=true;}else ctx.lineTo(x,y);}
        ctx.stroke();
      });
      const df=ind.dif[aIdx],de=ind.dea[aIdx],hs=ind.hist[aIdx];
      ctx.fillStyle=colDim;ctx.textAlign='left';
      ctx.save();ctx.beginPath();ctx.rect(padL,top,Math.max(40,plotW-2),h);ctx.clip();
      ctx.fillText(`MACD(12,26,9)  DIF ${df!=null?df.toFixed(2):'—'}  DEA ${de!=null?de.toFixed(2):'—'}  柱 ${hs!=null?hs.toFixed(2):'—'}`,padL+2,top+11);
      ctx.restore();
      ctx.fillStyle=colText;ctx.fillText('MACD',axisX+7,top+12);
      ctx.fillStyle=df!=null&&df>=0?colUp:colDown;ctx.fillText(`DIF ${df!=null?df.toFixed(1):'—'}`,axisX+7,top+25);
      if(h>=52){ctx.fillStyle=colDim;ctx.fillText(`柱 ${hs!=null?hs.toFixed(1):'—'}`,axisX+7,top+37);}
    };
    const drawKdPane=(top,h)=>{
      ctx.strokeStyle=colBorder;ctx.beginPath();ctx.moveTo(padL,Math.round(top)+0.5);ctx.lineTo(axisX,Math.round(top)+0.5);ctx.stroke();
      const yK=v=>top+h-(Math.max(0,Math.min(100,v))/100)*(h-14);
      [20,80].forEach(lv=>{const y=Math.round(yK(lv))+0.5;ctx.save();ctx.setLineDash([2,3]);ctx.strokeStyle=colBorder;ctx.beginPath();ctx.moveTo(padL,y);ctx.lineTo(axisX,y);ctx.stroke();ctx.restore();});
      [[ind.k,'#f59e0b'],[ind.d,'#38bdf8']].forEach(([arr,color])=>{
        ctx.strokeStyle=color;ctx.lineWidth=1.3;ctx.beginPath();let s=false;
        for(let i=0;i<vis.length;i++){const v=arr[start+i];if(v==null){s=false;continue;}
          const x=cx(i),y=yK(v);if(!s){ctx.moveTo(x,y);s=true;}else ctx.lineTo(x,y);}
        ctx.stroke();
      });
      const kv=ind.k[aIdx],dv=ind.d[aIdx];
      ctx.fillStyle=colDim;ctx.textAlign='left';
      ctx.save();ctx.beginPath();ctx.rect(padL,top,Math.max(40,plotW-2),h);ctx.clip();
      ctx.fillText(`KD(9,3,3)  K ${kv!=null?kv.toFixed(1):'—'}  D ${dv!=null?dv.toFixed(1):'—'}`,padL+2,top+11);
      ctx.restore();
      ctx.fillStyle=colText;ctx.fillText('KD',axisX+7,top+12);
      ctx.fillStyle='#f59e0b';ctx.fillText(`K ${kv!=null?kv.toFixed(1):'—'}`,axisX+7,top+25);
      if(h>=52){ctx.fillStyle='#38bdf8';ctx.fillText(`D ${dv!=null?dv.toFixed(1):'—'}`,axisX+7,top+37);}
    };
    if(st.sub==='both'){drawMacdPane(p3Top,p3H);drawKdPane(p4Top,p4H);}
    else if(st.sub==='macd'){drawMacdPane(p3Top,p3H);}
    else if(st.sub==='kd'){drawKdPane(p3Top,p3H);}
    // X-axis date ticks
    const tickCount=Math.min(5,vis.length);ctx.fillStyle=colDim;ctx.textAlign='center';ctx.font='11px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
    for(let k=0;k<tickCount;k++){
      const i=tickCount===1?0:Math.round(k*(vis.length-1)/(tickCount-1));
      const x=Math.max(padL+28,Math.min(axisX-28,cx(i)));
      ctx.fillText(vis[i].label,x,H-6);
    }
    // Crosshair
    if(st.hoverIdx!=null&&st.hoverIdx>=start&&st.hoverIdx<end){
      const hi=st.hoverIdx-start,hx=Math.round(cx(hi))+0.5,hb=vis[hi],hy=Math.round(yP(hb.c))+0.5;
      ctx.save();ctx.setLineDash([4,4]);ctx.strokeStyle=colDim;ctx.beginPath();
      ctx.moveTo(hx,padT);ctx.lineTo(hx,padT+totalH);ctx.moveTo(padL,hy);ctx.lineTo(axisX,hy);ctx.stroke();ctx.restore();
      const pillW=Math.min(padR-6,84);
      ctx.fillStyle=colText;ctx.fillRect(axisX+4,hy-9,pillW,18);ctx.fillStyle=colSurf;ctx.textAlign='left';ctx.fillText(fmt(hb.c,w.dec),axisX+7,hy+4);
      const tLbl=hb.label,lw=Math.max(54,ctx.measureText(tLbl).width+10),lx=Math.max(padL,Math.min(axisX-lw,hx-lw/2));
      ctx.fillStyle=colText;ctx.fillRect(lx,H-20,lw,18);ctx.fillStyle=colSurf;ctx.textAlign='center';ctx.fillText(tLbl,lx+lw/2,H-7);
    }
  };
  const loadTf=tf=>{
    st.tf=tf;st.hoverIdx=null;st.offset=0;
    host.querySelectorAll('[data-ktf]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.ktf===tf)));
    if(tf==='tv'){
      canvas=null;
      const dark=window.matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';
      const src=`https://s.tradingview.com/widgetembed/?symbol=${encodeURIComponent(tvSymbol())}&interval=D&hidesidetoolbar=0&symboledit=1&saveimage=0&theme=${dark}&style=1&timezone=Asia%2FTaipei&locale=zh_TW`;
      wrapEl.innerHTML=`<iframe class="kchart-tv-frame" src="${esc(src)}" title="${esc(w.code)} TradingView 即時圖表" loading="lazy"></iframe>`;
      renderReadouts();return;
    }
    canvas=null;dataset=aggregateBars(code,tf);ind=klineIndicators(dataset.bars,{closeOnly:dataset.closeOnly});draw();
    if((tf==='5m'||tf==='15m'||tf==='60m')&&proxyBase()){
      fetchLiveKline5m(code).then(updated=>{
        if(updated&&document.body.contains(host)&&st.tf===tf){
          canvas=null;dataset=aggregateBars(code,tf);ind=klineIndicators(dataset.bars,{closeOnly:dataset.closeOnly});draw();
        }
      });
    }
  };
  const setHoverFromX=clientX=>{
    if(!canvas||!dataset.bars.length)return;
    const rect=canvas.getBoundingClientRect(),plotW=Math.max(100,rect.width-8-curPadR);
    const {start,end,len}=sliceBounds(),rx=clientX-rect.left-8;
    const idx=start+Math.max(0,Math.min(len-1,Math.floor(rx/plotW*len)));
    if(idx!==st.hoverIdx){st.hoverIdx=idx;draw();}
  };
  wrapEl.addEventListener('pointerdown',e=>{
    if(st.tf==='tv'||!dataset.bars.length)return;
    st.dragX=e.clientX;st.dragOff=st.offset;st.dragMoved=false;
  });
  wrapEl.addEventListener('pointermove',e=>{
    if(st.tf==='tv'||!dataset.bars.length)return;
    if(st.dragX!=null){
      if(Math.abs(e.clientX-st.dragX)>6)st.dragMoved=true;
      if(st.dragMoved){
        const pxPerBar=Math.max(4,((wrapEl.clientWidth||320)-8-curPadR)/Math.min(st.count,dataset.bars.length));
        st.offset=st.dragOff+Math.round((e.clientX-st.dragX)/pxPerBar);draw();
      }
      return;
    }
    setHoverFromX(e.clientX);
  });
  const endDrag=e=>{
    if(st.dragX!=null&&!st.dragMoved&&e&&e.clientX!=null)setHoverFromX(e.clientX);
    st.dragX=null;st.dragMoved=false;
  };
  wrapEl.addEventListener('pointerup',endDrag);wrapEl.addEventListener('pointercancel',()=>{st.dragX=null;st.dragMoved=false;});
  wrapEl.addEventListener('pointerleave',()=>{st.dragX=null;st.dragMoved=false;if(st.hoverIdx!=null){st.hoverIdx=null;draw();}});
  wrapEl.addEventListener('wheel',e=>{
    if(st.tf==='tv'||!dataset.bars.length)return;
    e.preventDefault();st.count=Math.max(20,Math.min(180,st.count+(e.deltaY>0?8:-8)));draw();
  },{passive:false});
  host.addEventListener('click',e=>{
    const tfB=e.target.closest('[data-ktf]');if(tfB){loadTf(tfB.dataset.ktf);return;}
    const subB=e.target.closest('[data-ksub]');if(subB){st.sub=subB.dataset.ksub;
      host.querySelectorAll('[data-ksub]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.ksub===st.sub)));draw();return;}
    const lyB=e.target.closest('[data-klayer]');if(lyB){const k=lyB.dataset.klayer;
      st.layers[k]=!st.layers[k];lyB.setAttribute('aria-pressed',String(st.layers[k]));draw();return;}
    const zmB=e.target.closest('[data-kzoom]');if(zmB){const z=zmB.dataset.kzoom;
      if(z==='in')st.count=Math.max(20,Math.round(st.count*0.8));
      else if(z==='out')st.count=Math.min(180,Math.round(st.count*1.25));
      else{st.count=60;st.offset=0;st.hoverIdx=null;}
      draw();return;}
    const maB=e.target.closest('[data-kma]');if(maB){const p=Number(maB.dataset.kma);
      st.mas[p]=!st.mas[p];draw();}
  });
  const ro=new ResizeObserver(()=>{if(document.body.contains(host))draw();else{ro.disconnect();}});
  ro.observe(wrapEl);
  detailChartRefreshFn=()=>{
    if(!document.body.contains(host))return;
    if(['5m','15m','60m'].includes(st.tf)&&proxyBase()){
      fetchLiveKline5m(code,true).then(updated=>{
        if(updated&&document.body.contains(host)&&['5m','15m','60m'].includes(st.tf)){
          dataset=aggregateBars(code,st.tf);ind=klineIndicators(dataset.bars,{closeOnly:dataset.closeOnly});draw();
        }
      });
    }else if(['1d','1w','1M'].includes(st.tf)){
      dataset=aggregateBars(code,st.tf);ind=klineIndicators(dataset.bars,{closeOnly:false});draw();
    }
  };
  detailChartCleanup=()=>{ro.disconnect();detailChartRefreshFn=null;};
  loadTf('1d');
  if((c.barsEff||[]).length<10)fetchTwseDailyOnDemand(code).then(updated=>{
    if(updated&&document.body.contains(host)&&['1d','1w','1M'].includes(st.tf))loadTf(st.tf);
  });
}
function openDetail(code){
  const c=state.cards[code];if(!c)return;
  const w=c.watch;
  const etf=w.kind==='etf'?state.etfDetail[code]:null;
  $('#drawer').innerHTML=`<div class="drawer" role="dialog" aria-modal="true" aria-label="${esc(w.code)} ${esc(w.name)} 詳情">
    <div class="panel">
      <div style="display:flex;justify-content:space-between;align-items:start;gap:10px">
        <h2 style="margin:0;font-size:20px">${esc(w.code)} ${esc(w.name)}</h2>
        <button class="btn" data-close aria-label="關閉詳情">✕ 關閉</button>
      </div>
      <div class="price num ${dirClass(c.change)}">${fmt(c.price,w.dec)}
        <span style="font-size:16px">${signed(c.change,w.dec)}（${signed(c.changePct,2)}%）</span></div>
      <div class="small dim">${c.quoteAt?stampOf(c.quoteAt):'時間暫缺'}・${esc(c.quoteSource||'')}・查核 ${{pass:'通過',warn:'警告',fail:'未通過'}[verifyStatus(c)]}</div>
      <h3>K線與成交量技術圖表</h3>
      <div id="detail-kchart"></div>
      <h3>重點資訊</h3>
      <div class="kv num">
        <div><span>綜合評級</span><span>${c.judge?c.judge.rating+'（'+signed(c.judge.score,1)+'）':'暫缺'}</span></div>
        <div><span>反轉信號</span><span>${c.judge?.signalText||'暫缺'}</span></div>
        <div><span>MA5/10/20/60</span><span>${c.judge?[c.judge.ma5,c.judge.ma10,c.judge.ma20,c.judge.ma60].map(v=>fmt(v,1)).join(' / '):'暫缺'}</span></div>
        <div><span>MA20乖離</span><span>${c.judge?signed(c.judge.bias20,2)+'%':'暫缺'}</span></div>
        <div><span>60日高/低</span><span>${c.judge?fmt(c.judge.hi60,w.dec)+' / '+fmt(c.judge.lo60,w.dec):'暫缺'}</span></div>
        <div><span>成交量</span><span>${c.volume!=null?fmt(c.volume,0):'暫缺'}</span></div>
        ${c.bigHolder?`<div><span>千張大戶</span><span>${fmt(c.bigHolder.pct,2)}%（${dateSpan(c.bigHolder.date,null,{kind:'tdcc'})}）</span></div>`:''}
        ${c.exDiv?`<div><span>除息</span><span>${esc(c.exDiv.date)}${c.exDiv.cash!=null?' $'+esc(c.exDiv.cash):''}</span></div>`:''}
        ${state.chip[code]?`<div><span>法人連買賣</span><span>${state.chip[code].streak>0?'連買 '+state.chip[code].streak+' 日':state.chip[code].streak<0?'連賣 '+Math.abs(state.chip[code].streak)+' 日':'—'}・外資持股 ${state.chip[code].foreignHoldPct!=null?fmt(state.chip[code].foreignHoldPct,2)+'%':'暫缺'}</span></div>`:''}
      </div>
      ${c.inst.length?`<h3>法人買賣超（近${Math.min(5,c.inst.length)}日，單位：張）</h3>
      <div class="tscroll"><table class="tbl"><thead><tr><th>日期</th><th>外資</th><th>投信</th><th>自營商</th></tr></thead>
      <tbody>${c.inst.slice(-5).map(r=>`<tr><td>${dateSpan(r[0],null,{kind:'postclose'})}</td><td class="num ${dirClass(r[1])}">${signed(r[1],0)}</td>
        <td class="num ${dirClass(r[2])}">${signed(r[2],0)}</td><td class="num ${dirClass(r[3])}">${signed(r[3],0)}</td></tr>`).join('')}</tbody></table></div>
      <p class="tiny dim">來源 證交所 T86・櫃買中心法人資料</p>`:''}
      <h3>信號判定理由</h3>
      <ul class="small" style="line-height:1.8;padding-left:18px">${(c.judge?.reasons||['資料暫缺']).map(r=>`<li>${esc(r)}</li>`).join('')}</ul>
      ${etf?etfDetailHtml(code,etf):''}
      ${c.news.length?`<h3>最新新聞</h3>${c.news.map(n=>`<div class="flashitem">
        <a class="title" href="${esc(safeUrl(n.link))}" target="_blank" rel="noopener">${esc(n.title)}</a>
        <div class="tiny dim">${n.date?dateSpan(String(n.date).slice(0,10),n.date):'日期暫缺'}・${esc(n.source||'鉅亨網')}</div></div>`).join('')}`:''}
      <h3>查核明細</h3>
      <ul class="small" style="line-height:1.8;padding-left:18px">
        ${c.checks.map(x=>`<li>${x.ok===true?'✓':x.ok===false?'✕':x.ok==='info'?'•':'△'} ${esc(x.label)}：${esc(x.detail)}</li>`).join('')}</ul>
    </div></div>`;
  mountKlineChart($('#detail-kchart'),code);
  $('#drawer [data-close]').focus();
}
function etfDetailHtml(code,d){
  const c=state.cards[code];
  const aumCross=c?.etfNav?.units&&c?.etfNav?.nav?r2(c.etfNav.units*c.etfNav.nav/1e8):null;
  return `<h3>${esc(code)} ETF 詳情</h3>
  <div class="kv num">
    <div><span>類型/發行人</span><span>${esc(d.type||'暫缺')}／${esc(d.issuer||'暫缺')}</span></div>
    <div><span>上市日</span><span>${esc(d.listingDate||'暫缺')}</span></div>
    <div><span>追蹤指數</span><span>${esc(d.benchmark||'暫缺')}</span></div>
    <div><span>管理費/保管費</span><span>${d.managementFeePct!=null?fmt(d.managementFeePct,2)+'%':'暫缺'} / ${d.custodyFeePct!=null?fmt(d.custodyFeePct,2)+'%':'暫缺'}</span></div>
    <div><span>配息頻率</span><span>${esc(d.distributionFrequency||'暫缺')}</span></div>
    <div><span>規模</span><span>${d.aumYi!=null?fmt(d.aumYi,1)+' 億':'暫缺'}${aumCross?`（單位數×淨值核對 ${fmt(aumCross,1)} 億）`:''}</span></div>
    <div><span>受益人次</span><span>${d.beneficiariesWan!=null?fmt(d.beneficiariesWan,1)+' 萬人':'暫缺'}</span></div>
    <div><span>成分股數/前十大</span><span>${esc(d.holdingsCount)} 檔 / ${d.top10WeightPct!=null?fmt(d.top10WeightPct,1)+'%':'暫缺'}</span></div>
    <div><span>台積電占比</span><span>${d.tsmcWeightPct!=null?fmt(d.tsmcWeightPct,2)+'%':'—'}</span></div>
    <div><span>下次除息</span><span>${esc(d.nextExDate||'未公告/暫缺')}</span></div>
  </div>
  ${d.industries?.length?`<p class="small dim">產業分布：${d.industries.map(i=>`${esc(i.name)} ${fmt(i.weightPct,1)}%`).join('、')}</p>`:''}
  <h4>成分股（${dateSpan(d.holdingsDate)} 快照，前 ${Math.min(15,d.holdings.length)} 大）</h4>
  <div class="tscroll"><table class="tbl"><thead><tr><th>代號 名稱</th><th>權重</th><th>股數/口數</th></tr></thead>
  <tbody>${d.holdings.slice(0,15).map(h=>`<tr><td>${esc(h.code)} ${esc(h.name)}</td>
    <td class="num">${fmt(h.weightPct,2)}%</td><td class="num">${h.shares!=null?fmt(h.shares,0):'—'}</td></tr>`).join('')}</tbody></table></div>
  ${d.active?`<h4>主動式成分進出（${dateSpan(d.active.date)}${d.active.prevDate?'，比對 '+esc(d.active.prevDate):''}）</h4>
    ${d.active.summary?`<p class="small">${esc(d.active.summary)}</p>`:''}
    ${d.active.changes.length?`<div class="tscroll"><table class="tbl"><thead><tr><th>動作</th><th>個股</th><th>增減（張）</th><th>持股（張）</th><th>權重</th></tr></thead>
    <tbody>${d.active.changes.map(x=>`<tr><td>${esc(x.action)}</td><td>${esc(x.code)} ${esc(x.name)}</td>
      <td class="num ${dirClass(x.lotsChange)}">${signed(x.lotsChange,0)}</td><td class="num">${fmt(x.lotsAfter,0)}</td>
      <td class="num">${x.weightPct!=null?fmt(x.weightPct,2)+'%':'—'}</td></tr>`).join('')}</tbody></table></div>`
    :'<p class="small dim">當日無加減碼明細</p>'}`:''}
  ${d.dividends?.length?`<h4>配息紀錄</h4><div class="tscroll"><table class="tbl">
    <thead><tr><th>除息日</th><th>金額</th><th>發放日</th></tr></thead>
    <tbody>${d.dividends.slice(0,8).map(x=>`<tr><td>${esc(x.exDate)}</td><td class="num">${fmt(x.amount,3)}</td><td>${esc(x.payDate||'—')}</td></tr>`).join('')}</tbody></table></div>`:''}
  ${d.navSeries?.length?`<h4>近${d.navSeries.length}日淨值走勢（最新 ${fmt(d.navSeries.at(-1).nav,4)}，${dateSpan(d.navSeries.at(-1).date)}）</h4>
    ${sparkSVG(d.navSeries.map(p=>[p.date,0,0,0,p.nav]),2,520,70)}`:''}
  <p class="tiny dim">來源：ETF資訊網（投信揭露成分股快照/基本資料，配息源自基金資訊觀測站）、證交所 ETF e添富（規模/淨值）${d.active?'、波波流（主動式加減碼）':''}。
  瀏覽器端 CORS 不通，顯示建置快照並標日期；即時成分以投信官網為準。</p>`;
}

/* ---------- sector flow ---------- */
function sectorList(){return state.sectorKind==='official'?state.sector.official:state.sector.thematic;}
function bubbleSVG(list,period='5'){
  const pts=list.filter(s=>s.amt20Yi!=null);
  if(!pts.length)return '<p class="dim">資料暫缺</p>';
  const amtKey=period==='1'?'amt1Yi':period==='20'?'amt20Yi':'amt5Yi';
  const w=1280,h=820,padL=76,padB=54,padT=40,padR=36;
  const rawX=pts.map(s=>s[amtKey]??0),rawY=pts.map(s=>s.momentumYiPerDay??0);
  const med=arr=>{const nz=arr.map(Math.abs).filter(v=>v>0).sort((a,b)=>a-b);return nz.length?nz[Math.floor(nz.length/2)]:1;};
  const mx=med(rawX),my=med(rawY);
  const trX=v=>Math.asinh(v/mx),trY=v=>Math.asinh(v/my);
  const xs=rawX.map(trX),ys=rawY.map(trY);
  let xmn=Math.min(0,...xs),xmx=Math.max(0,...xs),ymn=Math.min(0,...ys),ymx=Math.max(0,...ys);
  const xpad=(xmx-xmn)*0.16||1,ypad=(ymx-ymn)*0.18||1;
  xmn-=xpad;xmx+=xpad;ymn-=ypad;ymx+=ypad;
  const X=v=>padL+(v-xmn)/((xmx-xmn)||1)*(w-padL-padR);
  const Y=v=>padT+(ymx-v)/((ymx-ymn)||1)*(h-padT-padB);
  const x0=X(0),y0=Y(0);
  const maxA=Math.max(...pts.map(s=>Math.abs(s.amt20Yi)),1);
  const nodes=pts.map(s=>{
    const vx=trX(s[amtKey]??0),vy=trY(s.momentumYiPerDay??0);
    const r=22+Math.pow(Math.abs(s.amt20Yi)/maxA,0.35)*34;
    return {s,r,x:X(vx),y:Y(vy),qx:vx>=0?1:-1,qy:vy>=0?1:-1};
  });
  for(let it=0;it<50;it++){
    for(let i=0;i<nodes.length;i++){
      for(let j=i+1;j<nodes.length;j++){
        const a=nodes[i],b=nodes[j];
        let dx=b.x-a.x,dy=b.y-a.y;
        const dist=Math.hypot(dx,dy)||0.01;
        const minDist=a.r+b.r+12;
        if(dist<minDist){
          const push=(minDist-dist)*0.45,ux=dx/dist,uy=dy/dist;
          a.x-=ux*push;a.y-=uy*push;b.x+=ux*push;b.y+=uy*push;
        }
      }
      const n=nodes[i],m=4;
      const minX=n.qx>0?x0+n.r+m:padL+n.r,maxX=n.qx>0?w-padR-n.r:x0-n.r-m;
      const minY=n.qy>0?padT+n.r:y0+n.r+m,maxY=n.qy>0?y0-n.r-m:h-padB-n.r;
      n.x=Math.max(minX,Math.min(maxX,n.x));
      n.y=Math.max(minY,Math.min(maxY,n.y));
    }
  }
  const zoom=state.sectorZoom||1;
  const qcol={'漲潮':'#d92d20','降溫':'#e8a100','回流跡象':'#175cd3','退潮':'#079455'};
  return `<div class="bubblewrap"><svg viewBox="0 0 ${w} ${h}" style="min-width:${Math.round(780*zoom)}px;width:${Math.round(100*zoom)}%" role="img" aria-label="板塊法人資金流向泡泡圖">
    <line x1="${x0}" y1="${padT}" x2="${x0}" y2="${h-padB}" stroke="var(--border)" stroke-width="1.4"/>
    <line x1="${padL}" y1="${y0}" x2="${w-padR}" y2="${y0}" stroke="var(--border)" stroke-width="1.4"/>
    <text x="${w-padR}" y="${padT+14}" text-anchor="end" font-size="13" font-weight="700" fill="var(--dim)">漲潮（近${period}日買超且加速）</text>
    <text x="${padL+6}" y="${padT+14}" font-size="13" font-weight="700" fill="var(--dim)">回流跡象</text>
    <text x="${w-padR}" y="${h-padB-8}" text-anchor="end" font-size="13" font-weight="700" fill="var(--dim)">降溫</text>
    <text x="${padL+6}" y="${h-padB-8}" font-size="13" font-weight="700" fill="var(--dim)">退潮</text>
    <text x="${w/2}" y="${h-12}" text-anchor="middle" font-size="13" fill="var(--dim)">X：近${period}日法人淨買超（億元，展開尺度）</text>
    <text x="22" y="${h/2}" font-size="13" fill="var(--dim)" transform="rotate(-90 22 ${h/2})" text-anchor="middle">Y：近5日日均 − 近20日日均（億/日）</text>
    ${nodes.map(({s,r,x,y,qx,qy})=>{const quad=qx>0?(qy>0?'漲潮':'降溫'):(qy>0?'回流跡象':'退潮');return `<g data-sector="${esc(s.name)}" style="cursor:pointer" role="button" aria-label="查看 ${esc(s.name)} 板塊詳情">
      <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(1)}" fill="${qcol[quad]}" fill-opacity="0.48" stroke="${qcol[quad]}" stroke-width="1.8"/>
      <text class="bubble-lbl" x="${x.toFixed(1)}" y="${(y+4).toFixed(1)}" text-anchor="middle" fill="var(--text)">${esc(s.name)}</text></g>`;}).join('')}
  </svg></div>
  <div class="legend"><span>泡泡大小＝近20日法人淨額絕對值（滑動或點放大檢視，點泡泡看個股）</span>
  ${Object.entries(qcol).map(([k,v])=>`<span><i style="display:inline-block;width:10px;height:10px;border-radius:99px;background:${v};opacity:.6"></i> ${k}</span>`).join('')}</div>`;
}
function expectedLatestTradeDay(){
  const ses=sessionInfo(),tp=ses.tp,cal=SNAP.calendar||null;
  const mins=tp.getHours()*60+tp.getMinutes();
  const ds=FC.calendarCoversYear(tp.getFullYear(),cal)
    ?FC.prevTradingDay(ses.today,cal,ses.isTradingDay===true&&mins>=930)
    :(ses.spotTradingDate||ses.today);
  return state.sector?.latestDate&&state.sector.latestDate>ds?state.sector.latestDate:ds;
}
function renderSector(){
  const s=state.sector;if(!s){$('#sectorbody').innerHTML='<p class="dim">板塊資料暫缺</p>';return;}
  const expDay=expectedLatestTradeDay();
  const list=sectorList();
  const p=state.sectorPeriod;
  const amtKey=p==='1'?'amt1Yi':p==='20'?'amt20Yi':'amt5Yi';
  const ranked=[...list].sort((a,b)=>b[amtKey]-a[amtKey]);
  // stock-level institutional ranking from official constituents (dedup)
  const byCode=new Map();
  for(const sec of s.official)for(const c of sec.constituents)if(!byCode.has(c.code))byCode.set(c.code,c);
  const stockRank=[...byCode.values()].sort((a,b)=>b[amtKey]-a[amtKey]);
  const rec=s.reconciliation||{};
  const scopeHtml=s.scope==='twse-live'
    ?'<span class="scope-tag twse-live">上市即時口徑（不含當日上櫃）</span>'
    :(s.otcIncluded===false?'<span class="scope-tag twse-live">上市口徑（上櫃暫缺）</span>':'<span class="scope-tag exact">上市＋上櫃 20日精確實算</span>');
  $('#sectorbody').innerHTML=`
    <div class="small dim" style="line-height:1.7">資料日期 <b>${dateSpan(s.latestDate)}</b>（預期最新交易日 <b>${esc(expDay)}</b>，共 ${s.daysCount} 個完整交易日）${scopeHtml}・
    法人淨股數 × 收盤價換算金額，ETF 排除避免申贖扭曲。
    ${rec.twseOfficialYi&&rec.twseOfficialYi.foreign!=null?`上市換算 vs 官方 BFI82U（${esc(rec.date||s.latestDate)}）：外資 ${fmt(rec.twseComputedYi?.foreign,1)} vs ${fmt(rec.twseOfficialYi.foreign,1)} 億、投信 ${fmt(rec.twseComputedYi?.trust,1)} vs ${fmt(rec.twseOfficialYi.trust,1)} 億（自營商含避險/申贖不比對）。`:''}
    <span id="sector-live-note"></span></div>
    <div class="chips" role="group" aria-label="板塊分類">
      <button data-seckind="official" aria-pressed="${state.sectorKind==='official'}">官方產業別</button>
      <button data-seckind="thematic" aria-pressed="${state.sectorKind==='thematic'}">主題板塊</button>
      <span style="flex:1"></span>
      ${[['1','近1日'],['5','近5日'],['20','近20日']].map(([k,l])=>
        `<button data-secperiod="${k}" aria-pressed="${p===k}">${l}</button>`).join('')}
      ${[[1,'1x'],[1.4,'1.4x'],[1.8,'1.8x']].map(([z,l])=>
        `<button data-seczoom="${z}" aria-pressed="${(state.sectorZoom||1)===z}">放大 ${l}</button>`).join('')}
      <button class="btn" id="sector-refresh">更新最新板塊法人</button>
    </div>
    ${bubbleSVG(list,p)}
    <h3>法人動向排行（${state.sectorKind==='official'?'官方產業':'主題'}，近${p}日，億元）</h3>
    <div class="tscroll"><table class="tbl"><thead><tr><th>板塊</th><th>象限</th><th>合計</th><th>外資</th><th>投信</th><th>自營商</th><th>動能/日</th><th>檔數</th></tr></thead>
    <tbody>${ranked.map(x=>`<tr><td><button data-sector="${esc(x.name)}" style="min-height:36px;font-weight:700">${esc(x.name)}</button></td>
      <td>${esc(x.quadrant)}</td><td class="num ${dirClass(x[amtKey])}">${signed(x[amtKey],1)}</td>
      <td class="num ${dirClass(x['foreign'+p+'Yi'])}">${signed(x['foreign'+p+'Yi'],1)}</td>
      <td class="num ${dirClass(x['trust'+p+'Yi'])}">${signed(x['trust'+p+'Yi'],1)}</td>
      <td class="num ${dirClass(x['dealer'+p+'Yi'])}">${signed(x['dealer'+p+'Yi'],1)}</td>
      <td class="num ${dirClass(x.momentumYiPerDay)}">${signed(x.momentumYiPerDay,2)}</td>
      <td class="num">${x.stockCount}</td></tr>`).join('')}</tbody></table></div>
    <h3>個股法人排行 Top10（近${p}日，億元）</h3>
    <div class="kv num" style="grid-template-columns:1fr">
      ${stockRank.slice(0,10).map(c=>`<div><span>${esc(c.code)} ${esc(c.name)}</span><span class="${dirClass(c[amtKey])}">${signed(c[amtKey],2)} 億（${signed(c['lots'+p],0)} 張）</span></div>`).join('')}
      ${stockRank.slice(-5).reverse().map(c=>`<div><span>${esc(c.code)} ${esc(c.name)}</span><span class="${dirClass(c[amtKey])}">${signed(c[amtKey],2)} 億（${signed(c['lots'+p],0)} 張）</span></div>`).join('')}
    </div>
    <h3>自選股籌碼異動（${dateSpan(s.latestDate,null,{kind:'postclose'})}）</h3>
    <div class="tscroll"><table class="tbl"><thead><tr><th>代號 名稱</th><th>今日法人</th><th>金額（億）</th><th>連買賣</th><th>外資連買賣</th><th>異常倍數</th><th>外資持股</th></tr></thead>
    <tbody>${state.watch.filter(w=>state.chip[w.code]).map(w=>{const c=state.chip[w.code];
      return `<tr><td>${esc(w.code)} ${esc(w.name)}${c.flag?` <span class="pill" style="background:rgba(245,179,1,.25)">${esc(c.flag)}</span>`:''}</td>
      <td class="num ${dirClass(c.todayLots)}">${signed(c.todayLots,0)} 張</td>
      <td class="num ${dirClass(c.todayAmtYi)}">${signed(c.todayAmtYi,2)}</td>
      <td class="num">${c.streak>0?'連買 '+c.streak+' 日':c.streak<0?'連賣 '+Math.abs(c.streak)+' 日':'—'}</td>
      <td class="num">${c.foreignStreak>0?'連買 '+c.foreignStreak+' 日':c.foreignStreak<0?'連賣 '+Math.abs(c.foreignStreak)+' 日':'—'}</td>
      <td class="num">${c.multiple!=null?fmt(c.multiple,2)+' 倍':'—'}</td>
      <td class="num">${c.foreignHoldPct!=null?fmt(c.foreignHoldPct,2)+'%':'暫缺'}</td></tr>`;}).join('')}</tbody></table></div>
    <p class="tiny dim">異常＝今日法人金額 ≥ 近20日平均絕對金額 3 倍。外資持股比來源證交所 MI_QFIIS（上市）。</p>`;
  $$('#sectorbody [data-seckind]').forEach(b=>b.onclick=()=>{state.sectorKind=b.dataset.seckind;renderSector();});
  $$('#sectorbody [data-secperiod]').forEach(b=>b.onclick=()=>{state.sectorPeriod=b.dataset.secperiod;renderSector();});
  $$('#sectorbody [data-seczoom]').forEach(b=>b.onclick=()=>{state.sectorZoom=Number(b.dataset.seczoom);renderSector();});
  $$('#sectorbody [data-sector]').forEach(b=>b.onclick=()=>openSector(b.dataset.sector));
  $('#sector-refresh').onclick=refreshSectorLive;
}
async function refreshSectorLive(){
  const note=$('#sector-live-note');
  if(note)note.textContent='檢查並更新中…';
  const s=state.sector;if(!s)return;
  const ses=sessionInfo();
  let cur=new Date(Date.parse(s.latestDate+'T00:00:00Z')+864e5);
  const todayUtc=new Date(Date.UTC(ses.tp.getFullYear(),ses.tp.getMonth(),ses.tp.getDate()));
  let updatedDays=0,checked=0;
  while(cur<=todayUtc&&checked<7){
    const ds=cur.toISOString().slice(0,10),ymd=ds.replace(/-/g,'');
    const isTrade=SNAP.calendar?FC.isTradingDay(ds,SNAP.calendar):![0,6].includes(cur.getUTCDay());
    if(!isTrade||(ds===ses.today&&ses.mins<900)){cur=new Date(cur.getTime()+864e5);continue;}
    checked++;
    cur=new Date(cur.getTime()+864e5);
    try{
      if(checked>1)await sleep(220);
      const base=proxyBase();
      const [t86,cls,tpex]=await Promise.all([
        fetchJson(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${ymd}&selectType=ALLBUT0999&response=json`,14000),
        fetchMiIndexShared(ymd),
        base?fetchJson(`${base}/api/tpex-sector?date=${ds}`,12000).catch(()=>null):Promise.resolve(null),
      ]);
      const tDate=String(t86?.date||'');
      const fmtT=tDate.length===8?`${tDate.slice(0,4)}-${tDate.slice(4,6)}-${tDate.slice(6,8)}`:tDate;
      const cDate=String(cls?.date||'');
      const fmtC=cDate.length===8?`${cDate.slice(0,4)}-${cDate.slice(4,6)}-${cDate.slice(6,8)}`:cDate;
      const tbl=cls?.stat==='OK'?(cls.tables||[]).find(t=>t.data?.length>500):null;
      if(t86?.stat!=='OK'||!t86.data?.length||!tbl||fmtT!==ds||fmtC!==ds)continue;
      const sharesMp={},lotsMp={},closeMp={},ohlcvMp={};
      for(const r of t86.data){
        const code=String(r[0]||'').trim();if(!code||r.length<12)continue;
        const fSh=(num(r[4])||0)+(num(r[7])||0),tSh=num(r[10])||0,dSh=num(r[11])||0;
        sharesMp[code]=[fSh,tSh,dSh];
        lotsMp[code]=[Math.round(fSh/1000),Math.round(tSh/1000),Math.round(dSh/1000)];
      }
      for(const r of tbl.data){
        const code=String(r[0]||'').trim(),c=num(r[8]);
        if(!code||c==null)continue;
        closeMp[code]=c;
        const o=num(r[5])??c,h=num(r[6])??Math.max(o,c),l=num(r[7])??Math.min(o,c),v=num(r[2]);
        ohlcvMp[code]=[o,h,l,c,v!=null?Math.round(v):null];
      }
      const otcOk=Boolean(tpex&&tpex.ok&&tpex.date===ds);
      if(otcOk){
        Object.assign(sharesMp,tpex.shares||{});
        Object.assign(lotsMp,tpex.lots||{});
        Object.assign(closeMp,tpex.close||{});
        Object.assign(ohlcvMp,tpex.ohlcv||{});
      }
      for(const secList of [s.official||[],s.thematic||[]]){
        for(const sec of secList){
          let f1=0,t1=0,d1=0;
          for(const con of (sec.constituents||[])){
            const code=con.code,px=closeMp[code]||con.close,sh=sharesMp[code],lt=lotsMp[code];
            if(px)con.close=px;
            if(sh&&px){
              const cf=sh[0]*px/1e8,ct=sh[1]*px/1e8,cd=sh[2]*px/1e8;
              f1+=cf;t1+=ct;d1+=cd;
              con.amt1Yi=r2(cf+ct+cd);
            }else{
              con.amt1Yi=0;
            }
            if(lt){con.lots1=lt[0]+lt[1]+lt[2];}else{con.lots1=0;}
          }
          const tot1=r2(f1+t1+d1);
          sec.daily=sec.daily||[];
          const dRow={date:ds,amtYi:tot1,foreignYi:r2(f1),trustYi:r2(t1),dealerYi:r2(d1)};
          if(!sec.daily.length||sec.daily.at(-1).date!==ds)sec.daily.push(dRow);
          else sec.daily[sec.daily.length-1]=dRow;
          if(sec.daily.length>30)sec.daily.splice(0,sec.daily.length-30);
          const sumWin=(win,key)=>r2(win.reduce((a,b)=>a+(b[key]??0),0));
          const w5=sec.daily.slice(-5),w20=sec.daily.slice(-20);
          const hasExactCols=w20.every(x=>x.foreignYi!=null);
          const f5=hasExactCols?sumWin(w5,'foreignYi'):r2(sec.foreign5Yi??0);
          const t5=hasExactCols?sumWin(w5,'trustYi'):r2(sec.trust5Yi??0);
          const d5=hasExactCols?sumWin(w5,'dealerYi'):r2(sec.dealer5Yi??0);
          const f20=hasExactCols?sumWin(w20,'foreignYi'):r2(sec.foreign20Yi??0);
          const t20=hasExactCols?sumWin(w20,'trustYi'):r2(sec.trust20Yi??0);
          const d20=hasExactCols?sumWin(w20,'dealerYi'):r2(sec.dealer20Yi??0);
          const amt5=hasExactCols?r2(f5+t5+d5):sumWin(w5,'amtYi');
          const amt20=hasExactCols?r2(f20+t20+d20):sumWin(w20,'amtYi');
          const mom=r2(amt5/Math.min(5,w5.length||1)-amt20/(w20.length||1));
          sec.amt1Yi=tot1;sec.amt5Yi=amt5;sec.amt20Yi=amt20;
          sec.foreign1Yi=r2(f1);sec.trust1Yi=r2(t1);sec.dealer1Yi=r2(d1);
          sec.foreign5Yi=f5;sec.trust5Yi=t5;sec.dealer5Yi=d5;
          sec.foreign20Yi=f20;sec.trust20Yi=t20;sec.dealer20Yi=d20;
          sec.momentumYiPerDay=mom;
          sec.quadrant=amt5>0&&mom>0?'漲潮':(amt5>0?'降溫':(mom>0?'回流跡象':'退潮'));
        }
      }
      s.dates=s.dates||[];if(!s.dates.includes(ds))s.dates.push(ds);
      s.latestDate=ds;s.daysCount=s.dates.length;s.scope=otcOk?'twse+tpex':'twse-live';s.otcIncluded=otcOk;s.reconciliation={};
      state.allInstLive={date:ds,map:lotsMp};
      for(const [code,ch] of Object.entries(state.chip||{})){
        const sh=sharesMp[code],lt=lotsMp[code],px=closeMp[code];
        if(!sh||!lt||!px)continue;
        const amtYi=r2((sh[0]+sh[1]+sh[2])*px/1e8),totLots=lt[0]+lt[1]+lt[2],fLots=lt[0];
        const ps=ch.streak||0,pfs=ch.foreignStreak||0;
        ch.date=ds;ch.todayAmtYi=amtYi;ch.todayLots=totLots;ch.foreignLots=fLots;ch.trustLots=lt[1];ch.dealerLots=lt[2];
        ch.streak=totLots>0?(ps>0?ps+1:1):(totLots<0?(ps<0?ps-1:-1):0);
        ch.foreignStreak=fLots>0?(pfs>0?pfs+1:1):(fLots<0?(pfs<0?pfs-1:-1):0);
        ch.multiple=ch.avgAbsAmtYi>0?r2(Math.abs(amtYi)/ch.avgAbsAmtYi):null;
        ch.flag=ch.multiple!=null&&ch.multiple>=3?'異常爆量':null;
      }
      for(const w of state.watch){
        const c=state.cards[w.code];if(!c)continue;
        const lt=lotsMp[w.code];
        if(lt){
          const row=[ds,lt[0],lt[1],lt[2]];
          if(!c.inst.length||c.inst.at(-1)[0]<ds)c.inst.push(row);
          else if(c.inst.at(-1)[0]===ds)c.inst[c.inst.length-1]=row;
        }
        const bar=ohlcvMp[w.code];
        if(bar){
          const brow=[ds,...bar];
          if(!c.bars.length||c.bars.at(-1)[0]<ds)c.bars.push(brow);
          else if(c.bars.at(-1)[0]===ds)c.bars[c.bars.length-1]=brow;
        }
        deriveCard(w.code);
      }
      updatedDays++;
    }catch(e){/* try next day */}
  }
  if(updatedDays>0){
    if(state.tab==='sector')renderSector();
    renderCards();
    const note2=$('#sector-live-note');
    const msg=s.otcIncluded
      ?`已即時補齊並更新至 <b>${s.latestDate}</b>（證交所 T86 + 櫃買上櫃法人即時中繼）`
      :`已即時補齊並更新至 <b>${s.latestDate}</b>（證交所 T86 + MI_INDEX；上櫃受瀏覽器 CORS 限制維持快照口徑）`;
    if(note2)note2.innerHTML=msg;
    setSource('sector',s.otcIncluded?'板塊輪動（上市＋上櫃即時）':'板塊輪動（證交所 T86 即時增量）',true,'已更新至 '+s.latestDate);
    return;
  }
  // Check BFI82U if no newer T86 day was needed/found
  for(let back=0;back<6;back++){
    const d=new Date(Date.UTC(ses.tp.getFullYear(),ses.tp.getMonth(),ses.tp.getDate()-back));
    if([0,6].includes(d.getUTCDay()))continue;
    const ds=d.toISOString().slice(0,10),ymd=ds.replace(/-/g,'');
    try{
      const j=await fetchJson(`https://www.twse.com.tw/rwd/zh/fund/BFI82U?dayDate=${ymd}&type=day&response=json`,12000);
      if(j.stat==='OK'&&j.data?.length){
        const amt=l=>{const row=j.data.find(r=>r[0].startsWith(l));return row?(num(row[3])||0)/1e8:0;};
        const foreign=amt('外資及陸資')+amt('外資自營商'),trust=amt('投信');
        const msg=ds>s.latestDate
          ?`證交所已公布 ${ds} 三大法人總額（外資 ${signed(foreign,1)}、投信 ${signed(trust,1)} 億），個股明細 T86 將於盤後發布後可同步更新。`
          :`板塊資料已為最新法人日 ${ds}（外資 ${signed(foreign,1)} 億、投信 ${signed(trust,1)} 億）。`;
        const note2=$('#sector-live-note');if(note2)note2.textContent=msg;
        setSource('sector','板塊輪動（證交所/櫃買法人）',true,'快照 '+s.latestDate+'；上市最新 '+ds);
        return;
      }
    }catch(e){}
  }
  const note2=$('#sector-live-note');if(note2)note2.textContent='檢查完成，板塊維持 '+s.latestDate+'。';
}
function openSector(name){
  const s=[...state.sector.official,...state.sector.thematic].find(x=>x.name===name);
  if(!s)return;
  const maxDaily=Math.max(...s.daily.map(d=>Math.abs(d.amtYi)),0.01);
  $('#drawer').innerHTML=`<div class="drawer" role="dialog" aria-modal="true" aria-label="${esc(name)} 板塊詳情">
    <div class="panel">
      <div style="display:flex;justify-content:space-between;align-items:start">
        <h2 style="margin:0;font-size:20px">${esc(s.name)}</h2>
        <button class="btn" data-close aria-label="關閉板塊詳情">✕ 關閉</button></div>
      <p class="small dim">${s.kind==='official'?'官方產業別':'主題板塊'}・${s.stockCount} 檔・象限 ${s.quadrant}・資料至 ${state.sector.latestDate}</p>
      <div class="kv num">
        <div><span>近1日</span><span class="${dirClass(s.amt1Yi)}">${signed(s.amt1Yi,2)} 億</span></div>
        <div><span>近5日</span><span class="${dirClass(s.amt5Yi)}">${signed(s.amt5Yi,2)} 億</span></div>
        <div><span>近20日</span><span class="${dirClass(s.amt20Yi)}">${signed(s.amt20Yi,2)} 億</span></div>
        <div><span>動能</span><span class="${dirClass(s.momentumYiPerDay)}">${signed(s.momentumYiPerDay,2)} 億/日</span></div>
        <div><span>近5日外資/投信/自營</span><span>${signed(s.foreign5Yi,1)} / ${signed(s.trust5Yi,1)} / ${signed(s.dealer5Yi,1)} 億</span></div>
      </div>
      <h3>每日法人淨買超金額（近${s.daily.length}日，億元）</h3>
      <div style="display:flex;align-items:flex-end;gap:2px;height:110px">
        ${s.daily.map(d=>`<div title="${d.date} ${signed(d.amtYi,2)} 億" style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%">
          <div style="height:${Math.max(2,Math.abs(d.amtYi)/maxDaily*100)}%;background:${d.amtYi>=0?(state.colorMode==='tw'?'#d92d20':'#079455'):(state.colorMode==='tw'?'#079455':'#d92d20')};border-radius:2px 2px 0 0"></div></div>`).join('')}
      </div>
      <div class="tiny dim">${s.daily[0]?.date} ～ ${s.daily.at(-1)?.date}</div>
      <h3>成分股法人排行（前 ${s.constituents.length} 檔）</h3>
      <div class="tscroll"><table class="tbl"><thead><tr><th>代號 名稱</th><th>收盤</th><th>近1日億</th><th>近5日億</th><th>近20日億</th><th>近5日張</th><th>外資持股</th></tr></thead>
      <tbody>${s.constituents.map(c=>`<tr><td>${esc(c.code)} ${esc(c.name)}</td><td class="num">${fmt(c.close,2)}</td>
        <td class="num ${dirClass(c.amt1Yi)}">${signed(c.amt1Yi,2)}</td>
        <td class="num ${dirClass(c.amt5Yi)}">${signed(c.amt5Yi,2)}</td>
        <td class="num ${dirClass(c.amt20Yi)}">${signed(c.amt20Yi,2)}</td>
        <td class="num ${dirClass(c.lots5)}">${signed(c.lots5,0)}</td>
        <td class="num">${c.foreignHoldPct!=null?fmt(c.foreignHoldPct,1)+'%':'—'}</td></tr>`).join('')}</tbody></table></div>
    </div></div>`;
  $('#drawer [data-close]').onclick=()=>{$('#drawer').innerHTML='';};
}
/* ---------- compare tables ---------- */
let compareSort={key:'changePct',dir:-1},etfSort={key:'aumYi',dir:-1};
function renderCompare(){
  const rows=state.watch.map(w=>state.cards[w.code]).filter(Boolean).map(c=>{
    const chip=state.chip[c.watch.code];
    const ep=c.watch.kind==='etf'?etfPremiumOf(c):null;
    const premium=ep&&ep.isDisplayable?ep.premiumPct:null;
    const pos60=c.judge&&c.judge.hi60>c.judge.lo60?(c.price-c.judge.lo60)/(c.judge.hi60-c.judge.lo60)*100:null;
    return {c,code:c.watch.code,name:c.watch.name,price:c.price,changePct:c.changePct,
      rating:c.judge?.rating||'—',signal:c.judge?.signalText||'—',k:c.judge?.k,macd:c.judge?.hist,
      arrangement:c.judge?.arrangement||'—',bias20:c.judge?.bias20,pctB:c.judge?.pctB,
      streak:chip?.streak,premium,pos60};
  });
  const {key,dir}=compareSort;
  rows.sort((a,b)=>{const va=a[key],vb=b[key];
    if(typeof va==='string')return dir*String(va).localeCompare(String(vb),'zh-TW');
    return dir*((va??-Infinity)-(vb??-Infinity));});
  const th=(k,l)=>`<th><button data-csort="${k}">${l}${key===k?(dir<0?' ▼':' ▲'):''}</button></th>`;
  const bars=[...rows.filter(r=>r.changePct!=null)].sort((a,b)=>b.changePct-a.changePct);
  const maxAbs=Math.max(...bars.map(r=>Math.abs(r.changePct)),1);
  $('#comparebody').innerHTML=`
    <div class="tscroll"><table class="tbl"><thead><tr>
      ${th('code','代號 名稱')}${th('price','價格')}${th('changePct','漲跌%')}${th('rating','評級')}
      ${th('signal','反轉信號')}${th('k','KD K')}${th('macd','MACD柱')}${th('arrangement','MA排列')}
      ${th('bias20','MA20乖離%')}${th('pctB','%B')}${th('streak','法人連買賣')}${th('premium','ETF折溢價%')}${th('pos60','60日位置%')}
    </tr></thead><tbody>
    ${rows.map(r=>`<tr><td><button data-detail="${r.code}" style="min-height:36px;font-weight:700">${esc(r.code)} ${esc(r.name)}</button></td>
      <td class="num">${fmt(r.price,r.c.watch.dec)}</td>
      <td class="num ${dirClass(r.changePct)}">${signed(r.changePct,2)}%</td>
      <td>${r.rating}</td><td>${r.signal}</td>
      <td class="num">${r.k!=null?fmt(r.k,0):'—'}</td>
      <td class="num ${dirClass(r.macd)}">${r.macd!=null?fmt(r.macd,2):'—'}</td>
      <td>${r.arrangement}</td>
      <td class="num ${dirClass(r.bias20)}">${r.bias20!=null?signed(r.bias20,1):'—'}</td>
      <td class="num">${r.pctB!=null?fmt(r.pctB,2):'—'}</td>
      <td class="num">${r.streak==null?'—':r.streak>0?'連買'+r.streak:r.streak<0?'連賣'+Math.abs(r.streak):'—'}</td>
      <td class="num ${dirClass(r.premium)}">${r.premium!=null?signed(r.premium,2):'—'}</td>
      <td class="num">${r.pos60!=null?fmt(r.pos60,0):'—'}</td></tr>`).join('')}
    </tbody></table></div>
    <h3>漲跌對比（自選）</h3>
    ${bars.map(r=>`<div class="bar-row"><span>${esc(r.code)} ${esc(r.name)}</span>
      <div class="bar-track"><div class="bar-fill" style="left:${r.changePct<0?50-Math.abs(r.changePct)/maxAbs*50:50}%;width:${Math.abs(r.changePct)/maxAbs*50}%;
      background:${r.changePct>=0?(state.colorMode==='tw'?'#d92d20':'#079455'):(state.colorMode==='tw'?'#079455':'#d92d20')}"></div></div>
      <span class="num ${dirClass(r.changePct)}" style="text-align:right">${signed(r.changePct,2)}%</span></div>`).join('')}
    <p class="tiny dim">%B＝(收盤−(MA20−2σ))÷4σ；60日位置＝現價在近60日高低區間的百分比。</p>`;
  $$('#comparebody [data-csort]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.csort;
    if(compareSort.key===k)compareSort.dir*=-1;else compareSort={key:k,dir:-1};
    renderCompare();});
}
function etfReturns(code){
  const bars=state.cards[code]?.barsEff||[];if(bars.length<2)return {};
  const last=bars.at(-1),ret=days=>{
    const target=Date.parse(last[0])-days*864e5;let best=null;
    for(const b of bars){if(Date.parse(b[0])<=target)best=b;else break;}
    if(!best||(target-Date.parse(best[0]))/864e5>10)return null;
    return (last[4]/best[4]-1)*100;};
  return {m1:ret(30),m3:ret(91),y1:ret(182),asOf:last[0],volume:last[5]};
}
function renderEtfCompare(){
  const codes=state.watch.filter(w=>w.kind==='etf').map(w=>w.code);
  const rows=codes.map(code=>{
    const d=state.etfDetail[code]||{},c=state.cards[code],ret=etfReturns(code);
    const div365=(d.dividends||[]).filter(x=>Date.parse(x.exDate)>Date.now()-365*864e5)
      .reduce((s,x)=>s+x.amount,0);
    const levTag={'00631L':'2x期貨','00685L':'2x期貨','00632R':'反1期貨'}[code]||null;
    return {code,name:c?.watch.name||code,fee:(d.managementFeePct||0)+(d.custodyFeePct||0)||null,
      aumYi:d.aumYi,yieldPct:c?.price&&div365?div365/c.price*100:null,
      tsmc:d.tsmcWeightPct,top10:d.top10WeightPct,...ret,
      premium:c?etfPremiumOf(c)?.premiumPct??null:null,
      holdingsDate:d.holdingsDate,active:!!d.active,levTag};
  });
  const {key,dir}=etfSort;
  rows.sort((a,b)=>dir*((a[key]??-Infinity)-(b[key]??-Infinity)));
  const th=(k,l)=>`<th><button data-esort="${k}">${l}${key===k?(dir<0?' ▼':' ▲'):''}</button></th>`;
  $('#etfbody').innerHTML=`
    <div class="tscroll"><table class="tbl"><thead><tr>
      <th>代號 名稱</th>${th('fee','費用率%')}${th('aumYi','規模億')}${th('yieldPct','近一年殖利率%')}
      ${th('tsmc','台積電%')}${th('top10','前十大%')}${th('m1','近1月%')}${th('m3','近3月%')}${th('y1','近6月%')}
      ${th('premium','折溢價%')}${th('volume','成交量')}
    </tr></thead><tbody>
    ${rows.map(r=>`<tr><td><button data-detail="${r.code}" style="min-height:36px;font-weight:700">${esc(r.code)} ${esc(r.name)}</button>${r.active?' <span class="pill">主動</span>':''}${r.levTag?` <span class="pill" title="期貨槓桿/反向部位（前十大%為名目期貨總曝險，台積電%為直持個股期貨比重）">${esc(r.levTag)}</span>`:''}</td>
      <td class="num">${r.fee!=null?fmt(r.fee,2):'暫缺'}</td>
      <td class="num">${r.aumYi!=null?fmt(r.aumYi,1):'暫缺'}</td>
      <td class="num">${r.yieldPct!=null?fmt(r.yieldPct,2):'—'}</td>
      <td class="num">${r.tsmc!=null?fmt(r.tsmc,1)+(r.levTag?'*':''):'—'}</td>
      <td class="num">${r.top10!=null?fmt(r.top10,1)+(r.top10>105?' <span class="tiny dim">(2x)</span>':''):'—'}</td>
      <td class="num ${dirClass(r.m1)}">${r.m1!=null?signed(r.m1,2):'—'}</td>
      <td class="num ${dirClass(r.m3)}">${r.m3!=null?signed(r.m3,2):'—'}</td>
      <td class="num ${dirClass(r.y1)}">${r.y1!=null?signed(r.y1,2):'—'}</td>
      <td class="num ${dirClass(r.premium)}">${r.premium!=null?signed(r.premium,2):'暫缺'}</td>
      <td class="num">${r.volume!=null?fmt(r.volume,0):'—'}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="tiny dim">費用率＝管理費＋保管費；殖利率＝近365日配息合計÷現價；報酬為市價漲跌（上市未滿期間顯示 —）；
    成分/規模更新日（${dateSpan(rows.map(r=>r.holdingsDate).filter(Boolean).sort().at(-1))}），點代號看成分股/配息/主動式進出詳情。</p>
    ${codes.filter(c=>state.etfDetail[c]?.active).map(code=>{const d=state.etfDetail[code];
      return `<h3>${esc(code)} 主動式成分進出（${dateSpan(d.active.date)}${d.active.prevDate?'，比對 '+esc(d.active.prevDate):''}）</h3>
      ${d.active.summary?`<p class="small">${esc(d.active.summary)}</p>`:''}
      ${d.active.changes.length?`<div class="tscroll"><table class="tbl"><thead><tr><th>動作</th><th>個股</th><th>增減（張）</th><th>持股（張）</th><th>權重</th></tr></thead>
      <tbody>${d.active.changes.map(x=>`<tr><td>${esc(x.action)}</td><td>${esc(x.code)} ${esc(x.name)}</td>
        <td class="num ${dirClass(x.lotsChange)}">${signed(x.lotsChange,0)}</td><td class="num">${fmt(x.lotsAfter,0)}</td>
        <td class="num">${x.weightPct!=null?fmt(x.weightPct,2)+'%':'—'}</td></tr>`).join('')}</tbody></table></div>`
      :'<p class="small dim">當日無加減碼明細</p>'}`;}).join('')}`;
  $$('#etfbody [data-esort]').forEach(b=>b.onclick=()=>{
    const k=b.dataset.esort;
    if(etfSort.key===k)etfSort.dir*=-1;else etfSort={key:k,dir:-1};
    renderEtfCompare();});
}

/* ---------- flash news (Jin10 + FinancialJuice) ---------- */
const RELEVANT=['美联储','联准会','美股','纳斯达克','标普','道琼','半导体','芯片','台积电','台湾','台股',
  '出口管制','关税','制裁','油价','原油','黄金','美元','日元','人民币','台币','通胀','通膨','非农','降息','加息',
  '升息','鲍威尔','英伟达','辉达','苹果','特斯拉','人工智能','地缘','停火','伊朗','以色列','俄罗斯','乌克兰',
  '国债','收益率','股市','指数','期货','央行','利率','就业','CPI','PCE','GDP','OPEC','AI','台指','外资','法人','涨停','跌停'];
const RUMOR=['据悉','传闻','消息人士','据报道','未经证实','據悉','傳聞','消息人士','據報道','未經證實','rumor','unconfirmed','reportedly','sources say'];
const TW_TERMS=[['英偉達','輝達'],['特朗普','川普'],['奧爾特曼','奧特曼'],['人工智能','人工智慧'],
  ['抵押貸款','房貸'],['住房市場','住宅市場'],['創始人','創辦人'],['意大利','義大利'],['美聯儲','聯準會'],
  ['納斯達克','那斯達克'],['道瓊斯','道瓊'],['芯片','晶片'],['通脹','通膨']];
let s2tConv=null;
function s2t(s){
  try{
    if(!s2tConv&&window.OpenCC)s2tConv=window.OpenCC.Converter({from:'cn',to:'tw'});
    if(s2tConv)s=s2tConv(s);
  }catch(e){}
  for(const [a,b] of TW_TERMS)s=s.split(a).join(b);
  return s;
}
const TOPICS=[
  ['nvidia','輝達',['輝達','英偉達','英伟达','nvidia','黃仁勳','黄仁勋']],
  ['tsmc','台積電',['台積電','台积电','tsmc']],
  ['powell','鮑爾',['鮑爾','鲍威尔','鮑威爾','powell']],
  ['fed','聯準會',['聯準會','联准会','美聯儲','美联储','federal reserve','the fed']],
  ['musk','馬斯克',['馬斯克','马斯克','musk']],
  ['openai','OpenAI',['openai','奧特曼','奥尔特曼','altman']],
  ['apple','蘋果',['蘋果','苹果','apple','庫克','库克','tim cook']],
  ['microsoft','微軟',['微軟','微软','microsoft']],
  ['google','谷歌',['谷歌','google','alphabet']],
  ['tesla','特斯拉',['特斯拉','tesla']],
  ['meta','Meta',['meta','祖克柏','扎克伯格','zuckerberg']],
  ['g20','G20',['g20','二十國集團','二十国集团']],
  ['iran','伊朗',['伊朗','iran']],['israel','以色列',['以色列','israel']],
  ['ukraine','烏克蘭',['烏克蘭','乌克兰','ukraine']],
  ['russia','俄羅斯',['俄羅斯','俄罗斯','russia','普丁','普京','putin']],
  ['boj','日本央行',['日本央行','日銀','日银','bank of japan','boj']],
  ['ecb','歐洲央行',['歐洲央行','欧洲央行','ecb','拉加德','lagarde']],
  ['oil','原油',['原油','油價','油价','opec','crude']],
  ['gold','黃金',['黃金','黄金','金價','金价','gold']],
  ['tariff','關稅',['關稅','关税','tariff']],
  ['exportcontrol','出口管制',['出口管制','export control','export curbs']],
  ['chip','半導體',['半導體','半导体','晶片','芯片','semiconductor','chip']],
  ['ai','人工智慧',['人工智慧','人工智能','ai晶片','ai芯片',' ai ','artificial intelligence']],
  ['taiwan','台股',['台股','台灣','臺灣','台湾','taiwan','加權指數','加权指数']],
  ['korea','韓國股市',['韓國','韩国','kospi','korea']],
  ['china','中國',['中國','中国','北京','china','beijing']],
  ['rates','利率',['利率','降息','升息','加息','rate cut','rate hike','interest rate']],
  ['inflation','通膨',['通膨','通胀','cpi','ppi','pce','inflation']],
  ['jobs','就業',['非農','非农','就業','就业','payroll','jobs report','unemployment']],
  ['dollar','美元',['美元','dollar','dxy']],
  ['bonds','美債殖利率',['美債','美债','殖利率','收益率','treasury yield','bond yield']],
  ['crypto','加密貨幣',['比特幣','比特币','bitcoin','加密貨幣','加密货币','crypto']],
];
const GENERIC=new Set(['chip','ai','taiwan','china','rates','inflation','jobs','dollar','bonds','g20']);
const HIGH_REL=['台股','台積電','半導體','晶片','人工智慧','輝達','聯準會','利率','降息','升息','通膨','cpi','ppi',
  '非農','關稅','出口管制','原油','油價','黃金','地緣','停火','制裁','戰爭','美股','那斯達克','費半','美元','台幣',
  '殖利率','財報','營收','訂單','加權指數','台指期','semiconductor','chip','nvidia','tsmc','federal reserve',
  'tariff','export control','oil','gold','ceasefire','sanction','earnings','taiwan','interest rate','inflation'];
const CEREMONIAL=['會見','會晤','出席','致辭','晚宴','合影','參觀','禮儀','接見','會談','訪問','meets','met with','attends','dinner','visit','ceremony','gala'];
const ENTITIES=[['fed',['美联储','联准会','聯準會','fed','powell','鲍威尔','鮑爾']],
  ['iran',['伊朗','iran']],['oil',['油价','油價','原油','oil','opec','霍尔木兹','荷莫茲','hormuz']],
  ['chip',['半导体','半導體','芯片','晶片','chip','semiconductor','台积电','台積電','tsmc']],
  ['tariff',['关税','關稅','tariff','出口管制','export control']],
  ['gold',['黄金','黃金','gold']],['dollar',['美元','dollar','dxy']],
  ['ai',['人工智能','人工智慧',' ai','openai','英伟达','英偉達','辉达','輝達','nvidia']],
  ['taiwan',['台湾','台灣','台股','taiwan']],
  ['ukraine',['乌克兰','烏克蘭','ukraine','俄罗斯','俄羅斯','russia']]];
const entitiesOf=t=>{const low=t.toLowerCase();
  return new Set(ENTITIES.filter(([,ws])=>ws.some(w=>low.includes(w))).map(([k])=>k));};
function ruleSentiment(title,origTitle=''){
  return FC.ruleSentiment(title,origTitle);
}
const SENT_CACHE_KEY='tw-stock-sent-cache-v1';
const aiSentCache=new Map(Object.entries((()=>{
  try{
    const raw=JSON.parse(localStorage.getItem(SENT_CACHE_KEY)||'{}');
    const clean={};
    for(const [k,v] of Object.entries(raw||{})){
      if(v&&(v.sentiment==='bullish'||v.sentiment==='bearish'||v.sentiment==='neutral')){
        clean[k]={sentiment:v.sentiment,reason:String(v.reason||'').slice(0,12),by:'ai'};
      }
    }
    return clean;
  }catch(e){return {};}
})()));
let aiSentInFlight=false;
function saveAiSentCache(){
  try{
    while(aiSentCache.size>300){const fk=aiSentCache.keys().next().value;if(fk==null)break;aiSentCache.delete(fk);}
    const clean={};
    for(const [k,v] of aiSentCache.entries())clean[k]=v;
    localStorage.setItem(SENT_CACHE_KEY,JSON.stringify(clean));
  }catch(e){}
}
async function enrichFlashSentiment(){
  const base=typeof proxyBase==='function'?proxyBase():'';
  if(!base||!state.flash?.items?.length||aiSentInFlight)return;
  const pending=[];
  for(const it of state.flash.items){
    const key=normTransKey(it.originalTitle||it.title);
    if(!key||aiSentCache.has(key))continue;
    const text=[it.title,it.originalTitle].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(' / ');
    pending.push({key,text});
  }
  if(!pending.length)return;
  aiSentInFlight=true;
  try{
    const res=await fetch(base+'/api/sentiment',{
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({items:pending.slice(0,15)}),
      signal:AbortSignal.timeout?AbortSignal.timeout(15000):undefined,
    });
    if(!res.ok)return;
    const j=await res.json();
    const map=j?.results||{};
    let updated=0;
    for(const [k,v] of Object.entries(map)){
      if(v&&(v.sentiment==='bullish'||v.sentiment==='bearish'||v.sentiment==='neutral')){
        aiSentCache.set(k,{sentiment:v.sentiment,reason:String(v.reason||'').slice(0,12),by:'ai'});
        updated++;
      }
    }
    if(updated>0){
      saveAiSentCache();
      for(const it of state.flash.items){
        const k=normTransKey(it.originalTitle||it.title);
        const hit=aiSentCache.get(k);
        if(hit){it.sentiment=hit.sentiment;it.sentimentReason=hit.reason;it.sentimentBy='ai';}
      }
      renderFlash();
    }
  }catch(e){}
  finally{aiSentInFlight=false;}
}
const NAME_DICT=[['Nvidia','輝達'],['Jensen Huang','黃仁勳'],['Microsoft','微軟'],['Elon Musk','馬斯克'],
  ['Musk','馬斯克'],['Sam Altman','奧特曼'],['Altman','奧特曼'],['Tim Cook','庫克'],['Google','谷歌'],
  ['Trump','川普'],['Powell','鮑爾'],['Federal Reserve','聯準會'],['the Fed','聯準會'],['Fed','聯準會'],
  ['Apple','蘋果'],['Tesla','特斯拉'],['TSMC','台積電'],['Taiwan','台灣'],['China','中國'],['Japan','日本'],
  ['South Korea','韓國'],['Korea','韓國'],['Iran','伊朗'],['Israel','以色列'],['Ukraine','烏克蘭'],
  ['Russia','俄羅斯'],['Putin','普丁'],['Xi Jinping','習近平'],['rates','利率'],['rate cut','降息'],
  ['rate hike','升息'],['inflation','通膨'],['tariffs','關稅'],['tariff','關稅'],['oil','原油'],
  ['gold','黃金'],['dollar','美元'],['stocks','股市'],['shares','股價'],['semiconductor','半導體'],
  ['chip','晶片'],['earnings','財報'],['revenue','營收']];
const TRANS_CACHE_KEY='tw-stock-trans-cache-v1';
const normTransKey=s=>String(s||'').replace(/\s+/g,' ').trim();
const transCache=new Map(Object.entries((()=>{
  try{
    const raw=JSON.parse(localStorage.getItem(TRANS_CACHE_KEY)||'{}');
    const clean={};
    for(const [k,v] of Object.entries(raw||{})){
      if(typeof v==='string'&&v&&/[一-鿿]/.test(v)&&!/MYMEMORY WARNING/i.test(v))clean[normTransKey(k)]=v;
    }
    return clean;
  }catch(e){return {};}
})()));
const transInFlight=new Map();
let transBlockedUntil=0,transBackoffMs=30000;
const MM_DIRECT_COOL_KEY='tw-stock-mm-direct-cool';
let directMmBlockedUntil=(()=>{try{return Number(sessionStorage.getItem(MM_DIRECT_COOL_KEY)||0)||0;}catch(e){return 0;}})();
function blockDirectMm(ms=1800000){
  directMmBlockedUntil=Date.now()+ms;
  try{sessionStorage.setItem(MM_DIRECT_COOL_KEY,String(directMmBlockedUntil));}catch(e){}
}
function saveTransCache(){
  try{
    while(transCache.size>300){const fk=transCache.keys().next().value;if(fk==null)break;transCache.delete(fk);}
    const clean={};
    for(const [k,v] of transCache.entries()){if(typeof v==='string'&&v)clean[k]=v;}
    localStorage.setItem(TRANS_CACHE_KEY,JSON.stringify(clean));
  }catch(e){}
}
const flashShowOrig=new Set();
const flashTranslating=new Set();
const flashTrErr=new Map();
function isPlaceholderTrans(s){return !s||s==='翻譯中…'||s==='翻譯暫缺';}
async function translateTitle(en,opts={}){
  const key=normTransKey(en);
  if(!key)return {ok:false,text:null,httpStatus:400,error:'空白標題'};
  if(transCache.has(key))return {ok:true,text:transCache.get(key),fromCache:true,httpStatus:200};
  if(!opts.force&&Date.now()<transBlockedUntil){
    return {ok:false,text:null,httpStatus:429,skipped:true,error:'翻譯退避冷卻中'};
  }
  if(transInFlight.has(key))return transInFlight.get(key);
  const job=(async()=>{
    let zh=null,httpStatus=200,errMsg=null;
    const base=typeof proxyBase==='function'?proxyBase():'';
    const shortQ=key.slice(0,450);
    try{
      const url=base
        ?`${base}/api/translate?q=${encodeURIComponent(shortQ)}`
        :`https://api.mymemory.translated.net/get?q=${encodeURIComponent(shortQ)}&langpair=en%7Czh-TW`;
      const j=await fetchJson(url,12000);
      if(base&&j?.ok===false){
        httpStatus=Number(j.httpStatus||502);
        errMsg=j.error||`HTTP ${httpStatus}`;
      }else{
        const t=base?j?.translatedText:j?.responseData?.translatedText;
        if(t&&/[一-鿿]/.test(t)&&!/MYMEMORY WARNING/i.test(t)){
          zh=t;
        }else if(t&&/MYMEMORY WARNING/i.test(t)){
          httpStatus=429;errMsg='MyMemory 限流警示';
        }else{
          httpStatus=502;errMsg='未回傳有效繁中翻譯';
        }
      }
    }catch(e){
      httpStatus=e?.httpStatus||504;
      errMsg=e?.message||'翻譯連線失敗';
    }
    // Browser direct CORS fallback (residential IP bypasses Worker edge 403/429; cools down MyMemory on 403/429 to avoid Console spam)
    if(!zh&&(base||opts.force)){
      const directFns=[];
      if(Date.now()>=directMmBlockedUntil){
        directFns.push(async()=>{
          try{
            const mj=await fetchJson(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(shortQ)}&langpair=en%7Czh-TW`,8000);
            const mt=mj?.responseData?.translatedText;
            if(mt&&/MYMEMORY WARNING/i.test(mt)){blockDirectMm();return null;}
            if(Number(mj?.responseStatus)===429||Number(mj?.responseStatus)===403){blockDirectMm();return null;}
            return (mt&&/[一-鿿]/.test(mt))?mt:null;
          }catch(e){
            if(e?.httpStatus===429||e?.httpStatus===403)blockDirectMm();
            return null;
          }
        });
      }
      directFns.push(async()=>{
        const cj=await fetchJson(`https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=en&tl=zh-TW&q=${encodeURIComponent(shortQ)}`,8000);
        const ct=Array.isArray(cj)?(typeof cj[0]==='string'?cj[0]:(Array.isArray(cj[0])?cj[0][0]:'')):'';
        return (ct&&/[一-鿿]/.test(ct))?ct.trim():null;
      });
      for(const fn of directFns){
        if(zh)break;
        try{const t=await fn();if(t){zh=t;httpStatus=200;errMsg=null;}}catch(e){}
      }
    }
    if(zh){
      for(const [a,b] of NAME_DICT)zh=zh.split(a).join(b);
      zh=s2t(zh);
      transCache.set(key,zh);
      saveTransCache();
      transBackoffMs=30000;
      return {ok:true,text:zh,httpStatus:200};
    }
    if(!opts.force&&(httpStatus===429||httpStatus===403||httpStatus===504)){
      transBlockedUntil=Date.now()+transBackoffMs;
      transBackoffMs=Math.min(180000,transBackoffMs*2);
    }
    return {ok:false,text:null,httpStatus,error:errMsg};
  })().finally(()=>transInFlight.delete(key));
  transInFlight.set(key,job);
  return job;
}
async function fetchJin10(){
  const text=await fetchText('https://www.jin10.com/flash_newest.js?_='+Date.now(),10000);
  const m=text.match(/var newest = (\[[\s\S]*\]);?\s*$/);
  if(!m)throw new Error('金十快訊格式無法解析');
  const rows=JSON.parse(m[1]);const out=[];
  for(const r of rows){
    const content=(r.data?.title||r.data?.content||'').replace(/<[^>]+>/g,'').trim();
    if(!content)continue;
    if(!RELEVANT.some(w=>content.includes(w)))continue;
    const ms=Date.parse(r.time.replace(' ','T')+'+08:00');
    if(!Number.isFinite(ms))continue;
    const zh=s2t(content);
    const isEnglish=!/[一-鿿]/.test(content);
    const cached=isEnglish?transCache.get(normTransKey(content)):null;
    out.push({title:zh,displayTitle:isEnglish?(cached||content):zh,originalTitle:isEnglish?content:null,
      url:'https://www.jin10.com/flash/'+r.id,source:'金十數據',ms,important:r.important===1});
    if(out.length>=18)break;
  }
  if(!out.length)throw new Error('金十快訊無股市相關項目');
  return out;
}
async function fetchFJ(){
  const xml=await fetchText('https://www.financialjuice.com/feed.ashx?xy=rss',10000);
  const decode=s=>s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&amp;/g,'&')
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#39;/g,"'").trim();
  const out=[];
  for(const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)){
    const item=m[1];
    const title=decode(item.match(/<title>([\s\S]*?)<\/title>/)?.[1]||'').replace(/^FinancialJuice:\s*/i,'');
    const link=decode(item.match(/<link>([\s\S]*?)<\/link>/)?.[1]||'');
    const pub=item.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim();
    const ms=pub?Date.parse(pub):NaN;
    if(!title||!link.startsWith('http')||!Number.isFinite(ms))continue;
    const cached=transCache.get(normTransKey(title));
    out.push({title,displayTitle:cached||title,originalTitle:title,url:link,source:'FinancialJuice',ms});
  }
  if(!out.length)throw new Error('FinancialJuice RSS 無項目');
  return out.slice(0,8);
}
function topicsOf(text){const low=' '+text.toLowerCase()+' ';
  return TOPICS.filter(([, ,al])=>al.some(a=>low.includes(a))).map(([k])=>k);}
function titleTokens(text){const low=text.toLowerCase();const out=new Set();
  for(const w of low.match(/[a-z][a-z0-9]{2,}/g)||[])out.add(w);
  for(const n of low.match(/\d+(?:\.\d+)?%?/g)||[])out.add(n);
  const cjk=low.replace(/[^一-鿿]/g,'');
  for(let i=0;i+1<cjk.length;i++)out.add(cjk.slice(i,i+2));
  return out;}
function scoreItem(item,nowMs){
  const text=item.displayTitle+' '+item.title,low=text.toLowerCase();
  const topics=topicsOf(text);
  const highHits=HIGH_REL.filter(w=>low.includes(w)).length;
  const ceremonial=CEREMONIAL.some(w=>low.includes(w));
  const ageMin=Math.max(0,(nowMs-item.ms)/60000);
  let score=highHits*3+Math.min(item.displayTitle.length/40,1.5);
  if(item.important)score+=2;
  if(ageMin<30)score+=2;else if(ageMin<120)score+=1;
  if(ceremonial&&highHits===0)score-=5;
  const primary=topics.find(t=>!GENERIC.has(t))??topics[0]??null;
  return {item,topics,primary,tokens:titleTokens(text),score};
}
function sameEvent(a,b){
  const shared=a.topics.filter(t=>b.topics.includes(t));
  const sharedSpecific=shared.filter(t=>!GENERIC.has(t));
  let inter=0;for(const t of a.tokens)if(b.tokens.has(t))inter++;
  const containment=inter/Math.max(1,Math.min(a.tokens.size,b.tokens.size));
  if(sharedSpecific.length>=2)return true;
  if(sharedSpecific.length>=1&&containment>=0.16)return true;
  if(containment>=0.42)return true;
  const latinShared=[...a.tokens].filter(t=>/^[a-z]/.test(t)&&b.tokens.has(t)).length;
  return latinShared>=3&&containment>=0.22;
}
function normalizeFlashLists(raw){
  const jinItems=[],fjItems=[];
  for(const r of (raw?.jin||[])){
    if(r.title!=null&&r.url!=null&&r.ms!=null){
      const zh=s2t(r.title);const hasCjk=/[一-鿿]/.test(zh);
      const orig=r.originalTitle||(hasCjk?null:r.title);
      const cached=!hasCjk?transCache.get(normTransKey(orig)):null;
      jinItems.push({...r,url:safeUrl(r.url),title:zh,displayTitle:hasCjk?zh:(cached||orig),originalTitle:orig});
      continue;
    }
    const content=String(r.content||'').trim();if(!content)continue;
    if(!RELEVANT.some(w=>content.includes(w)||s2t(content).includes(w)))continue;
    const ms=Date.parse(String(r.time||'').replace(' ','T')+'+08:00');
    if(!Number.isFinite(ms))continue;
    const zh=s2t(content),isEnglish=!/[一-鿿]/.test(content);
    const cached=isEnglish?transCache.get(normTransKey(content)):null;
    jinItems.push({title:zh,displayTitle:isEnglish?(cached||content):zh,originalTitle:isEnglish?content:null,
      url:'https://www.jin10.com/flash/'+r.id,source:'金十數據',ms,important:!!r.important});
    if(jinItems.length>=18)break;
  }
  for(const r of (raw?.fj||[])){
    if(r.url!=null&&r.ms!=null){
      const orig=r.originalTitle||r.title;
      const cached=transCache.get(normTransKey(orig));
      const existing=!isPlaceholderTrans(r.displayTitle)?r.displayTitle:null;
      fjItems.push({...r,url:safeUrl(r.url),originalTitle:orig,displayTitle:cached||existing||orig});
      continue;
    }
    const title=String(r.title||'').trim(),link=String(r.link||'').trim();
    const ms=r.pubDate?Date.parse(r.pubDate):NaN;
    if(!title||!link.startsWith('http')||!Number.isFinite(ms))continue;
    const cached=transCache.get(normTransKey(title));
    fjItems.push({title,displayTitle:cached||title,originalTitle:title,url:safeUrl(link),source:'FinancialJuice',ms});
    if(fjItems.length>=8)break;
  }
  return {jinItems,fjItems};
}
async function translateFjItems(fjItems,jinItems){
  const needsTrans=i=>{
    const orig=i.originalTitle||i.title;
    if(!orig)return false;
    return isPlaceholderTrans(i.displayTitle)||i.displayTitle===orig||!/[一-鿿]/.test(i.displayTitle);
  };
  const toTranslate=[...fjItems,...(jinItems||[]).filter(i=>i.originalTitle&&needsTrans(i))];
  const groups=new Map();
  let changed=false;
  for(const item of toTranslate){
    if(!needsTrans(item))continue;
    const orig=item.originalTitle||item.title;
    const key=normTransKey(orig);
    if(!key){item.displayTitle=orig||'';changed=true;continue;}
    if(transCache.has(key)){item.displayTitle=transCache.get(key);changed=true;continue;}
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(item);
  }
  if(changed){buildFlash(jinItems,fjItems);renderFlash();}
  if(!groups.size){
    if(toTranslate.length){
      const miss=toTranslate.filter(needsTrans).length;
      setSource('translate','快訊繁中翻譯',miss===0?'ok':(miss<toTranslate.length?'degraded':'error'),
        miss===0?'全部已命中快取':`${miss} 則顯示原文（可點擊「翻譯」按鈕）`,
        {primarySource:'Translate Relay',effectiveData:miss<toTranslate.length});
    }
    return;
  }
  let issuedNet=0,lastErr=null,lastHttp=200,aborted=false;
  const entries=[...groups.entries()];
  for(let idx=0;idx<entries.length;idx++){
    const [key,items]=entries[idx];
    if(aborted||Date.now()<transBlockedUntil){
      for(const it of items)it.displayTitle=it.originalTitle||it.title;
      changed=true;
      continue;
    }
    if(issuedNet>0)await sleep(250);
    const res=await translateTitle(key);
    if(!res.fromCache&&!res.skipped)issuedNet++;
    for(const it of items)it.displayTitle=res.text||(it.originalTitle||it.title);
    changed=true;
    buildFlash(jinItems,fjItems);renderFlash();
    if(!res.ok){
      lastHttp=res.httpStatus||502;
      lastErr=res.error||`HTTP ${lastHttp}`;
      if(lastHttp===429||lastHttp===403||lastHttp===504||res.skipped){
        aborted=true;
      }
    }
  }
  if(aborted||changed){
    buildFlash(jinItems,fjItems);renderFlash();
    const okCount=toTranslate.filter(i=>!needsTrans(i)).length;
    const missCount=toTranslate.length-okCount;
    const st=missCount===0?'ok':(okCount>0?'degraded':'error');
    setSource('translate',proxyBase()?'快訊繁中翻譯（中繼）':'快訊繁中翻譯',st,
      missCount===0?`已完成 ${okCount} 則繁中翻譯`:`${missCount} 則顯示原文（可點擊「翻譯」按鈕${lastErr?'；'+lastErr:''}）`,
      {primarySource:'Translate Relay',httpStatus:lastHttp,error:lastErr,effectiveData:okCount>0});
  }
}
async function refreshFlash(){
  const base=proxyBase();
  if(base){
    try{
      const j=await fetchJson(base+'/api/flash',12000);
      let {jinItems,fjItems}=normalizeFlashLists(j);
      const fjErr=j?.errors?.fj||null;
      let fjFallback=false;
      if(!fjItems.length&&fjErr){
        const prevFj=state.flashFjCache||(SNAP.flash?.fj?normalizeFlashLists({jin:[],fj:SNAP.flash.fj}).fjItems:[]);
        if(prevFj.length){fjItems=prevFj;fjFallback=true;}
      }else if(fjItems.length){
        state.flashFjCache=fjItems;
      }
      setSource('jin10','金十數據快訊（中繼）',jinItems.length>0,
        jinItems.length?jinItems.length+' 則相關':(j?.errors?.jin?'失敗：'+j.errors.jin:'無符合篩選項目'));
      setSource('fj','FinancialJuice RSS（中繼）',
        fjFallback?'degraded':(fjItems.length>0?'ok':'error'),
        fjFallback?`即時失敗（${fjErr}），保留快照 ${fjItems.length} 則`:(fjItems.length?fjItems.length+' 則':(fjErr?'失敗：'+fjErr:'無項目')),
        {error:fjErr,effectiveData:fjItems.length>0});
      if(jinItems.length||fjItems.length){
        buildFlash(jinItems,fjItems);renderFlash(fjFallback?`FinancialJuice 即時失敗（${fjErr}），保留快照`:undefined);
        await translateFjItems(fjItems,jinItems);
        enrichFlashSentiment();
        return;
      }
    }catch(e){
      setSource('jin10','金十數據快訊（中繼）',false,'失敗：'+e.message);
      setSource('fj','FinancialJuice RSS（中繼）',false,'失敗：'+e.message);
      if(state.flash){renderFlash('中繼連線失敗，顯示上次/快照快訊');return;}
    }
  }else if(state.flash){
    // Without relay, browser direct Jin10/FJ is CORS-blocked; keep clean snapshot without console spam
    const at=SNAP.flash?.at||'';
    setSource('jin10','金十數據快訊',true,'建置快照 '+at+'（未設定中繼，受 CORS 限制）');
    setSource('fj','FinancialJuice RSS',true,'建置快照 '+at+'（未設定中繼，受 CORS 限制）');
    renderFlash('未設定中繼（受瀏覽器 CORS 限制）；設定 Cloudflare Worker 後可每次刷新即時更新');
    return;
  }
  const [jin,fj]=await Promise.allSettled([fetchJin10(),fetchFJ()]);
  const jinItems=jin.status==='fulfilled'?jin.value:[];
  const fjItems=fj.status==='fulfilled'?fj.value:[];
  setSource('jin10','金十數據快訊',jin.status==='fulfilled',
    jin.status==='fulfilled'?jinItems.length+' 則相關（flash_newest.js 公開檔）':'失敗：'+jin.reason.message);
  setSource('fj','FinancialJuice RSS',fj.status==='fulfilled',
    fj.status==='fulfilled'?fjItems.length+' 則':'失敗：'+fj.reason.message);
  if(!jinItems.length&&!fjItems.length){
    if(state.flash)renderFlash('雙來源皆失敗，顯示上次成功快訊');
    else $('#flashbody').innerHTML='<p class="dim">快訊暫缺：金十與 FinancialJuice 皆抓取失敗，稍後自動重試。</p>';
    return;
  }
  buildFlash(jinItems,fjItems);renderFlash();
  await translateFjItems(fjItems,jinItems);
}
function buildFlash(jinItems,fjItems){
  const jinEntities=new Set(jinItems.flatMap(i=>[...entitiesOf(i.title)]));
  const fjEntities=new Set(fjItems.flatMap(i=>[...entitiesOf(i.title)]));
  const nowMs=Date.now(),seen=new Set();
  const scored=[...jinItems,...fjItems]
    .filter(i=>{if(seen.has(i.url))return false;seen.add(i.url);return true;})
    .map(i=>scoreItem(i,nowMs)).sort((a,b)=>b.score-a.score||b.item.ms-a.item.ms);
  const clusters=[];
  for(const s of scored){
    const hit=clusters.find(c=>c.members.some(m=>sameEvent(s,m)));
    if(hit)hit.members.push(s);else clusters.push({rep:s,members:[s]});
  }
  const byScore=[...clusters].sort((a,b)=>b.rep.score-a.rep.score||b.rep.item.ms-a.rep.item.ms);
  const selected=[],perTopic=new Map();
  for(const cap of [1,2])for(const c of byScore){
    if(selected.length>=12||selected.includes(c))continue;
    const key=c.rep.primary??'cluster-'+clusters.indexOf(c);
    if((perTopic.get(key)||0)>=cap)continue;
    perTopic.set(key,(perTopic.get(key)||0)+1);selected.push(c);
  }
  const ordered=[],remaining=[...selected].sort((a,b)=>b.rep.item.ms-a.rep.item.ms);
  while(remaining.length){
    const lastTopic=ordered.at(-1)?.rep.primary;
    let idx=remaining.findIndex(c=>!lastTopic||c.rep.primary!==lastTopic);
    if(idx<0)idx=0;
    ordered.push(remaining.splice(idx,1)[0]);
  }
  state.flash={fetchedAt:stampOf(Date.now()),items:ordered.map(c=>{
    const i=c.rep.item;
    const bothSources=new Set(c.members.map(m=>m.item.source)).size>1;
    const other=i.source==='金十數據'?fjEntities:jinEntities;
    const confirmed=bothSources||[...entitiesOf(i.title)].some(e=>other.has(e));
    const rumor=RUMOR.some(w=>i.title.toLowerCase().includes(w));
    const sentKey=normTransKey(i.originalTitle||i.title);
    const aiHit=sentKey?aiSentCache.get(sentKey):null;
    const sent=aiHit||ruleSentiment(isPlaceholderTrans(i.displayTitle)?i.title:i.displayTitle,i.originalTitle||'');
    const topicKeys=c.rep.topics.filter(t=>!GENERIC.has(t)).slice(0,2);
    return {title:isPlaceholderTrans(i.displayTitle)?(i.originalTitle||i.title):i.displayTitle,originalTitle:i.originalTitle,url:i.url,source:i.source,
      time:stampOf(i.ms).slice(0,16),unverified:rumor||!confirmed,
      topic:topicKeys.length?topicKeys.map(k=>TOPICS.find(t=>t[0]===k)?.[1]||k).join('・'):null,
      relatedCount:c.members.length-1,
      related:c.members.filter(m=>m!==c.rep).sort((a,b)=>b.item.ms-a.item.ms).slice(0,6)
        .map(m=>({title:isPlaceholderTrans(m.item.displayTitle)?(m.item.originalTitle||m.item.title):m.item.displayTitle,originalTitle:m.item.originalTitle,url:m.item.url,source:m.item.source,time:stampOf(m.item.ms).slice(0,16)})),
      sentiment:sent.sentiment,sentimentReason:sent.reason,sentimentBy:aiHit?'ai':'rule'};
  })};
}
function renderFlash(note){
  const f=state.flash;if(!f)return;
  const counts={bullish:0,neutral:0,bearish:0};
  f.items.forEach(i=>counts[i.sentiment]++);
  const tag=i=>i.sentiment==='bullish'?`<span class="tag bull">利多${i.sentimentReason?'・'+esc(i.sentimentReason):''}</span>`
    :i.sentiment==='bearish'?`<span class="tag bear">利空${i.sentimentReason?'・'+esc(i.sentimentReason):''}</span>`
    :`<span class="tag neu">中性${i.sentimentReason?'・'+esc(i.sentimentReason):''}</span>`;
  const renderLine=(title,orig,url,cls)=>{
    const key=orig?normTransKey(orig):'';
    const cachedZh=key?(transCache.get(key)||(!isPlaceholderTrans(title)&&title!==orig&&/[一-鿿]/.test(title)?title:null)):null;
    const showOrig=!cachedZh||flashShowOrig.has(key);
    const shown=showOrig?(orig||title):cachedZh;
    const busy=Boolean(key&&flashTranslating.has(key));
    const errTip=key?flashTrErr.get(key):null;
    const btnLbl=busy?'翻譯中…':(cachedZh?(showOrig?'譯文':'原文'):'翻譯');
    const btnHtml=orig?`<button type="button" class="btn tr-btn${cachedZh&&!showOrig?' tr-done':''}" data-tr-key="${esc(key)}" data-tr-orig="${esc(orig)}"${busy?' disabled':''} title="${esc(errTip||(cachedZh?'切換顯示原文／繁中':'即時翻譯為繁體中文'))}">${btnLbl}</button>`:'';
    return `<div class="flash-head"><a${cls?` class="${cls}"`:''} href="${esc(safeUrl(url))}" target="_blank" rel="noopener">${esc(shown)}</a>${btnHtml}</div>`;
  };
  const aiCnt=f.items.filter(i=>i.sentimentBy==='ai').length;
  const sentMode=aiCnt===f.items.length&&aiCnt>0?'Workers AI 語意判讀':(aiCnt>0?`AI 語意 ${aiCnt} 則＋規則備援`:'規則判讀');
  $('#flashbody').innerHTML=`
    <div class="small dim">抓取 ${dateSpan(f.fetchedAt.slice(0,10),f.fetchedAt)}・利多 ${counts.bullish}・中性 ${counts.neutral}・利空 ${counts.bearish}
    （${sentMode}・僅供參考，不進情境機率模型）${note?'・'+esc(note):''}</div>
    ${f.items.map(i=>`<div class="flashitem">
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        ${tag(i)}
        ${i.topic?`<span class="tag neu">${esc(i.topic)}</span>`:''}
        <span class="tiny dim">${esc(i.source)}・${dateSpan(String(i.time||'').slice(0,10),i.time)}</span></div>
      ${renderLine(i.title,i.originalTitle,i.url,'title')}
      ${i.relatedCount?`<details><summary class="tiny dim">另有 ${i.relatedCount} 則相關</summary>
        ${i.related.map(r=>`<div class="small" style="padding:4px 0">
          ${renderLine(r.title,r.originalTitle,r.url,'')}
          <span class="tiny dim">${esc(r.source)}・${dateSpan(String(r.time||'').slice(0,10),r.time)}</span></div>`).join('')}</details>`:''}
    </div>`).join('')}`;
  renderWatchNews();
}
function renderWatchNews(){
  const items=[];
  for(const w of state.watch){const c=state.cards[w.code];
    for(const n of c?.news||[])items.push({...n,code:w.code,name:w.name});}
  items.sort((a,b)=>String(b.date).localeCompare(String(a.date)));
  const seen=new Set(),uniq=items.filter(n=>{if(seen.has(n.link))return false;seen.add(n.link);return true;}).slice(0,12);
  $('#watchnews').innerHTML=uniq.length?uniq.map(n=>{
    const sent=ruleSentiment(n.title);
    return `<div class="flashitem">
      <span class="tag ${sent.sentiment==='bullish'?'bull':sent.sentiment==='bearish'?'bear':'neu'}">
      ${sent.sentiment==='bullish'?'利多':sent.sentiment==='bearish'?'利空':'中性'}</span>
      <span class="tag neu">${esc(n.code)} ${esc(n.name)}</span>
      <a class="title" href="${esc(safeUrl(n.link))}" target="_blank" rel="noopener">${esc(n.title)}</a>
      <div class="tiny dim">${n.date?dateSpan(String(n.date).slice(0,10),n.date):'日期暫缺'}・${esc(n.source||'鉅亨網')}</div></div>`;}).join('')
    :'<p class="dim small">自選新聞暫缺</p>';
}
/* ---------- verification panel ---------- */
function renderRelayBar(){
  const box=$('#relay-bar');if(!box)return;
  const cur=proxyBase(),fromUrl=urlProxyParam(),pending=state.pendingUrlProxy;
  box.innerHTML=`
    <span class="small">即時中繼：${cur?`<b style="color:var(--status-ok)">✓ 已連線</b> <span class="tiny dim num">${esc(cur)}</span>`:'<span class="dim">未設定（僅瀏覽器直連＋建置快照）</span>'}</span>
    <input type="url" id="relay-input" value="${esc(cur)}" placeholder="貼上 Cloudflare Worker 網址（如 https://tw-stock-relay.xxx.workers.dev）"
      style="flex:1;min-width:240px;max-width:460px;padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:var(--surface);color:var(--text)" aria-label="即時中繼網址">
    <button class="btn" id="relay-save">儲存並立即刷新</button>
    ${state.proxyBase&&!fromUrl?'<button class="btn" id="relay-clear">清除自訂</button>':''}
    ${pending?`<div class="alert" style="width:100%;margin-top:6px;color:var(--status-warn)">⚠ 偵測到非預設網址參數 <code>?proxy=${esc(pending)}</code>，為防資料外洩或惡意注入，預設不自動連線。
      <button class="btn" id="relay-approve-url" style="margin-left:8px">確認允許此次連線</button>
      <button class="btn" id="relay-dismiss-url">略過</button></div>`:''}`;
  if(pending){
    $('#relay-approve-url').onclick=()=>{
      try{sessionStorage.setItem('tw-stock-approved-proxy',pending);}catch(e){}
      state.pendingUrlProxy='';renderRelayBar();toast('已允許此次中繼連線，同步資料中…');
      refreshQuotes(true);refreshFlash();refreshFull();refreshSectorLive();
      if(detailChartRefreshFn)detailChartRefreshFn();
    };
    $('#relay-dismiss-url').onclick=()=>{state.pendingUrlProxy='';renderRelayBar();};
  }
  $('#relay-save').onclick=async()=>{
    const raw=$('#relay-input').value.trim();
    if(!raw){
      state.proxyBase='';savePrefs();renderRelayBar();toast('已清除即時中繼設定');return;
    }
    const clean=normalizeProxyUrl(raw);
    if(!clean){toast('網址格式無效，請輸入 https://... 或 http://127.0.0.1:PORT');return;}
    state.proxyBase=clean;savePrefs();renderRelayBar();toast('已儲存中繼網址，正在同步全市場即時資料…');
    refreshQuotes(true);refreshFlash();refreshFull();refreshSectorLive();
    if(detailChartRefreshFn)detailChartRefreshFn();
  };
  const clr=$('#relay-clear');
  if(clr)clr.onclick=()=>{state.proxyBase='';savePrefs();renderRelayBar();toast('已恢復為無自訂中繼');};
}
function renderVerify(){
  renderRelayBar();
  const cards=state.watch.map(w=>state.cards[w.code]).filter(Boolean);
  const counts={pass:0,warn:0,fail:0};
  cards.forEach(c=>counts[verifyStatus(c)]++);
  $('#verify-summary').textContent=
    `資料查核：${counts.pass} 通過・${counts.warn} 警告・${counts.fail} 未通過（共 ${cards.length} 檔）・最後查核 ${stampOf(Date.now()).slice(11)} ${state.verifyOpen?'▲':'▼'}`;
  if(!state.verifyOpen){$('#verifybody').innerHTML='';return;}
  const ms=state.marketStats;
  const hasRelay=Boolean(proxyBase());
  $('#verifybody').innerHTML=`
    <p class="small dim" style="line-height:1.8">查核方法：主報價 TradingView 特定合約/上市櫃代號，雙來源以證交所 MI_INDEX 收盤價、ExchangeRate-API 匯率${hasRelay?'、Yahoo Finance（中繼）':''}交叉；個股容忍 0.5%、指數 0.2%、台匯 0.15%，時間差大時標警告不硬判。
    開高低/漲跌/乖離重算、KD 與大戶範圍、ETF 折溢價重算、盤中時效（非今日價醒目警示）。
    ${hasRelay?'目前透過即時中繼同步 ETF 預估淨值、期交所日盤/外資未平倉、5分K 與快訊。':'未設定即時中繼時，證交所/櫃買/期交所 MIS 與 ETF 淨值檔受瀏覽器 CORS 限制，改以建置快照呈現並標註日期。'}</p>
    <h3>來源狀態（5 態：正常 / 降級 / 過期 / 暫缺 / 錯誤・最後成功時間）</h3>
    ${Object.values(state.sourceStatus).map(s=>{
      const badgeMap={ok:['✓ 正常','var(--status-ok)'],degraded:['△ 降級','var(--status-warn)'],stale:['⏱ 過期','var(--status-warn)'],unavailable:['○ 暫缺','var(--dim)'],error:['✕ 錯誤','var(--status-err)']};
      const [badge,col]=badgeMap[s.status]||badgeMap.unavailable;
      const subParts=[s.detail||''];
      if(s.dataDate)subParts.push('資料日 '+s.dataDate+(s.marketTimeZone&&s.marketTimeZone!=='Asia/Taipei'?'（'+s.marketTimeZone+'）':''));
      if(s.marketTimestamp)subParts.push('資料時間 '+stampOf(s.marketTimestamp));
      if(s.fallbackSource&&s.status!=='ok')subParts.push('替代：'+s.fallbackSource);
      subParts.push('抓取 '+s.at);
      if(s.status==='degraded'&&s.lastEffectiveSuccessAt)subParts.push('替代成功 '+stampOf(FC.normalizeTimestampMs(s.lastEffectiveSuccessAt)||s.lastEffectiveSuccessAt));
      if(s.lastSuccessAt)subParts.push((s.status==='degraded'?'主來源成功 ':'最後成功 ')+stampOf(FC.normalizeTimestampMs(s.lastSuccessAt)||s.lastSuccessAt));
      return `<div class="srcrow">
        <span><b style="color:${col}">${badge}</b> ${esc(s.label)}</span>
        <span class="dim" style="text-align:right">${esc(subParts.filter(Boolean).join('・'))}</span></div>`;
    }).join('')||'<p class="dim small">來源狀態載入中…</p>'}
    ${ms?`<h3>大盤統計（證交所 MI_INDEX 快照）</h3>
      ${ms.map(t=>`<div class="small"><b>${esc(t.title)}</b>
        <div class="tscroll"><table class="tbl"><tbody>
        ${t.data.map(r=>`<tr>${r.map(c=>`<td>${esc(c)}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div></div>`).join('')}`:''}
    <h3>逐卡查核</h3>
    ${cards.map(c=>`<details><summary><b>${esc(c.watch.code)} ${esc(c.watch.name)}</b>
      <span class="small dim">${{pass:'通過',warn:'警告',fail:'未通過'}[verifyStatus(c)]}・報價 ${c.quoteAt?stampOf(c.quoteAt):'暫缺'}・${esc(c.quoteSource||'')}</span></summary>
      <ul class="small" style="line-height:1.8;padding-left:18px">
      ${c.checks.map(x=>`<li>${x.ok===true?'✓':x.ok===false?'✕':x.ok==='info'?'•':'△'} ${esc(x.label)}：${esc(x.detail)}</li>`).join('')}</ul>
      </details>`).join('')}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
      <button class="btn" id="export-json">匯出目前數據 JSON</button>
      ${CFG.enableLatestJsonImport?'<button class="btn" id="import-latest-btn">匯入 latest.json 交叉查核</button><input id="latest-json-file" type="file" accept="application/json" hidden>':''}
    </div>
    <div id="latest-diff-box" style="margin-top:10px"></div>`;
  if(CFG.enableLatestJsonImport){
    $('#import-latest-btn').onclick=()=>$('#latest-json-file').click();
    $('#latest-json-file').onchange=async e=>{
      const f=e.target.files?.[0];if(!f)return;
      try{
        const j=JSON.parse(await f.text());
        const rows=[];
        if(j.tw_index&&state.cards['TAIEX']){
          const p=num(j.tw_index.close??j.tw_index.price);
          rows.push(['TAIEX 加權指數',p,state.cards['TAIEX'].price]);
        }
        if(j.tw_futures&&state.cards['TX']){
          const p=num(j.tw_futures.close??j.tw_futures.price);
          rows.push(['TX 台指期近月',p,state.cards['TX'].price]);
        }
        for(const [code,eq] of Object.entries(j.tw_equities||{})){
          if(state.cards[code])rows.push([code+' '+state.cards[code].watch.name,num(eq.close??eq.price),state.cards[code].price]);
        }
        $('#latest-diff-box').innerHTML=`<div class="card" style="background:var(--surface-alt)">
          <b>latest.json 匯入查核</b>（meta 時間：${esc(j.meta?.generated_at||j.meta?.date||'未知')}）
          ${(j.validation_warnings||[]).length?`<p class="small">warnings：${esc(j.validation_warnings.join('；'))}</p>`:''}
          <div class="tscroll"><table class="tbl"><thead><tr><th>標的</th><th>latest.json</th><th>儀表板現價</th><th>差異</th></tr></thead>
          <tbody>${rows.map(([n,a,b])=>`<tr><td>${esc(n)}</td><td class="num">${fmt(a,2)}</td><td class="num">${fmt(b,2)}</td><td class="num">${a!=null&&b!=null?signed(b-a,2):'—'}</td></tr>`).join('')||'<tr><td colspan="4">無可比對欄位</td></tr>'}</tbody></table></div></div>`;
      }catch(err){toast('latest.json 讀取失敗：'+err.message);}
      e.target.value='';
    };
  }
  $('#export-json').onclick=()=>{
    const data={exportedAt:stampOf(Date.now()),watch:state.watch,
      cards:Object.fromEntries(Object.entries(state.cards).map(([k,c])=>[k,
        {price:c.price,change:c.change,changePct:c.changePct,quoteAt:c.quoteAt?stampOf(c.quoteAt):null,
         source:c.quoteSource,rating:c.judge?.rating,signal:c.judge?.signalText,checks:c.checks}])),
      scenario:state.scenario,flash:state.flash,sectorDate:state.sector?.latestDate};
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    a.download='tw-stock-dashboard.json';a.click();URL.revokeObjectURL(a.href);
  };
}

/* ---------- live refresh ---------- */
let quoteInFlight=false,fullInFlight=false,quoteReqSeq=0,lastGridSignature='',finmindBlockedUntil=0;
async function refreshQuotes(force=false){
  if(quoteInFlight)return;quoteInFlight=true;const reqSeq=++quoteReqSeq;
  try{
    const nc=nearContract();
    const entries=[]; // {sym,apply,onFail}
    const failMsg=e=>'即時更新失敗：'+e.message+'（顯示上方時間之價，自動重試）';
    for(const w of state.watch){
      const c=state.cards[w.code];if(!c)continue;
      if(w.kind==='futures'){
        entries.push({sym:`TAIFEX:TXF${nc.tvMonth}${nc.y}`,card:w.code,
          apply:q=>{
            const incomingTs=q.update_time?q.update_time*1000:null;
            const futIn={price:q.close,marketTimestamp:incomingTs,tradingDate:incomingTs?stampOf(incomingTs).slice(0,10):null};
            const curFut=c.futQuote?{price:c.futQuote.close,marketTimestamp:c.futQuote.update_time?c.futQuote.update_time*1000:null,tradingDate:null}:null;
            if(FC.shouldAcceptQuote(curFut,futIn)){
              if(isNightStamp(c.futQuote,'futures')&&!isNightStamp(q,'futures')){
                c.lastNightQuote=c.futQuote;
              }
              c.futQuote={...q,symbol:`TXF${nc.tvMonth}${nc.y}`,contract:nc.ym,expiry:nc.expiry,calendarConfirmed:nc.calendarConfirmed};
              if(isNightStamp(q,'futures'))c.lastNightQuote=c.futQuote;
            }
            const nowMs=Date.now();
            if(!isNightStamp(q,'futures')){
              const dayIn={price:q.close,marketTimestamp:incomingTs,tradingDate:incomingTs?stampOf(incomingTs).slice(0,10):null};
              if(FC.shouldAcceptQuote(c,dayIn)){
                c.quote={...q,source:'TradingView 特定合約'};
                c.frontQuoteAt=incomingTs;
                c.quoteAt=incomingTs;c.marketTimestamp=incomingTs;c.fetchedAt=nowMs;
                c.quoteSource='TradingView 特定合約';
              }
            }else{
              c.fetchedAt=nowMs;
            }
            c.error=null;},
          onFail:e=>{c.error=failMsg(e);}});
      }else if(w.tv){
        entries.push({sym:w.tv,card:w.code,
          apply:q=>{
            const incomingTs=q.update_time?q.update_time*1000:null;
            const inc={price:q.close,marketTimestamp:incomingTs,tradingDate:incomingTs?stampOf(incomingTs).slice(0,10):null};
            if(FC.shouldAcceptQuote(c,inc)){
              c.quote=q;c.quoteAt=incomingTs;c.marketTimestamp=incomingTs;c.fetchedAt=Date.now();
              c.quoteSource='TradingView';
            }
            c.error=null;},
          onFail:e=>{c.error=failMsg(e);}});
      }
      const night=NIGHT_MAP[w.code];
      if(night){
        entries.push({sym:`TAIFEX:${night.fut}${nc.tvMonth}${nc.y}`,
          apply:q=>{
            if(isNightStamp(c.futQuote,'stock')&&!isNightStamp(q,'stock'))c.lastNightQuote=c.futQuote;
            c.futQuote={...q,symbol:`${night.fut}${nc.tvMonth}${nc.y}`,contract:nc.ym,expiry:nc.expiry,calendarConfirmed:nc.calendarConfirmed};
            if(isNightStamp(q,'stock'))c.lastNightQuote=c.futQuote;
          },
          onFail:()=>{/* keep snapshot night quote, labelled by time */}});
      }
    }
    const riskSyms={sox:'TVC:SOX',ixic:'NASDAQ:IXIC',vix:'TVC:VIX',dxy:'TVC:DXY',wti:'TVC:USOIL',nq:'CME_MINI:NQ1!',
      tsm:'NYSE:TSM',y2:'TVC:US02Y',y10:'TVC:US10Y',y30:'TVC:US30Y'};
    for(const [k,sym] of Object.entries(riskSyms))
      entries.push({sym,apply:q=>{state.risk[k]=q;},onFail:()=>{}});
    const symbols=[...new Set(entries.map(e=>e.sym))];
    const bySym=new Map(symbols.map(sym=>[sym,entries.filter(e=>e.sym===sym)]));
    const okCards=new Set();let batchOk=0,fallbackOk=0,batchErr=null;
    const applySym=(sym,q)=>{for(const e of bySym.get(sym)){e.apply(q);if(e.card)okCards.add(e.card);}};
    let missing=symbols;
    try{
      const map=await tvBatch(symbols);
      missing=[];
      for(const sym of symbols){
        if(map.has(sym)){applySym(sym,map.get(sym));batchOk++;}
        else missing.push(sym);
      }
    }catch(e){batchErr=e;missing=symbols;}
    if(missing.length){ // 批量失敗/缺檔才退回逐檔，節流：每批最多6檔、批間間隔、失敗重試1次
      for(let i=0;i<missing.length;i+=6){
        if(i>0)await sleep(350);
        await Promise.all(missing.slice(i,i+6).map(async sym=>{
          try{const q=await tvQuoteRetry(sym);
            if(q&&q.close!=null){applySym(sym,q);fallbackOk++;}
            else throw new Error('來源無此代號報價');
          }catch(e){for(const en of bySym.get(sym))en.onFail(batchErr||e);}
        }));
      }
    }
    const base=proxyBase();
    const sNow=sessionInfo();
    if(base){
      const cCode=`TXF${nc.taifexCode}${String(nc.y).slice(-1)}`;
      const liveTasks=[];
      const twMisCodes=state.watch
        .filter(w=>['index','stock','etf'].includes(w.kind))
        .map(w=>(w.code!=='OTC'&&String(w.tv||'').startsWith('TPEX:'))?`otc:${w.code}`:w.code);
      if((sNow.twOpen||force)&&twMisCodes.length){
        liveTasks.push(
          fetchJson(`${base}/api/tw-quotes?codes=${encodeURIComponent(twMisCodes.join(','))}`,7000).then(j=>{
            if(j?.quotes&&Object.keys(j.quotes).length){
              let misOk=0;
              for(const [code,q] of Object.entries(j.quotes)){
                const c=state.cards[code];
                if(!c||q?.close==null)continue;
                const incTs=q.marketTimestamp||(q.update_time?q.update_time*1000:null);
                const inc={price:q.close,marketTimestamp:incTs,tradingDate:q.date||(incTs?stampOf(incTs).slice(0,10):null)};
                if(FC.shouldAcceptQuote(c,inc)){
                  c.quote={...q,source:'證交所 MIS'};
                  c.quoteAt=incTs;c.marketTimestamp=incTs;c.fetchedAt=Date.now();
                  c.quoteSource='證交所 MIS';
                  c.error=null;
                  okCards.add(code);
                  misOk++;
                }
              }
              setSource('twse_mis','證交所即時報價（TWSE MIS 中繼）',misOk>0,`官方 5 秒即時更新 ${misOk}/${twMisCodes.length} 檔`);
            }
          }).catch(e=>{setSource('twse_mis','證交所即時報價（TWSE MIS 中繼）',false,'失敗（退回 TradingView）：'+e.message);})
        );
      }
      if(sNow.futDay||sNow.night||force||Date.now()-(state.lastRelayAt||0)>=45000){
        liveTasks.push(
          fetchJson(`${base}/api/tx-day?contract=${encodeURIComponent(cCode)}`,7000).then(j=>{
            if(j?.found&&j.close!=null&&state.cards['TX']){
              const txc=state.cards['TX'];
              const incTs=j.marketTimestamp||(j.update_time?j.update_time*1000:null);
              const dayIn={price:j.close,marketTimestamp:incTs,tradingDate:j.date||(incTs?stampOf(incTs).slice(0,10):null)};
              const curFrontTs=txc.frontQuoteAt??txc.marketTimestamp;
              if(!txc.quote?.date||j.date>txc.quote.date||(j.date===txc.quote.date&&(!incTs||!curFrontTs||incTs>=curFrontTs))){
                txc.quote=j;
                const useDayFront=sNow.futDay||sNow.night||!isNightStamp(txc.futQuote,'futures');
                if(incTs&&useDayFront&&FC.shouldAcceptQuote(txc,dayIn)){
                  txc.frontQuoteAt=incTs;txc.quoteAt=incTs;txc.marketTimestamp=incTs;
                  txc.fetchedAt=Date.now();txc.quoteSource=j.source||'期交所日盤（MIS）';
                  txc.error=null;okCards.add('TX');
                }
              }
              const bars=txc.bars||[];
              const row=[j.date,j.open??j.close,j.high??j.close,j.low??j.close,j.close,j.volume??null];
              if(j.date){if(!bars.length||bars.at(-1)[0]<j.date)bars.push(row);else if(bars.at(-1)[0]===j.date)bars[bars.length-1]=row;}
            }
          })
        );
      }
      if(sNow.night){
        liveTasks.push(
          fetchJson(`${base}/api/tx-day?contract=${encodeURIComponent(cCode)}&session=night`,7000).then(j=>{
            if(j?.found&&j.close!=null&&state.cards['TX']){
              const txc=state.cards['TX'];
              const incTs=j.marketTimestamp||(j.update_time?j.update_time*1000:null);
              const curFut=txc.futQuote?{price:txc.futQuote.close,marketTimestamp:txc.futQuote.update_time?txc.futQuote.update_time*1000:null,tradingDate:null}:null;
              const futIn={price:j.close,marketTimestamp:incTs,tradingDate:j.date||(incTs?stampOf(incTs).slice(0,10):null)};
              if(FC.shouldAcceptQuote(curFut,futIn)){
                txc.futQuote={...j,symbol:j.symbol||`TXF${nc.tvMonth}${nc.y}`,contract:nc.ym,expiry:nc.expiry,calendarConfirmed:nc.calendarConfirmed};
                txc.lastNightQuote=txc.futQuote;
              }
            }
          })
        );
      }
      if(force||Date.now()-(state.lastRelayAt||0)>=45000){
        state.lastRelayAt=Date.now();
        liveTasks.push(
          fetchJson(base+'/api/etf-nav',8000).then(j=>{
            if(j?.map&&Object.keys(j.map).length){
              const relayAt=j.fetchedAt&&Number.isFinite(Date.parse(j.fetchedAt))?Date.parse(j.fetchedAt):Date.now();
              const tagged={};
              for(const [k,v] of Object.entries(j.map)){
                tagged[k]={...v,fromRelay:true,fetchedAt:relayAt,source:'證交所 MIS（中繼）'};
              }
              SNAP.allEtfNav=tagged;
              for(const w of state.watch){
                if(w.kind==='etf'&&tagged[w.code]&&state.cards[w.code]){
                  state.cards[w.code].etfNav=tagged[w.code];
                  state.cards[w.code].checks=verifyCard(state.cards[w.code]);
                }
              }
              setSource('etfnav','ETF 預估淨值（證交所 MIS 中繼）',true,'即時同步 '+Object.keys(tagged).length+' 檔 ETF');
            }
          })
        );
      }
      if(liveTasks.length)await Promise.allSettled(liveTasks);
    }
    if(reqSeq!==quoteReqSeq)return;
    const okSyms=batchOk+fallbackOk;
    setSource('tv','即時報價（TradingView scanner）',okSyms>0,
      (batchErr?`批量失敗（${batchErr.message}），逐檔節流補抓成功 ${fallbackOk}/${symbols.length} 檔`
        :`批量成功 ${batchOk}/${symbols.length} 檔（一次請求，含夜盤期貨與風險指標）`
          +(fallbackOk?`，逐檔補抓 ${fallbackOk} 檔`:''))
      +`；卡片 ${okCards.size}/${state.watch.length} 檔成功`);
    if(okSyms>0)state.lastQuoteAt=Date.now();
    state.lastQuoteCheckAt=Date.now();
    for(const w of state.watch)deriveCard(w.code);
    renderRisk();renderCards();renderCompare();renderEtfCompare();if(state.openAux.portfolio)renderPortfolio();renderVerify();
    if(CFG.enablePaperTrader&&window.PaperTrader)window.PaperTrader.onQuotesUpdated();
    if(detailChartRefreshFn)detailChartRefreshFn();
  }finally{quoteInFlight=false;}
}
const miIndexCache=new Map();
function fetchMiIndexShared(dateYmd=''){
  const key=String(dateYmd||'latest');
  const cached=miIndexCache.get(key);
  if(cached&&(Date.now()-cached.at)<60000)return cached.promise;
  const url=dateYmd
    ?`https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${encodeURIComponent(dateYmd)}&type=ALLBUT0999&response=json`
    :'https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json';
  const promise=fetchJson(url,14000).catch(e=>{miIndexCache.delete(key);throw e;});
  miIndexCache.set(key,{at:Date.now(),promise});
  return promise;
}
async function crossCheck(){
  // FX second source
  try{
    const j=await fetchJson('https://open.er-api.com/v6/latest/USD',12000);
    const twd=j.rates?.TWD;
    if(twd&&state.cards['USDTWD']){
      state.cards['USDTWD'].cross={price:twd,source:'ExchangeRate-API',time:j.time_last_update_utc||''};
      deriveCard('USDTWD');
    }
    setSource('erapi','台匯第二來源（ExchangeRate-API）',!!twd,twd?('USD/TWD '+twd):'無資料');
  }catch(e){setSource('erapi','台匯第二來源（ExchangeRate-API）',false,'失敗：'+e.message);}
  // Official CORS-open TWSE MI_INDEX close check (no broken public proxies)
  let twOk=0;
  try{
    const cls=await fetchMiIndexShared('');
    const rawD=String(cls?.date||''),fmtD=rawD.length===8?`${rawD.slice(0,4)}-${rawD.slice(4,6)}-${rawD.slice(6,8)}`:rawD;
    const tbl=cls?.stat==='OK'?(cls.tables||[]).find(t=>t.data?.length>500):null;
    if(tbl){
      const mp=new Map();
      for(const r of tbl.data){const code=String(r[0]||'').trim(),c=num(r[8]);if(code&&c!=null)mp.set(code,c);}
      for(const w of state.watch){
        const px=mp.get(w.code);
        if(px!=null&&state.cards[w.code]){state.cards[w.code].cross={price:px,source:'證交所收盤',time:fmtD};deriveCard(w.code);twOk++;}
      }
      setSource('twse_cross','證交所收盤交叉核對（MI_INDEX）',twOk>0,fmtD+' 核對 '+twOk+' 檔');
    }
  }catch(e){setSource('twse_cross','證交所收盤交叉核對',false,'失敗：'+e.message);}
  // Relay Yahoo Finance check if Cloudflare Worker configured
  const base=proxyBase();
  if(base){
    const ymap={'TAIEX':'^TWII','2330':'2330.TW','0050':'0050.TW'};
    let yOk=0;
    await Promise.allSettled(Object.entries(ymap).map(async([code,sym])=>{
      if(!state.cards[code])return;
      try{
        const j=await fetchJson(`${base}/api/yahoo-quote?sym=${encodeURIComponent(sym)}`,8000);
        if(j?.price!=null){
          state.cards[code].cross={price:j.price,source:'Yahoo Finance（中繼）',time:j.time?stampOf(j.time):''};
          deriveCard(code);yOk++;
        }
      }catch(e){}
    }));
    setSource('yahoo','Yahoo 第二來源（中繼）',yOk>0,yOk?yOk+' 檔交叉核對完成':'中繼未取得報價');
  }
  renderCards();renderVerify();
}
async function refreshFull(){
  if(fullInFlight)return;fullInFlight=true;
  $('#full-refresh').disabled=true;$('#full-refresh').textContent='完整刷新中…';
  const ses=sessionInfo();
  const todayStr=tpDateStr();
  const start=new Date(Date.now()-200*864e5).toISOString().slice(0,10);
  // Single probe cached 10m on 402/403/429 rate-limit to avoid repeating failed FinMind requests
  let fmOk=false,fmErr=null,fmHttpStatus=200;
  if(Date.now()>=finmindBlockedUntil){
    try{
      const probe=await FM(`dataset=TaiwanStockPrice&data_id=2330&start_date=${new Date(Date.now()-10*864e5).toISOString().slice(0,10)}`);
      fmOk=Array.isArray(probe)&&probe.length>0;
      if(!fmOk){fmErr='回傳空陣列或非預期格式';fmHttpStatus=502;}
    }catch(e){fmOk=false;fmHttpStatus=e?.httpStatus||502;fmErr=e.message||'連線失敗';finmindBlockedUntil=Date.now()+600000;}
  }else{
    fmHttpStatus=429;
    fmErr='冷卻中（先前 HTTP 402/403/429 限流）';
  }
  const base=proxyBase();
  let twFallbackOk=false;
  if(!fmOk){
    setSource('finmind','FinMind 公開額度',base?'degraded':'error',
      `${fmErr||'不可用'}，已切換證交所公開端點${base?'與中繼':''}刷新`,
      {primarySource:'FinMind API v4',fallbackSource:'證交所公開端點'+(base?' + Cloudflare Worker':''),httpStatus:fmHttpStatus,effectiveData:false,error:fmErr});
  }
  const jobs=[];
  if(fmOk){
    for(const w of state.watch){
      jobs.push((async()=>{
        const c=state.cards[w.code];if(!c)return;
        const needHist=!c.bars||c.bars.length<60||String(c.bars.at(-1)?.[0]||'')<todayStr;
        if(needHist){
          try{
            if(w.kind==='futures'){
              const d=await FM(`dataset=TaiwanFuturesDaily&data_id=TX&start_date=${start}`);
              const by={};for(const r of d){if(r.trading_session!=='position')continue;
                if(!by[r.date]||r.open_interest>by[r.date].open_interest)by[r.date]=r;}
              const bars=Object.values(by).sort((a,b)=>a.date.localeCompare(b.date))
                .map(r=>[r.date,r.open,r.max,r.min,r.close,r.volume,r.settlement_price,r.contract_date]);
              if(bars.length>20)c.bars=bars.slice(-140);
            }else if(w.kind==='fx'){
              // keep snapshot history; live quote overlays today
            }else if(w.kind==='us'){
              const d=await FM(`dataset=USStockPrice&data_id=${w.code}&start_date=${start}`);
              const bars=d.map(r=>[r.date,r.Open,r.High,r.Low,r.Close,r.Volume]);
              if(bars.length>20)c.bars=bars.slice(-140);
            }else{
              const id=w.fm||w.code;
              const d=await FM(`dataset=TaiwanStockPrice&data_id=${id}&start_date=${start}`);
              const bars=d.map(r=>[r.date,r.open,r.max,r.min,r.close,r.Trading_Volume]);
              if(bars.length>20){
                if(w.code==='TAIEX'){
                  const mp=new Map((c.bars||[]).map(b=>[b[0],b]));
                  for(const b of bars){if(!mp.has(b[0]))mp.set(b[0],b);}
                  c.bars=[...mp.values()].sort((a,b)=>a[0].localeCompare(b[0])).slice(-145);
                }else{
                  c.bars=bars.slice(-140);
                }
                const lastBar=bars.at(-1);
                if(!c.cross&&lastBar)c.cross={price:lastBar[4],source:'FinMind 日線收盤',time:lastBar[0]};
              }
            }
          }catch(e){}
        }
        if(w.kind==='stock'||w.kind==='etf'){
          const needInst=!c.inst?.length||String(c.inst.at(-1)?.[0]||'')<todayStr;
          if(needInst){
            try{
              const d=await FM(`dataset=TaiwanStockInstitutionalInvestorsBuySell&data_id=${w.code}&start_date=${new Date(Date.now()-25*864e5).toISOString().slice(0,10)}`);
              const by={};for(const r of d){by[r.date]=by[r.date]||{};by[r.date][r.name]=(r.buy-r.sell)/1000;}
              const inst=Object.entries(by).sort().slice(-10)
                .map(([date,v])=>[date,Math.round(v.Foreign_Investor||0),Math.round(v.Investment_Trust||0),
                  Math.round((v.Dealer_self||0)+(v.Dealer_Hedging||0))]);
              if(inst.length)c.inst=inst;
            }catch(e){}
          }
          if(!c.exDiv||String(c.exDiv.date||'')<ses.today){
            try{
              const div=await FM(`dataset=TaiwanStockDividend&data_id=${w.code}&start_date=${ses.today}`);
              const fut=div.filter(r=>r.StockExDividendTradingDate>=ses.today)
                .sort((a,b)=>a.StockExDividendTradingDate.localeCompare(b.StockExDividendTradingDate))[0];
              if(fut)c.exDiv={date:fut.StockExDividendTradingDate,
                cash:(fut.CashEarningsDistribution||0)+(fut.CashStatutorySurplus||0)||null,type:'息'};
            }catch(e){}
          }
        }
        deriveCard(w.code);
      })());
    }
    if(!state.margin||String(state.margin.date||'')<todayStr){
      jobs.push((async()=>{
        try{
          const fm=await FM(`dataset=TaiwanStockTotalMarginPurchaseShortSale&start_date=${new Date(Date.now()-21*864e5).toISOString().slice(0,10)}`);
          const money=fm.filter(r=>r.name==='MarginPurchaseMoney').sort((a,b)=>a.date.localeCompare(b.date));
          const shorts=fm.filter(r=>r.name==='ShortSale').sort((a,b)=>a.date.localeCompare(b.date));
          if(money.length&&state.margin&&(!state.margin.date||money.at(-1).date>state.margin.date)){
            state.margin.balanceYi=r2(money.at(-1).TodayBalance/1e8);
            if(money.length>1)state.margin.balanceChg1Yi=r2((money.at(-1).TodayBalance-money.at(-2).TodayBalance)/1e8);
            state.margin.date=money.at(-1).date;
            if(shorts.length)state.margin.shortLots=shorts.at(-1).TodayBalance;
            setSource('margin','融資（FinMind＋證交所估算維持率）',true,'餘額至 '+(money.at(-1)?.date||'暫缺'),{dataDate:money.at(-1)?.date});
          }
        }catch(e){}
      })());
    }
    jobs.push((async()=>{
      try{
        if(!state.foreignOi?.length||String(state.foreignOi.at(-1)?.date||'')<todayStr){
          const d=await FM(`dataset=TaiwanFuturesInstitutionalInvestors&data_id=TX&start_date=${new Date(Date.now()-21*864e5).toISOString().slice(0,10)}`);
          const rows=d.filter(r=>r.institutional_investors==='外資').sort((a,b)=>a.date.localeCompare(b.date));
          if(rows.length)state.foreignOi=rows.slice(-5).map(r=>({date:r.date,
            net:r.long_open_interest_balance_volume-r.short_open_interest_balance_volume}));
        }
        if(!state.instDetail||String(state.instDetail.date||'')<todayStr){
          const t=await FM(`dataset=TaiwanStockTotalInstitutionalInvestors&start_date=${new Date(Date.now()-21*864e5).toISOString().slice(0,10)}`);
          const by={},det={};for(const r of t){if(r.name==='total')continue;by[r.date]=(by[r.date]||0)+(r.buy-r.sell)/1e8;det[r.date]=det[r.date]||{};det[r.date][r.name]=(det[r.date][r.name]||0)+(r.buy-r.sell)/1e8;}
          const arr=Object.entries(by).sort().slice(-5).map(([date,v])=>[date,r2(v)]);
          if(arr.length){state.instTotal=arr;const ld=arr.at(-1)[0],d0=det[ld]||{};
            if(!state.instDetail||ld>state.instDetail.date||(ld===state.instDetail.date&&state.instDetail.source!=='證交所 BFI82U')){
              state.instDetail={date:ld,foreignYi:r2((d0.Foreign_Investor||0)+(d0.Foreign_Dealer_Self||0)),
                trustYi:r2(d0.Investment_Trust||0),dealerYi:r2((d0.Dealer_self||0)+(d0.Dealer_Hedging||0)),
                totalYi:arr.at(-1)[1],source:'FinMind'};
            }
          }
        }
        setSource('finmind','FinMind（歷史/法人/融資/未平倉）',true,'完整刷新成功',{primarySource:'FinMind API v4',httpStatus:200});
      }catch(e){}
    })());
  }
  if(base){
    jobs.push((async()=>{
      try{
        const j=await fetchJson(base+'/api/foreign-oi',10000);
        if(j?.date&&j.net!=null){
          const byDate=new Map((state.foreignOi||[]).filter(r=>r&&r.date&&r.net!=null).map(r=>[r.date,r]));
          if(Array.isArray(j.history)){
            for(const h of j.history){
              if(h?.date&&h.net!=null)byDate.set(h.date,{date:h.date,net:h.net});
            }
          }
          byDate.set(j.date,{date:j.date,net:j.net});
          state.foreignOi=[...byDate.values()].sort((a,b)=>String(a.date).localeCompare(String(b.date))).slice(-10);
          twFallbackOk=true;
          setSource('foreignoi','外資台指期未平倉（期交所中繼）',true,'已更新至 '+j.date,{dataDate:j.date});
        }
      }catch(e){}
    })());
    jobs.push((async()=>{
      try{
        const j=await fetchJson(base+'/api/cnn',10000);
        if(j?.found&&j.score!=null){state.cnn={...j,live:true};}
      }catch(e){}
    })());
  }
  // Official TWSE CORS-open TAIEX daily OHLC + volume backfill (eliminates skipped days)
  jobs.push((async()=>{
    try{
      const [hRes,vRes]=await Promise.allSettled([
        fetchJson('https://www.twse.com.tw/indicesReport/MI_5MINS_HIST?response=json',10000),
        fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/FMTQIK?response=json',10000),
      ]);
      const hJ=hRes.status==='fulfilled'?hRes.value:null,vJ=vRes.status==='fulfilled'?vRes.value:null;
      const parseRoc=s=>{const m=String(s||'').trim().match(/^(\d{2,3})\/(\d{2})\/(\d{2})$/);return m?`${Number(m[1])+1911}-${m[2]}-${m[3]}`:null;};
      const volMp=new Map();
      if(vJ?.stat==='OK'){for(const r of vJ.data||[]){const ds=parseRoc(r[0]);if(ds&&r[1])volMp.set(ds,num(r[1]));}}
      const txCard=state.cards['TAIEX'];
      if(txCard&&hJ?.stat==='OK'){
        twFallbackOk=true;
        const mp=new Map((txCard.bars||[]).map(b=>[b[0],b]));
        for(const r of hJ.data||[]){
          const ds=parseRoc(r[0]);if(!ds||r.length<5)continue;
          const o=num(r[1]),h=num(r[2]),l=num(r[3]),c=num(r[4]);
          if(c!=null)mp.set(ds,[ds,o??c,h??c,l??c,c,volMp.get(ds)??mp.get(ds)?.[5]??null]);
        }
        txCard.bars=[...mp.values()].sort((a,b)=>a[0].localeCompare(b[0])).slice(-145);
        deriveCard('TAIEX');
      }
    }catch(e){}
  })());
  // Official TWSE CORS-open live feeds (BFI82U, MI_MARGN selectType=ALL, MI_INDEX MS)
  jobs.push((async()=>{
    try{
      const j=await fetchJson('https://www.twse.com.tw/rwd/zh/fund/BFI82U?type=day&response=json',12000);
      if(j.stat==='OK'&&j.data?.length){
        twFallbackOk=true;
        const rawD=String(j.date||''),ds=rawD.length===8?`${rawD.slice(0,4)}-${rawD.slice(4,6)}-${rawD.slice(6,8)}`:rawD;
        const amt=p=>{const r=j.data.find(x=>String(x[0]||'').startsWith(p));return r?(num(r[3])||0)/1e8:0;};
        const foreign=r2(amt('外資及陸資')+amt('外資自營商')),trust=r2(amt('投信')),dealer=r2(amt('自營商(自行')+amt('自營商(避險'));
        const total=r2(amt('合計')||(foreign+trust+dealer));
        if(!state.instDetail||ds>=state.instDetail.date){
          state.instDetail={date:ds,foreignYi:foreign,trustYi:trust,dealerYi:dealer,totalYi:total,source:'證交所 BFI82U'};
        }
        if(!state.instTotal.length||state.instTotal.at(-1)[0]<ds)state.instTotal.push([ds,total]);
        else if(state.instTotal.at(-1)[0]===ds)state.instTotal[state.instTotal.length-1][1]=total;
      }
    }catch(e){}
  })());
  jobs.push((async()=>{
    try{
      const j=await fetchJson('https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?selectType=ALL&response=json',14000);
      if(j.stat==='OK'){
        twFallbackOk=true;
        const rawD=String(j.date||''),ds=rawD.length===8?`${rawD.slice(0,4)}-${rawD.slice(4,6)}-${rawD.slice(6,8)}`:rawD;
        const rows=(j.tables?.[0]?.data)||[];
        let balYi=null,chgYi=null,shorts=null,balK=null;
        for(const r of rows){
          const lbl=String(r[0]||'');
          if(lbl.includes('融資金額')&&r.length>=6){const p=num(r[4]),c=num(r[5]);if(c!=null){balK=c;balYi=r2(c/1e5);if(p!=null)chgYi=r2((c-p)/1e5);}}
          else if(lbl.includes('融券(交易單位)')&&r.length>=6){const sv=num(r[5]);if(sv!=null)shorts=Math.round(sv);}
        }
        if(balYi!=null&&(!state.margin||ds>=state.margin.date)){
          let maint=(ds===state.margin?.date&&state.margin?.method==='twse-exact')?state.margin.maintenancePct:null;
          const stkRows=j.tables?.[1]?.data||[];
          if(stkRows.length&&balK>0&&(maint==null||ds>state.margin?.date)){
            try{
              const cls=await fetchMiIndexShared(ds.replace(/-/g,''));
              const tbl=cls?.stat==='OK'?(cls.tables||[]).find(t=>t.data?.length>500):null;
              if(tbl){
                const px=new Map();for(const r of tbl.data){const c=num(r[8]);if(r[0]&&c!=null)px.set(String(r[0]).trim(),c);}
                let totMv=0;
                for(const r of stkRows){const p=px.get(String(r[0]||'').trim()),lots=num(r[6]);if(p&&lots>0)totMv+=lots*1000*p;}
                if(totMv>0)maint=r2(totMv/(balK*1000)*100);
              }
            }catch(e){}
          }
          state.margin={date:ds,balanceYi:balYi,balanceChg1Yi:chgYi,shortLots:shorts??state.margin?.shortLots,maintenancePct:maint,method:maint!=null?'twse-exact':null};
          setSource('margin','融資與維持率（證交所 MI_MARGN 實算）',true,'餘額至 '+ds+(maint!=null?'（維持率 '+maint+'%）':''),{dataDate:ds});
        }
      }
    }catch(e){}
  })());
  jobs.push((async()=>{
    try{
      const j=await fetchJson('https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=MS&response=json',12000);
      if(j.stat==='OK'&&j.tables?.length){
        twFallbackOk=true;
        const ms=j.tables.filter(t=>t.data?.length&&(String(t.title||'').includes('大盤統計資訊')||String(t.title||'').includes('漲跌證券數合計')))
          .map(t=>({title:t.title,fields:t.fields||[],data:t.data}));
        if(ms.length)state.marketStats=ms;
      }
    }catch(e){}
  })());
  jobs.push((async()=>{
    try{
      const j=await fetchJson('https://www.twse.com.tw/rwd/zh/fund/MI_QFIIS?selectType=ALLBUT0999&response=json',12000);
      if(j.stat==='OK'&&j.data?.length){
        twFallbackOk=true;
        const mp=new Map();for(const r of j.data){const c=String(r[0]||'').trim(),p=num(r[7]);if(c&&p!=null)mp.set(c,r2(p));}
        for(const [code,ch] of Object.entries(state.chip||{})){if(mp.has(code))ch.foreignHoldPct=mp.get(code);}
        for(const list of [state.sector?.official||[],state.sector?.thematic||[]]){
          for(const sec of list)for(const con of sec.constituents||[]){if(mp.has(con.code))con.foreignHoldPct=mp.get(con.code);}
        }
      }
    }catch(e){}
  })());
  jobs.push((async()=>{
    try{
      const j=await fetchJson('https://www.twse.com.tw/rwd/zh/exRight/TWT48U?response=json',10000);
      if(j.stat==='OK'){
        twFallbackOk=true;
        const exMp=new Map();
        for(const r of j.data||[]){
          const m=String(r[0]||'').trim().match(/(\d{2,3})年(\d{2})月(\d{2})日/);if(!m)continue;
          const ds=`${Number(m[1])+1911}-${m[2]}-${m[3]}`;if(ds<todayStr)continue;
          const code=String(r[1]||'').trim();if(!code)continue;
          if(!exMp.has(code)||ds<exMp.get(code).date)exMp.set(code,{date:ds,cash:num(r[7]),type:String(r[3]||'息').trim()||'息'});
        }
        for(const w of state.watch){
          const c=state.cards[w.code];if(!c)continue;
          if(c.exDiv&&String(c.exDiv.date||'')<todayStr)c.exDiv=null;
          if(exMp.has(w.code))c.exDiv=exMp.get(w.code);
        }
      }
    }catch(e){}
  })());
  if(base){
    jobs.push((async()=>{
      try{
        const etfCodes=state.watch.filter(w=>w.kind==='etf').map(w=>w.code);
        if(!etfCodes.length)return;
        const j=await fetchJson(`${base}/api/etf-detail?codes=${encodeURIComponent(etfCodes.join(','))}`,14000);
        if(j?.map){
          for(const [code,nd] of Object.entries(j.map)){
            const old=state.etfDetail[code]||{};
            const merged={...old};
            for(const [k,v] of Object.entries(nd)){
              if(k==='nextExDate')merged[k]=v;
              else if(v!=null&&(!Array.isArray(v)||v.length))merged[k]=v;
            }
            if(merged.nextExDate&&merged.nextExDate<todayStr)merged.nextExDate=null;
            state.etfDetail[code]=merged;
          }
          setSource('etfdetail','ETF 成分與主動式加減碼（中繼）',true,'即時同步 '+Object.keys(j.map).length+' 檔');
        }
      }catch(e){}
    })());
    jobs.push((async()=>{
      try{
        const nCodes=state.watch.filter(w=>/^\d/.test(w.code)).map(w=>w.code);
        if(!nCodes.length)return;
        const j=await fetchJson(`${base}/api/watch-news?codes=${encodeURIComponent(nCodes.join(','))}`,12000);
        if(j?.map){
          for(const [code,items] of Object.entries(j.map)){if(state.cards[code]&&items?.length)state.cards[code].news=items;}
          setSource('watchnews','自選新聞（鉅亨網中繼）',true,'已更新 '+Object.keys(j.map).length+' 檔');
        }
      }catch(e){}
    })());
    jobs.push((async()=>{
      const needBars=state.watch.filter(w=>{
        if(w.kind==='futures'||w.code==='TPEX'||w.code==='TAIEX')return false;
        const c=state.cards[w.code];if(!c)return false;
        return !c.bars||c.bars.length<30||(!fmOk&&String(c.bars.at(-1)?.[0]||'')<todayStr);
      });
      if(!needBars.length)return;
      await Promise.allSettled(needBars.map(async w=>{
        const c=state.cards[w.code];if(!c)return;
        try{
          const j=await fetchJson(`${base}/api/daily-bars?code=${encodeURIComponent(w.code)}&tv=${encodeURIComponent(w.tv||'')}`,10000);
          if(j?.bars?.length>20){
            twFallbackOk=true;
            const mp=new Map((c.bars||[]).map(b=>[b[0],b]));
            for(const b of j.bars){if(b?.[0]&&b[4]!=null)mp.set(b[0],b);}
            c.bars=[...mp.values()].sort((a,b)=>a[0].localeCompare(b[0])).slice(-145);
            deriveCard(w.code);
          }
        }catch(e){}
      }));
    })());
  }
  await Promise.allSettled(jobs);
  if(!fmOk){
    const fbLabel='證交所公開端點'+(base?' + Cloudflare Worker':'');
    setSource('finmind','FinMind 公開額度',twFallbackOk?'degraded':'error',
      `${fmErr||'不可用'}，${twFallbackOk?'已成功切換替代來源刷新':'主來源與替代來源皆失敗'}`,
      {primarySource:'FinMind API v4',fallbackSource:fbLabel,httpStatus:fmHttpStatus,
        fallbackSuccessAt:twFallbackOk?Date.now():null,effectiveData:twFallbackOk,error:fmErr});
  }
  state.lastFullAt=Date.now();
  renderRisk();renderCards();renderSector();renderCompare();renderEtfCompare();renderVerify();renderWatchNews();
  $('#full-refresh').disabled=false;$('#full-refresh').textContent='完整刷新';
  fullInFlight=false;
  // slow background: TDCC big holder (10MB) + cross-check + sector T86/MI_INDEX incremental refresh
  refreshTdcc();crossCheck();refreshSectorLive().catch(()=>{});
}
async function refreshTdcc(){
  const snapDate=normDateStr(SNAP.tdccDate||state.watch.map(w=>state.cards[w.code]?.bigHolder?.date).find(Boolean)||'');
  if(snapDate){
    const ageDays=(Date.parse(latestRefDate()+'T00:00:00Z')-Date.parse(snapDate+'T00:00:00Z'))/864e5;
    if(Number.isFinite(ageDays)&&ageDays<6){
      setSource('tdcc','集保千張大戶（TDCC）',true,`快照已最新 ${snapDate}（距今 ${Math.max(0,Math.round(ageDays))} 天，略過 10MB 下載）`,{dataDate:snapDate});
      return;
    }
  }
  try{
    const d=await fetchJson('https://openapi.tdcc.com.tw/v1/opendata/1-5',60000);
    state.tdcc=d;
    const lvl15=new Map();
    for(const x of d){
      if(x['持股分級']==='15'){
        const code=String(x['證券代號']||'').trim();
        if(code)lvl15.set(code,x);
      }
    }
    for(const w of state.watch){
      const r=lvl15.get(w.code);
      if(r&&state.cards[w.code]){state.cards[w.code].bigHolder={pct:num(r['占集保庫存數比例%']),date:r['資料日期']||r['\ufeff資料日期']};
        deriveCard(w.code);}
    }
    const tdDate=d[0]?.['資料日期']||d[0]?.['\ufeff資料日期']||'';
    setSource('tdcc','集保千張大戶（TDCC）',true,'資料日期 '+tdDate,{dataDate:normDateStr(tdDate)});
    renderCards();
  }catch(e){setSource('tdcc','集保千張大戶（TDCC）',false,'失敗：'+e.message+'（顯示快照）');}
}
/* ---------- add / manage watchlist ---------- */
async function loadDirectory(){
  if(state.directory)return state.directory;
  if(Array.isArray(SNAP.directory)&&SNAP.directory.length){
    state.directory=SNAP.directory.map(([code,name,type])=>({code,name,type:type||'twse',industry:''}));
    return state.directory;
  }
  const d=await FM('dataset=TaiwanStockInfo');
  const byCode=new Map();
  for(const r of d){
    const cur=byCode.get(r.stock_id);
    if(!cur||r.date>cur.date)byCode.set(r.stock_id,r);
  }
  state.directory=[...byCode.values()].map(r=>({code:r.stock_id,name:r.stock_name,
    type:r.type,industry:r.industry_category}));
  return state.directory;
}
function openAdd(){
  $('#drawer').innerHTML=`<div class="modal" role="dialog" aria-modal="true" aria-label="新增股票">
    <div class="panel">
      <div style="display:flex;justify-content:space-between;align-items:start">
        <h2 style="margin:0">＋ 新增股票</h2>
        <button class="btn" data-close aria-label="關閉新增股票">✕ 關閉</button></div>
      <p class="small dim">搜尋台股代號或中文名稱（上市/上櫃/ETF），或輸入美股代號（如 NVDA）。清單保存在你自己的瀏覽器。</p>
      <input type="search" id="add-search" placeholder="例：台積電、2330、NVDA" style="width:100%" aria-label="搜尋股票">
      <div id="add-results"><p class="dim small">載入股票目錄中…</p></div>
    </div></div>`;
  $('#drawer [data-close]').onclick=()=>{$('#drawer').innerHTML='';};
  const input=$('#add-search');input.focus();
  loadDirectory().then(dir=>{
    const render=q=>{
      q=q.trim();const box=$('#add-results');if(!box)return;
      if(!q){box.innerHTML='<p class="dim small">輸入關鍵字開始搜尋</p>';return;}
      const qU=q.toUpperCase();
      const hits=dir.filter(r=>r.code.includes(qU)||r.name.includes(q))
        .sort((a,b)=>((b.code===qU)-(a.code===qU))||((b.code.startsWith(qU))-(a.code.startsWith(qU)))||(a.code.length-b.code.length))
        .slice(0,20);
      const isUs=/^[A-Za-z]{1,5}$/.test(q)&&!hits.length;
      box.innerHTML=(hits.map(r=>{
        const exists=state.watch.some(w=>w.code===r.code);
        const night=NIGHT_MAP[r.code];
        return `<div class="searchres"><span><b>${esc(r.code)}</b> ${esc(r.name)}
          <span class="tiny dim">${r.type==='tpex'?'上櫃':'上市'}・${esc(r.industry||'')}</span>
          ${night?`<span class="pill" style="background:var(--night);color:var(--gold)">夜盤 ${night.fut}</span>`:''}</span>
          <button class="btn" data-add="${esc(r.code)}" ${exists?'disabled':''}>${exists?'已在清單':'加入'}</button></div>`;
      }).join('')||'')+(isUs?`<div class="searchres"><span><b>${esc(q.toUpperCase())}</b> 美股
        <span class="tiny dim">法人/大戶/除息不適用</span></span>
        <button class="btn" data-addus="${esc(q.toUpperCase())}">加入</button></div>`:'')
        ||'<p class="dim small">查無此股票</p>';
      $$('#add-results [data-add]').forEach(b=>b.onclick=()=>{
        const r=dir.find(x=>x.code===b.dataset.add);if(r)addStock(r);});
      $$('#add-results [data-addus]').forEach(b=>b.onclick=()=>addUsStock(b.dataset.addus));
    };
    input.oninput=()=>render(input.value);
    render('');
  }).catch(e=>{$('#add-results').innerHTML='<p class="dim small">股票目錄載入失敗：'+esc(e.message)+'</p>';});
}
async function addStock(r){
  const isEtf=(SNAP.etfCodes||[]).includes(r.code)||/^00\d{3,4}[A-Z]?$/.test(r.code);
  const w={code:r.code,name:r.name,kind:isEtf?'etf':'stock',
    tv:(r.type==='tpex'?'TPEX:':'TWSE:')+r.code,dec:r.code.startsWith('00')?2:1};
  state.watch.push(w);saveWatch();
  const liveInst=state.allInstLive?.map?.[w.code]?[[state.allInstLive.date,...state.allInstLive.map[w.code]]]:[];
  const snapInst=liveInst.length?liveInst:(SNAP.allInst?.map?.[w.code]?[[SNAP.allInst.date,...SNAP.allInst.map[w.code]]]:[]);
  const rawSnapNav=isEtf?(SNAP.allEtfNav?.[w.code]||null):null;
  const snapNav=rawSnapNav?{...rawSnapNav,fromRelay:Boolean(rawSnapNav.fromRelay),source:rawSnapNav.source||'證交所 MIS（快照）'}:null;
  const tdccHit=Array.isArray(state.tdcc)?state.tdcc.find(x=>String(x['證券代號']).trim()===w.code&&x['持股分級']==='15'):null;
  const bigHolder=tdccHit?{pct:num(tdccHit['占集保庫存數比例%']),date:tdccHit['資料日期']||tdccHit['\ufeff資料日期']}:null;
  state.cards[w.code]={watch:w,bars:[],quote:null,futQuote:null,inst:snapInst,news:[],
    bigHolder,exDiv:null,etfNav:snapNav,quoteAt:null,marketTimestamp:null,fetchedAt:null,quoteSource:null,error:'載入中…',cross:null,freshnessStatus:'UNAVAILABLE',freshnessReason:'載入中'};
  deriveCard(w.code);renderCards();
  $('#drawer').innerHTML='';
  toast(NIGHT_MAP[w.code]
    ?`已加入 ${w.code} ${w.name}，有期貨夜盤（${NIGHT_MAP[w.code].label} ${NIGHT_MAP[w.code].fut}），卡片可切換夜盤`
    :`已加入 ${w.code} ${w.name}，無期貨夜盤，卡片不顯示夜盤切換`);
  await refreshQuotes(true);await refreshFull();
}
async function addUsStock(code){
  for(const ex of ['NASDAQ','NYSE','AMEX']){
    try{
      const q=await tvQuote(`${ex}:${code}`);
      if(q&&q.close!=null){
        const w={code,name:q.description||code,kind:'us',tv:`${ex}:${code}`,dec:2};
        state.watch.push(w);saveWatch();
        const mktTs=q.update_time?q.update_time*1000:null;
        state.cards[code]={watch:w,bars:[],quote:q,futQuote:null,inst:[],news:[],
          bigHolder:null,exDiv:null,etfNav:null,quoteAt:mktTs,marketTimestamp:mktTs,fetchedAt:Date.now(),
          quoteSource:'TradingView',error:null,cross:null,freshnessStatus:'RECENT',freshnessReason:''};
        deriveCard(code);renderCards();$('#drawer').innerHTML='';
        toast(`已加入美股 ${code}`);
        await refreshFull();return;
      }
    }catch(e){}
  }
  toast('查無此美股代號（NASDAQ/NYSE/AMEX 皆無報價）');
}
function toast(msg,undoFn){
  const t=$('#toast');
  t.innerHTML=`<div class="toast" role="status"><span>${esc(msg)}</span>
    ${undoFn?'<button id="toast-undo">復原</button>':''}
    <button id="toast-close" aria-label="關閉提示">✕</button></div>`;
  $('#toast-close').onclick=()=>{t.innerHTML='';};
  if(undoFn)$('#toast-undo').onclick=()=>{undoFn();t.innerHTML='';};
  setTimeout(()=>{if(t.innerHTML)t.innerHTML='';},8000);
}
/* ---------- wiring ---------- */
const PORTFOLIO_KEY=CFG.portfolioStorageKey||'tw-stock-portfolio-v1';
function loadPortfolio(){
  try{const saved=localStorage.getItem(PORTFOLIO_KEY);if(saved)return JSON.parse(saved);}catch(e){}
  return CFG.defaultPortfolio?structuredClone(CFG.defaultPortfolio):{holdings:[],cash:null,targetExposurePct:[75,85]};
}
let portfolio=loadPortfolio();
function savePortfolio(){try{localStorage.setItem(PORTFOLIO_KEY,JSON.stringify(portfolio));}catch(e){}}
function renderPortfolio(){
  const root=$('#portfolio-body');if(!root)return;
  const holdings=Array.isArray(portfolio.holdings)?portfolio.holdings:[];
  const priceMap={},nameMap={},kindMap={},etfDetails={};
  for(const w of DEFAULT_WATCH){nameMap[w.code]=w.name;kindMap[w.code]=w.kind;}
  for(const [code,c] of Object.entries(state.cards)){
    nameMap[code]=c.watch.name;kindMap[code]=c.watch.kind;
    if(c.price!=null)priceMap[code]=c.price;
  }
  for(const code of new Set(holdings.map(h=>h.code))){
    const fd=state.etfDetail?.[code]||SNAP.etf?.[code];
    if(fd){etfDetails[code]=fd;kindMap[code]='etf';}
    else if(/^00\d{3,4}[A-Z]?$/.test(code))kindMap[code]=kindMap[code]||'etf';
  }
  const exp=FC.computePortfolioExposure({
    holdings,cash:portfolio.cash,priceMap,nameMap,etfDetails,kindMap,
  });
  const target=portfolio.targetExposurePct||[75,85];
  const pct=exp.longExposurePctOfAsset;
  const partialEtfs=exp.etfCoverages.filter(e=>e.partial);
  const hasLevOrHedge=Math.abs((exp.netDeltaExposure??exp.longMarketValue)-exp.longMarketValue)>1;
  const useNetFee=Boolean(portfolio.netFeeTax);
  const feeDisc=Number.isFinite(Number(portfolio.feeDiscount))&&Number(portfolio.feeDiscount)>0?Number(portfolio.feeDiscount):0.28;
  const calcRowPnl=h=>{
    if(!useNetFee||h.cost==null||h.price==null||!h.shares)return {pnl:h.pnl,pnlPct:h.pnlPct,val:h.value};
    const isEtf=kindMap[h.code]==='etf'||/^00\d{3,4}[A-Z]?$/.test(h.code);
    const taxRate=isEtf?0.001:0.003;
    const rawBuy=h.shares*h.cost,rawSell=h.shares*h.price;
    const buyFee=Math.floor(rawBuy*0.001425*feeDisc),sellFee=Math.floor(rawSell*0.001425*feeDisc),sellTax=Math.floor(rawSell*taxRate);
    const buyCost=Math.round(rawBuy)+buyFee,netVal=Math.round(rawSell)-sellFee-sellTax;
    const pnl=netVal-buyCost;
    return {pnl,pnlPct:buyCost>0?(pnl/buyCost)*100:null,val:netVal};
  };
  const dispRows=exp.rows.map(h=>({...h,...calcRowPnl(h)}));
  const dispTotalPnl=useNetFee?(dispRows.some(r=>r.pnl!=null)?dispRows.reduce((s,r)=>s+(r.pnl??0),0):null):exp.totalPnl;
  const dispTotalCost=useNetFee?dispRows.reduce((s,r)=>s+(r.cost!=null&&r.shares?Math.round(r.shares*r.cost)+Math.floor(r.shares*r.cost*0.001425*feeDisc):0),0):0;
  const dispTotalPnlPct=useNetFee?(dispTotalCost>0&&dispTotalPnl!=null?(dispTotalPnl/dispTotalCost)*100:null):exp.totalPnlPct;
  root.innerHTML=`<div class="portfolio-summary">
      <span>總資產 <b class="num">${fmt(exp.totalAsset,0)}</b> 元</span>
      <span>多頭帳面市值 <b class="num">${fmt(exp.longMarketValue,0)}</b> 元（1x 水位 <b>${fmt(pct,1)}%</b>，目標 ${target[0]}–${target[1]}%）</span>
      ${hasLevOrHedge?`<span>實質 Delta 曝險 <b class="num">${fmt(exp.grossLongDeltaValue,0)}</b> 元（淨 Delta <b class="num">${fmt(exp.netDeltaExposure,0)}</b> 元・<b>${fmt(exp.netDeltaPctOfAsset,1)}%</b>）</span>`:''}
      <span>避險市值 <b class="num">${fmt(exp.hedgeMarketValue,0)}</b> 元（不計入多頭分母）</span>
      <span>可用現金 <b class="num">${fmt(exp.cashValue,0)}</b> 元（${fmt(exp.totalAsset?exp.cashValue/exp.totalAsset*100:0,1)}%）</span>
      <span>未實現損益${useNetFee?'(淨額)':''} <b class="num ${dirClass(dispTotalPnl)}">${dispTotalPnl!=null?`${signed(dispTotalPnl,0)} 元（${signed(dispTotalPnlPct,2)}%）`:'—'}</b></span>
      ${exp.penetrationCoveragePct!=null?`<span>穿透覆蓋率 <b class="num">${fmt(exp.penetrationCoveragePct,1)}%</b>${exp.unclassifiedExposureValue>0?`（未分類 ${fmt(exp.unclassifiedExposurePct,1)}%）`:''}</span>`:''}
      <span class="pill">${pct<target[0]?'低於目標水位':pct>target[1]?'高於目標水位':'符合目標水位'}</span>
    </div>
    <div class="toolbar">
      <button class="btn primary" data-portfolio-action="add">＋ 新增持股</button>
      <button class="btn" data-portfolio-action="cash">設定可用現金</button>
      <button class="btn ${useNetFee?'primary':''}" data-portfolio-action="toggle-fee" aria-pressed="${useNetFee}" title="扣除台股買賣手續費（0.1425%×折數）與賣出證交稅（ETF 0.1% / 個股 0.3%），對齊券商 APP 帳面損益">${useNetFee?`✓ 已扣稅費（${fmt(feeDisc*10,1)}折）`:'扣除券商稅費'}</button>
      ${useNetFee?`<button class="btn" data-portfolio-action="fee-disc">手續費折數</button>`:''}
      <button class="btn" data-portfolio-action="export">匯出 JSON</button>
      <button class="btn" data-portfolio-action="import">匯入 JSON</button>
      <button class="btn" data-portfolio-action="clear">清空持股</button>
      <input id="portfolio-file" type="file" accept="application/json" hidden>
    </div>
    <div class="tscroll"><table class="tbl"><thead><tr><th>代號 中文名稱</th><th>股數</th><th>成本價</th><th>現價</th><th>${useNetFee?'淨現值':'市值'}</th><th>未實現損益${useNetFee?'（含稅費）':''}</th><th>性質 / 保本線</th><th>操作</th></tr></thead>
    <tbody>${dispRows.map(h=>`<tr><td><b>${esc(h.code)}</b> ${esc(h.dispName)}</td><td class="num">${fmt(h.shares,0)}</td>
      <td class="num">${h.cost!=null?fmt(h.cost,2):'—'}</td><td class="num">${fmt(h.price,2)}</td><td class="num">${fmt(h.val,0)}</td>
      <td class="num ${dirClass(h.pnl)}">${h.pnl!=null?`${signed(h.pnl,0)}（${signed(h.pnlPct,2)}%）`:'—'}</td>
      <td>${h.hedge?'<span class="pill" style="background:rgba(245,179,1,.25)">避險單</span>':'多頭'}${h.breakeven!=null?` · 保本 ${fmt(h.breakeven,2)}（${h.price!=null?(h.price>=h.breakeven?'高於保本線':'跌破保本線'):'—'}）`:''}</td>
      <td><button class="btn" data-portfolio-action="edit" data-index="${h.i}">編輯</button> <button class="btn" data-portfolio-action="delete" data-index="${h.i}">刪除</button></td></tr>`).join('')||'<tr><td colspan="8" class="dim">尚無持股（資料僅存本機瀏覽器）</td></tr>'}</tbody></table></div>
    <h3>多頭持股穿透合併曝險（${exp.longRows.map(h=>h.code).join('＋')||'無'}；分母為多頭市值 ${fmt(exp.longMarketValue,0)} 元）</h3>
    <div class="tscroll"><table class="tbl"><thead><tr><th>穿透標的</th><th>估算曝險市值（元）</th><th>佔多頭市值比</th><th>來源</th></tr></thead>
    <tbody>${exp.exposures.slice(0,12).map(x=>`<tr><td><b>${esc(x.code)}</b> ${esc(x.name)}</td><td class="num">${fmt(x.value,0)}</td><td class="num">${fmt(x.pctOfLong,1)}%</td><td class="tiny dim">${esc(x.sources.join('＋'))}</td></tr>`).join('')||'<tr><td colspan="4" class="dim">無多頭部位可穿透</td></tr>'}
    ${exp.unclassifiedExposureValue>0?`<tr><td><b>UNCLASSIFIED</b> 未分類／未涵蓋成分曝險</td><td class="num">${fmt(exp.unclassifiedExposureValue,0)}</td><td class="num">${fmt(exp.unclassifiedExposurePct,1)}%</td><td class="tiny dim">ETF 部分或缺少成分權重</td></tr>`:''}</tbody></table></div>
    ${partialEtfs.length?`<p class="small" style="color:#d97706"><b>⚠ 非完整成分提示：</b>${partialEtfs.map(e=>`${esc(e.code)} ${esc(e.name)} 僅取得 ${e.missing?'0 檔（缺少成分資料）':`前 ${e.componentCount} 檔（權重合計 ${fmt(e.weightSumPct,1)}%）`}`).join('；')}；未涵蓋權重已列為未分類曝險。</p>`:''}
    ${exp.hedgeRows.length?`<p class="small"><b>避險部位分開列示（市值 ${fmt(exp.hedgeMarketValue,0)} 元）：</b>${exp.hedgeRows.map(h=>`${esc(h.code)} ${esc(h.dispName)} ${fmt(h.shares,0)} 股 @ ${fmt(h.cost,2)}，市值 ${fmt(h.value,0)} 元${h.breakeven!=null?`，移動保本線 ${fmt(h.breakeven,2)}`:''}`).join('；')}</p>`:''}
    <p class="tiny dim">僅供資金水位與集中度控管參考，不提供自動下單；資料只存於本機瀏覽器 localStorage。</p>`;
}
function renderAll(){renderRisk();renderCards();renderSector();renderCompare();renderEtfCompare();renderVerify();renderPortfolio();}
function init(){
  document.documentElement.style.setProperty('--up',state.colorMode==='tw'?'#d92d20':'#079455');
  initCardsFromSnap();
  const snapMeta=SNAP.sourceMeta||{};
  const snapFailed=Object.values(snapMeta).filter(m=>m&&m.status==='error').map(m=>m.source);
  const snapStart=SNAP.builtAt?stampOf(Date.parse(SNAP.builtAt)):'暫缺';
  const snapEnd=SNAP.buildCompletedAt?stampOf(Date.parse(SNAP.buildCompletedAt)):null;
  const snapStatus=SNAP.buildStatus==='in_progress'||!snapEnd?'error':(snapFailed.length?'degraded':'ok');
  const snapDetail=snapEnd
    ?`開始 ${snapStart} / 完成 ${snapEnd}${snapFailed.length?`・${snapFailed.length} 項失敗保留舊資料（${snapFailed.slice(0,3).join('、')}）`:''}`
    :`開始 ${snapStart}・建置未完成（保留舊快照）`;
  setSource('snap','建置快照（板塊/ETF成分/淨值/集保）',snapStatus,snapDetail,{
    fetchedAt:SNAP.buildCompletedAt||SNAP.builtAt,
    lastSuccessAt:SNAP.buildCompletedAt||SNAP.builtAt,
    dataDate:FC.normalizeDataDate(SNAP.buildCompletedAt||SNAP.builtAt),
  });
  setSource('etfnav','ETF 預估淨值（證交所 MIS）',Boolean(proxyBase())?'ok':(SNAP.allEtfNav?'degraded':'unavailable'),
    proxyBase()?'連線即時中繼中…':'顯示快照淨值並標時間',{
      fallbackSource:proxyBase()?null:'建置快照',
      fetchedAt:SNAP.buildCompletedAt||SNAP.builtAt,
    });
  renderAll();
  renderWatchNews();
  if(SNAP.flash?.jin||SNAP.flash?.fj){
    const {jinItems,fjItems}=normalizeFlashLists(SNAP.flash);
    buildFlash(jinItems,fjItems);
    renderFlash('快照 '+(SNAP.flash.at||'')+(proxyBase()?'，背景抓即時更新中':''));
    if(!proxyBase()&&fjItems.length)translateFjItems(fjItems,jinItems);
    if(proxyBase())enrichFlashSentiment();
  }
  // events (delegation)
  document.addEventListener('click',async e=>{
    const trBtn=e.target.closest('.tr-btn');
    if(trBtn){
      const key=trBtn.dataset.trKey||'',orig=trBtn.dataset.trOrig||'';
      if(!key||!orig)return;
      if(transCache.has(key)){
        if(flashShowOrig.has(key))flashShowOrig.delete(key);else flashShowOrig.add(key);
        renderFlash();
        return;
      }
      if(flashTranslating.has(key))return;
      flashTranslating.add(key);flashTrErr.delete(key);renderFlash();
      const res=await translateTitle(orig,{force:true});
      flashTranslating.delete(key);
      if(res.ok&&res.text){
        flashShowOrig.delete(key);
        if(state.flash?.items){
          for(const it of state.flash.items){
            if(it.originalTitle&&normTransKey(it.originalTitle)===key)it.title=res.text;
            for(const r of it.related||[]){
              if(r.originalTitle&&normTransKey(r.originalTitle)===key)r.title=res.text;
            }
          }
        }
      }else{
        flashTrErr.set(key,res.error||'翻譯失敗，請稍後重試');
      }
      renderFlash();
      return;
    }
    const pa=e.target.closest('[data-portfolio-action]');
    if(pa){const action=pa.dataset.portfolioAction,index=Number(pa.dataset.index);
      if(action==='add'||action==='edit'){
        const old=action==='edit'?portfolio.holdings[index]:{};const code=prompt('輸入標的代號（如 0050）',old?.code||'');if(!code)return;
        const shares=prompt('持有股數',old?.shares??'');if(shares==null)return;
        const cost=prompt('平均成本價（選填）',old?.cost??'');
        const hedge=confirm('是否為避險單（如反1，不併入多頭穿透曝險）？');
        const breakeven=prompt('移動保本線（選填）',old?.breakeven??'');
        const item={...old,code:code.trim().toUpperCase(),shares:num(shares),cost:num(cost),hedge,breakeven:num(breakeven)};
        if(action==='edit')portfolio.holdings[index]=item;else portfolio.holdings.push(item);
        savePortfolio();renderPortfolio();
      }else if(action==='delete'){portfolio.holdings.splice(index,1);savePortfolio();renderPortfolio();}
      else if(action==='cash'){const cash=prompt('輸入可用彈性現金（元）',portfolio.cash??'');if(cash!=null){portfolio.cash=num(cash);savePortfolio();renderPortfolio();}}
      else if(action==='toggle-fee'){portfolio.netFeeTax=!portfolio.netFeeTax;if(!portfolio.feeDiscount)portfolio.feeDiscount=0.28;savePortfolio();renderPortfolio();}
      else if(action==='fee-disc'){const d=prompt('輸入券商手續費折數（例如國泰 2.8 折輸入 2.8；不打折輸入 10）',String(Math.round((portfolio.feeDiscount??0.28)*100)/10));if(d!=null){const v=num(d);if(v!=null&&v>0&&v<=10){portfolio.feeDiscount=v/10;savePortfolio();renderPortfolio();}}}
      else if(action==='clear'&&confirm('確定清空所有持股與現金紀錄？')){portfolio={holdings:[],cash:null,targetExposurePct:[75,85]};savePortfolio();renderPortfolio();}
      else if(action==='export'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(portfolio,null,2)],{type:'application/json'}));a.download='portfolio.json';a.click();URL.revokeObjectURL(a.href);}
      else if(action==='import')$('#portfolio-file').click();
      return;
    }
    const flip=e.target.closest('[data-flip]');
    if(flip){const code=flip.dataset.flip;
      state.flipped.has(code)?state.flipped.delete(code):state.flipped.add(code);
      renderCards();return;}
    const det=e.target.closest('[data-detail]');
    if(det){openDetail(det.dataset.detail);return;}
    const del=e.target.closest('[data-del]');
    if(del){const code=del.dataset.del;const idx=state.watch.findIndex(w=>w.code===code);
      const removed=state.watch[idx];
      state.watch.splice(idx,1);saveWatch();renderCards();renderCompare();
      toast(`已刪除 ${code} ${removed.name}`,()=>{
        state.watch.splice(idx,0,removed);saveWatch();renderCards();renderCompare();});
      return;}
    const up=e.target.closest('[data-up]'),down=e.target.closest('[data-down]');
    if(up||down){const code=(up||down).dataset.up||(up||down).dataset.down;
      const i=state.watch.findIndex(w=>w.code===code);const j=up?i-1:i+1;
      if(j>=0&&j<state.watch.length){[state.watch[i],state.watch[j]]=[state.watch[j],state.watch[i]];
        saveWatch();renderCards();}
      return;}
    const ren=e.target.closest('[data-rename]');
    if(ren){const w=state.watch.find(x=>x.code===ren.dataset.rename);
      $('#drawer').innerHTML=`<div class="modal" role="dialog" aria-modal="true" aria-label="改名">
        <div class="panel"><h2 style="margin-top:0">${esc(w.code)} 顯示名稱</h2>
        <input type="text" id="rename-input" value="${esc(w.name)}" style="width:100%" aria-label="顯示名稱">
        <div style="display:flex;gap:8px;margin-top:14px">
          <button class="btn primary" id="rename-save">儲存</button>
          <button class="btn" data-close>取消</button></div></div></div>`;
      $('#drawer [data-close]').onclick=()=>{$('#drawer').innerHTML='';};
      $('#rename-save').onclick=()=>{const v=$('#rename-input').value.trim();
        if(v){w.name=v;saveWatch();renderCards();}$('#drawer').innerHTML='';};
      $('#rename-input').focus();
      return;}
    if(e.target.closest('[data-close]')||e.target.classList.contains('drawer')||e.target.classList.contains('modal')){
      if(detailChartCleanup){detailChartCleanup();detailChartCleanup=null;}
      $('#drawer').innerHTML='';return;
    }
  });
  $('#allnight').onclick=()=>{
    const flippable=state.watch.filter(isFlippable);
    const allNight=flippable.length&&flippable.every(w=>state.flipped.has(w.code));
    state.flipped=allNight?new Set():new Set(flippable.map(w=>w.code));
    renderCards();refreshQuotes(true);
  };
  $('#interval').onchange=e=>{state.intervalSec=Number(e.target.value);restartTimer();};
  $('#refresh-now').onclick=()=>{refreshQuotes(true);refreshFlash();};
  $('#full-refresh').onclick=()=>{refreshFull();refreshFlash();};
  $('#add-stock').onclick=openAdd;
  $('#edit-mode').onclick=()=>{state.editMode=!state.editMode;
    $('#edit-mode').textContent=state.editMode?'完成編輯':'編輯清單';renderCards();};
  $('#restore-default').onclick=()=>{
    const prev=state.watch;
    state.watch=DEFAULT_WATCH.map(w=>({...w}));saveWatch();
    for(const w of state.watch)if(!state.cards[w.code]){
      const s=SNAP.cards[w.code]||{};
      state.cards[w.code]={watch:w,bars:s.bars||[],quote:s.quote||null,futQuote:s.futQuote||null,
        inst:s.inst||[],news:s.news||[],bigHolder:s.bigHolder||null,exDiv:s.exDiv||null,
        etfNav:s.etfNav||null,quoteAt:s.quote?.update_time?s.quote.update_time*1000:null,
        quoteSource:'快照',error:null,cross:null};deriveCard(w.code);}
    renderCards();renderCompare();
    toast('已還原預設 18 檔',()=>{state.watch=prev;saveWatch();renderCards();renderCompare();});
  };
  $('#sort').onchange=e=>{state.sort=e.target.value;renderCards();};
  const applyLayoutPrefs=()=>{
    const g=$('#cardgrid'),cols=state.gridCols||'auto',sc=state.cardScale||'1';
    if(cols==='auto'){g.style.removeProperty('--grid-cols');g.style.removeProperty('--grid-cols-sm');}
    else{const n=Number(cols);g.style.setProperty('--grid-cols',String(n));g.style.setProperty('--grid-cols-sm',String(Math.min(n,2)));}
    g.style.setProperty('--card-scale',String(sc));
    if($('#grid-cols'))$('#grid-cols').value=cols;
    if($('#card-scale'))$('#card-scale').value=sc;
  };
  applyLayoutPrefs();
  $('#grid-cols').onchange=e=>{state.gridCols=e.target.value;savePrefs();applyLayoutPrefs();};
  $('#card-scale').onchange=e=>{state.cardScale=e.target.value;savePrefs();applyLayoutPrefs();};
  let dragCode=null;
  $('#cardgrid').addEventListener('dragstart',e=>{
    const sc=e.target.closest('.flip-scene[data-card]');if(!sc)return;
    dragCode=sc.dataset.card;sc.classList.add('dragging');
    e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',dragCode);
  });
  $('#cardgrid').addEventListener('dragend',()=>{
    dragCode=null;$$('.flip-scene').forEach(x=>x.classList.remove('dragging','drag-over'));
  });
  $('#cardgrid').addEventListener('dragover',e=>{
    const sc=e.target.closest('.flip-scene[data-card]');
    if(!sc||!dragCode||sc.dataset.card===dragCode)return;
    e.preventDefault();sc.classList.add('drag-over');
  });
  $('#cardgrid').addEventListener('dragleave',e=>{
    const sc=e.target.closest('.flip-scene[data-card]');if(sc)sc.classList.remove('drag-over');
  });
  $('#cardgrid').addEventListener('drop',e=>{
    const sc=e.target.closest('.flip-scene[data-card]');
    if(!sc||!dragCode||sc.dataset.card===dragCode)return;
    e.preventDefault();
    const from=state.watch.findIndex(w=>w.code===dragCode),to=state.watch.findIndex(w=>w.code===sc.dataset.card);
    if(from>=0&&to>=0){
      const [moved]=state.watch.splice(from,1);state.watch.splice(to,0,moved);
      state.sort='default';if($('#sort'))$('#sort').value='default';
      saveWatch();renderCards();toast(`已調整 ${moved.code} ${moved.name} 順序`);
    }
  });
  $('#color-mode').onclick=()=>{
    state.colorMode=state.colorMode==='tw'?'us':'tw';
    document.documentElement.style.setProperty('--up',state.colorMode==='tw'?'#d92d20':'#079455');
    document.documentElement.style.setProperty('--down',state.colorMode==='tw'?'#079455':'#d92d20');
    $('#color-mode').textContent=state.colorMode==='tw'?'紅漲綠跌':'綠漲紅跌';
    renderAll();if(state.flash)renderFlash();
  };
  $$('#filterchips button').forEach(b=>b.onclick=()=>{
    state.filter=b.dataset.filter;
    $$('#filterchips button').forEach(x=>x.setAttribute('aria-pressed',x===b?'true':'false'));
    renderCards();});
  const setTab=tab=>{
    state.tab=tab;
    $$('.tabs button').forEach(x=>x.setAttribute('aria-selected',x.dataset.tab===tab?'true':'false'));
    $('#tab-cards').style.display=tab==='cards'?'':'none';
    $('#tab-sector').style.display=tab==='sector'?'':'none';
    if(tab==='sector')renderSector();
  };
  const setAuxOpen=(k,open)=>{
    state.openAux[k]=open;
    const panel=$('#aux-'+k),head=$(`[data-aux="${k}"]`);
    if(panel)panel.style.display=open?'':'none';
    if(head){head.setAttribute('aria-expanded',String(open));const arr=head.querySelector('.aux-arrow');if(arr)arr.textContent=open?'▲':'▼';}
    if(open){if(k==='compare')renderCompare();if(k==='etf')renderEtfCompare();if(k==='portfolio')renderPortfolio();}
  };
  $$('.tabs button').forEach(b=>b.onclick=()=>setTab(b.dataset.tab));
  $$('[data-aux]').forEach(b=>b.onclick=()=>setAuxOpen(b.dataset.aux,!state.openAux[b.dataset.aux]));
  document.addEventListener('change',async e=>{
    if(e.target?.id!=='portfolio-file')return;
    const f=e.target.files?.[0];if(!f)return;
    try{const v=JSON.parse(await f.text());if(!Array.isArray(v.holdings))throw new Error('Invalid portfolio JSON');
      portfolio={holdings:v.holdings,cash:num(v.cash),targetExposurePct:v.targetExposurePct||[75,85]};
      savePortfolio();renderPortfolio();toast('已匯入持股 JSON');
    }catch(err){toast('匯入失敗：'+err.message);}
    e.target.value='';
  });
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&$('#drawer')?.innerHTML){
      if(detailChartCleanup){detailChartCleanup();detailChartCleanup=null;}
      $('#drawer').innerHTML='';
    }
  });
  $('#verify-summary').onclick=()=>{state.verifyOpen=!state.verifyOpen;renderVerify();};
  $('#risk-detail-btn').onclick=()=>{state.riskDetail=!state.riskDetail;
    $('#risk-detail-btn').textContent=state.riskDetail?'收合風險儀表來源與查核':'風險儀表來源/時間/查核';
    renderRisk();};
  $$('nav.quick button').forEach(b=>b.onclick=()=>{
    const nav=b.dataset.nav;
    if(nav==='sector'||nav==='cards')setTab(nav);
    if(['compare','etf','news','portfolio'].includes(nav)&&!state.openAux[nav])setAuxOpen(nav,true);
    if(nav==='verify'&&!state.verifyOpen){state.verifyOpen=true;renderVerify();}
    const el=document.getElementById('sec-'+nav);
    if(el)el.scrollIntoView({behavior:'smooth'});
    $$('nav.quick button').forEach(x=>x.removeAttribute('aria-current'));
    b.setAttribute('aria-current','true');
  });
  $('#topbtn').onclick=()=>window.scrollTo({top:0,behavior:'smooth'});
  const portHead=$('[data-aux="portfolio"]');
  if(CFG.mode==='public'){
    const navP=$('[data-nav="portfolio"]');if(navP)navP.textContent='我的持股';
    if(portHead)portHead.querySelector('h2').textContent='我的持股（選填・僅存本機瀏覽器）';
  }else{
    if(portHead&&state.openAux.portfolio){portHead.setAttribute('aria-expanded','true');portHead.querySelector('.aux-arrow').textContent='▲';}
    const fn=$('#footer-note p');
    if(fn)fn.textContent='私人版說明：本頁為個人看盤與對照測試版，預載預設持股與情境鎖定核對功能，所有持股與紀錄僅存於本機瀏覽器。';
  }
  $('#aux-portfolio').style.display=state.openAux.portfolio?'':'none';
  renderPortfolio();
  if(CFG.enablePaperTrader&&window.PaperTrader){
    try{window.PaperTrader.init({CFG,SNAP,state,FC,sessionInfo,stampOf,fetchTvScan:tvBatch,dirClass,fmt,signed,esc,toast});}catch(e){console.error('[PaperTrader]',e);}
  }
  // live data (also trigger FinMind-free full refresh + relay flash)
  refreshQuotes(true);
  refreshFlash();
  setTimeout(()=>refreshFull(),800);
  restartTimer();
  setInterval(()=>{if(!document.hidden)refreshFlash();},75000);
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden){refreshQuotes(true);refreshFlash();}});
}
let quoteTimer=null;
function restartTimer(){
  if(quoteTimer)clearInterval(quoteTimer);
  if(state.intervalSec>0)
    quoteTimer=setInterval(()=>{if(!document.hidden)refreshQuotes();},state.intervalSec*1000);
}
document.addEventListener('DOMContentLoaded',init);
