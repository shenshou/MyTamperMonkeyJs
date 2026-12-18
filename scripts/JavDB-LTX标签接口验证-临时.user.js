// ==UserScript==
// @name         JavDB LTX 标签接口验证（临时）
// @namespace    https://github.com/shenshou/MyTamperMonkeyJs
// @version      0.1.0
// @description  手动验证 JavDB 网页影片 ID 是否可用于 App 详情接口，并对照 LTX破解 标签
// @match        https://javdb.com/v/*
// @grant        GM_getValue
// @grant        GM_setValue
// @downloadURL  https://raw.githubusercontent.com/shenshou/MyTamperMonkeyJs/test/javdb-ltx-tag-probe/scripts/JavDB-LTX标签接口验证-临时.user.js
// @updateURL    https://raw.githubusercontent.com/shenshou/MyTamperMonkeyJs/test/javdb-ltx-tag-probe/scripts/JavDB-LTX标签接口验证-临时.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict'

  const API_ORIGIN = 'https://jdforrepam.com'
  const APP_KEY_ID = 'zgderkluz0'
  const APP_KEY_SECRET = 'e1184d85e8e82e466ecc6d6932462eeae0ef6856f15288222234d107b1f812b6'
  const DEVICE_KEY = 'javdb-ltx-tag-probe-device-v1'
  const encoder = new TextEncoder()
  const movieId = location.pathname.match(/^\/v\/([a-zA-Z0-9]+)(?:\/|$)/)?.[1]
  if (!movieId || document.getElementById('javdb-ltx-tag-probe')) return

  function bytesToHex(bytes) {
    return [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
  }
  async function sha256Hex(value) {
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value))
    return bytesToHex(new Uint8Array(digest))
  }
  async function hmacSha256Hex(secret, message) {
    const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
    return bytesToHex(new Uint8Array(signature))
  }
  function randomHex(size = 16) {
    return bytesToHex(crypto.getRandomValues(new Uint8Array(size)))
  }
  async function buildHeaders(deviceId, secret, method, path, query = '', body = '') {
    const ts = String(Math.floor(Date.now() / 1000))
    const nonce = randomHex(16)
    const bodyHash = await sha256Hex(body)
    const canonical = ['JD2', method, path, query, bodyHash, ts, nonce, deviceId].join('\n')
    return {
      'X-JD-Ts': ts,
      'X-JD-Nonce': nonce,
      'X-JD-Sign': await hmacSha256Hex(secret, canonical),
    }
  }
  async function fetchWithTimeout(url, options) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    try {
      return await fetch(url, { ...options, signal: controller.signal })
    } finally {
      clearTimeout(timer)
    }
  }
  async function registerDevice() {
    const path = '/api/v2/devices'
    const body = JSON.stringify({ platform: 'android', app_version: 'official', app_version_number: '1.9.44' })
    const headers = {
      Accept: 'application/json',
      'Accept-Language': 'zh-CN',
      'Content-Type': 'application/json',
      'X-JD-Key': APP_KEY_ID,
      ...await buildHeaders(APP_KEY_ID, APP_KEY_SECRET, 'POST', path, '', body),
    }
    const response = await fetchWithTimeout(API_ORIGIN + path, {
      method: 'POST', headers, body, credentials: 'omit', cache: 'no-store',
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok || !(payload?.success === 1 || payload?.success === true) ||
        !payload?.data?.device_id || !payload?.data?.device_secret) {
      throw new Error('设备登记失败：HTTP ' + response.status + '；' + (payload?.message || payload?.action || '响应结构无效'))
    }
    const device = { id: String(payload.data.device_id), secret: String(payload.data.device_secret) }
    await GM_setValue(DEVICE_KEY, device)
    return device
  }
  async function getDevice() {
    let device = null
    try { device = await GM_getValue(DEVICE_KEY, null) } catch {}
    if (device && typeof device.id === 'string' && device.id && typeof device.secret === 'string' && device.secret) return device
    return registerDevice()
  }
  function getWebCategoryTags() {
    const block = [...document.querySelectorAll('.panel-block')].find(node => {
      const label = node.querySelector('strong')?.textContent?.replace(/[：:]/g, '').trim()
      return label === '類別' || label === '类别'
    })
    return block ? [...block.querySelectorAll('.value a')].map(a => a.textContent.trim()).filter(Boolean) : []
  }
  async function probe() {
    const device = await getDevice()
    const path = '/api/v4/movies/' + encodeURIComponent(movieId)
    const headers = {
      Accept: 'application/json',
      'Accept-Language': 'zh-CN',
      'X-JD-Device': device.id,
      ...await buildHeaders(device.id, device.secret, 'GET', path),
    }
    const response = await fetchWithTimeout(API_ORIGIN + path, {
      method: 'GET', headers, credentials: 'omit', cache: 'no-store',
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) throw new Error('详情接口返回 HTTP ' + response.status + '；' + (payload?.message || payload?.action || ''))
    if (!(payload?.success === 1 || payload?.success === true) || !payload?.data?.movie) {
      throw new Error('详情接口业务失败：' + (payload?.message || payload?.action || '缺少 data.movie'))
    }
    const movie = payload.data.movie
    const tags = Array.isArray(movie.tags) ? movie.tags.map(tag => String(tag?.name || '')).filter(Boolean) : []
    const webTags = getWebCategoryTags()
    return {
      requestedMovieId: movieId,
      returnedMovieId: String(movie.id ?? ''),
      idMatches: String(movie.id ?? '') === movieId,
      number: String(movie.number ?? ''),
      appTagCount: tags.length,
      appTags: tags,
      appHasLtx: tags.includes('LTX破解'),
      webTagCount: webTags.length,
      webTags,
      webHasLtx: webTags.includes('LTX破解'),
      tagResultMatches: tags.includes('LTX破解') === webTags.includes('LTX破解'),
    }
  }

  const host = document.createElement('div')
  host.id = 'javdb-ltx-tag-probe'
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `<style>
    :host{all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483647;font:13px/1.5 system-ui,sans-serif;color:#172033}
    button{border:0;border-radius:9px;padding:10px 14px;background:#1d4ed8;color:#fff;font:600 13px system-ui;cursor:pointer;box-shadow:0 4px 18px #0003}
    button:disabled{opacity:.6;cursor:wait}.result{display:none;margin-top:8px;width:min(420px,calc(100vw - 36px));max-height:45vh;overflow:auto;padding:10px;border:1px solid #cbd5e1;border-radius:9px;background:#fff;box-shadow:0 8px 28px #0003;white-space:pre-wrap;overflow-wrap:anywhere;font:11px/1.55 ui-monospace,monospace}
    .result.show{display:block}
  </style><button type="button">验证当前影片 LTX 标签接口</button><pre class="result" aria-live="polite"></pre>`
  document.documentElement.append(host)
  const button = shadow.querySelector('button')
  const result = shadow.querySelector('.result')
  button.addEventListener('click', async () => {
    button.disabled = true
    result.classList.add('show')
    result.textContent = '正在验证：' + movieId + ' …'
    try {
      const data = await probe()
      result.textContent = JSON.stringify(data, null, 2)
    } catch (error) {
      result.textContent = '验证失败：' + (error?.message || String(error))
    } finally {
      button.disabled = false
    }
  })
})()
