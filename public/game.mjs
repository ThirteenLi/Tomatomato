export const STORAGE_KEY = 'tomatomato-table-v1';
export const CARD_TYPES = Object.freeze({
  tomato: { word: 'TOMATO', syllables: 'to · ma · to', count: 12, color: 'red', art: 'tomato', name: '番茄' },
  mato: { word: 'MATO', syllables: 'ma · to', count: 12, color: 'orange', art: 'half', name: '半颗番茄' },
  ma: { word: 'MA', syllables: 'ma', count: 10, color: 'green', art: 'wedge', name: '番茄切片' },
  to: { word: 'TO', syllables: 'to', count: 10, color: 'blue', art: 'stem', name: '番茄蒂' },
  potato: { word: 'POTATO', syllables: 'po · ta · to', count: 1, color: 'yellow', art: 'potato', name: '捣蛋土豆' },
});
export const DICE_FACES = Object.freeze([1, 1, 2, 2, 3, 3]);

export function randomInt(max) {
  if (!Number.isInteger(max) || max < 1 || max > 2 ** 32) throw new RangeError('Invalid random range');
  const buffer = new Uint32Array(1);
  const limit = Math.floor(2 ** 32 / max) * max;
  do { globalThis.crypto.getRandomValues(buffer); } while (buffer[0] >= limit);
  return buffer[0] % max;
}

export function shuffle(items, rng = randomInt) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = rng(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export function createCards() {
  return Object.entries(CARD_TYPES).flatMap(([type, config]) =>
    Array.from({ length: config.count }, (_, index) => ({
      id: `${type}-${index + 1}`,
      type,
      reverse: type !== 'potato' && index === 0,
    })),
  );
}

const canonicalCards = createCards();
export const TOTAL_CARDS = canonicalCards.length;

export function newGame(rng = randomInt) {
  return { version: 1, deck: shuffle(canonicalCards, rng), table: [], discarded: [], die: null, rolls: 0, direction: 'ltr' };
}

export function drawCards(state, count = 1, rng = randomInt) {
  let remaining = Math.max(0, Math.trunc(count) || 0);
  if (!remaining) return { state, drawn: [], recycled: 0 };
  let deck = [...state.deck];
  let discarded = [...state.discarded];
  const drawn = [];
  let recycled = 0;
  function refill() {
    if (!deck.length && discarded.length) {
      recycled += discarded.length;
      deck = shuffle(discarded, rng);
      discarded = [];
    }
  }
  refill();
  while (remaining > 0 && deck.length) {
    const amount = Math.min(remaining, deck.length);
    drawn.push(...deck.splice(0, amount));
    remaining -= amount;
    refill();
  }
  if (!drawn.length && !recycled) return { state, drawn, recycled };
  return { state: { ...state, deck, discarded, table: [...state.table, ...drawn] }, drawn, recycled };
}

export function removeCards(state, ids) {
  const selected = new Set(ids);
  const removed = state.table.filter((card) => selected.has(card.id));
  if (!removed.length) return state;
  return { ...state, table: state.table.filter((card) => !selected.has(card.id)), discarded: [...state.discarded, ...removed] };
}

export function rollDie(state, rng = randomInt) {
  return { ...state, die: DICE_FACES[rng(DICE_FACES.length)], rolls: state.rolls + 1 };
}

export function isValidState(state) {
  if (!state || state.version !== 1 || !Array.isArray(state.deck) || !Array.isArray(state.table) || !Array.isArray(state.discarded)) return false;
  const cards = [...state.deck, ...state.table, ...state.discarded];
  if (cards.length !== TOTAL_CARDS || new Set(cards.map((card) => card?.id)).size !== TOTAL_CARDS) return false;
  const canonical = new Map(canonicalCards.map((card) => [card.id, card]));
  if (!cards.every((card) => card && canonical.has(card.id) && canonical.get(card.id).type === card.type && canonical.get(card.id).reverse === card.reverse)) return false;
  return (state.direction === undefined || ['ltr', 'rtl'].includes(state.direction)) && (state.die === null || [1, 2, 3].includes(state.die)) && Number.isSafeInteger(state.rolls) && state.rolls >= 0;
}

export function readingOrder(state) {
  const reverse = state.direction === 'rtl';
  return { reverse, cards: reverse ? [...state.table].reverse() : state.table };
}

export function performAction(state, action) {
  let next = state;
  let message;
  let drawn = [];
  let recycled = 0;
  if (!action || typeof action !== 'object') throw new Error('操作无效');
  switch (action.type) {
    case 'draw':
    case 'draw-die': {
      const count = action.type === 'draw-die' ? state.die : action.count ?? 1;
      if (![1, 2, 3].includes(count)) throw new Error('请先掷骰子，或选择抽 1–3 张牌');
      ({ state: next, drawn, recycled } = drawCards(state, count));
      if (!drawn.length) throw new Error('全部卡牌都在桌面上，请先移除一些卡牌');
      message = `翻开 ${drawn.map((card) => CARD_TYPES[card.type].word).join('、')}`;
      if (recycled) message += ` · 已将 ${recycled} 张移除牌自动洗回`;
      break;
    }
    case 'remove':
      if (!Array.isArray(action.ids) || !action.ids.length || action.ids.length > TOTAL_CARDS || !action.ids.every((id) => typeof id === 'string')) throw new Error('请选择要移除的牌');
      next = removeCards(state, action.ids);
      if (next === state) throw new Error('选中的牌已不在桌面上');
      message = `已移除 ${next.discarded.length - state.discarded.length} 张牌`;
      break;
    case 'clear':
      next = removeCards(state, state.table.map((card) => card.id));
      if (next === state) throw new Error('桌面已经是空的');
      message = `已移除桌面的 ${state.table.length} 张牌`;
      break;
    case 'roll':
      next = rollDie(state);
      message = `掷出了 ${next.die} 点！`;
      break;
    case 'shuffle':
      if (state.deck.length < 2) throw new Error('剩余牌不足两张，无需洗牌');
      next = { ...state, deck: shuffle(state.deck) };
      message = `剩余 ${state.deck.length} 张牌已重新洗好`;
      break;
    case 'reset':
      next = newGame();
      message = '新一桌已备好，祝你的舌头好运！';
      break;
    case 'direction':
      if (!['ltr', 'rtl'].includes(action.direction)) throw new Error('阅读方向无效');
      next = { ...state, direction: action.direction };
      message = action.direction === 'rtl' ? '已切换为从右往左读' : '已切换为从左往右读';
      break;
    default: throw new Error('不支持的操作');
  }
  return { state: next, message, drawn, recycled };
}
