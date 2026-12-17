'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('../lib/util.js');

test('classifyUrl recognises playlists, segments and direct media', () => {
  assert.equal(util.classifyUrl('https://x.test/a/master.m3u8?token=1'), 'hls');
  assert.equal(util.classifyUrl('https://x.test/manifest.mpd'), 'dash');
  assert.equal(util.classifyUrl('https://x.test/seg-1.ts'), 'segment');
  assert.equal(util.classifyUrl('https://x.test/video.mp4'), 'direct');
  assert.equal(util.classifyUrl('https://x.test/audio.mp3?x=1'), 'direct');
  assert.equal(util.classifyUrl('https://x.test/init.mp4'), 'segment');
  assert.equal(util.classifyUrl('https://x.test/page.html'), null);
  assert.equal(util.classifyUrl('blob:https://x.test/abc'), null);
  assert.equal(util.classifyUrl('not a url'), null);
});

test('buildMediaFilename sanitises titles and picks an extension', () => {
  assert.equal(
    util.buildMediaFilename({ title: 'My: Video / Demo?', url: 'https://x.test/a.mp4', resolution: 1080, type: 'video' }),
    'My Video Demo - 1080p.mp4'
  );
  assert.equal(
    util.buildMediaFilename({ title: 'Clip', url: 'https://x.test/stream', contentType: 'video/webm' }),
    'Clip.webm'
  );
  assert.equal(
    util.buildMediaFilename({ title: '', url: 'https://x.test/song.mp3', type: 'audio' }),
    'song.mp3'
  );
  assert.equal(
    util.buildMediaFilename({ title: 'x'.repeat(300), url: 'https://x.test/a' }, '.ts'),
    'x'.repeat(110) + '.ts'
  );
  assert.ok(util.sanitizeFilename('  ...  ').length > 0);
});

test('formatBytes and formatDuration', () => {
  assert.equal(util.formatBytes(0), '');
  assert.equal(util.formatBytes(512), '512 B');
  assert.equal(util.formatBytes(1536), '1.5 KB');
  assert.equal(util.formatBytes(10 * 1024 * 1024), '10 MB');
  assert.equal(util.formatBytes(1.25 * 1024 * 1024 * 1024), '1.25 GB');
  assert.equal(util.formatDuration(0), '');
  assert.equal(util.formatDuration(59.6), '1:00');
  assert.equal(util.formatDuration(125), '2:05');
  assert.equal(util.formatDuration(3725), '1:02:05');
});

test('clampSettings normalises user input', () => {
  assert.deepEqual(util.clampSettings({}), { showAudio: true, minSizeKB: 0, saveAs: false });
  assert.deepEqual(util.clampSettings({ showAudio: false, minSizeKB: '250.4', saveAs: true }), {
    showAudio: false,
    minSizeKB: 250,
    saveAs: true,
  });
  assert.equal(util.clampSettings({ minSizeKB: -5 }).minSizeKB, 0);
  assert.equal(util.clampSettings({ minSizeKB: 'nope' }).minSizeKB, 0);
});

test('hashString, stripHash and hostOf', () => {
  assert.equal(util.hashString('a'), util.hashString('a'));
  assert.notEqual(util.hashString('a'), util.hashString('b'));
  assert.equal(util.stripHash('https://x.test/p#frag'), 'https://x.test/p');
  assert.equal(util.hostOf('https://www.example.com/a.mp4'), 'example.com');
});
