import { games, invitationTarget } from './games.mjs';

const target = invitationTarget(location.href);
if (target) {
  location.replace(target);
} else {
  const template = document.getElementById('game-card-template');
  const grid = document.getElementById('game-grid');
  const cards = games.map((game, index) => {
    const card = template.content.cloneNode(true);
    const link = card.querySelector('a');
    link.href = game.href;
    link.setAttribute('aria-label', `开始游戏：${game.title}`);
    card.querySelector('.game-cover').src = game.cover;
    card.querySelector('.game-number').textContent = String(index + 1).padStart(2, '0');
    card.querySelector('.game-category').textContent = game.category;
    card.querySelector('.game-subtitle').textContent = game.subtitle;
    card.querySelector('h3').textContent = game.title;
    card.querySelector('.game-description').textContent = game.description;
    card.querySelector('.game-players').textContent = game.players;
    card.querySelector('.game-modes').textContent = game.modes;
    return card;
  });
  grid.prepend(...cards);
  document.getElementById('game-count').textContent = String(games.length).padStart(2, '0');

  const params = new URLSearchParams(location.hash.slice(1));
  if (params.get('room')) {
    const notice = document.getElementById('invitation-notice');
    notice.textContent = '这个邀请对应的游戏还未收录，请确认邀请链接或联系房主。';
    notice.hidden = false;
  }
}
