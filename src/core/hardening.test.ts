import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bytesToBase64,
  base64ToBytes,
  utf8ToBase64,
  base64ToUtf8,
  stripUtf8Bom,
} from './base64';
import {
  MAX_DIAGNOSTIC_LOGS,
  appendDiagnosticEntry,
  createDiagnosticEntry,
  formatDiagnosticReport,
  maskSecrets,
  type DiagnosticLogEntry,
} from './diagnostics';

test('chunked Base64 encodes and decodes Cyrillic, emoji, and >120 KB binary without stack overflow', () => {
  const sample = 'Привет, мир! 🌍📚 Тест кириллицы: ёЁ йЙ — café';
  const encoded = utf8ToBase64(sample);
  assert.equal(base64ToUtf8(encoded), sample);

  // Simulate GitHub Blob API newline wrapping
  const wrapped = encoded.replace(/(.{16})/g, '$1\n');
  assert.equal(base64ToUtf8(wrapped), sample);

  // Large binary buffer >120 KB
  const big = new Uint8Array(128 * 1024 + 13);
  for (let i = 0; i < big.length; i++) {
    big[i] = (i * 37) & 0xff;
  }
  const bigB64 = bytesToBase64(big);
  const decodedBig = base64ToBytes(bigB64);
  assert.equal(decodedBig.length, big.length);
  assert.deepEqual(decodedBig, big);
});

test('stripUtf8Bom removes leading BOM only', () => {
  assert.equal(stripUtf8Bom('\uFEFF{"0":"a.mp3"}'), '{"0":"a.mp3"}');
  assert.equal(stripUtf8Bom('{"0":"a.mp3"}'), '{"0":"a.mp3"}');
});

test('maskSecrets redacts GitHub PATs, Authorization headers, Bearer tokens, and query tokens', () => {
  const raw =
    'Failed github_pat_11ABCDEF0123456789_xyz and ghp_1234567890abcdef Authorization: Bearer secret_token_12345 https://example.com/a?access_token=abc999';
  const masked = maskSecrets(raw);
  assert.ok(!masked.includes('github_pat_'));
  assert.ok(!masked.includes('ghp_123456'));
  assert.ok(!masked.includes('secret_token_12345'));
  assert.ok(!masked.includes('abc999'));
  assert.ok(masked.includes('[СКРЫТО]'));
});

test('diagnostics log caps at 50 entries and formats masked plain-text report', () => {
  let list: DiagnosticLogEntry[] = [];
  for (let i = 0; i < 60; i++) {
    const entry = createDiagnosticEntry({
      stage: 'sync',
      message: `Error #${i} with ghp_secret123456789`,
      status: 403,
      url: 'https://api.github.com/repos/u/r?token=mySecret',
      timestamp: 1700000000000 + i * 1000,
    });
    list = appendDiagnosticEntry(list, entry);
  }
  assert.equal(list.length, MAX_DIAGNOSTIC_LOGS);
  assert.ok(list[0].message.includes('Error #59'));
  assert.ok(!list[0].message.includes('ghp_secret123456789'));

  const report = formatDiagnosticReport(list.slice(0, 2), {
    appVersion: '1.0.0',
    online: true,
    userAgent: 'TestAgent/1.0',
  });
  assert.ok(report.includes('Отчёт диагностики Карта'));
  assert.ok(report.includes('HTTP 403'));
  assert.ok(!report.includes('mySecret'));
});
