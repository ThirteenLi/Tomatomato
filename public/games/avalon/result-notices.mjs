const REASONS = {
  'three-failed-quests': '三次任务失败，邪恶阵营获胜。',
  'five-rejected-teams': '连续五次发车失败，邪恶阵营获胜。',
  'assassination-hit': '刺客命中梅林，邪恶阵营逆转获胜。',
  'assassination-missed': '刺杀未命中梅林，亚瑟阵营获胜。',
  'three-successful-quests': '三次任务成功，亚瑟阵营获胜。',
};

// Read only the public history and aggregate task results. In particular,
// individual task cards and private identity information never enter a notice.
export function collectResultNotices(snapshot) {
  const match = snapshot?.state?.match;
  if (!match) return [];
  const players = match.players ?? [];
  const person = (id) => {
    const player = players.find((entry) => entry.id === id);
    return player ? { id: player.id, name: player.name, seat: player.seat, avatar: player.avatar } : { id, name: '未知玩家', seat: -1, avatar: 0 };
  };
  const id = (index, type) => `result:${JSON.stringify([snapshot.code, snapshot.state.startedAt, index, type])}`;
  const notices = [];
  for (const [index, entry] of (match.history ?? []).entries()) {
    if (!['opinion', 'approval', 'quest'].includes(entry.type)) continue;
    const previousTeam = !entry.team && (match.history ?? []).slice(0, index).findLast((item) => item.mission === entry.mission && item.attempt === entry.attempt && item.type === (entry.type === 'opinion' ? 'proposals' : 'team'));
    const team = entry.team ?? (entry.type === 'opinion' ? previousTeam?.proposals?.[entry.leaderId] : previousTeam?.team) ?? [];
    const base = {
      id: id(index, entry.type), type: entry.type,
      mission: entry.mission, attempt: entry.attempt,
      eyebrow: `任务 ${entry.mission + 1} · 第 ${entry.attempt} 次组队`,
      team: team.map(person),
    };
    if (entry.type === 'quest') {
      const result = (match.results ?? []).find((item) => item.mission === entry.mission) ?? entry;
      const failThreshold = players.length >= 7 && entry.mission === 3 ? 2 : 1;
      notices.push({
        ...base, title: result.success ? '任务成功' : '任务失败',
        tone: result.success ? 'success' : 'danger',
        detail: `${result.fails} 张失败牌 · 本轮需要 ${failThreshold} 张失败牌才会失败`,
        success: result.success, fails: result.fails, failThreshold,
      });
      continue;
    }
    // Seat order makes the visual result stable even if votes arrived in a
    // different network order. A team vote is public only once it is logged.
    const votes = players.filter((player) => typeof entry.votes?.[player.id] === 'boolean').map((player) => {
      const { id: playerId, ...profile } = person(player.id);
      return { playerId, ...profile, approve: entry.votes[player.id] };
    }).sort((a, b) => a.seat - b.seat);
    const yesCount = votes.filter((vote) => vote.approve).length;
    const noCount = votes.length - yesCount;
    const opinion = entry.type === 'opinion';
    notices.push({
      ...base, title: opinion ? '初步意见已揭晓' : entry.approved ? '表决通过 · 发车成功' : '表决未通过 · 发车失败',
      tone: opinion ? 'neutral' : entry.approved ? 'success' : 'danger',
      detail: opinion ? `${yesCount} 人赞成 · ${noCount} 人反对，队长将决定最终队伍。` : `${yesCount} 人赞成 · ${noCount} 人反对。${entry.approved ? '队伍出发，进入任务出牌。' : entry.attempt === 5 ? '连续五次发车失败，邪恶阵营获胜。' : '轮换下一位队长重新组队。'}`,
      approved: entry.approved, yesCount, noCount, votes,
    });
  }
  if (match.stage === 'finished' && ['good', 'evil'].includes(match.winner)) {
    notices.push({
      id: id((match.history ?? []).length, 'finished'), type: 'finished',
      mission: match.mission, attempt: match.attempt, eyebrow: '冒险落幕 · 本局结果',
      title: match.winner === 'good' ? '亚瑟阵营获胜' : '邪恶阵营获胜',
      tone: match.winner === 'good' ? 'success' : 'danger',
      detail: REASONS[match.reason] ?? '本局已结束，可以回看对局历史。',
      winner: match.winner, reason: match.reason,
    });
  }
  return notices;
}
