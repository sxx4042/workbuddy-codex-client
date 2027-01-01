/*
 * 页问额度与签到控制台 —— 挂到已渲染的控制台壳上，不改 React 的标签页状态。
 *
 * 它在侧栏/移动导航注入「页问额度」入口，并在 <main> 末尾放一个自己的面板；
 * 激活时只给 <body> 加 wb-tabbit-mode，由 CSS 收起原面板。点击原导航或按
 * Alt+1..7 就退出本模式；原标签页状态从始至终没有被替换，退回去零成本。
 */
(function () {
  'use strict';

  const PAGE_ID = 'wb-tabbit-page';
  const state = {
    overview: null,
    loading: false,
    loaded: false,
    loadedAt: 0,
    error: '',
    action: null,
    notice: null,
  };
  let section = null;
  let active = false;
  let baseTitle = '';
  let ensureQueued = false;

  const ICON_CHAT = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a8 8 0 0 0-7.2 11.3L3.5 20.5l6.1-1.5A8 8 0 1 0 12 3Z"></path><path d="M8.5 10.5h7"></path><path d="M8.5 14h4.5"></path></svg>';
  const ICON_CAL = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4.5" width="18" height="16" rx="3"></rect><path d="M8 2.5v4M16 2.5v4M3 9.5h18"></path><path d="m8.7 14.2 2.2 2.2 4.4-4.4"></path></svg>';
  const ICON_USER = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5"></circle><path d="M4.5 20a7.5 7.5 0 0 1 15 0"></path></svg>';

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    try {
      return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    } catch { return '—'; }
  }

  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    try {
      return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    } catch { return '—'; }
  }

  function fmtHours(hours) {
    if (typeof hours !== 'number' || !Number.isFinite(hours)) return '—';
    if (hours <= 0) return '即将重置';
    const total = Math.max(1, Math.round(hours * 60));
    const days = Math.floor(total / 1440);
    const rest = total % 1440;
    const hh = Math.floor(rest / 60);
    const mm = rest % 60;
    if (days > 0) return days + ' 天 ' + hh + ' 小时';
    if (hh > 0) return hh + ' 小时 ' + mm + ' 分';
    return mm + ' 分钟';
  }

  function tag(text, tone) {
    return '<span class="wb-tag ' + (tone || '') + '">' + esc(text) + '</span>';
  }

  function skeleton(lines) {
    let html = '<div class="tb-sk tb-sk-big"></div><div class="tb-sk tb-sk-bar"></div>';
    for (let i = 0; i < (lines || 2); i += 1) html += '<div class="tb-sk tb-sk-line"></div>';
    return '<div class="tb-loading" aria-label="正在加载">' + html + '</div>';
  }

  function errorBox(title, error, code, hint) {
    return '<div class="tb-error-box" role="alert"><div class="tb-error-icon">!</div><div class="tb-error-main"><strong>' + esc(title) + (code ? '<span class="tb-error-code">' + esc(code) + '</span>' : '') + '</strong><p>' + esc(error || '未知错误') + '</p>' + (hint ? '<p class="tb-hint">' + esc(hint) + '</p>' : '') + '</div></div>';
  }

  function noticeText(result) {
    if (result && result.ok === true) {
      let text = result.message || result.error || '操作完成。';
      if (result.reward) text += ' 奖励：' + result.reward;
      return text;
    }
    return (result && (result.error || result.message)) || '操作失败。';
  }

  async function apiCall(url, options) {
    const opts = options || {};
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const headers = Object.assign({ 'x-workbuddy-panel': '1' }, opts.headers || {});
      if (opts.body) headers['content-type'] = 'application/json';
      const res = await fetch(url, Object.assign({}, opts, { headers, signal: controller.signal }));
      const text = await res.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { /* 非 JSON 错误，下面按 HTTP 报 */ }
      if (!res.ok) {
        const err = new Error((data && (data.error || data.message)) || ('HTTP ' + res.status));
        err.code = data && data.code;
        err.status = res.status;
        throw err;
      }
      if (!data || typeof data !== 'object') throw new Error('服务返回了无法识别的响应。');
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('请求超时，请稍后重试。');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function createSection() {
    const el = document.createElement('section');
    el.id = PAGE_ID;
    el.className = 'tb-page';
    el.hidden = true;
    el.setAttribute('aria-label', '页问额度控制台');
    el.innerHTML = [
      '<div id="tb-notice" class="tb-notice" role="status" hidden></div>',
      '<div class="tb-grid">',
      '  <div class="wb-card tb-card">',
      '    <div class="tb-card-head">',
      '      <div class="tb-title-wrap"><span class="tb-head-icon">' + ICON_CHAT + '</span><div><h2 class="tb-title">页问额度</h2><p class="tb-sub">网页订阅用量 · 本机个人使用</p></div></div>',
      '      <button type="button" id="tb-refresh-btn" class="wb-btn wb-btn-sm" data-tb-action="refresh" title="重新读取额度与签到状态">刷新</button>',
      '    </div>',
      '    <div id="tb-quota-body" class="tb-body">' + skeleton(3) + '</div>',
      '  </div>',
      '  <div class="wb-card tb-card">',
      '    <div class="tb-card-head">',
      '      <div class="tb-title-wrap"><span class="tb-head-icon tb-head-icon-cal">' + ICON_CAL + '</span><div><h2 class="tb-title">每日签到</h2><p class="tb-sub">当前账号 · 每日网页积分</p></div></div>',
      '    </div>',
      '    <div id="tb-checkin-body" class="tb-body">' + skeleton(2) + '</div>',
      '  </div>',
      '</div>',
      '<div class="wb-card tb-card">',
      '  <div class="tb-card-head">',
      '    <div class="tb-title-wrap"><span class="tb-head-icon tb-head-icon-user">' + ICON_USER + '</span><div><h2 class="tb-title">页问账号</h2><p class="tb-sub">切换网关下一次请求使用的登录 Cookie，不需要重启网关</p></div></div>',
      '  </div>',
      '  <p class="tb-hint tb-lead">切换只会改网关读取的本机登录态，不会改动浏览器里当前的页问登录；已失效的账号请重新导入它的新 Cookie。</p>',
      '  <div id="tb-accounts-body" class="tb-body">' + skeleton(2) + '</div>',
      '  <details id="tb-import-details" class="tb-import">',
      '    <summary><span>导入 / 更新登录 Cookie</span><span class="tb-summary-note">仅保存在本机</span></summary>',
      '    <form id="tb-import-form" class="tb-import-form" autocomplete="off">',
      '      <label class="tb-field" for="tb-import-name"><span>账号名称（可选）</span><input id="tb-import-name" type="text" maxlength="40" placeholder="例如：主账号" autocomplete="off" spellcheck="false"></label>',
      '      <label class="tb-field" for="tb-import-cookies"><span>登录 Cookie</span><textarea id="tb-import-cookies" rows="5" maxlength="262144" spellcheck="false" placeholder="粘贴 tabbit-cookies.json 的整份内容，或浏览器请求头里的 Cookie（含 token=...）"></textarea></label>',
      '      <div class="tb-import-row"><label class="tb-check"><input id="tb-import-activate" type="checkbox" checked><span>导入后立即设为当前使用账号</span></label><button type="submit" class="wb-btn wb-btn-primary wb-btn-sm tb-import-submit">导入账号</button></div>',
      '      <p class="tb-hint">Cookie 会原样保存在本机 ~/.dsh 下的账号库中，仅用于你本机访问页问额度与网关请求；不会发往其它位置。请只粘贴自己的登录凭据。</p>',
      '    </form>',
      '  </details>',
      '</div>',
      '<div class="tb-foot"><span class="tb-foot-dot" aria-hidden="true"></span><span>页问额度来自你的网页登录账号，仅限本机自用。请遵守页问的服务条款，避免高频自动化调用或对外分发。模型网关：<code>tabbit/default</code>。</span></div>',
    ].join('');
    return el;
  }

  function renderNotice() {
    if (!section) return;
    const el = section.querySelector('#tb-notice');
    if (!state.notice) {
      el.hidden = true;
      el.innerHTML = '';
      return;
    }
    el.hidden = false;
    el.className = 'tb-notice is-' + (state.notice.tone || 'info');
    el.innerHTML = '<span class="tb-notice-dot" aria-hidden="true"></span><div class="tb-notice-text"></div><button type="button" class="tb-notice-close" data-tb-action="dismiss-notice" aria-label="关闭提示">×</button>';
    el.querySelector('.tb-notice-text').textContent = state.notice.text;
  }

  function renderQuota() {
    if (!section) return;
    const el = section.querySelector('#tb-quota-body');
    const o = state.overview;
    if (!o) {
      el.innerHTML = state.loading ? skeleton(3) : errorBox('读取页问额度失败', state.error || '暂时无法连接本地控制台。', '', '可以先点右上角的「刷新」重试。');
      return;
    }
    const gateway = o.gateway || {};
    const gatewayTag = tag(gateway.available ? '网关在线' : '网关离线', gateway.available ? 'wb-tag-ok' : 'wb-tag-warn');
    const account = o.account;
    const accountLine = account
      ? '<div class="tb-accountline"><span>当前网关账号</span><strong>' + esc(account.name) + '</strong><code>' + esc(account.userId) + '</code>' + tag(account.loginOk ? '登录有效' : '登录失效', account.loginOk ? 'wb-tag-ok' : 'wb-tag-fail') + '</div>'
      : '<div class="tb-accountline"><span>当前网关账号</span><span>尚未导入，请在下方导入页问 Cookie。</span></div>';
    const gatewayDown = gateway.available ? '' : '<div class="tb-warn-inline"><strong>网关未运行</strong><span>请先启动本地 tabbit-gateway（默认 127.0.0.1:8795）。额度和签到仍然可以使用。</span></div>';
    const stamp = '更新于 ' + fmtTime(o.updatedAt) + (gateway.available ? ' · 网关 ' + esc(gateway.url || '') + (gateway.version ? ' · v' + esc(gateway.version) : '') : '');
    const quota = o.quota || {};
    let body = '<div class="tb-quota-top"><div><div class="tb-big">' + esc(quota.usageNumber == null ? '—' : quota.usageNumber) + '<span>%</span></div><div class="tb-kicker">本周期已用额度</div></div><div class="tb-tags">' + gatewayTag + '</div></div>';
    if (quota.ok) {
      const used = Math.max(0, Math.min(100, Number(quota.usageNumber) || 0));
      const usageTone = used >= 95 ? ' is-danger' : used >= 80 ? ' is-warn' : '';
      body += '<div class="tb-progress' + usageTone + '" role="progressbar" aria-label="本周期已用额度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + used + '"><div class="tb-progress-fill" style="width:' + used + '%"></div></div>';
      body += '<div class="tb-stats">' +
        '<div class="tb-stat"><span>预计重置</span><strong>' + esc(fmtHours(quota.remainingResetHours)) + '</strong><small>' + esc(fmtDateTime(quota.resetAt)) + '</small></div>' +
        '<div class="tb-stat"><span>当前周期结束</span><strong>' + esc(quota.cycleEnd || '—') + '</strong><small>' + esc(quota.isSubscription ? '订阅周期' : (quota.memberLevel || '—')) + '</small></div>' +
        '<div class="tb-stat"><span>会员套餐</span><strong>' + esc(quota.planName || quota.memberLevel || '—') + '</strong><small>' + esc(quota.memberLevel || '') + '</small></div>' +
        '</div>';
    } else {
      const hint = quota.code === 'AUTH_EXPIRED' || quota.code === 'COOKIE_EXPIRED' ? '请先在下方重新导入该账号的新 Cookie，再切换到它。' : '';
      body += errorBox(quota.code === 'NO_ACCOUNT' ? '还没有页问账号' : '额度读取失败', quota.error, quota.code, hint);
    }
    body += gatewayDown + accountLine + '<p class="tb-stamp">' + stamp + '</p>';
    el.innerHTML = body;
  }

  function renderCheckin() {
    if (!section) return;
    const el = section.querySelector('#tb-checkin-body');
    const o = state.overview;
    if (!o) {
      el.innerHTML = state.loading ? skeleton(2) : '<div class="tb-muted">签到状态暂时不可用。</div>';
      return;
    }
    const c = o.checkin || {};
    if (!c.ok) {
      el.innerHTML = errorBox('签到状态读取失败', c.error || '未知错误', c.code);
      return;
    }
    const signed = c.signedToday === true;
    const closed = c.activityOpen !== true;
    const busy = state.action === 'checkin';
    const activeAccount = o.account;
    const canSign = !signed && !closed && !busy && !state.action && !!activeAccount && activeAccount.loginOk;
    const statusTone = signed ? 'wb-tag-ok' : closed ? '' : 'wb-tag-warn';
    const title = signed ? '今日已签到' : closed ? '签到活动未开启' : '今日还未签到';
    const desc = signed ? '今天的每日签到已完成，明天再来。' : closed ? '当前没有可领取的每日签到。' : (activeAccount && !activeAccount.loginOk ? '当前账号登录已失效，请先更新 Cookie。' : '提交后会重新读取状态，确认今日是否到账。');
    const mark = signed ? ICON_CAL : ICON_CAL;
    const buttonLabel = busy ? '正在签到…' : signed ? '今日已签到' : closed ? '活动未开启' : '立即签到';
    el.innerHTML = [
      '<div class="tb-checkin-state">',
      '  <span class="tb-checkin-mark' + (signed ? ' is-done' : '') + '">' + mark + '</span>',
      '  <div class="tb-checkin-main"><strong>' + esc(title) + '</strong><span class="wb-tag ' + statusTone + '">' + (signed ? '已签到' : closed ? '未开启' : '待签到') + '</span><p>' + esc(desc) + '</p></div>',
      '</div>',
      '<div class="tb-checkin-stats">',
      '  <div class="tb-stat"><span>连续签到</span><strong>' + esc(c.signedDays == null ? '—' : c.signedDays) + ' 天</strong></div>',
      '  <div class="tb-stat"><span>累计签到</span><strong>' + esc(c.totalSignedDays == null ? '—' : c.totalSignedDays) + ' 天</strong></div>',
      '</div>',
      '<button type="button" class="wb-btn wb-btn-primary tb-checkin-btn" data-tb-action="checkin"' + (canSign ? '' : ' disabled') + '>' + esc(buttonLabel) + '</button>',
      '<p class="tb-hint tb-checkin-hint">' + (c.date ? '状态日期 ' + esc(c.date) + ' · ' : '') + '签到请求会真实提交到页问网页端，并回读状态确认。</p>',
    ].join('');
  }

  function renderAccounts() {
    if (!section) return;
    const el = section.querySelector('#tb-accounts-body');
    const o = state.overview;
    if (!o) {
      el.innerHTML = state.loading ? skeleton(2) : '<div class="tb-muted">账号列表暂时不可用。</div>';
      return;
    }
    const accounts = Array.isArray(o.accounts) ? o.accounts : [];
    if (!accounts.length) {
      el.innerHTML = '<div class="tb-empty">还没有页问账号。展开下方的「导入 / 更新登录 Cookie」开始。</div>';
      return;
    }
    const busy = !!state.action;
    const rows = accounts.map((a) => {
      const name = a.name || '未命名账号';
      const initial = Array.from(name)[0] || '问';
      const busyThis = state.action === 'activate:' + a.id;
      const actionButtons = [];
      if (!a.active) {
        actionButtons.push('<button type="button" class="wb-btn wb-btn-sm ' + (a.loginOk ? 'wb-btn-accent' : '') + '" data-tb-action="activate" data-id="' + esc(a.id) + '"' + (busy || !a.loginOk ? ' disabled' : '') + (a.loginOk ? '' : ' title="Cookie 已失效，请先导入新 Cookie"') + '>' + (busyThis ? '切换中…' : '使用此账号') + '</button>');
      }
      actionButtons.push('<button type="button" class="wb-btn wb-btn-sm" data-tb-action="rename" data-id="' + esc(a.id) + '"' + (busy ? ' disabled' : '') + '>重命名</button>');
      if (!a.active) {
        const blocked = busy || accounts.length <= 1;
        actionButtons.push('<button type="button" class="wb-btn wb-btn-sm wb-btn-danger" data-tb-action="remove" data-id="' + esc(a.id) + '"' + (blocked ? ' disabled' : '') + '>删除</button>');
      }
      return [
        '<div class="tb-account' + (a.active ? ' is-active' : '') + '">',
        '  <div class="tb-avatar" aria-hidden="true">' + esc(initial) + '</div>',
        '  <div class="tb-account-main">',
        '    <div class="tb-account-title"><strong>' + esc(name) + '</strong>' + (a.active ? tag('当前使用', 'wb-tag-primary') : '') + tag(a.loginOk ? '登录有效' : '登录已失效', a.loginOk ? 'wb-tag-ok' : 'wb-tag-fail') + '</div>',
        '    <div class="tb-account-meta"><code>' + esc(a.userId) + '</code><span>' + (a.expiresAt ? '凭据到期 ' + esc(fmtDateTime(a.expiresAt)) : '凭据有效期未知') + '</span>' + (a.loginError ? '<span class="tb-account-error">' + esc(a.loginError) + '</span>' : '') + '</div>',
        '  </div>',
        '  <div class="tb-account-actions">' + actionButtons.join('') + '</div>',
        '</div>',
      ].join('');
    }).join('');
    el.innerHTML = '<div class="tb-accounts">' + rows + '</div>';
  }

  function renderChrome() {
    if (!section) return;
    const refresh = section.querySelector('#tb-refresh-btn');
    if (refresh) {
      refresh.disabled = state.loading || !!state.action;
      refresh.textContent = state.loading ? '刷新中…' : '刷新';
    }
    const submit = section.querySelector('.tb-import-submit');
    if (submit) {
      submit.disabled = state.action === 'import';
      submit.textContent = state.action === 'import' ? '导入中…' : '导入账号';
    }
  }

  function render() {
    if (!section) return;
    renderNotice();
    renderQuota();
    renderCheckin();
    renderAccounts();
    renderChrome();
  }

  async function loadOverview(options) {
    const opts = options || {};
    if (state.loading) return;
    if (opts.clearNotice) state.notice = null;
    state.loading = true;
    state.error = '';
    render();
    try {
      const data = await apiCall('/api/tabbit', { method: 'GET' });
      if (data.ok === false) throw new Error(data.error || '读取页问额度失败。');
      state.overview = data;
      state.loaded = true;
      state.loadedAt = Date.now();
    } catch (err) {
      state.error = err && err.message ? err.message : String(err);
      state.notice = { tone: 'err', text: '读取页问额度失败：' + state.error };
    } finally {
      state.loading = false;
      render();
    }
  }

  function applyActionResult(res, successText) {
    if (res && res.overview && res.overview.ok !== false) {
      state.overview = res.overview;
      state.loaded = true;
      state.loadedAt = Date.now();
      state.error = '';
    }
    return res;
  }

  async function postAction(path, body, busyKey, successText) {
    if (state.action) return null;
    state.action = busyKey;
    state.notice = null;
    render();
    try {
      const res = await apiCall(path, { method: 'POST', body: JSON.stringify(body) });
      applyActionResult(res);
      if (res.ok === false) {
        state.notice = { tone: 'err', text: (res.error || res.message || '操作失败。') };
      } else {
        state.notice = { tone: 'good', text: typeof successText === 'function' ? successText(res) : successText };
      }
      state.action = null;
      if (!res.overview) await loadOverview();
      else render();
      return res;
    } catch (err) {
      state.action = null;
      state.notice = { tone: 'err', text: err && err.message ? err.message : String(err) };
      render();
      return null;
    }
  }

  function findAccount(id) {
    const list = (state.overview && state.overview.accounts) || [];
    return list.find((a) => a.id === id) || null;
  }

  async function onAction(action, id) {
    if (action === 'refresh') { await loadOverview({ clearNotice: true }); return; }
    if (action === 'dismiss-notice') { state.notice = null; renderNotice(); return; }
    if (state.action) return;
    if (action === 'checkin') {
      const c = (state.overview && state.overview.checkin) || {};
      if (!c.ok || c.signedToday || !c.activityOpen) return;
      await postAction('/api/tabbit/checkin', {}, 'checkin', noticeText);
      return;
    }
    if (action === 'activate') {
      const account = findAccount(id);
      if (!account || account.active) return;
      await postAction('/api/tabbit/accounts/activate', { id }, 'activate:' + id, '已切换到「' + (account.name || '页问账号') + '」，网关下一次请求起使用该账号。');
      return;
    }
    if (action === 'rename') {
      const account = findAccount(id);
      if (!account) return;
      const name = window.prompt('重命名页问账号', account.name || '');
      if (name == null) return;
      const clean = name.trim();
      if (!clean) { state.notice = { tone: 'err', text: '账号名称不能为空。' }; renderNotice(); return; }
      await postAction('/api/tabbit/accounts/rename', { id, name: clean.slice(0, 40) }, 'rename:' + id, '账号名称已更新。');
      return;
    }
    if (action === 'remove') {
      const account = findAccount(id);
      if (!account || account.active) return;
      if (!window.confirm('从本机账号库删除「' + (account.name || '页问账号') + '」？\n这不会退出浏览器里的页问登录，也不会影响当前使用的账号。')) return;
      await postAction('/api/tabbit/accounts/remove', { id }, 'remove:' + id, '已从本机账号库删除该账号。');
    }
  }

  async function onImportSubmit(event) {
    event.preventDefault();
    if (!section || state.action) return;
    const nameEl = section.querySelector('#tb-import-name');
    const cookieEl = section.querySelector('#tb-import-cookies');
    const activateEl = section.querySelector('#tb-import-activate');
    const cookies = cookieEl.value.trim();
    if (!cookies) {
      state.notice = { tone: 'err', text: '请先粘贴页问登录 Cookie。' };
      renderNotice();
      cookieEl.focus();
      return;
    }
    const res = await postAction('/api/tabbit/accounts', {
      name: nameEl.value.trim(),
      cookies,
      activate: activateEl.checked,
    }, 'import', (r) => (r.updated ? '已更新这个账号的登录 Cookie。' : r.activated ? '已导入并切换为当前页问账号。' : '已导入新的页问账号。'));
    if (res && res.ok !== false) {
      cookieEl.value = '';
      nameEl.value = '';
      state.notice = { tone: 'good', text: noticeText({ ok: true, message: res.updated ? '已更新这个账号的登录 Cookie。' : res.activated ? '已导入并切换为当前页问账号。' : '已导入新的页问账号。' }) };
      const details = section.querySelector('#tb-import-details');
      if (details) details.open = false;
      render();
    }
  }

  function bindEvents(el) {
    el.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target.closest('[data-tb-action]') : null;
      if (!target || target.disabled) return;
      const action = target.getAttribute('data-tb-action');
      if (action === 'refresh') event.preventDefault();
      onAction(action, target.getAttribute('data-id') || '');
    });
    el.addEventListener('submit', onImportSubmit);
  }

  function updateNavButtons() {
    document.querySelectorAll('[data-wb-tabbit-nav]').forEach((btn) => {
      btn.dataset.active = active ? 'true' : 'false';
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
  }

  function ensureNavButtons() {
    const containers = [];
    const side = document.querySelector('#root aside nav.nav-tabs');
    if (side) containers.push(side);
    document.querySelectorAll('#root div.nav-tabs').forEach((el) => containers.push(el));
    containers.forEach((container) => {
      if (!container.querySelector('button')) return;
      if (container.querySelector('[data-wb-tabbit-nav]')) return;
      const isSide = container.tagName === 'NAV';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.wbTabbitNav = '1';
      btn.className = 'tb-nav-button ' + (isSide
        ? 'nav-tab group flex w-full items-center gap-2.5 rounded-[8px] pl-2.5 pr-2.5 h-[34px] text-[13px] transition-colors cursor-pointer'
        : 'shrink-0 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] font-medium cursor-pointer');
      btn.title = '页问额度 · Alt+8';
      btn.setAttribute('aria-label', '页问额度与签到');
      btn.innerHTML = '<span class="tb-nav-ic">' + ICON_CHAT + '</span><span class="' + (isSide ? 'truncate' : '') + '">页问额度</span>';
      container.appendChild(btn);
    });
    updateNavButtons();
  }

  function ensureShell() {
    const main = document.querySelector('#root main');
    if (!main) return;
    if (!section) {
      section = createSection();
      bindEvents(section);
    }
    if (!section.isConnected) main.appendChild(section);
    ensureNavButtons();
    if (active) {
      const h1 = document.querySelector('#topBarSticky h1');
      if (h1 && baseTitle && h1.textContent.trim() !== baseTitle) deactivate();
    }
  }

  function scheduleEnsure() {
    if (ensureQueued) return;
    ensureQueued = true;
    window.setTimeout(() => {
      ensureQueued = false;
      ensureShell();
    }, 0);
  }

  function activate() {
    if (!section) ensureShell();
    if (!section) return;
    const h1 = document.querySelector('#topBarSticky h1');
    baseTitle = h1 ? h1.textContent.trim() : '';
    active = true;
    document.body.classList.add('wb-tabbit-mode');
    section.hidden = false;
    updateNavButtons();
    render();
    const stale = !state.loadedAt || (Date.now() - state.loadedAt > 30000);
    if (!state.loading && stale) loadOverview({ clearNotice: !state.overview });
  }

  function deactivate() {
    if (!active) return;
    active = false;
    document.body.classList.remove('wb-tabbit-mode');
    if (section) section.hidden = true;
    updateNavButtons();
  }

  function isOurNav(target) {
    return !!(target && target.closest && target.closest('[data-wb-tabbit-nav]'));
  }

  function onDocumentClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (isOurNav(target)) {
      event.preventDefault();
      event.stopPropagation();
      activate();
      return;
    }
    if (!active) return;
    if (target.closest('#root aside nav.nav-tabs .nav-tab') || target.closest('#root div.nav-tabs > button')) deactivate();
  }

  function onKeyDown(event) {
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === 'Digit8') {
      if (!event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        activate();
      }
      return;
    }
    if (active && /^Digit[1-7]$/.test(event.code)) deactivate();
  }

  function boot() {
    if (!document.getElementById('root')) {
      window.setTimeout(boot, 100);
      return;
    }
    const root = document.getElementById('root');
    if (root) new MutationObserver(scheduleEnsure).observe(root, { childList: true, subtree: true });
    document.addEventListener('click', onDocumentClick, true);
    document.addEventListener('keydown', onKeyDown, true);
    ensureShell();
    scheduleEnsure();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
