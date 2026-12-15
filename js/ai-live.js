/* =========================================================
   js/ai-live.js —— 真实模型传输层（OpenAI 兼容，电脑端可用）
   ------------------------------------------------------------
   为什么必须单独一个模块：
     · js/ai-service.js 是**纯数据层**（零网络），并有静态守卫断言
       其源码不含 fetch / XMLHttpRequest / WebSocket；
       而且 test/ai-service.test.js 明确断言 `mode:'live'` 必须被拒
       （bad-mode）。所以真实 HTTP **不能**塞进 ai-service，
       aiRequest 的契约也一个字都不改。
     · 于是把「真正的网络」全部收在本模块里；对上层暴露的返回形状
       与 ai-service 完全一致：{ok:true,data,meta} / {ok:false,error:{code,message}}。

   安全边界（硬约束，改动前先读）：
     ① **密钥只在内存**：模块级变量 `_key`，刷新即清空。
        绝不写 localStorage / sessionStorage / 备份 / 调试日志 / console，
        也不出现在任何返回值、错误文案或 UI 文案里。
     ② 出错信息统一走 _short() 清洗，**二次确认密钥字面量不会外泄**。
     ③ **默认只放行本机回环与局域网**（127.0.0.1 / localhost / ::1 /
        10.x / 192.168.x / 172.16-31.x / 169.254.x / *.local）。
        连公网必须显式把 allowCloud 打开（界面上单独勾选）。
     ④ **授权门禁照旧**：复用 ai-service 暴露的 aiConsentAllows()，
        未同意一律 ai-disabled —— 这里不会也不可能绕过它。
     ⑤ **只发汇总数据**：请求体里的账本上下文来自 aiBuildPayload()
        的字段白名单输出（收支合计 / 分类占比 / 周期），绝不发明细。
     ⑥ 返回体复用 aiValidateResponse() 校验，不另写一套校验逻辑。

   依赖（全局，均由更早加载的脚本定义）：
     aiConsentAllows / aiEmitDebug / aiBuildPayload / aiValidateResponse
     AI_SCHEMA_VERSION / AI_REPLY_MAX
   ========================================================= */

/* 默认超时：真机实测生成建议常需 6s+，15s 会频繁误判超时（曾出现 ms:15004 的 timeout），
   故调到 30s。用户仍可在「请求超时」输入框里改（1s–60s）。 */
const AI_LIVE_DEFAULT_TIMEOUT = 30000;
const AI_LIVE_MIN_TIMEOUT     = 1000;
const AI_LIVE_MAX_TIMEOUT     = 60000;
const AI_LIVE_SYS_PROMPT =
  'You are the assistant inside a personal bookkeeping app. ' +
  'Answer briefly and concretely, in the user\'s language. ' +
  'Below is the user\'s AGGREGATED monthly data as JSON ' +
  '(period / totals / category shares only — no line-item details): ';

/* 错误码 → 一句中文（中文原文同时是 EN_DICT 的 key，UI 用 t() 取英文）。
   与 ai-service 的 AI_ERR_TEXT() 同风格；本表只属于传输层。 */
function AI_LIVE_ERR_TEXT() {
  return {
    'ai-not-configured': '尚未配置模型服务',
    'ai-not-tested':     '请先点「测试连接」',
    'cloud-not-allowed': '已阻止连接非本地地址（需勾选「允许连接云端地址」）',
    'bad-url':           '服务地址格式不对',
    'bad-scheme':        '服务地址必须以 http:// 或 https:// 开头',
    'bad-timeout':       '超时时间不合法',
    'bad-request':       '请求参数不合法',
    'ai-disabled':       'AI 功能未启用',
    'timeout':           '请求超时，请稍后再试',
    'service-error':     'AI 服务出错',
    'http-401':          '服务拒绝了请求（401，请检查密钥）',
    'http-403':          '服务拒绝了请求（403，无权限）',
    'http-404':          '服务地址不对或接口不存在（404）',
    'http-405':          '该地址不支持此请求方式（405）',
    'http-429':          '请求过于频繁（429）',
    'http-400':          '请求被拒绝（400）：多半是模型名称不存在或参数不被支持',
    'http-5xx':          '服务端返回错误（5xx），请稍后重试',
    'empty-response':    'AI 返回为空',
    'bad-response':      'AI 返回格式不对，已丢弃',
    'network-error':     '网络连接失败（可能是跨域 CORS 被浏览器拦截，或地址不可达）'
  };
}

/* 仅内存的状态：配置 + 密钥 + 最近一次探测结果 */
let _cfg   = { baseUrl: '', model: '', timeoutMs: AI_LIVE_DEFAULT_TIMEOUT, allowCloud: false };
let _key   = '';        // ⚠️ 永不落盘、永不外传
let _probe = null;

function _trim(v) { return (typeof v === 'string') ? v.trim() : ''; }
function _has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }

function _fail(code, extra) {
  const text = AI_LIVE_ERR_TEXT();
  const msg = text[code] || text['service-error'];
  return extra === undefined
    ? { ok: false, error: { code: code, message: msg } }
    : { ok: false, error: { code: code, message: msg, extra: extra } };
}
function _ok(data, meta) { return meta ? { ok: true, data: data, meta: meta } : { ok: true, data: data }; }

/* 清洗错误文本：截断 + 抠掉密钥字面量（双保险） */
function _short(e) {
  let s = String((e && e.message) || e || '');
  if (_key) s = s.split(_key).join('***');
  return s.slice(0, 120);
}

/* 区分「网络/跨域拦截」与其他错误：浏览器里 CORS 失败、断网、DNS 失败
   都表现为 fetch 抛 TypeError（'Failed to fetch'），与真正的服务端 4xx/5xx 分开，
   给出可执行的下一步提示，而不是笼统的「服务出错」。 */
function _netFail(e) {
  const isNet = !!e && (
    e.name === 'TypeError' || e.name === 'NetworkError' ||
    (typeof e.message === 'string' && /Failed to fetch|NetworkError|network/i.test(e.message))
  );
  return isNet ? _fail('network-error', _short(e)) : _fail('service-error', _short(e));
}

/* 网络层失败后再补一次「no-cors 探针」，把两种完全不同的原因分开：
   - no-cors 请求能发出（拿到 opaque 响应）→ 地址可达，纯粹是 CORS 被服务端拒绝；
   - no-cors 也失败 → 地址根本不可达（DNS / TLS / 网络被阻断，或地址本身写错）。
   这样「网络连接失败」不再是一句含糊话，而是能直接指向下一步动作。
   探针只发一次 GET、不带任何密钥、不读响应内容。 */
function _netDiag(url, timeoutMs) {
  if (typeof fetch !== 'function') return Promise.resolve('unreachable');
  const ms = Math.max(800, Math.min(Number(timeoutMs) || 3000, 5000));
  let ctrl = null;
  let timer = null;
  try { ctrl = (typeof AbortController === 'function') ? new AbortController() : null; } catch (e) { /* 忽略 */ }
  const opts = { method: 'GET', mode: 'no-cors', cache: 'no-store' };
  if (ctrl) opts.signal = ctrl.signal;
  const guard = new Promise(function (resolve) {
    timer = setTimeout(function () {
      if (ctrl) { try { ctrl.abort(); } catch (e) { /* 忽略 */ } }
      resolve('unreachable');
    }, ms);
  });
  const work = Promise.resolve().then(function () {
    if (!aiConsentAllows()) return 'disabled';
    try { return fetch(url, opts); }
    catch (e) { return Promise.reject(e); }
  }).then(function (res) { return res === 'disabled' ? res : 'cors'; }, function () { return 'unreachable'; });
  return Promise.race([work, guard]).then(function (v) {
    if (timer) clearTimeout(timer);
    return v;
  });
}

/* ---------- URL 解析（不依赖 URL 构造函数，WebView/沙箱都稳） ---------- */
const _AI_LIVE_URL_RE = /^(https?):\/\/([^/?#]+)(\/[^?#]*)?/i;

function _parseBase(raw) {
  const u = _trim(raw);
  if (!u) return null;
  const m = _AI_LIVE_URL_RE.exec(u);
  if (!m) {
    /* 有协议但不是 http(s)：单独给一个更准的错误码 */
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return { badScheme: true };
    return null;
  }
  const host = _hostOf(m[2]);
  if (!host) return null;
  return {
    scheme: m[1].toLowerCase(),
    host: host,
    /* 规范化：剥掉用户误粘的端点后缀 + 去掉末尾斜杠，避免拼出 //chat/completions */
    url: _stripKnownSuffix((m[1].toLowerCase() + '://' + m[2] + (m[3] || '')).replace(/\/+$/, ''))
  };
}

function _hostOf(authority) {
  let a = String(authority || '');
  const at = a.lastIndexOf('@');                 // 不吃 user:pass@ 形式
  if (at >= 0) a = a.slice(at + 1);
  if (a.charAt(0) === '[') {                     // IPv6 字面量
    const close = a.indexOf(']');
    return close > 0 ? a.slice(1, close) : '';
  }
  const colon = a.lastIndexOf(':');
  return colon >= 0 ? a.slice(0, colon) : a;
}

/* 用户可能把完整端点当 base 粘贴进来（如 …/v1/chat/completions）。
   去掉已知端点后缀，避免后面再拼一次变成 …/chat/completions/chat/completions。
   只剥「我们之后会重新拼上的端点」，绝不删 /v1 之类有意义路径前缀。 */
function _stripKnownSuffix(url) {
  return url.replace(/\/(chat\/completions|models|completions)$/i, '');
}

function aiLiveIsLoopback(host) {
  const h = String(host || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || /\.localhost$/.test(h);
}
function aiLiveIsPrivateLan(host) {
  const h = String(host || '').toLowerCase();
  if (/^10\./.test(h)) return true;
  if (/^192\.168\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/\.local$/.test(h)) return true;
  return false;
}
/** 该主机在给定 allowCloud 下是否放行 */
function aiLiveHostAllowed(host, allowCloud) {
  if (allowCloud) return true;
  return aiLiveIsLoopback(host) || aiLiveIsPrivateLan(host);
}

function _baseInfo() {
  if (!_cfg.baseUrl) return null;
  const p = _parseBase(_cfg.baseUrl);
  return (p && !p.badScheme) ? p : null;
}

/* ---------- 配置（读写；读出来的永不含密钥） ---------- */
function aiLiveGetConfig() {
  const b = _baseInfo();
  const isCloud = b ? !(aiLiveIsLoopback(b.host) || aiLiveIsPrivateLan(b.host)) : false;
  return {
    baseUrl: _cfg.baseUrl,
    model: _cfg.model,
    timeoutMs: _cfg.timeoutMs,
    allowCloud: !!_cfg.allowCloud,
    hasKey: _key.length > 0,          // 只暴露「有没有」，绝不暴露内容
    host: b ? b.host : '',
    isCloud: isCloud
  };
}

/**
 * 局部更新配置。返回 {ok:true,data:config} / {ok:false,error:{code,message}}。
 * 校验：URL 必须 http(s) 且（默认）只能是回环/局域网；超时收敛到 [1s,60s]。
 */
function aiLiveSetConfig(patch) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const draft = {
    baseUrl: _cfg.baseUrl,
    model: _cfg.model,
    timeoutMs: _cfg.timeoutMs,
    allowCloud: _cfg.allowCloud
  };
  if (_has(p, 'allowCloud')) draft.allowCloud = !!p.allowCloud;
  if (_has(p, 'model')) draft.model = _trim(p.model).slice(0, 120);
  if (_has(p, 'timeoutMs')) {
    const n = Number(p.timeoutMs);
    if (!isFinite(n)) return _fail('bad-timeout');
    draft.timeoutMs = Math.min(AI_LIVE_MAX_TIMEOUT, Math.max(AI_LIVE_MIN_TIMEOUT, Math.round(n)));
  }
  if (_has(p, 'baseUrl')) {
    const raw = _trim(p.baseUrl);
    if (!raw) {
      draft.baseUrl = '';
    } else {
      const parsed = _parseBase(raw);
      if (!parsed) return _fail('bad-url');
      if (parsed.badScheme) return _fail('bad-scheme');
      if (!aiLiveHostAllowed(parsed.host, draft.allowCloud)) {
        return _fail('cloud-not-allowed', parsed.host);
      }
      draft.baseUrl = parsed.url;
    }
  }
  /* 关闭 allowCloud 后，已存的公网地址必须一并拒绝（否则会留下后门） */
  if (draft.baseUrl) {
    const chk = _parseBase(draft.baseUrl);
    if (chk && !chk.badScheme && !aiLiveHostAllowed(chk.host, draft.allowCloud)) {
      return _fail('cloud-not-allowed', chk.host);
    }
  }
  _cfg = draft;
  _probe = null;                       // 配置变了，旧的连接结论作废
  return _ok(aiLiveGetConfig());
}

/** 写入密钥（仅内存）。**没有**任何对应的读取接口是故意的。 */
function aiLiveSetKey(k) { _key = _trim(k).slice(0, 400); _probe = null; return _key.length > 0; }
function aiLiveClearKey() { _key = ''; _probe = null; return true; }
function aiLiveHasKey() { return _key.length > 0; }
function aiLiveReset() { _cfg = { baseUrl: '', model: '', timeoutMs: AI_LIVE_DEFAULT_TIMEOUT, allowCloud: false }; _key = ''; _probe = null; return true; }

function aiLiveConfigured() { return !!(_cfg.baseUrl && _cfg.model); }
function aiLiveIsCloud() { const b = _baseInfo(); return !!b && !(aiLiveIsLoopback(b.host) || aiLiveIsPrivateLan(b.host)); }
function aiLiveLastProbe() {
  if (!_probe) return null;
  return { ok: _probe.ok, at: _probe.at, ms: _probe.ms, status: _probe.status, endpoint: _probe.endpoint };
}
/** 「现在这次对话会不会真的走网络」：已配置 + 已授权 + 探测成功，三者缺一不可 */
function aiLiveActive() { return aiLiveConfigured() && aiConsentAllows() && !!(_probe && _probe.ok); }

/* ---------- HTTP 底座 ---------- */
function _httpCode(status) {
  const s = Number(status) || 0;
  if (s === 401 || s === 403) return 'http-' + s;
  if (s === 404 || s === 405) return 'http-' + s;
  if (s === 429) return 'http-' + s;
  /* 400/422：请求体或模型名被拒（OpenAI 兼容服务最常见的「模型不存在」）。
     以前这里一律落到 service-error，把「模型名写错」诊断成「服务出错」。 */
  if (s === 400 || s === 422) return 'http-400';
  if (s >= 500) return 'http-5xx';                 // 服务端自身故障，与用户配置无关
  return 'service-error';
}

/* 从出错响应体里抠出「服务端自己说的话」（OpenAI 兼容：{error:{message,code}}）。
   只取一句、截断、去敏；空白或解析失败时返回空串——绝不让它取代稳定的错误码。 */
function _serverErrInfo(txt) {
  if (!txt) return '';
  let d = null;
  try { d = JSON.parse(txt); } catch (e) { return _short(txt); }
  const err = (d && d.error) || d;
  let s = '';
  if (typeof err === 'string') s = err;
  else if (err && typeof err.message === 'string') s = err.message;
  else if (err && typeof err.msg === 'string') s = err.msg;
  else if (d && typeof d.message === 'string') s = d.message;
  return s ? _short(s) : '';
}

function _http(method, url, body, timeoutMs) {
  // 连接探测的回退请求在异步响应之后执行，发出每一步前重新检查授权。
  if (!aiConsentAllows()) return Promise.resolve(_fail('ai-disabled'));
  const headers = { 'Accept': 'application/json' };
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  if (_key) {
    headers['Authorization'] = 'Bearer ' + _key;   // OpenAI 兼容通用
    headers['api-key'] = _key;                     // MiMo 官方首选（mimo.xiaomi.com 文档 Method 1）
  }

  const opts = { method: method, headers: headers, cache: 'no-store' };
  if (body !== undefined && body !== null) opts.body = JSON.stringify(body);

  const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
  if (ctrl) opts.signal = ctrl.signal;

  let timer = null;
  let timedOut = false;

  const guard = new Promise(function (resolve) {
    timer = setTimeout(function () {
      timedOut = true;
      if (ctrl) { try { ctrl.abort(); } catch (e) { /* 忽略 */ } }
      resolve(_fail('timeout'));
    }, Math.max(500, Number(timeoutMs) || AI_LIVE_DEFAULT_TIMEOUT));
  });

  const work = new Promise(function (resolve) {
    let settled = false;
    function fin(v) { if (settled) return; settled = true; resolve(v); }
    let p;
    try { p = fetch(url, opts); }
    catch (e) { fin(_netFail(e)); return; }
    Promise.resolve(p).then(function (res) {
      const status = res && res.status;
      const readBody = (res && typeof res.text === 'function') ? res.text() : Promise.resolve('');
      return Promise.resolve(readBody).then(function (txt) {
        if (!(status >= 200 && status < 300)) {
          const f = _fail(_httpCode(status), status);
          const detail = _serverErrInfo(txt);      // 服务端原话（已去敏），供 UI 给出可执行原因
          if (detail) f.error.detail = detail;
          fin(f); return;
        }
        if (!txt || !_trim(txt)) { fin(_fail('empty-response')); return; }
        let data;
        try { data = JSON.parse(txt); } catch (e) { fin(_fail('bad-response')); return; }
        fin({ ok: true, body: data, status: status });
      });
    }).catch(function (e) {
      if (timedOut || settled) return;         // 超时已判定，别覆盖
      if (e && e.name === 'AbortError') { fin(_fail('timeout')); return; }
      fin(_netFail(e));
    });
  });

  return Promise.race([work, guard]).then(function (r) {
    if (timer) clearTimeout(timer);
    return r;
  });
}

/* ---------- 从 OpenAI 兼容响应里取出正文 ---------- */
function _extractReply(body) {
  if (!body || typeof body !== 'object') return '';
  const ch = body.choices;
  if (Array.isArray(ch) && ch.length) {
    const c0 = ch[0] || {};
    const m = c0.message || c0.delta;
    if (m && typeof m.content === 'string') return m.content;
    if (typeof c0.text === 'string') return c0.text;       // 兼容 /completions
  }
  if (typeof body.response === 'string') return body.response;  // 兼容 Ollama 原生
  return '';
}

/* ---------- 测试连接 ---------- */
/**
 * 探测服务可用性：优先 GET {base}/models（能顺带核对模型列表）；
 * 若该服务没有列表端点（MiMo 等很多兼容服务都不提供），或列表不可用，
 * 则回退为一次极小 POST /chat/completions 探活。
 * 绝不会因「列表查不到」就断言模型不可用——列表只是可选校验，chat 才是真实能力。
 * 结果缓存在内存里，只有探测成功，aiLiveActive() 才会为真（对话才会真的走网络）。
 */
function aiLiveProbe(timeoutMs) {
  const t0 = Date.now();
  if (!aiConsentAllows()) { aiEmitDebug({ task: 'probe', mode: 'live', ok: false, code: 'ai-disabled', ms: Date.now() - t0 }); return Promise.resolve(_fail('ai-disabled')); }
  if (!aiLiveConfigured()) { aiEmitDebug({ task: 'probe', mode: 'live', ok: false, code: 'ai-not-configured', ms: Date.now() - t0 }); return Promise.resolve(_fail('ai-not-configured')); }
  const b = _baseInfo();
  if (!b) { return Promise.resolve(_fail('bad-url')); }
  if (!aiLiveHostAllowed(b.host, _cfg.allowCloud)) {
    aiEmitDebug({ task: 'probe', mode: 'live', ok: false, code: 'cloud-not-allowed', ms: Date.now() - t0 });
    return Promise.resolve(_fail('cloud-not-allowed', b.host));
  }
  const ms = Math.max(500, Number(timeoutMs) || _cfg.timeoutMs);

  return _http('GET', b.url + '/models', null, ms).then(function (r) {
    if (r.ok) return { r: r, endpoint: 'models' };   // 列表可用：直接用它核对模型
    // 列表不可用（404/401/403/网络错…）：回退到最小 chat 探活，不把列表失败误判为模型不可用
    return _http('POST', b.url + '/chat/completions', {
      model: _cfg.model,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      stream: false
    }, ms).then(function (r2) { return { r: r2, endpoint: 'chat' }; });
  }).then(function (out) {
    const r = out.r;
    const endpoint = out.endpoint;
    const elapsed = Date.now() - t0;
    let modelFound = null;
    if (r.ok && endpoint === 'models') {
      const arr = (r.body && (r.body.data || r.body.models)) || null;
      if (Array.isArray(arr)) {
        const ids = arr.map(function (x) { return _trim(x && (x.id || x.name)); }).filter(Boolean);
        if (ids.length && _cfg.model) modelFound = ids.indexOf(_cfg.model) >= 0;
      }
    }
    const ok = !!r.ok;
    _probe = { ok: ok, at: Date.now(), ms: elapsed, status: ok ? r.status : (r.error && r.error.code) || 'error', endpoint: endpoint };
    aiEmitDebug({ task: 'probe', mode: 'live', ok: ok, code: ok ? null : (r.error && r.error.code), ms: elapsed });
    if (!ok) {
      const err = r.error || _fail('service-error');
      err.target = b.url;                       // 真正发出去的地址：地址写错时一眼可见
      if (err.code === 'network-error') {
        return _netDiag(b.url, Math.min(ms, 5000)).then(function (kind) {
          if (kind === 'disabled') return _fail('ai-disabled');
          err.netKind = kind;                   // 'cors' → 跨域被拒；'unreachable' → 不可达
          _probe.status = 'network-error/' + kind;
          return { ok: false, error: err, probe: aiLiveLastProbe() };
        });
      }
      return { ok: false, error: err, probe: aiLiveLastProbe() };
    }
    return _ok({ ms: elapsed, status: r.status, endpoint: endpoint, modelFound: modelFound }, { mode: 'live' });
  });
}

/* ---------- 对话（真实模型） ---------- */
/**
 * @param {object} req { message, month, records }
 * 返回形状与 aiRequest 一致：{ok:true,data:{schemaVersion,task:'chat',reply,references},meta}
 */
function aiLiveChat(req) {
  const t0 = Date.now();
  const r0 = (req && typeof req === 'object') ? req : {};
  const done = function (ok, code) {
    aiEmitDebug({ task: 'chat', mode: 'live', ok: !!ok, code: code || null, ms: Date.now() - t0 });
  };

  if (!aiConsentAllows()) { done(false, 'ai-disabled'); return Promise.resolve(_fail('ai-disabled')); }
  if (!aiLiveConfigured()) { done(false, 'ai-not-configured'); return Promise.resolve(_fail('ai-not-configured')); }
  if (!(_probe && _probe.ok)) { done(false, 'ai-not-tested'); return Promise.resolve(_fail('ai-not-tested')); }
  const b = _baseInfo();
  if (!b) { done(false, 'bad-url'); return Promise.resolve(_fail('bad-url')); }
  if (!aiLiveHostAllowed(b.host, _cfg.allowCloud)) { done(false, 'cloud-not-allowed'); return Promise.resolve(_fail('cloud-not-allowed', b.host)); }

  const msg = _trim(r0.message);
  if (!msg) { done(false, 'bad-request'); return Promise.resolve(_fail('bad-request')); }

  /* 账本上下文一律走 aiBuildPayload（字段白名单）—— 只发汇总，不发明细 */
  const built = aiBuildPayload({ task: 'chat', month: r0.month, records: r0.records, message: msg });
  if (!built.ok) { done(false, built.error && built.error.code); return Promise.resolve(built); }
  const payload = built.data;

  const maxLen = (typeof AI_MAX_MESSAGE === 'number') ? AI_MAX_MESSAGE : 500;
  const userMsg = msg.length > maxLen ? msg.slice(0, maxLen) : msg;

  const body = {
    model: _cfg.model,
    messages: [
      { role: 'system', content: AI_LIVE_SYS_PROMPT + JSON.stringify(payload) },
      { role: 'user', content: userMsg }
    ],
    stream: false,
    temperature: 0.3
  };

  return _http('POST', b.url + '/chat/completions', body, _cfg.timeoutMs).then(function (r) {
    if (!r.ok) { done(false, r.error && r.error.code); return r; }
    let txt = _trim(_extractReply(r.body));
    if (!txt) { done(false, 'empty-response'); return _fail('empty-response'); }
    const maxReply = (typeof AI_REPLY_MAX === 'number') ? AI_REPLY_MAX : 2000;
    if (txt.length > maxReply) txt = txt.slice(0, maxReply);
    /* 复用 ai-service 的响应校验（不另写一套） */
    const vr = aiValidateResponse({
      schemaVersion: (typeof AI_SCHEMA_VERSION === 'number') ? AI_SCHEMA_VERSION : 1,
      task: 'chat',
      reply: txt,
      references: payload && payload.month ? [payload.month] : []
    }, 'chat');
    done(vr.ok, vr.ok ? null : (vr.error && vr.error.code));
    if (!vr.ok) return vr;
    return _ok(vr.data, { task: 'chat', mode: 'live', model: _cfg.model });
  });
}

/* ---------- 从模型文本里取出 JSON 对象 ----------
   兼容：裸 JSON / ```json 围栏 / 夹杂说明文字。取第一个 { 到最后一个 }。 */
function _extractJson(text) {
  if (!text) return null;
  let s = String(text).trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(s);
  if (fence) s = fence[1].trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first < 0 || last <= first) return null;
  const cand = s.slice(first, last + 1);
  try { return JSON.parse(cand); } catch (e) { return null; }
}

/* 系统提示（分析 / 记账）。中文原文也是 EN_DICT 的 key，UI 用 t() 取英文。 */
const AI_LIVE_SYS_ANALYZE =
  'You are the assistant inside a personal bookkeeping app. ' +
  'Analyze the user\'s AGGREGATED monthly data (JSON with period / totals / category shares / optional budget only — NO line-item details). ' +
  'Reply with a JSON object ONLY, no markdown, of this exact shape: ' +
  '{"summary":{"expense":<number>,"income":<number>,"net":<number>,"topCategory":<string|null>,"dailyAvgExpense":<number>},' +
  '"advice":[<string>,...],"highlights":[<string>,...]}. ' +
  'Use the provided totals for the summary numbers; write concise, practical advice in the user\'s language based ONLY on this data.';

const AI_LIVE_SYS_BOOKKEEP =
  'You are the assistant inside a personal bookkeeping app. ' +
  'From the user\'s natural-language description, extract one or more bookkeeping entries. ' +
  'You are given the AGGREGATED monthly context (category list, totals) — use ONLY the provided catId values. ' +
  'Reply with a JSON object ONLY, no markdown, of this exact shape: ' +
  '{"drafts":[{"type":"expense|income","catId":"<known catId>","amount":<number>,"date":"YYYY-MM-DD","note":"<short, <=30 chars>"}],"confirmRequired":true}. ' +
  'Infer date as today (YYYY-MM-DD) if not stated; note optional and short; do NOT include an id or any extra fields.';

/* ---------- 消费分析（真实模型） ----------
   与 aiLiveChat 同一套守卫；上下文来自 aiBuildPayload（字段白名单，只发汇总）；
   要求模型输出 JSON，解析后注入契约字段再复用 aiValidateResponse 校验。 */
function aiLiveAnalyze(req) {
  const t0 = Date.now();
  const r0 = (req && typeof req === 'object') ? req : {};
  const done = function (ok, code) {
    aiEmitDebug({ task: 'analyze', mode: 'live', ok: !!ok, code: code || null, ms: Date.now() - t0 });
  };

  if (!aiConsentAllows()) { done(false, 'ai-disabled'); return Promise.resolve(_fail('ai-disabled')); }
  if (!aiLiveConfigured()) { done(false, 'ai-not-configured'); return Promise.resolve(_fail('ai-not-configured')); }
  if (!(_probe && _probe.ok)) { done(false, 'ai-not-tested'); return Promise.resolve(_fail('ai-not-tested')); }
  const b = _baseInfo();
  if (!b) { done(false, 'bad-url'); return Promise.resolve(_fail('bad-url')); }
  if (!aiLiveHostAllowed(b.host, _cfg.allowCloud)) { done(false, 'cloud-not-allowed'); return Promise.resolve(_fail('cloud-not-allowed', b.host)); }

  const month = _trim(r0.month) || '';
  const built = aiBuildPayload({ task: 'analyze', month: month, records: r0.records, budget: r0.budget });
  if (!built.ok) { done(false, built.error && built.error.code); return Promise.resolve(built); }
  const payload = built.data;

  const body = {
    model: _cfg.model,
    messages: [
      { role: 'system', content: AI_LIVE_SYS_ANALYZE + '\n\nDATA:\n' + JSON.stringify(payload) },
      { role: 'user', content: '请基于上面的数据给出分析与建议。' }
    ],
    stream: false,
    temperature: 0.3,
    response_format: { type: 'json_object' }
  };

  return _http('POST', b.url + '/chat/completions', body, _cfg.timeoutMs).then(function (r) {
    if (!r.ok) { done(false, r.error && r.error.code); return r; }
    const txt = _trim(_extractReply(r.body));
    if (!txt) { done(false, 'empty-response'); return _fail('empty-response'); }
    const obj = _extractJson(txt);
    if (!obj || typeof obj !== 'object') { done(false, 'bad-response'); return _fail('bad-response'); }
    /* 注入契约字段（schemaVersion/task）后复用 ai-service 的校验，不另写一套 */
    const vr = aiValidateResponse({
      schemaVersion: (typeof AI_SCHEMA_VERSION === 'number') ? AI_SCHEMA_VERSION : 1,
      task: 'analyze',
      summary: obj.summary,
      advice: obj.advice,
      highlights: obj.highlights
    }, 'analyze');
    done(vr.ok, vr.ok ? null : (vr.error && vr.error.code));
    if (!vr.ok) return vr;
    return _ok(vr.data, { task: 'analyze', mode: 'live', model: _cfg.model });
  });
}

/* ---------- 自然语言记账草稿（真实模型） ----------
   与 aiLiveChat / aiLiveAnalyze 同一套守卫。用户原文(message)作为 user 消息；
   聚合上下文(payload，含分类列表/合计)作为 system 提示，供模型映射到已知 catId。
   模型只出草稿，写入仍由 app.js 的 aiConfirmDrafts 复核后走 Store。 */
function aiLiveBookkeep(req) {
  const t0 = Date.now();
  const r0 = (req && typeof req === 'object') ? req : {};
  const done = function (ok, code) {
    aiEmitDebug({ task: 'bookkeep', mode: 'live', ok: !!ok, code: code || null, ms: Date.now() - t0 });
  };

  if (!aiConsentAllows()) { done(false, 'ai-disabled'); return Promise.resolve(_fail('ai-disabled')); }
  if (!aiLiveConfigured()) { done(false, 'ai-not-configured'); return Promise.resolve(_fail('ai-not-configured')); }
  if (!(_probe && _probe.ok)) { done(false, 'ai-not-tested'); return Promise.resolve(_fail('ai-not-tested')); }
  const b = _baseInfo();
  if (!b) { done(false, 'bad-url'); return Promise.resolve(_fail('bad-url')); }
  if (!aiLiveHostAllowed(b.host, _cfg.allowCloud)) { done(false, 'cloud-not-allowed'); return Promise.resolve(_fail('cloud-not-allowed', b.host)); }

  const month = _trim(r0.month) || '';
  const nl = _trim(r0.message);
  if (!nl) { done(false, 'bad-request'); return Promise.resolve(_fail('bad-request')); }

  /* 提供聚合上下文（分类列表 / 合计），不发明细；bookkeep 任务不接受 message，故分开传 */
  const built = aiBuildPayload({ task: 'bookkeep', month: month, records: r0.records });
  if (!built.ok) { done(false, built.error && built.error.code); return Promise.resolve(built); }
  const payload = built.data;

  const body = {
    model: _cfg.model,
    messages: [
      { role: 'system', content: AI_LIVE_SYS_BOOKKEEP + '\n\nCONTEXT (categories/totals only):\n' + JSON.stringify(payload) },
      { role: 'user', content: nl }
    ],
    stream: false,
    temperature: 0.2,
    response_format: { type: 'json_object' }
  };

  return _http('POST', b.url + '/chat/completions', body, _cfg.timeoutMs).then(function (r) {
    if (!r.ok) { done(false, r.error && r.error.code); return r; }
    const txt = _trim(_extractReply(r.body));
    if (!txt) { done(false, 'empty-response'); return _fail('empty-response'); }
    const obj = _extractJson(txt);
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.drafts)) { done(false, 'bad-response'); return _fail('bad-response'); }
    /* 注入契约字段后复用 aiValidateResponse（会逐条校验草稿），不另写一套 */
    const vr = aiValidateResponse({
      schemaVersion: (typeof AI_SCHEMA_VERSION === 'number') ? AI_SCHEMA_VERSION : 1,
      task: 'bookkeep',
      drafts: obj.drafts,
      confirmRequired: true
    }, 'bookkeep');
    done(vr.ok, vr.ok ? null : (vr.error && vr.error.code));
    if (!vr.ok) return vr;
    return _ok(vr.data, { task: 'bookkeep', mode: 'live', model: _cfg.model });
  });
}

/* =========================================================
   导出
   ========================================================= */
const AI_LIVE_API = {
  AI_LIVE_ERR_TEXT,
  AI_LIVE_DEFAULT_TIMEOUT, AI_LIVE_MIN_TIMEOUT, AI_LIVE_MAX_TIMEOUT,
  aiLiveIsLoopback, aiLiveIsPrivateLan, aiLiveHostAllowed,
  aiLiveGetConfig, aiLiveSetConfig, aiLiveSetKey, aiLiveClearKey, aiLiveHasKey, aiLiveReset,
  aiLiveConfigured, aiLiveIsCloud, aiLiveLastProbe, aiLiveActive,
  aiLiveProbe, aiLiveChat, aiLiveAnalyze, aiLiveBookkeep
};

if (typeof window !== 'undefined') window.AiLive = AI_LIVE_API;
if (typeof module !== 'undefined' && module.exports) module.exports = AI_LIVE_API;
