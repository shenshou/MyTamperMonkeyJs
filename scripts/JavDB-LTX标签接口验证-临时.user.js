// ==UserScript==
// @name         JavDB LTX 标签接口验证（临时）
// @namespace    https://github.com/shenshou/MyTamperMonkeyJs
// @version      0.2.2
// @description  对照验证 JavDB App 详情 API 携带与不携带登录凭据时的响应
// @match        https://javdb.com/v/*
// @require      https://cdnjs.cloudflare.com/ajax/libs/blueimp-md5/2.19.0/js/md5.min.js
// @grant        GM_xmlhttpRequest
// @connect      jdforrepam.com
// @downloadURL  https://raw.githubusercontent.com/shenshou/MyTamperMonkeyJs/test/javdb-ltx-tag-probe/scripts/JavDB-LTX%E6%A0%87%E7%AD%BE%E6%8E%A5%E5%8F%A3%E9%AA%8C%E8%AF%81-%E4%B8%B4%E6%97%B6.user.js
// @updateURL    https://raw.githubusercontent.com/shenshou/MyTamperMonkeyJs/test/javdb-ltx-tag-probe/scripts/JavDB-LTX%E6%A0%87%E7%AD%BE%E6%8E%A5%E5%8F%A3%E9%AA%8C%E8%AF%81-%E4%B8%B4%E6%97%B6.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict'

  const API_ORIGIN = 'https://jdforrepam.com'
  const SIGNATURE_SUFFIX = 'lpw6vgqzsp'
  const SIGNATURE_PREFIX = '71cf27bb3c0bcdf207b64abecddc970098c7421ee7203b9cdae54478478a199e7d5a6e1a57691123c1a931c057842fb73ba3b3c83bcd69c17ccf174081e3d8aa'
  const movieId = location.pathname.match(/^\/v\/([a-zA-Z0-9]+)(?:\/|$)/)?.[1]
  if (!movieId || document.getElementById('javdb-ltx-tag-probe')) return

  function buildLegacySignature() {
    const timestamp = Math.floor(Date.now() / 1000)
    return {
      timestamp,
      value: `${timestamp}.${SIGNATURE_SUFFIX}.${md5(`${timestamp}${SIGNATURE_PREFIX}`)}`,
    }
  }

  function gmGetJson(url, headers = {}) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        anonymous: true,
        url,
        headers: { Accept: 'application/json', 'Accept-Language': 'zh-TW', ...headers },
        timeout: 12000,
        onload(response) {
          let payload = null
          try { payload = JSON.parse(response.responseText) } catch {}
          if (response.status < 200 || response.status >= 300) {
            reject(new Error('HTTP ' + response.status + '；' + (payload?.message || payload?.action || response.responseText?.slice(0, 180) || '')))
            return
          }
          resolve({ status: response.status, payload })
        },
        onerror() { reject(new Error('跨域请求失败')) },
        ontimeout() { reject(new Error('请求超时')) },
      })
    })
  }

  function getWebCategoryTags() {
    const block = [...document.querySelectorAll('.panel-block')].find(node => {
      const label = node.querySelector('strong')?.textContent?.replace(/[：:]/g, '').trim()
      return label === '類別' || label === '类别'
    })
    return block ? [...block.querySelectorAll('.value a')].map(a => a.textContent.trim()).filter(Boolean) : []
  }

  function summarizeResponse(result, authMode) {
    const { status, payload } = result
    const movie = payload?.data?.movie ?? payload?.movie ?? null
    const rawTags = movie?.tags ?? movie?.categories ?? []
    const tags = Array.isArray(rawTags)
      ? rawTags.map(tag => typeof tag === 'string' ? tag.trim() : String(tag?.name || tag?.title || '')).filter(Boolean)
      : []
    return {
      authMode,
      httpStatus: status,
      businessSuccess: payload?.success === 1 || payload?.success === '1' || payload?.success === true,
      businessMessage: payload?.message || '',
      businessAction: payload?.action || '',
      returnedMovieId: String(movie?.id ?? ''),
      idMatches: movie ? String(movie.id ?? '') === movieId : null,
      number: String(movie?.number ?? ''),
      appTagCount: tags.length,
      appTags: tags,
      appHasLtx: tags.includes('LTX破解'),
      responseTopLevelKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
      responseDataKeys: payload?.data && typeof payload.data === 'object' ? Object.keys(payload.data) : [],
      responsePreview: payload && !movie ? JSON.stringify(payload).slice(0, 1200) : '',
    }
  }

  async function runApiProbe(path, authMode, token) {
    const signature = buildLegacySignature()
    const headers = { jdSignature: signature.value }
    if (token) headers.Authorization = /^Bearer\\s/i.test(token) ? token : 'Bearer ' + token
    try {
      const result = await gmGetJson(API_ORIGIN + path, headers)
      return {
        signatureTimestamp: signature.timestamp,
        signatureHeader: 'jdSignature',
        signatureMode: token
          ? 'legacy jdSignature + Authorization Bearer; anonymous transport; no JavDB cookies'
          : 'legacy jdSignature only; anonymous transport; no Authorization; no JavDB cookies',
        ...summarizeResponse(result, authMode),
      }
    } catch (error) {
      return {
        signatureTimestamp: signature.timestamp,
        signatureHeader: 'jdSignature',
        authMode,
        requestError: error?.message || String(error),
      }
    }
  }

  async function probe(token) {
    const path = '/api/v4/movies/' + encodeURIComponent(movieId)
    const webTags = getWebCategoryTags()
    const anonymous = await runApiProbe(path, 'A: 不带 Authorization', null)
    const authenticated = token
      ? await runApiProbe(path, 'B: 携带 Authorization Bearer', token)
      : { authMode: 'B: 携带 Authorization Bearer', skipped: true, reason: '当前页面 localStorage 中未读取到 jb_appAuthorization' }

    return {
      request: 'GET ' + path,
      requestedMovieId: movieId,
      tokenFound: Boolean(token),
      tokenReadFrom: '当前 JavDB 页面 localStorage["jb_appAuthorization"]；仅点击按钮时读取',
      tokenHandling: '不显示、不写入存储、不上传到其他域名；仅用于本次发往 jdforrepam.com 的 B 请求',
      anonymousResult: anonymous,
      authorizationResult: authenticated,
      webTagCount: webTags.length,
      webTags,
      webHasLtx: webTags.includes('LTX破解'),
      comparison: {
        anonymousSuccess: anonymous.businessSuccess === true,
        authorizationSuccess: authenticated.businessSuccess === true,
        anonymousReturnedMovieId: anonymous.returnedMovieId || '',
        authorizationReturnedMovieId: authenticated.returnedMovieId || '',
      },
    }
  }

  const host = document.createElement('div')
  host.id = 'javdb-ltx-tag-probe'
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `<style>
    :host{all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483647;font:13px/1.5 system-ui,sans-serif;color:#172033}
    button{border:0;border-radius:9px;padding:10px 14px;background:#1d4ed8;color:#fff;font:600 13px system-ui;cursor:pointer;box-shadow:0 4px 18px #0003}
    button:disabled{opacity:.6;cursor:wait}.result{display:none;margin-top:8px;width:min(440px,calc(100vw - 36px));max-height:48vh;overflow:auto;padding:10px;border:1px solid #cbd5e1;border-radius:9px;background:#fff;box-shadow:0 8px 28px #0003;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.55 ui-monospace,monospace}
    .result.show{display:block}
  </style><button type="button">验证 App 详情 API（旧版 jdSignature）</button><pre class="result" aria-live="polite"></pre>`
  document.documentElement.append(host)
  const button = shadow.querySelector('button')
  const result = shadow.querySelector('.result')
  button.addEventListener('click', async () => {
    button.disabled = true
    result.classList.add('show')
    result.textContent = '正在验证详情 API：先匿名请求，再读取本页登录凭据进行对照请求…'
    try {
      // 按用户授权，仅在主动点击后读取；不持久化、不显示 Token。
      const token = localStorage.getItem('jb_appAuthorization')?.trim() || ''
      result.textContent = JSON.stringify(await probe(token), null, 2)
    } catch (error) {
      result.textContent = '验证失败：' + (error?.message || String(error))
    } finally {
      button.disabled = false
    }
  })
})()
