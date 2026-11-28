import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coerceField, normalizeDate, normalizeMac } from '../server/validate.js';
import { parseCsv, toCsv } from '../server/csv.js';
import { computeBookValue } from '../server/crud.js';
import { hashPassword, verifyPassword } from '../server/auth.js';
import { CODE128_PATTERNS, code128Values } from '../public/js/barcode.js';

test('Datumsformate', () => {
  assert.equal(normalizeDate('2024-02-29'), '2024-02-29');
  assert.equal(normalizeDate('2023-02-29'), null);
  assert.equal(normalizeDate('1.3.2024'), '2024-03-01');
  assert.equal(normalizeDate('2024-03-01T10:00:00Z'), '2024-03-01');
  assert.equal(normalizeDate('morgen'), null);
});

test('MAC-Adressen', () => {
  assert.equal(normalizeMac('aabb.ccdd.eeff'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMac('AA-BB-CC-DD-EE-FF'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMac('AA:BB:CC:DD:EE'), null);
  assert.equal(normalizeMac('GG:BB:CC:DD:EE:FF'), null);
});

test('Zahlen inkl. deutschem Format', () => {
  const money = { type: 'money', label: 'x', min: 0 };
  assert.equal(coerceField(money, '1.234,56').value, 1234.56);
  assert.equal(coerceField(money, '12,5').value, 12.5);
  assert.equal(coerceField(money, '1299 €').value, 1299);
  assert.equal(coerceField(money, '1.5').value, 1.5);
  assert.ok(coerceField(money, '-1').error);
  assert.ok(coerceField({ type: 'int', label: 'x' }, '1.5').error);
  assert.ok(coerceField({ type: 'int', label: 'x' }, 'NaN').error);
});

test('Enum über Wert oder Bezeichnung', () => {
  const f = { type: 'enum', label: 'S', options: [{ value: 'in_stock', label: 'Im Lager' }] };
  assert.equal(coerceField(f, 'im lager').value, 'in_stock');
  assert.equal(coerceField(f, 'in_stock').value, 'in_stock');
  assert.ok(coerceField(f, 'x').error);
});

test('URL nur http/https', () => {
  assert.equal(coerceField({ type: 'url', label: 'u' }, 'example.com').value, 'https://example.com/');
  assert.ok(coerceField({ type: 'url', label: 'u' }, 'javascript:alert(1)').error);
});

test('CSV-Parser: Anführungszeichen, Zeilenumbrüche, Trennzeichenerkennung', () => {
  assert.deepEqual(parseCsv('a;b\n"x;y";"mit ""Zitat"""\n'), [['a', 'b'], ['x;y', 'mit "Zitat"']]);
  assert.deepEqual(parseCsv('a,b\r\n1,"zwei\nzeilen"'), [['a', 'b'], ['1', 'zwei\nzeilen']]);
  assert.deepEqual(parseCsv('﻿a\tb\n1\t2\n\n'), [['a', 'b'], ['1', '2']]);
  assert.throws(() => parseCsv('a\n"offen'));
  const round = parseCsv(toCsv(['x', 'y'], [['a;b', 'c"d'], [null, 5]]));
  assert.deepEqual(round, [['x', 'y'], ['a;b', 'c"d'], ['', '5']]);
});

test('Abschreibung', () => {
  const at = new Date('2025-06-15T00:00:00Z');
  assert.equal(computeBookValue(3600, '2025-06-01', 36, at), 3500);
  assert.equal(computeBookValue(3600, '2022-01-01', 36, at), 0);
  assert.equal(computeBookValue(3600, '2026-01-01', 36, at), 3600);
  assert.equal(computeBookValue(null, '2025-01-01', 36, at), null);
  assert.equal(computeBookValue(500, '2025-01-01', 0, at), 0);
});

test('Passwort-Hashing', () => {
  const h = hashPassword('richtig-123');
  assert.ok(verifyPassword('richtig-123', h));
  assert.ok(!verifyPassword('falsch-123', h));
  assert.ok(!verifyPassword('x', 'kaputt'));
  assert.notEqual(hashPassword('a'), hashPassword('a'), 'Salt');
});

test('Code-128-Tabelle und Prüfziffer', () => {
  assert.equal(CODE128_PATTERNS.length, 107);
  CODE128_PATTERNS.forEach((p, i) => {
    const sum = p.split('').reduce((a, b) => a + Number(b), 0);
    assert.equal(sum, i === 106 ? 13 : 11, `Muster ${i}`);
  });
  assert.equal(new Set(CODE128_PATTERNS).size, 107);
  // "PJJ123C": (104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7) mod 103 = 55
  const v = code128Values('PJJ123C');
  assert.equal(v[v.length - 2], 55);
  assert.throws(() => code128Values('ä'));
});
