import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GIT_LFS_SIGNATURE,
  buildAnkiWebSearchUrl,
  buildRawGitHubUrl,
  extractApkgFilenameFromUrl,
  formatRateLimitCountdown,
  hasZipSignature,
  isGitLfsPointer,
  normalizeGitHubApkgUrl,
  validateApkgDownloadUrl,
} from './external';

test('normalizeGitHubApkgUrl converts GitHub blob, raw, and raw.github.com URLs to raw.githubusercontent.com', () => {
  const blobRes = normalizeGitHubApkgUrl(
    'https://github.com/user/anki-decks/blob/main/decks/English%20Words.apkg',
  );
  assert.equal(blobRes.transformed, true);
  assert.equal(
    blobRes.url,
    'https://raw.githubusercontent.com/user/anki-decks/main/decks/English%20Words.apkg',
  );

  const rawHostRes = normalizeGitHubApkgUrl(
    'https://raw.github.com/user/anki-decks/master/vocab.apkg',
  );
  assert.equal(rawHostRes.transformed, true);
  assert.equal(
    rawHostRes.url,
    'https://raw.githubusercontent.com/user/anki-decks/master/vocab.apkg',
  );

  const rawGitHubUser = normalizeGitHubApkgUrl(
    'https://raw.githubusercontent.com/user/repo/main/a.apkg',
  );
  assert.equal(rawGitHubUser.transformed, false);
  assert.equal(rawGitHubUser.url, 'https://raw.githubusercontent.com/user/repo/main/a.apkg');
});

test('validateApkgDownloadUrl allows only https and reports helpful errors for http/unsafe schemes', () => {
  const ok = validateApkgDownloadUrl('https://github.com/foo/bar/blob/main/deck.apkg');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.transformed, true);
    assert.equal(ok.url, 'https://raw.githubusercontent.com/foo/bar/main/deck.apkg');
  }

  const httpRes = validateApkgDownloadUrl('http://example.com/deck.apkg');
  assert.equal(httpRes.ok, false);
  if (!httpRes.ok) assert.equal(httpRes.isInsecureHttp, true);

  assert.equal(validateApkgDownloadUrl('javascript:alert(1)').ok, false);
  assert.equal(validateApkgDownloadUrl('file:///Users/a/deck.apkg').ok, false);
  assert.equal(validateApkgDownloadUrl('data:application/zip;base64,UEs=').ok, false);
  assert.equal(validateApkgDownloadUrl('   ').ok, false);
});

test('isGitLfsPointer detects LFS text pointers and ignores real ZIP archives', () => {
  const pointerText = `${GIT_LFS_SIGNATURE}\noid sha256:abcdef0123456789\nsize 12345678\n`;
  const pointerBytes = new TextEncoder().encode(pointerText);
  assert.equal(isGitLfsPointer(pointerBytes), true);
  assert.equal(hasZipSignature(pointerBytes), false);

  const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  assert.equal(isGitLfsPointer(zipBytes), false);
  assert.equal(hasZipSignature(zipBytes), true);

  const htmlBytes = new TextEncoder().encode('<!doctype html><html></html>');
  assert.equal(isGitLfsPointer(htmlBytes), false);
  assert.equal(hasZipSignature(htmlBytes), false);
});

test('buildRawGitHubUrl encodes Cyrillic/spaces in path segments safely', () => {
  assert.equal(
    buildRawGitHubUrl('alice', 'decks', 'main', 'Английский/Basic Deck.apkg'),
    'https://raw.githubusercontent.com/alice/decks/main/%D0%90%D0%BD%D0%B3%D0%BB%D0%B8%D0%B9%D1%81%D0%BA%D0%B8%D0%B9/Basic%20Deck.apkg',
  );
  assert.equal(
    extractApkgFilenameFromUrl('https://example.com/files/Oxford%203000.apkg?download=1'),
    'Oxford 3000.apkg',
  );
  assert.equal(
    buildAnkiWebSearchUrl('Russian English'),
    'https://ankiweb.net/shared/decks?search=Russian%20English',
  );
  assert.equal(formatRateLimitCountdown(10_000 + 95_000, 10_000), 'через 1 мин 35 сек');
});
