// Add one entry here after placing a new game in public/games/<id>/.
export const games = [
  {
    id: 'tomatomato',
    title: '番茄开桌了',
    subtitle: 'TOMATOMATO',
    description: '一摞卡牌，一颗骰子。叫上朋友，看看谁的舌头先打结。',
    category: '派对桌游',
    players: '1–6 人',
    modes: '本地 / 在线联机',
    href: './games/tomatomato/index.html',
    cover: './games/tomatomato/assets/cover.svg',
  },
  {
    id: 'avalon',
    title: '阿瓦隆',
    subtitle: 'THE RESISTANCE: AVALON',
    description: '忠诚藏在心里。组队、表决、执行任务，与朋友一起寻找圆桌上的秘密。',
    category: '身份推理',
    players: '5–10 人',
    modes: '在线房间 · 支持旁观',
    href: './games/avalon/index.html',
    cover: './games/avalon/assets/cover.svg',
  },
];

export function invitationTarget(value) {
  const source = new URL(value);
  const params = new URLSearchParams(source.hash.slice(1));
  if (!params.get('room')) return null;
  // Invitations from before the collection existed belong to Tomatomato.
  const game = games.find((entry) => entry.id === (params.get('game') || 'tomatomato'));
  if (!game) return null;
  const target = new URL(game.href, source);
  target.search = source.search;
  target.hash = source.hash;
  return target.href;
}
