// Тесты строгого канонизатора overrides: node:test, без hex-литералов (только rgb/rgba).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { OVERRIDES_ENABLED, sanitizeAndValidateOverrides } from '../src/ui-overrides.js';
import { fail } from '../src/util.js';

const LIGHT = 'mattermost-denim';
const DARK = 'mattermost-onyx';
const BLACK = 'rgb(0,0,0)';
const WHITE = 'rgb(255,255,255)';
const GRAY = 'rgb(128,128,128)';

function expectCode(overrides, presetId, code) {
  assert.throws(
    () => sanitizeAndValidateOverrides(overrides, presetId),
    (err) => err.status === 400 && err.code === code,
  );
}

describe('OVERRIDES_ENABLED', () => {
  it('kill-switch экспортирован и включён', () => {
    assert.equal(OVERRIDES_ENABLED, true);
  });
});

describe('форма входа: INVALID_APPEARANCE', () => {
  it('отклоняет null, массивы и примитивы', () => {
    for (const bad of [null, undefined, [], [BLACK], 'x', 42, true]) {
      expectCode(bad, LIGHT, 'INVALID_APPEARANCE');
    }
  });
  it('пустой объект допустим и возвращает пустой результат', () => {
    assert.deepEqual(sanitizeAndValidateOverrides({}, LIGHT), {});
  });
});

describe('ключи: секреты и whitelist', () => {
  it('ключ с секрет-маркером даёт SETTING_SECRET_FORBIDDEN', () => {
    expectCode({ '--auth-token': '8px' }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
    expectCode({ '--my-secret': BLACK }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
    expectCode({ '--user-password': '8px' }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
    expectCode({ '--api_key': '8px' }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
    expectCode({ '--bearer-x': '8px' }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
  });
  it('секрет-маркер во вложенном объекте тоже отклоняется', () => {
    expectCode({ '--sidebar-w': { token: 'x' } }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
    expectCode({ '--sidebar-w': [{ password: 'x' }] }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
  });
  it('секрет-маркер в значении даёт SETTING_SECRET_FORBIDDEN', () => {
    expectCode({ '--accent-primary': 'bearer abc' }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
    expectCode({ '--sidebar-w': 'api_key=1' }, LIGHT, 'SETTING_SECRET_FORBIDDEN');
  });
  it('неизвестный или неканонический ключ даёт OVERRIDE_KEY_FORBIDDEN', () => {
    expectCode({ '--unknown-var': '8px' }, LIGHT, 'OVERRIDE_KEY_FORBIDDEN');
    expectCode({ 'color': BLACK }, LIGHT, 'OVERRIDE_KEY_FORBIDDEN');
    expectCode({ '--UPPER': '8px' }, LIGHT, 'OVERRIDE_KEY_FORBIDDEN');
    expectCode({ '--bad_key': '8px' }, LIGHT, 'OVERRIDE_KEY_FORBIDDEN');
  });
});

describe('значения: строгая грамматика', () => {
  const badValues = [
    'VaR(--x)',
    'u/**/rl(x)',
    String.raw`\75rl(x)`,
    'rgb(0,0,0); --x: 1',
    'rgb(0,0,0){}',
    '"rgb(0,0,0)"',
    'expression(alert(1))',
    'url(x)',
    'rgb(0,0,0)/*c*/',
    'rgb(0,0,0)\n',
    'rgb(0,0,0)й',
    '',
    'x'.repeat(65),
  ];
  it('инъекции, escapes, не-ASCII и длина > 64 дают OVERRIDE_VALUE_INVALID', () => {
    for (const val of badValues) {
      expectCode({ '--accent-primary': val }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    }
  });
  it('не-строковые значения отклоняются', () => {
    for (const val of [8, null, true, {}, []]) {
      expectCode({ '--accent-primary': val }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    }
  });
  it('битый цвет и вне-диапазонные каналы дают OVERRIDE_VALUE_INVALID', () => {
    expectCode({ '--accent-primary': String.fromCharCode(35) + 'zzz' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--accent-primary': 'rgba(300,0,0,1)' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--accent-primary': 'rgba(0,0,0,1.5)' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--accent-primary': 'notacolor' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
  });
});

describe('длины: только Npx в диапазоне whitelist', () => {
  it('выход за диапазон отклоняется', () => {
    expectCode({ '--sidebar-w': '199px' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--sidebar-w': '421px' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--sidebar-row-h': '31px' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--bubble-radius': '21px' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--feed-max-w': '961px' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--radius-card': '17px' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    expectCode({ '--sidebar-pad-x': '3px' }, LIGHT, 'OVERRIDE_VALUE_INVALID');
  });
  it('не-px формат отклоняется', () => {
    for (const val of ['240', '240PX', '15rem', '12.5px', '1000px', '-5px', '240px ']) {
      expectCode({ '--sidebar-w': val }, LIGHT, 'OVERRIDE_VALUE_INVALID');
    }
  });
  it('граничные значения принимаются', () => {
    assert.deepEqual(
      sanitizeAndValidateOverrides({ '--sidebar-w': '200px', '--bubble-radius': '0px' }, LIGHT),
      { '--sidebar-w': '200px', '--bubble-radius': '0px' },
    );
    assert.deepEqual(
      sanitizeAndValidateOverrides({ '--sidebar-w': '420px', '--radius-card': '16px' }, LIGHT),
      { '--sidebar-w': '420px', '--radius-card': '16px' },
    );
  });
});

describe('контраст: якоря пресета и парные overrides', () => {
  it('одиночный цвет с низким контрастом к якорю отклоняется', () => {
    expectCode({ '--bubble-bg-self': BLACK }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
    expectCode({ '--bubble-bg-other': BLACK }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
    // Светлый рейл LIGHT (railTextL тёмный): тёмный фон даёт низкий контраст.
    expectCode({ '--rail-bg': BLACK }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
    expectCode({ '--text-link': WHITE }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
    expectCode({ '--accent-primary': WHITE }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
    expectCode({ '--accent-hover': GRAY }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
  });
  it('тёмный пресет: тёмный линк и светлые фоны отклоняются', () => {
    expectCode({ '--text-link': BLACK }, DARK, 'OVERRIDE_CONTRAST_LOW');
    expectCode({ '--rail-bg': WHITE }, DARK, 'OVERRIDE_CONTRAST_LOW');
    expectCode({ '--bubble-bg-self': WHITE }, DARK, 'OVERRIDE_CONTRAST_LOW');
  });
  it('пара overrides в одном запросе проверяется даже если якоря проходят', () => {
    const fg = 'rgb(110,110,110)';
    const bg = 'rgb(176,176,176)';
    // Каждый цвет по отдельности проходит якоря пресета...
    assert.deepEqual(sanitizeAndValidateOverrides({ '--text-link': fg }, LIGHT), { '--text-link': fg });
    assert.deepEqual(sanitizeAndValidateOverrides({ '--bubble-bg-self': bg }, LIGHT), { '--bubble-bg-self': bg });
    // ...но пара линк/фон пузыря в одном запросе ниже 4.5:1.
    expectCode({ '--text-link': fg, '--bubble-bg-self': bg }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
    expectCode({ '--text-link': BLACK, '--rail-bg': BLACK }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
  });
  it('полупрозрачный цвет композитится и может провалить контраст', () => {
    expectCode({ '--bubble-bg-self': 'rgba(255,255,255,0.01)' }, LIGHT, 'OVERRIDE_CONTRAST_LOW');
  });
  it('контрастные одиночные цвета принимаются на светлом и тёмном пресетах', () => {
    assert.deepEqual(sanitizeAndValidateOverrides({ '--bubble-bg-self': WHITE }, LIGHT), {
      '--bubble-bg-self': WHITE,
    });
    assert.deepEqual(sanitizeAndValidateOverrides({ '--text-link': WHITE, '--rail-bg': BLACK }, DARK), {
      '--text-link': WHITE,
      '--rail-bg': BLACK,
    });
  });
});

describe('канонизация успешных значений', () => {
  it('цвета приводятся к lowercase, легаси-алиас пресета работает', () => {
    const out = sanitizeAndValidateOverrides({ '--accent-primary': '  RGB(0,0,0)  ' }, 'mattermost');
    assert.deepEqual(out, { '--accent-primary': BLACK });
  });
  it('смешанный валидный набор возвращается целиком', () => {
    const input = { '--sidebar-w': '300px', '--bubble-radius': '12px', '--rail-bg': WHITE };
    assert.deepEqual(sanitizeAndValidateOverrides(input, LIGHT), input);
  });
});

describe('инъекция зависимостей', () => {
  it('использует переданные hasSecretMarker и badRequest', () => {
    const seen = [];
    const spyBad = (code, message) => {
      seen.push(code);
      const err = fail(400, code, message);
      err.statusCode = 400;
      return err;
    };
    assert.throws(
      () => sanitizeAndValidateOverrides(
        { '--sidebar-w': '240px' },
        LIGHT,
        { hasSecretMarker: (text) => String(text).includes('sidebar'), badRequest: spyBad },
      ),
      (err) => err.statusCode === 400 && err.code === 'SETTING_SECRET_FORBIDDEN',
    );
    assert.deepEqual(seen, ['SETTING_SECRET_FORBIDDEN']);
  });
});
