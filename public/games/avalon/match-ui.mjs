import { AVATARS, ROLES } from './lobby.mjs';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const STAGES = {
  identity: ['抽取角色 · 确认身份', '查看自己的身份与头像旁的线索。所有玩家确认后，开始第一轮组队。'],
  proposal: ['队长初步组队', '本轮队长提出初步队伍，接下来全员表达意见。'],
  opinion: ['初步队伍 · 表达意见', '每人选择赞成或反对。全部提交后公开意见，队长可据此调整队伍。'],
  team: ['队长最终组队', '队长结合大家的意见确定最终队伍，随后进入正式表决。'],
  approval: ['最终队伍 · 正式表决', '全员秘密表决，严格过半赞成即可出发；未通过则轮换队长。'],
  quest: ['执行任务 · 秘密出牌', '队员提交任务牌。好人只能出成功，坏人可出成功或失败。'],
  result: ['任务结算 · 确认结果', '查看本次任务结果，全员确认后继续。任务牌始终匿名。'],
  assassination: ['最后一击 · 刺杀梅林', '三次任务成功。刺客选择一位玩家，命中梅林则邪恶逆转获胜。'],
  finished: ['冒险落幕 · 身份揭晓', '所有身份现已公开，可以回看这场圆桌上的每一次决定。'],
};
const REASONS = {
  'three-failed-quests': '三次任务失败', 'five-rejected-teams': '连续五次发车失败',
  'assassination-hit': '刺客找到了梅林', 'assassination-missed': '刺杀未命中梅林',
  'three-successful-quests': '三次任务成功',
};

// Keeps only local, unsubmitted choices. Secret submitted values come from the
// caller-specific transport view, never from the shared room snapshot.
export function createMatchUI({ action, changed }) {
  let snapshot;
  let enabled = false;
  let selection = [];
  let selectionKey = '';
  let query = '';
  let historyKey = '';
  const panel = document.getElementById('match-panel');
  const banner = document.getElementById('stage-banner');
  const historyPanel = document.getElementById('history-panel');
  const role = () => ROLES.find((entry) => entry.id === snapshot?.privateView?.roleId);
  const player = (id) => snapshot?.state.match?.players.find((entry) => entry.id === id);
  const knownAlly = (id) => snapshot?.privateView?.labels?.some((label) => label.playerId === id && label.camp === 'evil');
  const canAssassinate = (id) => id !== snapshot?.selfId && !!player(id) && !knownAlly(id);
  const name = (id) => { const p = player(id); return p ? `${p.seat + 1}号 ${p.name}` : '未知玩家'; };
  const smallTeam = (ids = []) => `<div class="team-chips">${ids.map((id) => { const p = player(id); return `<span class="team-chip"><b>${p ? p.seat + 1 : '?'}</b>${escape(p?.name ?? '未知')}${id === snapshot.selfId ? ' · 你' : ''}</span>`; }).join('')}</div>`;
  const voteChips = (votes = {}) => `<div class="history-votes">${Object.entries(votes).map(([id, yes]) => `<span class="${yes ? 'yes' : 'no'}">${escape(name(id))}<b>${yes ? '赞成' : '反对'}</b></span>`).join('')}</div>`;
  const button = (label, type, extra = '', disabled = false, cls = '') => `<button class="match-button ${cls}" data-game-action="${type}" ${extra} ${!enabled || disabled ? 'disabled' : ''}>${label}</button>`;

  function picker(match, assassination = false) {
    const max = assassination ? 1 : match.teamSize;
    return `<div class="team-picker" role="group" aria-label="${assassination ? '选择刺杀目标' : '选择队伍成员'}">${match.players.filter((p) => !assassination || p.id !== snapshot.selfId).map((p) => {
      const ally = assassination && knownAlly(p.id);
      return `<button class="team-pick ${selection.includes(p.id) ? 'selected' : ''} ${ally ? 'known-ally' : ''}" data-pick-player="${escape(p.id)}" aria-pressed="${selection.includes(p.id)}" ${!enabled || ally ? 'disabled' : ''}><span>${AVATARS[p.avatar]}</span><strong>${p.seat + 1}号</strong><small>${escape(p.name)}</small><i aria-hidden="true">${ally ? '已知同伴' : selection.includes(p.id) ? '✓' : '＋'}</i></button>`;
    }).join('')}</div><p class="selection-count">已选 ${selection.length} / ${max} 人${assassination ? '' : ' · 可点击调整'}</p>`;
  }

  function renderOperation(match, view) {
    const participant = match.players.some((p) => p.id === snapshot.selfId);
    const required = match.requiredIds.includes(snapshot.selfId);
    const done = match.doneIds.includes(snapshot.selfId);
    if (match.stage === 'finished') return `<div class="victory ${match.winner}"><span aria-hidden="true">${match.winner === 'good' ? '✦' : '☾'}</span><h3>${match.winner === 'good' ? '亚瑟阵营获胜' : '邪恶阵营获胜'}</h3><p>${escape(REASONS[match.reason] ?? match.reason)}</p></div><div class="revealed-roles">${match.players.map((p) => { const r = ROLES.find((entry) => entry.id === match.revealedRoles?.[p.id]); return `<div><span>${p.seat + 1}号 ${escape(p.name)}</span><strong class="${r?.camp ?? ''}">${escape(r?.name ?? '未知')}</strong></div>`; }).join('')}</div>`;
    if (!participant) return '<div class="operation-wait"><span>♧</span><strong>你正在旁观</strong><p>可以查看公开队伍、表决结果和对局历史。</p></div>';
    if (!view?.roleId) return '<div class="operation-wait"><strong>正在同步你的秘密身份…</strong><p>连接恢复后会自动显示。</p></div>';
    if (done) {
      const detail = match.stage === 'opinion' ? `你的初步意见：${view.ownOpinion ? '赞成' : '反对'}` : match.stage === 'approval' ? `你的正式表决：${view.ownApproval ? '赞成' : '反对'}` : match.stage === 'quest' ? `你已提交「${view.ownQuest === 'fail' ? '失败' : '成功'}」` : '你的操作已提交';
      return `<div class="operation-wait complete"><span>✓</span><strong>${detail}</strong><p>等待其他玩家，全部完成后自动进入下一阶段。</p></div>`;
    }
    if (!required) return `<div class="operation-wait"><span>◷</span><strong>${match.stage === 'quest' ? '等待队员提交任务牌' : match.stage === 'assassination' ? '等待刺客做出选择' : '等待队长确定队伍'}</strong><p>头像上的对勾表示该玩家已完成操作。</p></div>`;
    switch (match.stage) {
      case 'identity': return `<p class="operation-copy">记住身份与线索，后续各阶段都可以查看。请勿向其他玩家展示你的屏幕。</p>${button('我已确认身份 ✓', 'confirm-identity', '', false, 'primary')}`;
      case 'proposal':
      case 'team': return `${match.stage === 'team' ? `<p class="operation-copy">初步意见已记录在历史中。你可以保留或调整最初的队伍。</p>` : '<p class="operation-copy">你是本轮队长，选择本次出征的玩家。</p>'}${picker(match)}${button(match.stage === 'team' ? '确定最终队伍 →' : '提交初步队伍 →', match.stage === 'team' ? 'finalize-team' : 'propose', '', selection.length !== match.teamSize, 'primary')}`;
      case 'opinion':
      case 'approval': return `<p class="operation-copy">${match.stage === 'opinion' ? '这次表态供队长参考，不计入发车失败次数。' : '赞成必须超过全体玩家的一半。平票也会发车失败。'}提交后不可修改。</p><div class="vote-actions">${button('✓ 赞成', match.stage === 'opinion' ? 'opinion' : 'approve', 'data-vote="yes"', false, 'success')}${button('× 反对', match.stage === 'opinion' ? 'opinion' : 'approve', 'data-vote="no"', false, 'danger')}</div>`;
      case 'quest': return `<p class="operation-copy">本次需要 ${match.failThreshold} 张失败牌才会失败。${role()?.camp === 'good' ? '你属于正义阵营，只能提交成功。' : '你属于邪恶阵营，可以选择隐藏自己或破坏任务。'}所有任务牌匿名结算。</p><div class="vote-actions">${button('✦ 任务成功', 'quest', 'data-vote="success"', false, 'success')}${button('☾ 任务失败', 'quest', 'data-vote="fail"', role()?.camp !== 'evil', 'danger')}</div>`;
      case 'result': return button('我已查看结果 · 继续 →', 'confirm-result', '', false, 'primary');
      case 'assassination': return `<p class="operation-copy">你是刺客。选择你认为是梅林的玩家，确认后立即结算。已知邪恶同伴不可选，其余玩家均可选。</p>${picker(match, true)}${button('确认刺杀 →', 'assassinate', '', selection.length !== 1, 'danger')}`;
      default: return '';
    }
  }

  function historyEntry(entry) {
    const label = `任务 ${entry.mission + 1} · 第 ${entry.attempt} 次组队`;
    let title; let content;
    switch (entry.type) {
      case 'proposals': title = '队长初步组队'; content = Object.entries(entry.proposals ?? {}).map(([id, ids]) => `<p class="history-person">${escape(name(id))}</p>${smallTeam(ids)}`).join(''); break;
      case 'team': title = '队长最终组队'; content = `<p class="history-person">队长：${escape(name(entry.leaderId))}</p>${smallTeam(entry.team)}`; break;
      case 'opinion':
      case 'approval': title = entry.type === 'opinion' ? '初步意见' : `正式表决 · ${entry.approved ? '发车成功' : '发车失败'}`; content = voteChips(entry.votes); break;
      case 'quest': title = entry.success ? '任务成功' : '任务失败'; content = `${smallTeam(entry.team)}<p class="history-person">${entry.fails} 张失败牌 · 任务牌匿名</p>`; break;
      case 'assassination': title = entry.hit ? '刺杀命中梅林' : '刺杀未命中梅林'; content = `<p class="history-person">目标：${escape(name(entry.targetId))}</p>`; break;
      default: return '';
    }
    return `<article class="history-entry"><small>${label}</small><h3>${title}</h3>${content}</article>`;
  }

  function renderHistory(match) {
    if (!historyPanel.firstElementChild) {
      historyPanel.innerHTML = '<details id="history-details"><summary><span>☷ 对局历史</span><small id="history-count"></small></summary><div class="history-content"><label class="sr-only" for="history-search">搜索对局历史</label><input id="history-search" class="text-input" placeholder="搜索昵称、组队、表决…" type="search"><div id="history-entries"></div></div></details>';
      document.getElementById('history-search').addEventListener('input', (event) => { query = event.target.value.trim(); historyKey = ''; renderHistory(snapshot.state.match); });
    }
    document.getElementById('history-count').textContent = `${match.history.length} 条记录 · 展开回看`;
    const key = `${snapshot.code}:${JSON.stringify(match.history)}:${query}`;
    if (key === historyKey) return;
    historyKey = key;
    const entries = match.history.map(historyEntry).filter((html) => !query || html.replace(/<[^>]*>/g, '').toLocaleLowerCase().includes(query.toLocaleLowerCase()));
    document.getElementById('history-entries').innerHTML = entries.reverse().join('') || '<p class="history-empty">还没有匹配的记录。</p>';
  }

  function render(value, canAct) {
    snapshot = value; enabled = canAct;
    const match = value?.state.match;
    panel.hidden = banner.hidden = historyPanel.hidden = !match;
    document.getElementById('settings-panel').hidden = !!match;
    document.body.classList.toggle('in-match', !!match);
    if (!match) { selectionKey = ''; historyKey = ''; return; }
    const key = `${value.code}:${value.state.startedAt}:${match.mission}:${match.attempt}:${match.stage}`;
    if (selectionKey !== key) {
      selectionKey = key;
      selection = match.stage === 'team' ? [...(match.initialTeams[match.leaderId] ?? [])] : [];
    }
    if (match.stage === 'assassination') selection = selection.filter(canAssassinate);
    const [title, copy] = STAGES[match.stage] ?? ['', ''];
    const rejections = match.reason === 'five-rejected-teams' ? 5 : match.attempt - 1;
    const waiting = match.requiredIds.filter((id) => !match.doneIds.includes(id));
    const sizes = match.players.length === 5 ? [2,3,2,3,3] : match.players.length === 6 ? [2,3,4,3,4] : match.players.length === 7 ? [2,3,3,4,4] : [3,4,4,5,5];
    const botCount = match.players.filter((player) => player.bot).length;
    banner.innerHTML = `<div class="stage-caption"><span>CHAPTER ${String(match.mission + 1).padStart(2, '0')}</span><strong>${escape(title)}</strong>${botCount ? `<small>${botCount} 位机器人 · 自动陪练</small>` : ''}</div><p>${escape(copy)}</p><div class="quest-track">${sizes.map((size, index) => { const r = match.results.find((entry) => entry.mission === index); return `<div class="quest-step ${r ? r.success ? 'passed' : 'failed' : index === match.mission ? 'current' : ''}"><span>${r ? r.success ? '✓' : '×' : index + 1}</span><strong>${size}人任务</strong><small>${index === 3 && match.players.length >= 7 ? '需 2 张失败' : '1 张失败即失败'}</small></div>`; }).join('')}</div><div class="round-meta"><span>队长 <b>${escape(name(match.leaderId))}</b></span><span>发车失败 <b>${rejections} / 5</b></span><span>${match.stage === 'finished' ? '本局已结束' : `已操作 ${match.doneIds.length} / ${match.requiredIds.length}`}</span></div>`;
    const own = role();
    const known = value.privateView?.labels?.filter((label) => label.playerId !== value.selfId) ?? [];
    const identity = own ? `<div class="my-role ${own.camp} role-${own.id}"><svg aria-hidden="true"><use href="./assets/roles.svg#${own.art}"/></svg><div><small>你的秘密身份 · 仅自己可见</small><button data-role="${own.id}"><i class="identity-sigil" aria-hidden="true">${own.id === 'merlin' ? '✦' : own.id === 'percival' ? '⚜' : own.camp === 'evil' ? '☾' : '◇'}</i>${own.name} <span>↗</span></button><p>${own.camp === 'good' ? '亚瑟阵营 · 正义' : '莫德雷德阵营 · 邪恶'}</p></div></div><p class="private-hint">${known.length ? known.map((label) => `${escape(name(label.playerId))}：${escape(label.text)}`).join(' · ') : '你没有其他玩家的身份线索。'}${own.id === 'merlin' ? ' · 梅林无法识别莫德雷德。' : own.id === 'percival' ? ' · 梅林与莫甘娜使用相同标签。' : own.camp === 'evil' ? ' · 奥伯伦与其他坏人互不相认。' : ''}</p>` : '<p class="private-hint">旁观席只显示公开信息。</p>';
    const shownTeam = match.stage === 'opinion' || match.stage === 'team' ? match.initialTeams[match.leaderId] : match.finalTeam;
    const opinion = match.stage === 'team' ? match.history.findLast((entry) => entry.type === 'opinion') : null;
    const result = match.stage === 'result' ? match.results.at(-1) : null;
    panel.innerHTML = `${identity}<div class="match-operation"><div class="operation-heading"><h2>${match.stage === 'finished' ? '本局结果' : '本阶段操作'}</h2><span>${match.stage === 'finished' ? '所有身份公开' : `${waiting.length} 人待操作`}</span></div>${shownTeam?.length ? `<div class="current-team"><small>${match.stage === 'opinion' || match.stage === 'team' ? '初步队伍' : '最终队伍'}</small>${smallTeam(shownTeam)}</div>` : ''}${opinion ? `<div class="current-team"><small>大家的初步意见</small>${voteChips(opinion.votes)}</div>` : ''}${result ? `<div class="quest-result ${result.success ? 'good' : 'evil'}"><strong>${result.success ? '✦ 任务成功' : '☾ 任务失败'}</strong><p>${result.fails} 张失败牌 · 本轮门槛 ${match.failThreshold} 张</p></div>` : ''}${renderOperation(match, value.privateView)}</div>`;
    renderHistory(match);
  }

  panel.addEventListener('click', (event) => {
    const pick = event.target.closest('[data-pick-player]');
    if (pick && !pick.disabled) {
      const match = snapshot.state.match;
      const id = pick.dataset.pickPlayer;
      if (match.stage === 'assassination' && !canAssassinate(id)) return;
      if (selection.includes(id)) selection = selection.filter((item) => item !== id);
      else if (match.stage === 'assassination') selection = [id];
      else if (selection.length < match.teamSize) selection.push(id);
      changed();
    }
    const control = event.target.closest('[data-game-action]');
    if (!control || control.disabled) return;
    const type = control.dataset.gameAction;
    if (type === 'propose' || type === 'finalize-team') action({ type, team: [...selection] });
    else if (type === 'approve' || type === 'opinion') action({ type, approve: control.dataset.vote === 'yes' });
    else if (type === 'quest') action({ type, vote: control.dataset.vote });
    else if (type === 'assassinate') {
      if (selection.length === 1 && canAssassinate(selection[0])) action({ type, targetId: selection[0] });
    }
    else action({ type });
  });
  return { render };
}
