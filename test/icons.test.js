'use strict';

// 아이템 아이콘 (user 12-07): every item the picker lists gets a drawn glyph, and every glyph is well-formed SVG.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const icons = require('../src/item-icons.js');
const catalog = require('../src/catalog.json');

// a small XML well-formedness check: tags nest and close, attributes are quoted, nothing is left undefined
function wellFormed(markup) {
  const stack = [];
  const tag = /<(\/?)([a-z]+)((?:\s+[a-z-]+="[^"]*")*)\s*(\/?)>/gi;
  let at = 0;
  for (let m = tag.exec(markup); m; m = tag.exec(markup)) {
    assert.strictEqual(markup.slice(at, m.index).trim(), '', `text between tags near ${m.index}`);
    at = tag.lastIndex;
    if (m[1]) assert.strictEqual(stack.pop(), m[2], `closing ${m[2]}`);
    else if (!m[4]) stack.push(m[2]);
  }
  assert.strictEqual(at, markup.length, 'unparsed tail');
  assert.deepStrictEqual(stack, [], 'unclosed tags');
  assert.ok(!/undefined|NaN|null/.test(markup), 'a missing value in the markup');
}

test('every catalog item has a drawn icon', () => {
  const missing = catalog.items.filter(([name, , type]) => {
    const icon = icons.iconOf(name, type);
    return !icon || typeof icons.glyphs[icon.g] !== 'function';
  });
  assert.deepStrictEqual(missing.map((r) => `${r[2]}:${r[0]}`), []);
});

test('every glyph and every item icon is well-formed SVG', () => {
  for (const draw of Object.values(icons.glyphs)) wellFormed(draw('#8a97a8', '#c9a14a'));
  for (const [name, , type] of catalog.items) wellFormed(icons.svg(name, type));
});

test('families share a glyph, tiers and styles change only the colour', () => {
  const g = (name, type) => icons.iconOf(name, type);
  assert.strictEqual(g('강철괴', '가공').g, 'ingot');
  assert.strictEqual(g('합금강괴', '가공').g, 'ingot');
  assert.notStrictEqual(g('강철괴', '가공').a, g('합금강괴', '가공').a);
  assert.strictEqual(g('곡괭이', '도구').g, 'pickaxe');
  assert.strictEqual(g('정교한 곡괭이', '도구').g, 'pickaxe');
  assert.notStrictEqual(g('곡괭이', '도구').a, g('정교한 곡괭이', '도구').a);
  assert.strictEqual(g('트윈블레이드 폴액스', '무기').g, 'polearm');
  assert.strictEqual(g('잔영의 페리도트 링ZZ', '장신구').g, 'ring');
  assert.strictEqual(g('우아한 원형 테이블 데코 상자', '데코').g, 'd_rtable');
  assert.strictEqual(g('강렬한 원형 테이블 데코 상자', '데코').g, 'd_rtable');
  assert.notStrictEqual(g('우아한 원형 테이블 데코 상자', '데코').a, g('강렬한 원형 테이블 데코 상자', '데코').a);
  assert.strictEqual(g('황금 연어', '채집').g, 'fish');
  assert.strictEqual(g('고등어와 연어 스테이크', '음식').g, 'fishplate');
  assert.ok(icons.svg('보석 빠진 반지', '채집').split('<path').length < icons.svg('페리도트 링', '장신구').split('<path').length, 'the ring without its gem');
});

test('the picker page loads the icons before its own script', () => {
  const html = require('node:fs').readFileSync(path.join(__dirname, '../src/item-picker.html'), 'utf8');
  assert.ok(html.indexOf('item-icons.js') > 0 && html.indexOf('item-icons.js') < html.indexOf('item-picker.js'));
});

// item-icons.js is one file in three apps. Compared only when the other apps' folders lie beside this one.
test('item-icons.js is the same file as in the other apps', () => {
  const text = (file) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const own = text(path.join(__dirname, '..', 'src', 'item-icons.js'));
  for (const other of ['relentless-automation', 'homework-helper', 'altering-queue']) {
    const file = path.join(__dirname, '..', '..', other, 'src', 'item-icons.js');
    if (fs.existsSync(file)) assert.ok(text(file) === own, `${other}/src/item-icons.js differs: copy one over the others`);
  }
});
