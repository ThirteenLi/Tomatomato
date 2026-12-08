import test from 'node:test';
import assert from 'node:assert/strict';
import { createCards, newGame, drawCards, removeCards, shuffle, rollDie, isValidState, readingOrder, performAction, DICE_FACES, TOTAL_CARDS } from '../public/games/tomatomato/game.mjs';

const stableRng = (max) => max - 1;

test('完整牌组有 45 张唯一牌，合法的初始局包含全部牌', () => {
  const cards = createCards();
  assert.equal(TOTAL_CARDS, 45);
  assert.equal(new Set(cards.map((card) => card.id)).size, 45);
  assert.equal(isValidState(newGame()), true);
});

test('抽牌保留顺序，移除牌在牌堆抽空前保留在移除区', () => {
  const initial = newGame(stableRng);
  const { state, drawn } = drawCards(initial, 3);
  assert.deepEqual(drawn, initial.deck.slice(0, 3));
  assert.equal(initial.deck.length, 45);
  const next = removeCards(state, [drawn[1].id]);
  assert.deepEqual(next.table, [drawn[0], drawn[2]]);
  assert.deepEqual(next.discarded, [drawn[1]]);
  assert.equal(next.deck.length, 42);
  assert.equal(isValidState(next), true);
});

test('余牌不足按实际数量抽取，空牌堆重复抽取不增加牌', () => {
  const { state, drawn } = drawCards(newGame(), 100);
  assert.equal(drawn.length, 45);
  assert.equal(state.deck.length, 0);
  assert.deepEqual(drawCards(state, 3), { state, drawn: [], recycled: 0 });
  assert.equal(isValidState(state), true);
});

test('批量删除去重且忽略非桌面牌，牌总数始终守恒', () => {
  let state = drawCards(newGame(), 7).state;
  const ids = [state.table[1].id, state.table[1].id, state.table[3].id, 'unknown'];
  state = removeCards(state, ids);
  assert.equal(state.table.length, 5);
  assert.equal(state.discarded.length, 2);
  assert.equal(isValidState(state), true);
  state = removeCards(state, state.table.map((card) => card.id));
  assert.equal(state.table.length, 0);
  assert.equal(state.discarded.length, 7);
  assert.equal(state.deck.length, 38);
  assert.equal(isValidState(state), true);
});

test('洗牌仅重新排序输入，不改变原数组或卡牌集合', () => {
  const original = createCards();
  const idsBefore = original.map((card) => card.id);
  const result = shuffle(original, () => 0);
  assert.deepEqual(original.map((card) => card.id), idsBefore);
  assert.notDeepEqual(result.map((card) => card.id), idsBefore);
  assert.deepEqual(result.map((card) => card.id).sort(), [...idsBefore].sort());
});

test('专用骰子六面映射到 1–3，投骰子不自动抽牌', () => {
  for (let i = 0; i < 6; i++) {
    const state = newGame();
    const result = rollDie(state, () => i);
    assert.equal(result.die, DICE_FACES[i]);
    assert.equal(result.rolls, 1);
    assert.equal(result.deck.length, 45);
    assert.equal(result.table.length, 0);
  }
});

test('反向牌不自动改变阅读方向，手动切换后移除牌仍保留该方向', () => {
  const allCards = createCards();
  const reverse = allCards.find((card) => card.reverse);
  const normal = allCards.find((card) => !card.reverse);
  const state = { ...newGame(), table: [reverse, normal] };
  assert.deepEqual(readingOrder(state), { reverse: false, cards: [reverse, normal] });
  const changed = performAction(state, { type: 'direction', direction: 'rtl' }).state;
  assert.deepEqual(readingOrder(changed), { reverse: true, cards: [normal, reverse] });
  assert.deepEqual(readingOrder(removeCards(changed, [reverse.id])), { reverse: true, cards: [normal] });
});

test('抽到最后一张时立即洗回移除区，而非等到下次抽牌', () => {
  let state = drawCards(newGame(stableRng), 44).state;
  const removed = state.table.slice(0, 4).map((card) => card.id);
  state = removeCards(state, removed);
  const last = state.deck[0];
  const result = drawCards(state, 1, stableRng);
  assert.deepEqual(result.drawn, [last]);
  assert.equal(result.recycled, 4);
  assert.equal(result.state.deck.length, 4);
  assert.equal(result.state.discarded.length, 0);
  assert.deepEqual(result.state.deck.map((card) => card.id), removed);
  assert.equal(isValidState(result.state), true);
  assert.equal(state.deck.length, 1);
});

test('一次抽三张跨过末尾时继续从洗回的牌中抽足，并且不重复', () => {
  let state = drawCards(newGame(), 44).state;
  state = removeCards(state, state.table.slice(0, 4).map((card) => card.id));
  const result = drawCards(state, 3);
  assert.equal(result.drawn.length, 3);
  assert.equal(result.recycled, 4);
  assert.equal(result.state.deck.length, 2);
  assert.equal(result.state.discarded.length, 0);
  assert.equal(isValidState(result.state), true);
});

test('空牌堆有移除牌时可重新抽牌，全部 45 张在桌面时不会循环造牌', () => {
  let state = drawCards(newGame(), 45).state;
  state = removeCards(state, state.table.slice(0, 2).map((card) => card.id));
  const result = drawCards(state, 3);
  assert.equal(result.drawn.length, 2);
  assert.equal(result.state.table.length, 45);
  assert.equal(result.state.deck.length, 0);
  assert.equal(result.state.discarded.length, 0);
  assert.equal(isValidState(result.state), true);
});

test('损坏、伪造、重复、不完整的存档都会被拒绝', () => {
  const state = newGame();
  assert.equal(isValidState(null), false);
  assert.equal(isValidState({}), false);
  assert.equal(isValidState({ ...state, deck: state.deck.slice(1) }), false);
  assert.equal(isValidState({ ...state, deck: [...state.deck.slice(1), state.deck[1]] }), false);
  assert.equal(isValidState({ ...state, die: 6 }), false);
  assert.equal(isValidState({ ...state, rolls: -1 }), false);
  const forged = structuredClone(state);
  forged.deck[0].type = '<script>';
  assert.equal(isValidState(forged), false);
  const nullCard = structuredClone(state);
  nullCard.deck[0] = null;
  assert.equal(isValidState(nullCard), false);
});
