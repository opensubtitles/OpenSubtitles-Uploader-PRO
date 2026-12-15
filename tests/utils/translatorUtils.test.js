import { test, describe } from 'node:test';
import assert from 'node:assert';
import { validateTranslator } from '../../src/utils/translatorUtils.js';

describe('validateTranslator', () => {
  test('accepts an empty value', () => {
    assert.strictEqual(validateTranslator(''), '');
    assert.strictEqual(validateTranslator(undefined), '');
  });

  test('accepts a name with its studio in brackets', () => {
    assert.strictEqual(validateTranslator('Michiel Nijenhuis (Iyuno)'), '');
    assert.strictEqual(validateTranslator('(Iyuno)'), '');
  });

  test('accepts letters, digits, underscore, dot, hyphen and space', () => {
    assert.strictEqual(validateTranslator('John_Doe-2.0 subs'), '');
  });

  test('rejects other characters', () => {
    for (const value of ['Name [Studio]', 'Name {x}', 'a/b/c', 'Name & Co', '<script>']) {
      assert.notStrictEqual(validateTranslator(value), '', value);
    }
  });

  test('enforces 3-32 characters', () => {
    assert.notStrictEqual(validateTranslator('ab'), '');
    assert.strictEqual(validateTranslator('abc'), '');
    assert.strictEqual(validateTranslator('a'.repeat(32)), '');
    assert.notStrictEqual(validateTranslator('a'.repeat(33)), '');
  });
});
