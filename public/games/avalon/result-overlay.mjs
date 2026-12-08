import { AVATARS } from './lobby.mjs';
import { collectResultNotices } from './result-notices.mjs';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const STORAGE_PREFIX = 'avalon-results-viewed-v1:';

export function createResultOverlay({ action, canPresent }) {
  const dialog = document.createElement('dialog');
  dialog.id = 'result-overlay';
  dialog.className = 'result-overlay';
  dialog.setAttribute('aria-labelledby', 'result-overlay-title');
  dialog.setAttribute('aria-describedby', 'result-overlay-detail');
  document.body.append(dialog);

  let snapshot;
  let roomKey = '';
  let seen = new Set();
  let known = new Set();
  let queue = [];
  let active = null;
  let latest = null;
  let submitting = false;

  const persist = () => {
    if (!roomKey) return;
    try { sessionStorage.setItem(`${STORAGE_PREFIX}${roomKey}`, JSON.stringify([...seen])); } catch { /* Results still work when session storage is unavailable. */ }
  };
  const mayConfirmTask = (notice) => {
    const match = snapshot?.state.match;
    return notice?.type === 'quest' && match?.stage === 'result' && match.mission === notice.mission && match.attempt === notice.attempt && match.requiredIds.includes(snapshot.selfId) && !match.doneIds.includes(snapshot.selfId);
  };

  function controls() {
    const button = dialog.querySelector('[data-result-continue]');
    if (!button || !active) return;
    button.textContent = submitting ? '正在确认…' : mayConfirmTask(active) ? '确认任务结果，继续游戏 →' : queue.length ? '查看下一条结果 →' : '知道了，回到圆桌 →';
    button.disabled = submitting;
    dialog.querySelector('[data-result-close]').disabled = submitting;
    const pending = dialog.querySelector('[data-result-pending]');
    pending.textContent = queue.length ? `还有 ${queue.length} 条新结果待查看` : active.type === 'quest' ? '任务牌匿名结算，不公开个人出牌。' : active.type === 'opinion' ? '初步意见仅供队长参考，不计入发车失败次数。' : '结果已保存在对局历史中。';
  }

  function show(notice) {
    active = notice;
    seen.add(notice.id); persist();
    const voteResult = notice.votes ? `<div class="result-vote-totals"><div class="yes"><strong>${notice.yesCount}</strong><span>票赞成</span></div><span class="result-total-divider">/</span><div class="no"><strong>${notice.noCount}</strong><span>票反对</span></div></div><div class="result-person-votes" aria-label="每位玩家的表态">${notice.votes.map((vote) => `<div class="${vote.approve ? 'yes' : 'no'}"><span class="result-player-avatar" aria-hidden="true">${AVATARS[vote.avatar] ?? '🙂'}</span><span class="result-player-name"><b>${vote.seat + 1}号</b>${escape(vote.name)}</span><strong>${vote.approve ? '✓ 赞成' : '× 反对'}</strong></div>`).join('')}</div>` : '';
    const taskResult = notice.type === 'quest' ? `<div class="result-task-cards" aria-label="匿名任务牌统计"><div class="success"><span aria-hidden="true">✦</span><strong>${notice.team.length - notice.fails}<small> 张成功牌</small></strong></div><div class="fail"><span aria-hidden="true">☾</span><strong>${notice.fails}<small> 张失败牌</small></strong></div></div><p class="result-anonymous">所有任务牌均匿名，以下队员与出牌结果不对应。</p>` : '';
    const team = notice.team?.length ? `<div class="result-team"><h3>${notice.type === 'opinion' ? '初步队伍' : notice.type === 'approval' ? '最终队伍' : '出征队伍'}</h3><div>${notice.team.map((player) => `<span><b>${player.seat + 1}</b>${escape(player.name)}</span>`).join('')}</div></div>` : '';
    dialog.innerHTML = `<button type="button" class="result-close" data-result-close aria-label="关闭结果提示">×</button><div class="result-hero ${notice.tone}"><p class="result-eyebrow">${escape(notice.eyebrow)}</p><div class="result-emblem" aria-hidden="true">${notice.type === 'opinion' ? '✧' : notice.type === 'finished' ? '♛' : notice.tone === 'success' ? '✓' : '×'}</div><h2 id="result-overlay-title">${escape(notice.title)}</h2><p id="result-overlay-detail">${escape(notice.detail)}</p></div><div class="result-body">${voteResult}${taskResult}${team}<p class="result-error" role="alert" data-result-error hidden></p><button type="button" class="result-continue ${notice.tone}" data-result-continue></button><p class="result-footnote" data-result-pending></p></div>`;
    controls();
    dialog.showModal();
    dialog.scrollTop = 0;
    dialog.querySelector('[data-result-continue]').focus({ preventScroll: true });
  }

  function flush() {
    if (dialog.open || active || submitting || !queue.length || !canPresent()) return;
    show(queue.shift());
  }

  function dismiss() {
    if (submitting) return;
    active = null;
    if (dialog.open) dialog.close();
  }

  function render(value) {
    snapshot = value;
    const match = value?.state.match;
    const nextKey = match ? JSON.stringify([value.code, value.state.startedAt]) : '';
    const notices = collectResultNotices(value);
    if (nextKey !== roomKey) {
      active = null; queue = []; latest = null; known = new Set(); seen = new Set();
      if (dialog.open) dialog.close();
      roomKey = nextKey;
      if (roomKey) {
        try {
          const saved = JSON.parse(sessionStorage.getItem(`${STORAGE_PREFIX}${roomKey}`));
          if (Array.isArray(saved)) seen = new Set(saved.filter((id) => typeof id === 'string'));
        } catch { /* Optional viewed-result memory. */ }
        // Restoring a game should not replay every old vote. Keep only the
        // most recent unseen result, while live updates below remain queued.
        for (const notice of notices.slice(0, -1)) seen.add(notice.id);
        latest = notices.at(-1) ?? null;
        if (latest && !seen.has(latest.id)) queue.push(latest);
        known = new Set(notices.map((notice) => notice.id));
        persist();
      }
    } else {
      for (const notice of notices) {
        if (!known.has(notice.id)) {
          known.add(notice.id);
          if (!seen.has(notice.id)) queue.push(notice);
        }
      }
      latest = notices.at(-1) ?? null;
    }
    if (dialog.open) controls();
    flush();
    return { hasLatest: !!latest, unseenCount: queue.length };
  }

  function showLatest() {
    if (!latest || submitting) return false;
    if (active?.id === latest.id) return true;
    queue = queue.filter((notice) => notice.id !== latest.id);
    queue.unshift(latest);
    flush();
    return true;
  }

  dialog.addEventListener('click', async (event) => {
    if (event.target.closest('[data-result-close]')) { dismiss(); return; }
    if (!event.target.closest('[data-result-continue]') || submitting || !active) return;
    if (!mayConfirmTask(active)) { dismiss(); return; }
    const submittedId = active.id;
    submitting = true; controls();
    let success = false;
    try { success = await action({ type: 'confirm-result' }) !== false; }
    catch { /* Leave the result open so a temporary connection error can be retried. */ }
    finally { submitting = false; }
    if (active?.id !== submittedId) { flush(); return; }
    if (success) dismiss();
    else {
      const error = dialog.querySelector('[data-result-error]');
      error.hidden = false; error.textContent = '结果确认未成功，请检查连接后重试。';
      controls();
    }
  });
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); dismiss(); });
  // A close event may belong to an earlier display of this same dialog.
  // Never clear a new active notice from that delayed event.
  dialog.addEventListener('close', () => { if (!dialog.open) { active = null; flush(); } });
  document.addEventListener('close', (event) => { if (event.target !== dialog) flush(); }, true);
  return { render, showLatest };
}
