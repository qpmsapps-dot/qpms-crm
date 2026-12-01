import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSignedKmInput } from '../src/utils/parseSignedKmInput.js';

test('unsigned and explicit positive KM add', () => {
  assert.equal(parseSignedKmInput('120'), 120);
  assert.equal(parseSignedKmInput('+120'), 120);
  assert.equal(parseSignedKmInput(' 0.25 '), 0.25);
});

test('negative KM subtracts', () => {
  assert.equal(parseSignedKmInput('-120'), -120);
  assert.equal(parseSignedKmInput('-0.25'), -0.25);
});

test('rejects zero, invalid precision and nonnumeric input', () => {
  for (const value of ['', '0', '-0', '1.234', 'NaN', 'Infinity', '1e3', '--5', '1,000']) {
    assert.throws(() => parseSignedKmInput(value));
  }
});
