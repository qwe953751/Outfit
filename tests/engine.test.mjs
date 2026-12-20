import test from 'node:test';
import assert from 'node:assert/strict';
import { asksForOutfit, generateProposals, detectOccasion, readScene } from '../src/engine/stylist.ts';
import { adjustProposal, findMentionedItem } from '../src/engine/followup.ts';
import { sendsOnEnter } from '../src/utils/composer.ts';
import { describePixels, descriptorDistance } from '../src/engine/vision.ts';
import { hexFromColorName, nearestColor } from '../src/engine/color.ts';
import { DEMO_WARDROBE as WARDROBE, DEMO_PREFERENCES } from '../src/data/demoData.ts';

const ctx = (over = {}) => ({
  occasion: '休閒聚餐',
  prompt: '',
  weather: { apparentTemp: 20, precipProb: 10, weatherCode: 1 },
  preferences: [],
  inspiration: null,
  today: '2026-12-08',
  ...over,
});
const must = (...ids) => ids.map((itemId) => ({ itemId, role: 'must' }));
const run = (items, constraints, c = ctx()) => generateProposals(items, constraints, c, '09:00');
const slotsOf = (p) => p.versions.at(-1).slots;
const idsOf = (p) => slotsOf(p).map((s) => s.itemId).filter(Boolean);
const closet = (r) => r.proposals.filter((p) => p.group === 'my_wardrobe');
const ideal = (r) => r.proposals.filter((p) => p.group === 'ai_best');

test('實穿參考與偏好依場合取用，防水偏好不改寫實際天氣', () => {
  const context = ctx({
    occasion: '戶外久走',
    preferences: [
      { rule: '優先防水鞋', occasion: '戶外久走', enabled: true },
      { rule: '選好走的鞋', occasion: '日常', enabled: true },
    ],
    wearLogs: [
      { wearId: 'WEAR-2010', itemIds: ['ITM-0001'], occasion: '戶外久走', comfort: '非常舒適' },
      { wearId: 'WEAR-2020', itemIds: ['ITM-0002'], occasion: '商務會議', comfort: '非常舒適' },
    ],
  });
  const scene = readScene(context);
  assert.equal(scene.rain, false);
  assert.equal(scene.preferWaterproof, true);
  assert.deepEqual(scene.applied, ['優先防水鞋']);
  assert.deepEqual([...scene.comfortable], [['ITM-0001', 'WEAR-2010']]);
  assert.match(closet(run(WARDROBE, must('ITM-0001'), context))[0].versions[0].reason, /WEAR-2010/);
});

test('固定外套 A＋褲子 B：兩組每套都保留，衣櫃組只用已入庫且可穿的單品', () => {
  const r = run(WARDROBE, must('ITM-0001', 'ITM-0006'));
  assert.equal(closet(r).length, 3);
  assert.equal(ideal(r).length, 3);
  for (const p of r.proposals) {
    assert.ok(idsOf(p).includes('ITM-0001') && idsOf(p).includes('ITM-0006'), p.code);
  }
  const wearable = new Set(WARDROBE.filter((i) => i.wearStatus === '可穿').map((i) => i.itemId));
  for (const p of closet(r)) {
    for (const s of slotsOf(p)) assert.ok(wearable.has(s.itemId), `${p.code} ${s.label}`);
  }
  for (const p of ideal(r)) assert.ok(slotsOf(p).some((s) => s.status === 'unowned_pending'));
});

test('三套衣櫃組互不重複，同樣輸入得到同樣結果', () => {
  const a = run(WARDROBE, []);
  assert.equal(new Set(closet(a).map((p) => idsOf(p).sort().join())).size, 3);
  assert.deepEqual(a, run(WARDROBE, []));
});

test('兩件褲子設候選：每套恰好擇一', () => {
  const r = run(WARDROBE, [
    { itemId: 'ITM-0006', role: 'candidate' },
    { itemId: 'ITM-0007', role: 'candidate' },
  ]);
  for (const p of r.proposals) {
    assert.equal(idsOf(p).filter((id) => id === 'ITM-0006' || id === 'ITM-0007').length, 1, p.code);
  }
});

test('襯衫＋背心必穿：一起疊穿；兩件不能疊的上衣必穿：先問，不自行取捨', () => {
  const layered = run(WARDROBE, must('ITM-0004', 'ITM-0005'));
  for (const p of layered.proposals) {
    assert.ok(idsOf(p).includes('ITM-0004') && idsOf(p).includes('ITM-0005'));
    assert.equal(slotsOf(p).find((s) => s.itemId === 'ITM-0005').slot, '疊穿');
  }
  const tee = { ...WARDROBE[2], itemId: 'ITM-0099', name: '黑色素 T', tags: [] };
  const clash = run([...WARDROBE, tee], must('ITM-0003', 'ITM-0099'));
  assert.equal(clash.proposals.length, 0);
  assert.match(clash.conflicts[0], /多件疊穿/);
});

test('必穿單品清洗中：說明衝突，不偷換', () => {
  const r = run(WARDROBE, must('ITM-0011'));
  assert.equal(r.proposals.length, 0);
  assert.match(r.conflicts[0], /清洗中/);
});

test('封存與清洗中的單品不會入選', () => {
  const items = WARDROBE.map((i) => (i.itemId === 'ITM-0008' ? { ...i, wearStatus: '已封存' } : i));
  for (const p of run(items, []).proposals) {
    assert.ok(!idsOf(p).includes('ITM-0008') && !idsOf(p).includes('ITM-0011'));
  }
});

test('衣櫃不足：說明原因，理想組仍有 3 套；空衣櫃也不會壞', () => {
  const few = WARDROBE.filter((i) => ['ITM-0003', 'ITM-0006', 'ITM-0008'].includes(i.itemId));
  const r = run(few, [], ctx({ weather: { apparentTemp: 26, precipProb: 0, weatherCode: 0 } }));
  assert.equal(closet(r).length, 1);
  assert.match(r.closetNote, /只能湊出 1 套/);
  assert.equal(ideal(r).length, 3);
  const empty = run([], []);
  assert.equal(closet(empty).length, 0);
  assert.match(empty.closetNote, /上衣、褲裙、鞋/);
  assert.equal(ideal(empty).length, 3);
});

test('天氣會改變結果：炎熱不穿外套，寒冷一定有外套，下雨優先防雨鞋', () => {
  const at = (apparentTemp, precipProb = 0) =>
    closet(run(WARDROBE, [], ctx({ weather: { apparentTemp, precipProb, weatherCode: 1 } })));
  assert.ok(at(31).every((p) => !slotsOf(p).some((s) => s.slot === '外套')));
  assert.ok(at(8).every((p) => slotsOf(p).some((s) => s.slot === '外套')));
  assert.ok(idsOf(at(20, 80)[0]).includes('ITM-0009'));
});

test('偏好只在符合的場合套用，停用後不套用', () => {
  const first = (occasion, preferences) =>
    closet(run(WARDROBE, [], ctx({ occasion, preferences })))[0];
  const walk = DEMO_PREFERENCES.slice(0, 1);
  assert.ok(idsOf(first('休閒聚餐', walk)).includes('ITM-0008'));
  assert.ok(first('休閒聚餐', walk).appliedPreferences.some((t) => t.startsWith('預計走很久')));
  assert.ok(!first('商務會議', walk).appliedPreferences.some((t) => t.startsWith('預計走很久')));
  const off = walk.map((p) => ({ ...p, enabled: false }));
  assert.equal(first('休閒聚餐', off).appliedPreferences.length, 0);
});

test('看不懂的偏好會明講，不假裝有套用', () => {
  const r = run(WARDROBE, [], ctx({
    preferences: [{ preferenceId: 'P', rule: '要像電影主角', occasion: '所有', source: '', enabled: true, updatedAt: '' }],
  }));
  assert.match(r.notes.join(), /要像電影主角/);
});

test('300 件衣櫃在 1.5 秒內完成', () => {
  const big = Array.from({ length: 300 }, (_, n) => ({
    ...WARDROBE[n % WARDROBE.length],
    itemId: `ITM-${1000 + n}`,
    wearStatus: '可穿',
  }));
  const t = performance.now();
  assert.equal(closet(run(big, [])).length, 3);
  assert.ok(performance.now() - t < 1500, `${performance.now() - t} ms`);
});

test('只換鞋：只有鞋改變；必穿的鞋不換', () => {
  const locks = must('ITM-0001', 'ITM-0006');
  const p = closet(run(WARDROBE, locks))[0];
  const r = adjustProposal(`針對 ${p.code} 只換鞋`, p, WARDROBE, locks, ctx());
  const before = slotsOf(p);
  const changed = r.slots.filter((s, i) => s.itemId !== before[i].itemId);
  assert.deepEqual(changed.map((s) => s.slot), ['鞋履']);

  const shoe = before.find((s) => s.slot === '鞋履').itemId;
  const refused = adjustProposal('只換鞋', p, WARDROBE, must(shoe), ctx());
  assert.equal(refused.slots, undefined);
  assert.match(refused.reply, /必穿/);
});

test('續聊：加包、下雨檢查保留必穿外套、骨架不能拿掉、新問題回 null', () => {
  const locks = must('ITM-0001');
  const p = closet(run(WARDROBE, locks))[0];
  const noBag = { ...p, versions: [{ ...p.versions[0], slots: slotsOf(p).filter((s) => s.slot !== '包袋') }] };
  const bag = adjustProposal('加上焦糖斜背包', noBag, WARDROBE, locks, ctx());
  assert.ok(bag.slots.some((s) => s.itemId === 'ITM-0010'));

  const sneakers = { ...p, versions: [{ ...p.versions[0], slots: slotsOf(p).map((s) => (s.slot === '鞋履' ? { ...s, itemId: 'ITM-0008' } : s)) }] };
  const rain = adjustProposal('這套下雨能穿嗎？', sneakers, WARDROBE, locks, ctx());
  assert.ok(rain.slots.some((s) => s.itemId === 'ITM-0009'));
  assert.ok(rain.slots.some((s) => s.itemId === 'ITM-0001'));
  assert.match(rain.reply, /必穿所以沒換/);

  assert.equal(adjustProposal('拿掉鞋子', p, WARDROBE, locks, ctx()).slots, undefined);
  assert.equal(adjustProposal('明天開會怎麼穿', p, WARDROBE, locks, ctx()), null);
  assert.equal(adjustProposal('明天會下雨，上班穿什麼', p, WARDROBE, locks, ctx()), null);
});

test('搭配規則不把「搭上衣」當成加一件，看不懂的句子不重配', () => {
  const cardigan = { ...WARDROBE[0], itemId: 'ITM-0001', name: '橄欖綠馬海毛寬鬆針織開襟衫', category: '外套', wearStatus: '可穿' };
  const locks = must('ITM-0001');
  const p = ideal(run([cardigan], locks))[0];
  const say = (text) => adjustProposal(text, p, [cardigan], locks, ctx());
  for (const text of ['怎麼搭上衣和褲子', '怎麼搭配上衣和褲子', '上衣和褲子怎麼搭']) {
    assert.equal(say(text).slots, undefined, text);
    assert.match(say(text).reply, /上衣「.+」（建議）.*下身「.+」（建議）/, text);
    assert.match(say(text).reply, /外套「橄欖綠馬海毛寬鬆針織開襟衫」、/);
  }
  for (const text of ['不需要從衣櫃', '不要從衣櫃挑上衣', '不用衣櫃裡的']) {
    assert.equal(say(text).slots, undefined, text);
    assert.match(say(text).reply, /不限你的衣櫃/, text);
  }
  // 真的要加一件時照舊處理。
  assert.match(say('搭上包包').reply, /沒有可以加的包袋/);
  assert.match(say('加一件上衣').reply, /沒有可以加的上衣/);
  // 換了情境就交給新一輪，不是在聊這套。
  for (const text of ['參加派對要穿什麼鞋', '明天加班怎麼搭外套', '不要用我的衣櫃，明天開會穿什麼']) {
    assert.equal(say(text), null, text);
    assert.equal(asksForOutfit(text), true, text);
  }
  for (const text of ['今天怎麼穿？', '我想穿這件外套(開襟衫）', '可以更正式一點嗎', '不要黑色', '跟客戶吃飯', '幫我配兩套']) {
    assert.equal(asksForOutfit(text), true, text);
  }
  for (const text of ['為什麼這樣配', '這件適合什麼場合', '謝謝', '你是誰']) {
    assert.equal(say(text), null, text);
    assert.equal(asksForOutfit(text), false, text);
  }
});

test('聊天輸入框：Enter 送出、Shift+Enter 換行，選字中與觸控裝置的 Enter 不送出', () => {
  const enter = { key: 'Enter', shiftKey: false, isComposing: false, keyCode: 13 };
  assert.equal(sendsOnEnter(enter, false), true);
  assert.equal(sendsOnEnter({ ...enter, shiftKey: true }, false), false);
  assert.equal(sendsOnEnter({ ...enter, isComposing: true }, false), false);
  assert.equal(sendsOnEnter({ ...enter, keyCode: 229 }, false), false);
  assert.equal(sendsOnEnter(enter, true), false);
  assert.equal(sendsOnEnter({ ...enter, key: 'a' }, false), false);
});

test('文字理解：場合、單品、顏色', () => {
  assert.equal(detectOccasion('明天要開會', '休閒聚餐'), '商務會議');
  assert.equal(detectOccasion('今天怎麼穿', '週末咖啡'), '週末咖啡');
  assert.equal(findMentionedItem('想穿霧黑德比', WARDROBE).itemId, 'ITM-0009');
  assert.equal(findMentionedItem('你好', WARDROBE), undefined);
  assert.equal(nearestColor('#202020').name, '黑');
  assert.equal(nearestColor(hexFromColorName('深灰色')).name, '深灰');
});

function picture(draw) {
  const px = new Uint8ClampedArray(64 * 64 * 4);
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 64; x++) px.set([...draw(x, y), 255], (y * 64 + x) * 4);
  return describePixels(px, 64, 64);
}

test('照片比對：同件調暗仍比不同衣服近，主色取衣服不取背景', () => {
  const wall = [236, 232, 225];
  const coat = (k) => (x, y) => (x > 14 && x < 50 && y > 6 && y < 58 ? [94 * k, 104 * k, 80 * k] : wall.map((v) => v * k));
  const bag = (x, y) => (x > 16 && x < 48 && y > 30 && y < 54 ? [176, 96, 50] : wall);
  const base = picture(coat(1));
  assert.ok(descriptorDistance(base, picture(coat(0.85))) < descriptorDistance(base, picture(bag)));
  assert.equal(nearestColor(base.dominantHex).name, '橄欖綠');
  assert.equal(nearestColor(picture(bag).dominantHex).name, '焦糖棕');
});
