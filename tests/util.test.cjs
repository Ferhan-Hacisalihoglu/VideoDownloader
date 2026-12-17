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

test('baseContentType strips parameters and varies in case', () => {
  assert.equal(util.baseContentType('Text/Plain; charset=utf-8'), 'text/plain');
  assert.equal(util.baseContentType(undefined), '');
  assert.equal(util.isPlaylistProbeContentType('text/plain; charset=utf-8'), true);
  assert.equal(util.isPlaylistProbeContentType('application/octet-stream'), true);
  assert.equal(util.isPlaylistProbeContentType(''), true);
  assert.equal(util.isPlaylistProbeContentType('image/jpeg'), false);
  assert.equal(util.isPlaylistProbeContentType('video/mp4'), false);
  assert.equal(util.isPlaylistProbeContentType('text/html'), false);
  assert.equal(util.isPlaylistProbeContentType('application/vnd.apple.mpegurl'), false);
});

test('looksLikePlaylistUrl spots playlist-shaped URLs regardless of extension', () => {
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/hls/movie.mp4/txt/master.txt?s=a&e=1'), true);
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/stream/master'), true);
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/live/chunklist_w123.m3u8'), true);
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/api/playlist?id=5'), true);
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/video/sublist_aud1.txt'), true);
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/api/player/config'), false);
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/images/photo.jpg'), false);
  assert.equal(util.looksLikePlaylistUrl('https://cdn.test/v.mp4'), false);
  assert.equal(util.looksLikePlaylistUrl('not a url'), false);
  // Extensions stay on the URL kind rules (classifyUrl) - .txt alone is not HLS.
  assert.equal(util.classifyUrl('https://cdn.test/hls/movie.mp4/txt/master.txt'), null);
});

test('sniffPlaylistText recognises HLS and DASH from the first bytes', () => {
  assert.equal(util.sniffPlaylistText('#EXTM3U\n#EXT-X-VERSION:3'), 'hls');
  assert.equal(util.sniffPlaylistText('\uFEFF  \r\n#EXTM3U'), 'hls');
  assert.equal(util.sniffPlaylistText('<?xml version="1.0" encoding="UTF-8"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>'), 'dash');
  assert.equal(util.sniffPlaylistText('<!-- comment -->\n<MPD>'), 'dash');
  assert.equal(util.sniffPlaylistText('<!DOCTYPE html><html><body>#EXTM3U</body></html>'), null);
  assert.equal(util.sniffPlaylistText('{"status":"ok"}'), null);
  assert.equal(util.sniffPlaylistText(''), null);
  assert.equal(util.sniffPlaylistText(null), null);
});
