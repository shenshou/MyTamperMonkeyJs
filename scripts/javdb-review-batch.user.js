// ==UserScript==
// @name         JavDB 评论批量搜索（测试版）
// @namespace    https://github.com/shenshou/MyTamperMonkeyJs/tree/feature/javdb-html-tag-filter
// @version      1.2.5
// @description  批量搜索番号；支持按影片详情页 HTML 标签筛选 LTX破解 影片，再批量获取评论
// @match        https://javdb.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @downloadURL  https://raw.githubusercontent.com/shenshou/MyTamperMonkeyJs/feature/javdb-html-tag-filter/scripts/javdb-review-batch.user.js
// @updateURL  https://raw.githubusercontent.com/shenshou/MyTamperMonkeyJs/feature/javdb-html-tag-filter/scripts/javdb-review-batch.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict'
  const MAX_PAGES=200, MAX_RETRIES=2, AUTO_WAIT_LIMIT=120000
  const API_ORIGIN='https://jdforrepam.com'
  // 公共 AppKey 仅用于设备登记签名，不是用户账号凭据。
  const APP_KEY_ID='zgderkluz0'
  const APP_KEY_SECRET='e1184d85e8e82e466ecc6d6932462eeae0ef6856f15288222234d107b1f812b6'
  const APP_PROFILE={app_channel:'official',app_version:'1.9.44',app_version_number:'10944',platform:'android',system_version:'13',device_model:'Pixel 6',device_name:'Pixel'}
  const API_DEVICE_STORAGE_KEY='javdb-review-batch-app-device-v2'
  let apiDevicePromise=null
  const state={tasks:[],running:false,paused:false,stopped:false,controller:null,resume:null,lastAt:0,interval:8000,pageSize:20,keywords:'',sinceDate:'',onlyLtxComments:false,message:'脚本已就绪。可选择仅获取带有 LTX破解 标签的影片评论。'}

  function retryAfter(value){
    if(!value)return null
    const n=Number(value);if(Number.isFinite(n)&&n>=0)return Math.ceil(n*1000)
    const date=Date.parse(value);return Number.isFinite(date)?Math.max(0,date-Date.now()):null
  }
  function parseNumbers(value){
    const seen=new Set()
    return String(value||'').split(/[\s,，;；]+/).map(x=>x.trim().toUpperCase())
      .filter(x=>/^[A-Z0-9]+(?:[-_][A-Z0-9]+)*$/.test(x))
      .filter(x=>{const key=x.replace(/[^A-Z0-9]/g,'');if(!key||seen.has(key))return false;seen.add(key);return true})
  }
  function exactCode(title,code){
    const expected=code.replace(/[^A-Z0-9]/g,''),source=String(title||'').trim();let i=0
    for(const char of expected){while(i<source.length&&/[\s._-]/.test(source[i]))i++;if(source[i]?.toUpperCase()!==char)return false;i++}
    return !/[A-Za-z0-9]/.test(source[i]||'')
  }
  function parseSearch(html){
    const doc=new DOMParser().parseFromString(String(html||''),'text/html')
    const anchors=doc.querySelectorAll('.movie-list .item a[href*="/v/"],.video-list .item a[href*="/v/"]'),seen=new Set()
    return [...anchors].flatMap(a=>{
      const href=a.getAttribute('href');if(!href)return[]
      let url;try{url=new URL(href,location.origin)}catch{return[]}
      const m=url.pathname.match(/^\/v\/([a-zA-Z0-9]+)(?:\/|$)/)
      if(url.origin!==location.origin||!m||seen.has(m[1]))return[]
      seen.add(m[1]);return[{title:a.querySelector('.video-title')?.textContent?.trim()||a.textContent?.trim()||'',url:url.href,movieId:m[1]}]
    })
  }
  function inspectHtmlResponse(response, html, stage) {
    if (!response.ok) {
      throw Object.assign(new Error('JavDB '+(stage==='search'?'搜索':stage==='detail'?'影片详情页':'评论页')+'返回 HTTP '+response.status), {
        status:response.status,
        retryAfterMs:retryAfter(response.headers.get('retry-after')),
        challenge:response.headers.get('cf-mitigated')==='challenge',
        stage
      })
    }
    const doc=new DOMParser().parseFromString(String(html||''),'text/html')
    const finalUrl=new URL(response.url||location.href,location.origin)
    if(finalUrl.origin!==location.origin)throw Object.assign(new Error('JavDB 请求被重定向到站外地址，已停止解析。'),{status:response.status,stage,retryable:false})
    const challenge=response.headers.get('cf-mitigated')==='challenge' ||
      /challenge-platform|cf-chl-|Just a moment|Attention Required!/i.test(String(html||''))
    if(challenge)throw Object.assign(new Error('检测到 Cloudflare 验证页面；请在浏览器中手动完成站点验证后再继续。'),{status:403,challenge:true,stage})
    const login=/\/(?:login|sign_in)(?:\/|$)/i.test(finalUrl.pathname) ||
      !!doc.querySelector('form[action*="login"],form[action*="sign_in"],input[type="password"]')
    if(login)throw Object.assign(new Error('JavDB 返回了登录页面，请先在当前标签页登录后重新运行。'),{status:401,login:true,stage,retryable:false})
    const contentType=response.headers.get('content-type')||''
    if(!/html|xhtml/i.test(contentType)&&!/<(?:!doctype\s+html|html|body)\b/i.test(String(html||''))) {
      throw Object.assign(new Error('JavDB 返回内容不是可识别的 HTML 页面。'),{status:response.status,stage,retryable:false})
    }
    return doc
  }
  async function searchMovie(code,signal){
    const url=new URL('/search',location.origin);url.searchParams.set('q',code);url.searchParams.set('f','all')
    let response
    try{response=await fetch(url.href,{method:'GET',credentials:'same-origin',cache:'no-store',signal})}
    catch(error){throw Object.assign(new Error(error.message||'JavDB 搜索网络请求失败'),{cause:error,stage:'search'})}
    const html=await response.text()
    inspectHtmlResponse(response,html,'search')
    return parseSearch(html)
  }
  function parseMovieLtxTagFromDoc(doc) {
    const infoPanel=doc.querySelector('nav.movie-panel-info')
    if(!infoPanel)throw Object.assign(new Error('未找到影片详情页的 nav.movie-panel-info 信息区域；为避免误判，已停止筛选。'),{retryable:false,stage:'detail'})
    const blocks=[...infoPanel.querySelectorAll('.panel-block')].filter(block=>{
      const label=String(block.querySelector('strong')?.textContent||'').replace(/\s/g,'').replace(/[：:]$/,'')
      return label==='類別'||label==='类别'
    })
    if(!blocks.length)throw Object.assign(new Error('未识别到影片详情页信息区域中的「类别」标签字段；为避免误判，已停止筛选。'),{retryable:false,stage:'detail'})
    const candidates=blocks.flatMap(block=>[...(block.querySelector('.value')||block).querySelectorAll('a')])
      .map(anchor=>{
        const tagName=String(anchor.textContent||'').trim()
        let url
        try{url=new URL(anchor.getAttribute('href')||'',location.origin)}catch{return null}
        const idMatched=url.searchParams.get('c7')==='390'
        const nameMatched=tagName.toLocaleUpperCase().includes('LTX')
        return{idMatched,nameMatched,tagName}
      }).filter(item=>item&&(item.idMatched||item.nameMatched))
    const matched=candidates.find(item=>item.idMatched)||candidates.find(item=>item.nameMatched)
    if(!matched)return{isLtx:false,matchedBy:'none',tagName:''}
    return{
      isLtx:true,
      matchedBy:matched.idMatched?(matched.nameMatched?'id+name':'id'):'name',
      tagName:matched.tagName
    }
  }
  async function getMovieLtxTag(movie,signal) {
    const url=new URL(movie.url,location.origin)
    if(url.origin!==location.origin||!/^\/v\/[a-zA-Z0-9]+\/?$/.test(url.pathname))
      throw Object.assign(new Error('影片详情地址异常，拒绝请求非 JavDB 页面。'),{retryable:false,stage:'detail'})
    let response
    try{response=await fetch(url.href,{method:'GET',credentials:'same-origin',cache:'no-store',signal})}
    catch(error){throw Object.assign(new Error('JavDB 影片详情页网络请求失败：'+(error.message||'网络中断')),{cause:error,stage:'detail'})}
    const html=await response.text()
    const doc=inspectHtmlResponse(response,html,'detail')
    return{...parseMovieLtxTagFromDoc(doc),status:response.status}
  }
  function reviewDateValue(node) {
    const raw=String(node?.getAttribute('datetime')||node?.getAttribute('title')||node?.getAttribute('data-time')||node?.textContent||'').trim()
    if(!raw)return ''
    const absolute=Date.parse(raw)
    if(Number.isFinite(absolute))return new Date(absolute).toISOString()
    const numeric=Number(raw)
    if(Number.isFinite(numeric)&&/^\d+(?:\.\d+)?$/.test(raw))return new Date(numeric*(numeric<1e12?1000:1)).toISOString()
    if(/刚刚|片刻前/.test(raw))return new Date().toISOString()
    if(/昨天/.test(raw))return new Date(Date.now()-86400000).toISOString()
    if(/前天/.test(raw))return new Date(Date.now()-172800000).toISOString()
    const relative=raw.match(/(\d+)\s*(秒|分钟|分|小时|天|日|周|星期|个月|月|年)\s*前/)
    if(relative){
      const amount=Number(relative[1]),unit=relative[2]
      const factor=unit==='秒'?1000:unit==='分钟'||unit==='分'?60000:unit==='小时'?3600000:unit==='天'||unit==='日'?86400000:unit==='周'||unit==='星期'?604800000:unit==='个月'||unit==='月'?2592000000:31536000000
      return new Date(Date.now()-amount*factor).toISOString()
    }
    const english=raw.match(/(\d+)\s*(seconds?|minutes?|hours?|days?|weeks?|months?|years?)\s+ago/i)
    if(english){
      const amount=Number(english[1]),unit=english[2].toLowerCase()
      const factor=unit.startsWith('second')?1000:unit.startsWith('minute')?60000:unit.startsWith('hour')?3600000:unit.startsWith('day')?86400000:unit.startsWith('week')?604800000:unit.startsWith('month')?2592000000:31536000000
      return new Date(Date.now()-amount*factor).toISOString()
    }
    return raw
  }
  function parseReviewsFromDoc(doc) {
    let nodes=[...doc.querySelectorAll('dt.review-item')].filter(node=>!node.classList.contains('more'))
    if(!nodes.length)nodes=[...doc.querySelectorAll('.review-item')].filter(node=>!node.classList.contains('more'))
    const reviews=nodes.map(node=>{
      const title=node.querySelector('.review-title')
      const time=node.querySelector('.time')
      const contentNode=node.querySelector('.content')
      const paragraphs=contentNode?[...contentNode.querySelectorAll('p')].map(p=>p.textContent.trim()).filter(Boolean):[]
      const content=paragraphs.length?paragraphs.join('\n'):String(contentNode?.textContent||'').trim()
      const scoreNode=node.querySelector('.score-stars')
      const id=node.getAttribute('data-review-id')||node.getAttribute('data-id')||node.id||null
      return {
        id:id||undefined,
        username:title?.querySelector('a')?.textContent?.trim()||title?.textContent?.trim()||'匿名用户',
        content,
        created_at:reviewDateValue(time),
        rating:scoreNode?.getAttribute('aria-label')||scoreNode?.getAttribute('title')||scoreNode?.textContent?.trim()||''
      }
    }).filter(review=>review.content||review.username!=='匿名用户')
    const bodyText=String(doc.body?.textContent||'')
    const hasReviewRegion=!!doc.querySelector('dt.review-item,.review-item,.review-list,.reviews,#reviews,.review-container,.review-items,.pagination')||
      /暂无内容|暂无评论|暫無內容|尚无评论|沒有評論|没有评论|no reviews/i.test(bodyText)
    if(!reviews.length&&!hasReviewRegion)throw Object.assign(new Error('未识别到 JavDB 评论列表结构，页面可能已改版或返回了非评论页面；为避免误报为空，已停止该任务。'),{retryable:false})
    return reviews
  }
  function dedupe(reviews) {
    const seen=new Set()
    return reviews.filter(review=>{
      const key=review?.id!=null?'id:'+String(review.id):[
        String(review?.username||''),
        String(review?.created_at||''),
        String(review?.content||'')
      ].join('|')
      if(seen.has(key))return false
      seen.add(key)
      return true
    })
  }
  function reviewPageUrl(movie,page=1) {
    const detail=new URL(movie.url,location.origin)
    if(detail.origin!==location.origin||!/^\/v\/[a-zA-Z0-9]+\/?$/.test(detail.pathname))throw Object.assign(new Error('影片详情地址异常，拒绝请求非 JavDB 评论页面。'),{retryable:false})
    detail.search='';detail.hash=''
    detail.pathname=detail.pathname.replace(/\/+$/,'')+'/reviews/lastest'
    detail.searchParams.set('page',String(page))
    return detail.href
  }
  async function getHtmlReviews(movie,pageUrl,signal){
    const expected=reviewPageUrl(movie)
    const url=new URL(pageUrl||expected,location.origin)
    if(url.origin!==location.origin||url.pathname!==new URL(expected).pathname)throw Object.assign(new Error('评论分页地址超出当前影片的 JavDB 原站评论路径，已阻止请求。'),{retryable:false})
    let response
    try{response=await fetch(url.href,{method:'GET',credentials:'same-origin',cache:'no-store',signal})}
    catch(error){throw Object.assign(new Error('JavDB 原站评论页网络请求失败：'+(error.message||'网络中断')), {cause:error,stage:'reviews'})}
    const html=await response.text()
    const doc=inspectHtmlResponse(response,html,'reviews')
    const items=parseReviewsFromDoc(doc)
    return{items,status:response.status}
  }
  const encoder=new TextEncoder()
  function bytesToHex(bytes){return [...bytes].map(value=>value.toString(16).padStart(2,'0')).join('')}
  async function sha256Hex(value){const digest=await crypto.subtle.digest('SHA-256',encoder.encode(value));return bytesToHex(new Uint8Array(digest))}
  async function hmacSha256Hex(secret,message){const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);const signature=await crypto.subtle.sign('HMAC',key,encoder.encode(message));return bytesToHex(new Uint8Array(signature))}
  function randomHex(size=16){return bytesToHex(crypto.getRandomValues(new Uint8Array(size)))}
  function createDeviceUuid(){return typeof crypto.randomUUID==='function'?crypto.randomUUID():randomHex(16)}
  async function buildAppSignatureHeaders(deviceId,secret,method,path,query='',body=''){
    const ts=String(Math.floor(Date.now()/1000)),nonce=randomHex(16),bodyHash=await sha256Hex(body)
    const canonical=['JD2',method,path,query,bodyHash,ts,nonce,deviceId].join('\n')
    return {'X-JD-Ts':ts,'X-JD-Nonce':nonce,'X-JD-Sign':await hmacSha256Hex(secret,canonical)}
  }
  function apiError(message,status=null,action='',retryable=false){const error=new Error(message);if(status!=null)error.status=status;error.retryable=retryable;error.apiAction=action;return error}
  async function fetchApiWithTimeout(url,options,signal){
    const controller=new AbortController(),abort=()=>controller.abort()
    if(signal?.aborted)controller.abort();else signal?.addEventListener('abort',abort,{once:true})
    const timeoutId=setTimeout(()=>controller.abort(),10000)
    try{return await fetch(url,{...options,signal:controller.signal})}
    catch(error){if(signal?.aborted)throw error;if(error.name==='AbortError')throw apiError('移动端接口请求超时',408,'',true);throw error}
    finally{clearTimeout(timeoutId);signal?.removeEventListener('abort',abort)}
  }
  async function registerApiDevice(signal){
    const path='/api/v2/devices'
    const body=JSON.stringify({platform:'android',app_version:'official',app_version_number:'1.9.44'})
    const headers={'Accept':'application/json','Accept-Language':'zh-CN','Content-Type':'application/json','X-JD-Key':APP_KEY_ID,...await buildAppSignatureHeaders(APP_KEY_ID,APP_KEY_SECRET,'POST',path,'',body)}
    let response
    try{response=await fetchApiWithTimeout(API_ORIGIN+path,{method:'POST',headers,body,credentials:'omit',cache:'no-store'},signal)}
    catch(error){if(error.name==='AbortError'||error.retryable!==undefined)throw error;throw apiError('设备登记网络请求失败：'+(error.message||'网络中断'),null,'',true)}
    const payload=await response.json().catch(()=>null)
    if(!response.ok)throw apiError('设备登记失败：HTTP '+response.status,response.status,'',[408,425,500,502,503,504].includes(response.status))
    const data=payload?.data
    if(!(payload?.success===1||payload?.success===true)||!data?.device_id||!data?.device_secret)throw apiError('设备登记失败：'+(payload?.message||payload?.action||'响应结构无效'),null,payload?.action||'')
    const device={id:String(data.device_id),secret:String(data.device_secret),uuid:createDeviceUuid()}
    try{await GM_setValue(API_DEVICE_STORAGE_KEY,device)}catch(error){throw apiError('无法保存本机设备凭据：'+(error.message||'油猴存储不可用'))}
    return device
  }
  async function getApiDevice(signal,forceRefresh=false){
    if(forceRefresh){try{await GM_setValue(API_DEVICE_STORAGE_KEY,null)}catch{}apiDevicePromise=null}
    else{let stored=null;try{stored=await GM_getValue(API_DEVICE_STORAGE_KEY,null)}catch{};if(stored&&typeof stored.id==='string'&&stored.id&&typeof stored.secret==='string'&&stored.secret&&typeof stored.uuid==='string'&&stored.uuid)return stored}
    if(!apiDevicePromise)apiDevicePromise=registerApiDevice(signal).finally(()=>{apiDevicePromise=null})
    return apiDevicePromise
  }
  function buildAppQuery(deviceUuid,page,pageSize){
    const params=new URLSearchParams(),values={...APP_PROFILE,device_uuid:deviceUuid,page:String(page),sort_by:'hotly',limit:String(pageSize)}
    for(const [key,value] of Object.entries(values))params.append(key,String(value))
    params.sort();return params.toString()
  }
  function normalizeApiReview(review){
    return{id:review?.id??review?.review_id??undefined,username:String(review?.username??review?.author??review?.user?.username??review?.user?.name??'匿名用户'),content:String(review?.content??review?.comment??''),created_at:String(review?.created_at??review?.createdAt??review?.date??''),rating:review?.score??review?.rating??'',likes_count:review?.likes_count??review?.likes??review?.up_votes??0}
  }
  async function getApiReviews(movie,page,signal,deviceRetried=false){
    const device=await getApiDevice(signal),path='/api/v1/movies/'+encodeURIComponent(movie.movieId)+'/reviews',query=buildAppQuery(device.uuid,page,state.pageSize)
    const headers={'Accept':'application/json','Accept-Language':'zh-CN','X-JD-Device':device.id,...await buildAppSignatureHeaders(device.id,device.secret,'GET',path,query,'')}
    let response
    try{response=await fetchApiWithTimeout(API_ORIGIN+path+'?'+query,{method:'GET',headers,credentials:'omit',cache:'no-store'},signal)}
    catch(error){if(error.name==='AbortError'||error.retryable!==undefined)throw error;throw apiError('移动端评论接口网络请求失败：'+(error.message||'网络中断'),null,'',true)}
    const payload=await response.json().catch(()=>null)
    if(payload?.action==='DeviceExpired'&&!deviceRetried){await getApiDevice(signal,true);return getApiReviews(movie,page,signal,true)}
    if(!response.ok)throw apiError('移动端评论接口返回 HTTP '+response.status,response.status,payload?.action||'',[408,425,500,502,503,504].includes(response.status))
    if(!(payload?.success===1||payload?.success===true)||!Array.isArray(payload?.data?.reviews))throw apiError('移动端评论接口业务失败：'+(payload?.message||payload?.action||'评论数据结构无效'),null,payload?.action||'')
    return{items:payload.data.reviews.map(normalizeApiReview),status:response.status}
  }
  function wait(ms){
    const until=Date.now()+Math.max(0,ms)
    return new Promise((resolve,reject)=>{
      const tick=()=>{if(state.stopped)return reject(new DOMException('任务已停止','AbortError'));if(Date.now()>=until)return resolve();setTimeout(tick,Math.min(250,until-Date.now()))}
      tick()
    })
  }
  async function waitResume(){
    while(state.paused&&!state.stopped)await new Promise(resolve=>{state.resume=resolve})
    if(state.stopped)throw new DOMException('任务已停止','AbortError')
  }
  async function beforeRequest(){
    await waitResume()
    const ms=Math.max(0,state.lastAt+state.interval-Date.now())
    if(ms){state.message='按请求间隔等待 '+Math.ceil(ms/1000)+' 秒…';render();await wait(ms)}
    await waitResume();state.lastAt=Date.now()
  }
  function errorText(error,stage){
    const label=stage==='search'?'JavDB 影片搜索':stage==='detail'?'JavDB 影片详情页':stage==='api'?'JavDB 移动端评论接口':'JavDB 原站评论页'
    if(error.login)return label+'失败：当前页面已跳转或返回登录界面，请先在 JavDB 登录后重新运行。'
    if(error.status===403)return label+'被拒绝：'+(error.challenge?'检测到 Cloudflare Challenge。':'上游返回 HTTP 403。')+'脚本不会尝试绕过验证或访问限制。'
    if(error.status===429)return label+'触发 HTTP 429；脚本将遵循 Retry-After 并限制重试。'
    if(error.status===404)return label+'不存在（HTTP 404），请确认影片页面仍可访问。'
    if(error.status)return label+'失败：HTTP '+error.status+'；'+(error.message||'')
    return label+'失败：'+(error.message||'未知网络错误')
  }
  async function requestPolicy(task,stage,request){
    let retries=0,rateRetries=0
    while(true){
      await beforeRequest()
      try{const result=await request();rateRetries=0;task.status=stage==='search'?'searching':'fetching';return result}
      catch(error){
        if(error.name==='AbortError'||state.stopped)throw error
        task.error=errorText(error,stage)
        if(error.status===403&&stage==='api')throw error
        if(error.status===403){
          task.status='paused';state.paused=true
          state.message=task.number+' 的 JavDB 原站请求遇到 403，队列已暂停。请确认页面访问状态；脚本不会绕过验证或访问限制。';render();await waitResume();retries=0;continue
        }
        if(error.status===429){
          rateRetries++
          if(rateRetries>3){task.status='paused';state.paused=true;state.message=task.number+' 连续多次收到 HTTP 429，已暂停队列，避免反复请求。';render();await waitResume();rateRetries=0;continue}
          const ms=Math.max(1000,error.retryAfterMs??60000)
          if(ms>AUTO_WAIT_LIMIT){
            task.status='paused';state.paused=true
            state.message='服务器要求等待约 '+Math.ceil(ms/1000)+' 秒，超过自动等待上限，已暂停队列。';render();await waitResume();retries=0;continue
          }
          state.message='收到 HTTP 429，遵循 Retry-After 等待 '+Math.ceil(ms/1000)+' 秒。';render();await wait(ms);continue
        }
        const retryable=error.retryable!==false&&(error.status==null||[408,425,500,502,503,504].includes(error.status))
        if(retryable&&retries<MAX_RETRIES){
          retries++;const ms=10000*2**(retries-1);task.status='retrying'
          state.message=task.number+' 请求异常，等待 '+Math.ceil(ms/1000)+' 秒后重试（'+retries+'/'+MAX_RETRIES+'）。';render();await wait(ms);continue
        }
        throw error
      }
    }
  }
  function reviewTimestamp(review) {
    const value = review?.created_at ?? review?.createdAt ?? review?.created
    if (value == null || value === '') return null
    const numeric = typeof value === 'number' || /^\d+(?:\.\d+)?$/.test(String(value))
    const timestamp = numeric ? Number(value) * (Number(value) < 1e12 ? 1000 : 1) : Date.parse(value)
    return Number.isFinite(timestamp) ? timestamp : null
  }
  function visibleReviews(task) {
    const terms = state.keywords.split(/[\r\n,，;；]+/).map(x => x.trim().toLocaleLowerCase()).filter(Boolean)
    const cutoff = state.sinceDate ? new Date(state.sinceDate + 'T00:00:00').getTime() : null
    return (task.reviews || []).filter(review => {
      const content = String(review?.content || '').toLocaleLowerCase()
      if (terms.length && !terms.some(term => content.includes(term))) return false
      if (cutoff != null) {
        const timestamp = reviewTimestamp(review)
        if (!Number.isFinite(cutoff) || timestamp == null || timestamp < cutoff) return false
      }
      return true
    })
  }
  async function processTask(task){
    task.error='';task.status=task.movie?'fetching':'searching';render()
    if(!task.movie){
      const results=await requestPolicy(task,'search',()=>searchMovie(task.number,state.controller.signal))
      const exact=results.filter(x=>exactCode(x.title,task.number));task.candidates=exact
      if(!exact.length){task.status='not-found';task.error='搜索结果中没有找到番号完全匹配的影片。';return}
      if(exact.length>1){task.status='ambiguous';task.error='找到多个完全匹配结果，请选择影片。';return}
      task.movie=exact[0];task.nextPage=Math.max(1,Number(task.nextPage)||1)
    }
    if(state.onlyLtxComments&&!task.ltxChecked){
      const result=await requestPolicy(task,'detail',()=>getMovieLtxTag(task.movie,state.controller.signal))
      task.ltxMatch=result;task.ltxChecked=true;render()
      if(!result.isLtx){
        task.status='skipped'
        task.warning='类别栏未发现 LTX 标签（ID c7=390 或名称包含 LTX），已按筛选设置跳过评论请求。'
        return
      }
    }
    const appendPage=(items,page)=>{
      const previous=(task.reviews||[]).length
      task.reviews=dedupe([...(task.reviews||[]),...items])
      task.pagesFetched=page
      task.nextPage=items.length?page+1:page
      render()
      return{empty:!items.length,duplicate:items.length>0&&task.reviews.length===previous}
    }
    const runApiPages=async()=>{
      let page=Math.max(1,Number(task.nextPage)||1)
      while(page<=MAX_PAGES){
        const result=await requestPolicy(task,'api',()=>getApiReviews(task.movie,page,state.controller.signal))
        const stateAfter=appendPage(result.items,page)
        state.message=task.number+'：移动端接口第 '+page+' 页返回 '+result.items.length+' 条评论（limit='+state.pageSize+'）。';render()
        if(stateAfter.empty){if(page===1&&task.reviews.length===0)throw apiError('移动端评论接口第一页为空，改用原站验证评论列表。');break}
        if(stateAfter.duplicate){task.warning='移动端接口下一页没有产生新评论，已停止继续请求以避免重复抓取。';break}
        page++
      }
      if(page>MAX_PAGES&&task.nextPage>MAX_PAGES)task.warning='评论页数超过 '+MAX_PAGES+' 页，已停止继续请求。'
    }
    const runHtmlPages=async()=>{
      let page=Math.max(1,Number(task.nextPage)||1)
      while(page<=MAX_PAGES){
        const result=await requestPolicy(task,'reviews',()=>getHtmlReviews(task.movie,reviewPageUrl(task.movie,page),state.controller.signal))
        const stateAfter=appendPage(result.items,page)
        state.message=task.number+'：原站网页第 '+page+' 页返回 '+result.items.length+' 条评论。';render()
        if(stateAfter.empty)break
        if(stateAfter.duplicate){task.warning=(task.warning?task.warning+'；':'')+'原站下一页没有产生新评论，已停止继续请求以避免重复抓取。';break}
        page++
      }
      if(page>MAX_PAGES&&task.nextPage>MAX_PAGES)task.warning=(task.warning?task.warning+'；':'')+'评论页数超过 '+MAX_PAGES+' 页，已停止继续请求。'
    }
    if(task.source==='html')await runHtmlPages()
    else{
      task.source='api'
      try{await runApiPages()}
      catch(error){
        if(error.name==='AbortError'||state.stopped)throw error
        task.source='html';task.nextPage=1;task.pagesFetched=0
        task.warning='移动端评论接口不可用（'+(error.message||'未知错误')+'），已回退 JavDB 原站网页分页。'
        state.message=task.warning;render()
        await runHtmlPages()
      }
    }
    task.status='completed';task.error=''
  }
  async function runQueue(){
    if(state.running||!state.tasks.length)return
    state.running=true;state.paused=false;state.stopped=false;state.controller=new AbortController();state.lastAt=0
    state.message='队列运行中；每次只发起一个请求。';render()
    try{
      for(const task of state.tasks){
        if(state.stopped)break
        if(['completed','not-found','skipped'].includes(task.status))continue
        if(task.status==='ambiguous'&&!task.movie)continue
        try{await processTask(task)}
        catch(error){if(error.name==='AbortError'||state.stopped)break;task.status='failed';task.error=errorText(error,error.stage||(task.movie?'reviews':'search'));}
        render()
      }
    }finally{
      state.running=false;state.paused=false;state.controller=null
      state.message=state.stopped?'任务已停止；已完成步骤已保留。':'队列处理结束。';render()
    }
  }
  function pause(){if(!state.running)return;state.paused=true;state.message='队列已暂停；当前请求完成后不会再发起新请求。';render()}
  function resume(){
    state.paused=false;state.message='继续处理队列…'
    if(state.resume){state.resume();state.resume=null}
    render();if(!state.running)runQueue()
  }
  function stop(){
    state.stopped=true;state.paused=false
    if(state.resume){state.resume();state.resume=null}
    state.controller?.abort();render()
  }
  function newBatch(numbers){
    if(state.running)return
    state.tasks=numbers.map((number,i)=>({id:String(i)+'-'+number,number,status:'queued',movie:null,candidates:[],ltxMatch:null,ltxChecked:false,reviews:[],pagesFetched:0,nextPage:1,nextPageUrl:null,source:null,error:'',warning:''}))
    state.lastAt=0;runQueue()
  }
  function copyAll(){
    const rows=[]
    for(const task of state.tasks)for(const review of visibleReviews(task))rows.push('['+task.number+'] '+String(review.username||'匿名用户')+'\n'+String(review.content||''))
    if(!rows.length){state.message='当前筛选条件下没有可复制的评论。';render();return}
    navigator.clipboard.writeText(rows.join('\n\n')).then(()=>{state.message='已复制 '+rows.length+' 条评论。';render()}).catch(()=>{state.message='复制失败，请检查剪贴板权限。';render()})
  }

  const host=document.createElement('div');host.id='javdb-review-batch-userscript';document.documentElement.appendChild(host)
  const shadow=host.attachShadow({mode:'open'})
  shadow.innerHTML=`<style>
:host{all:initial;position:fixed;z-index:2147483000;right:18px;bottom:18px;font:13px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#20242b}
*{box-sizing:border-box}button,input,textarea,select{font:inherit}
.launcher{border:0;border-radius:999px;padding:11px 16px;background:#2563eb;color:#fff;box-shadow:0 5px 22px #0003;cursor:pointer;font-weight:700}
.panel{width:min(560px,calc(100vw - 28px));max-height:min(82vh,820px);display:none;flex-direction:column;overflow:hidden;background:#fff;border:1px solid #d9dee8;border-radius:14px;box-shadow:0 12px 40px #0004}
.panel.open{display:flex}.head{display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background:#f5f7fb;border-bottom:1px solid #e3e7ef}
.head strong{font-size:14px}.head button{border:0;background:transparent;color:#596273;cursor:pointer;font-size:18px}
.body{padding:13px;overflow:auto}label{display:block;margin:0 0 5px;color:#475467;font-size:11px;font-weight:700}
textarea{display:block;width:100%;min-height:92px;resize:vertical;padding:9px;border:1px solid #cfd5df;border-radius:8px;color:#20242b;background:#fff}
.settings{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:10px 0}
.toggle-setting{margin:2px 0 10px}.toggle-setting label{display:flex;align-items:center;gap:7px;margin:0}.toggle-setting input{width:auto;margin:0}
input,select{width:100%;padding:8px;border:1px solid #cfd5df;border-radius:8px;background:#fff;color:#20242b}
.actions{display:flex;gap:7px;flex-wrap:wrap;margin:10px 0}
.actions button,.candidate button{border:0;border-radius:7px;padding:8px 11px;background:#2563eb;color:#fff;cursor:pointer}
.actions .secondary,.candidate button{background:#edf1f7;color:#273244}.actions .danger{background:#b42318;color:#fff}
.message{padding:8px 9px;margin:8px 0;border-radius:7px;background:#eff6ff;color:#1d4ed8;font-size:11px;white-space:pre-wrap}
.stats{margin:8px 0;color:#596273;font-size:11px}.task{border-top:1px solid #e5e9f0;padding:10px 0}
.task-head{display:flex;align-items:center;justify-content:space-between;gap:8px}.task-head b{font-size:12px}
.badge{font-size:10px;padding:2px 7px;border-radius:20px;background:#eef2f6;color:#475467}
.badge.completed{background:#dcfae6;color:#067647}.badge.failed,.badge.paused{background:#fee4e2;color:#b42318}
.error,.warning{margin:5px 0;color:#b42318;font-size:11px;white-space:pre-wrap}.warning{color:#9a6700}
.task a{display:block;margin-top:5px;font-size:11px;color:#2563eb}details{margin-top:6px}summary{cursor:pointer;color:#2563eb;font-size:11px}
.review{padding:8px 0;border-top:1px solid #edf0f4}.review small{color:#667085}.review p{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}
.candidate{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0;font-size:11px}.candidate span{overflow-wrap:anywhere}
.foot{padding:8px 13px;border-top:1px solid #e3e7ef;color:#667085;font-size:10px}
@media(max-width:520px){:host{right:8px;bottom:8px}.panel{width:calc(100vw - 16px);max-height:86vh}.settings{grid-template-columns:1fr}}
</style>
<button class="launcher" type="button">评论批量搜索</button>
<section class="panel" aria-label="JavDB 评论批量搜索">
<header class="head"><strong>JavDB 评论批量搜索</strong><button type="button" data-action="close" aria-label="关闭">×</button></header>
<div class="body">
<label for="numbers">番号列表（支持换行、空格、逗号、分号）</label>
<textarea id="numbers" placeholder="例如：&#10;SSIS-123&#10;PASN-027-U&#10;IPX-811"></textarea>
<div class="settings">
<div><label for="interval">请求间隔</label><select id="interval"><option value="5000">5 秒</option><option value="8000" selected>8 秒（默认）</option><option value="10000">10 秒</option><option value="15000">15 秒</option></select></div>
<div><label for="pageSize">每次请求数量</label><select id="pageSize"><option value="20" selected>20 条（默认）</option><option value="40">40 条</option></select></div>
<div><label for="keywords">评论关键词（可选）</label><input id="keywords" placeholder="多个词用逗号分隔"/></div>
<div><label for="since">评论起始日期（可选）</label><input id="since" type="date"/></div>
</div>
<div class="toggle-setting"><label><input id="onlyLtx" type="checkbox"/>仅获取 LTX破解 影片评论（先检查影片标签）</label></div>
<div class="actions">
<button type="button" data-action="start">开始新批次</button><button type="button" class="secondary" data-action="pause">暂停</button><button type="button" class="secondary" data-action="resume">继续</button><button type="button" class="danger" data-action="stop">停止</button><button type="button" class="secondary" data-action="copy">复制筛选结果</button>
</div>
<div class="message" id="message" role="status"></div><div class="stats" id="stats"></div><div id="results"></div>
</div>
<footer class="foot">评论优先通过 JavDB 移动端评论接口获取，可选择每次请求 20 条（默认）或 40 条；接口不可用时回退原站 /reviews/lastest 分页。启用 LTX破解 筛选时，先读取 JavDB 影片详情页 HTML 标签，不含该标签则跳过评论请求。评论仅保存在当前页面内存；本机油猴存储只保存评论接口设备签名凭据，不缓存评论。脚本不会绕过验证码或上游访问限制。</footer>
</section>`
  const $=s=>shadow.querySelector(s),launcher=$('.launcher'),panel=$('.panel'),message=$('#message'),results=$('#results')
  const numbers=$('#numbers'),interval=$('#interval'),pageSize=$('#pageSize'),keywords=$('#keywords'),sinceInput=$('#since'),onlyLtx=$('#onlyLtx')
  function label(status){return({queued:'排队中',searching:'搜索影片中',fetching:'获取评论中',retrying:'等待重试',completed:'已完成',skipped:'已跳过',failed:'失败','not-found':'未找到',ambiguous:'需要选择',paused:'已暂停'})[status]||status}
  function render(){
    message.textContent=state.message
    const done=state.tasks.filter(t=>['completed','skipped','not-found','failed','ambiguous'].includes(t.status)).length
    const total=state.tasks.reduce((n,t)=>n+(t.reviews?.length||0),0)
    $('#stats').textContent=state.tasks.length?'进度 '+done+'/'+state.tasks.length+' · 已获取评论 '+total+' 条':'尚无任务。'
    results.replaceChildren()
    state.tasks.forEach((task,index)=>{
      const card=document.createElement('article');card.className='task'
      const head=document.createElement('div');head.className='task-head'
      const title=document.createElement('b');title.textContent=task.number
      const badge=document.createElement('span');badge.className='badge '+task.status;badge.textContent=label(task.status);head.append(title,badge);card.append(head)
      if(task.movie){const movie=document.createElement('a');movie.href=task.movie.url;movie.target='_blank';movie.rel='noopener noreferrer';movie.textContent=task.movie.title+' · '+(task.reviews?.length||0)+' 条评论 · '+(task.pagesFetched||0)+' 页 · JavDB 评论';card.append(movie)}
      if(task.ltxChecked){
        const tagLine=document.createElement('p');tagLine.className='stats'
        const match=task.ltxMatch
        const method=match?.matchedBy==='id+name'?'ID c7=390 + 名称包含 LTX':match?.matchedBy==='id'?'ID c7=390':match?.matchedBy==='name'?'名称包含 LTX':'未命中'
        tagLine.textContent='LTX 标签：'+(match?.isLtx?'命中':'未命中')+'（'+method+(match?.tagName?'；标签名：'+match.tagName:'')+'）'
        card.append(tagLine)
      }
      if(task.error){const p=document.createElement('p');p.className='error';p.textContent=task.error;card.append(p)}
      if(task.warning){const p=document.createElement('p');p.className='warning';p.textContent=task.warning;card.append(p)}
      if(task.status==='ambiguous'&&task.candidates?.length)task.candidates.forEach((candidate,candidateIndex)=>{
        const row=document.createElement('div');row.className='candidate'
        const name=document.createElement('span');name.textContent=candidate.title
        const button=document.createElement('button');button.textContent='选择';button.dataset.action='choose';button.dataset.task=String(index);button.dataset.candidate=String(candidateIndex)
        row.append(name,button);card.append(row)
      })
      const filtered=visibleReviews(task)
      if(filtered.length){
        const details=document.createElement('details'),summary=document.createElement('summary');summary.textContent='展开 '+filtered.length+' 条评论';details.append(summary)
        filtered.forEach(review=>{const item=document.createElement('div');item.className='review';const meta=document.createElement('small');meta.textContent=String(review.username||'匿名用户')+' · '+String(review.created_at||'时间未知');const content=document.createElement('p');content.textContent=String(review.content||'（空评论）');item.append(meta,content);details.append(item)})
        card.append(details)
      }
      results.append(card)
    })
  }

  launcher.addEventListener('click',()=>{panel.classList.add('open');launcher.hidden=true})
  shadow.addEventListener('click',event=>{
    const button=event.target.closest('button[data-action]');if(!button)return
    const action=button.dataset.action
    if(action==='close'){panel.classList.remove('open');launcher.hidden=false}
    if(action==='start'){
      const list=parseNumbers(numbers.value)
      if(!list.length){state.message='没有识别到有效番号。';render();return}
      state.interval=Number(interval.value)||8000;state.pageSize=Number(pageSize.value)||20;state.keywords=keywords.value;state.sinceDate=sinceInput.value;state.onlyLtxComments=onlyLtx.checked;newBatch(list)
    }
    if(action==='pause')pause()
    if(action==='resume')resume()
    if(action==='stop')stop()
    if(action==='copy')copyAll()
    if(action==='choose'&&!state.running){
      const task=state.tasks[Number(button.dataset.task)],candidate=task?.candidates?.[Number(button.dataset.candidate)]
      if(task&&candidate){task.movie=candidate;task.nextPage=1;task.nextPageUrl=null;task.pagesFetched=0;task.reviews=[];task.status='queued';task.error='';runQueue()}
    }
  })
  keywords.addEventListener('input',()=>{state.keywords=keywords.value;render()})
  sinceInput.addEventListener('change',()=>{state.sinceDate=sinceInput.value;render()})
  interval.addEventListener('change',()=>{state.interval=Number(interval.value)||8000;})
  pageSize.addEventListener('change',()=>{state.pageSize=Number(pageSize.value)||20})
  render()
  window.addEventListener('beforeunload',()=>{if(state.running){state.stopped=true;state.controller?.abort();}})
})()
