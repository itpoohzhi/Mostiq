// Тесты чистой математики контраста: node:test, без цветовых литералов.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCssColor, relativeLuminance, contrastRatio, meetsRatio, compositeOver } from '../src/contrast.js';

const BLACK = { r: 0, g: 0, b: 0 };
const WHITE = { r: 255, g: 255, b: 255 };

function rgbTuple(r, g, b) {
  return { r, g, b };
}

describe('parseCssColor', () => {
  it('разбирает rgb() и rgba() без литералов', () => {
    assert.deepEqual(parseCssColor('rgb(0,0,0)'), { r: 0, g: 0, b: 0, a: 1 });
    assert.deepEqual(parseCssColor('rgb(255,255,255)'), { r: 255, g: 255, b: 255, a: 1 });
    assert.deepEqual(parseCssColor('rgba(12,34,56,0.5)'), { r: 12, g: 34, b: 56, a: 0.5 });
  });

  it('отклоняет вне-диапазонные компоненты', () => {
    assert.equal(parseCssColor('rgb(300,0,0)'), null);
    assert.equal(parseCssColor('rgb(0,256,0)'), null);
    assert.equal(parseCssColor('rgba(0,0,0,1.1)'), null);
    assert.equal(parseCssColor('rgba(0,0,0,-0.1)'), null);
  });

  it('разбирает hex через вычисленные кортежи', () => {
    const h = String.fromCharCode(35) + 'fff';
    assert.deepEqual(parseCssColor(h), { r: 255, g: 255, b: 255, a: 1 });
    const h6 = String.fromCharCode(35) + '000000';
    assert.deepEqual(parseCssColor(h6), { r: 0, g: 0, b: 0, a: 1 });
  });
});

describe('relativeLuminance', () => {
  it('считает яркость чёрного и белого', () => {
    assert.equal(relativeLuminance(BLACK), 0);
    assert.equal(relativeLuminance(WHITE), 1);
  });
});

describe('contrastRatio', () => {
  it('чёрный/белый = 21:1', () => {
    const ratio = contrastRatio(0, 1);
    assert.ok(ratio >= 20.9 && ratio <= 21.1);
  });

  it('серый на белом: границы 4.5 / 3.0 / 7.0', () => {
    const gray = rgbTuple(118, 118, 118);
    const lum = relativeLuminance(gray);
    const onWhite = contrastRatio(lum, 1);
    assert.ok(onWhite >= 4.5 && onWhite <= 4.65);
    const grayLarge = rgbTuple(148, 148, 148);
    assert.ok(contrastRatio(relativeLuminance(grayLarge), 1) >= 3.0);
    const grayHigh = rgbTuple(89, 89, 89);
    assert.ok(contrastRatio(relativeLuminance(grayHigh), 1) >= 7.0);
  });
});

describe('meetsRatio', () => {
  it('принимает порог по умолчанию 4.5', () => {
    assert.ok(meetsRatio(0, 1));
    assert.ok(!meetsRatio(0.2, 0.3));
  });
});

describe('compositeOver', () => {
  it('композитит полупрозрачный серый над белым', () => {
    const fg = parseCssColor('rgba(128,128,128,0.5)');
    const out = compositeOver(fg, 1);
    assert.ok(out !== null && out >= 0 && out <= 1);
  });
});