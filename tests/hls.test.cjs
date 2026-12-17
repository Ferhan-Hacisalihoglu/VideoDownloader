'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const hls = require('../lib/hls.js');

const BASE = 'https://cdn.example.com/videos/master.m3u8';

test('parseAttributes handles quoted commas and missing quotes', () => {
  const attrs = hls.parseAttributes(
    'BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",FRAME-RATE=29.970,NAME="Main"'
  );
  assert.equal(attrs.BANDWIDTH, '5000000');
  assert.equal(attrs.RESOLUTION, '1920x1080');
  assert.equal(attrs.CODECS, 'avc1.640028,mp4a.40.2');
  assert.equal(attrs['FRAME-RATE'], '29.970');
  assert.equal(attrs.NAME, 'Main');
});

test('master playlist: variants are resolved, parsed and sorted best-first', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"',
    'https://other.example.com/720p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
    '../1080p/index.m3u8?token=abc',
  ].join('\n');

  const pl = hls.parsePlaylist(text, BASE);
  assert.equal(pl.master, true);
  assert.equal(pl.drm, false);
  assert.equal(pl.variants.length, 3);

  const sorted = hls.sortVariants(pl.variants);
  assert.deepEqual(sorted.map((v) => v.height), [1080, 720, 360]);
  assert.equal(sorted[0].url, 'https://cdn.example.com/1080p/index.m3u8?token=abc');
  assert.equal(sorted[1].url, 'https://other.example.com/720p.m3u8');
  assert.equal(sorted[2].url, 'https://cdn.example.com/videos/low/index.m3u8');
  assert.equal(sorted[0].width, 1920);
  assert.equal(sorted[0].resolution, '1920x1080');
  assert.equal(sorted[0].bandwidth, 6000000);
  assert.match(hls.variantLabel(sorted[0]), /1920×1080/);
  assert.match(hls.variantLabel(sorted[0]), /6\.0 Mbps/);
  assert.match(hls.variantLabel(sorted[0]), /avc1/);
});

test('master playlist: AES-128 session key is fine, SAMPLE-AES is DRM', () => {
  const ok = [
    '#EXTM3U',
    '#EXT-X-SESSION-KEY:METHOD=AES-128,URI="key.bin"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720',
    'v.m3u8',
  ].join('\n');
  assert.equal(hls.parsePlaylist(ok, BASE).drm, false);

  const drm = [
    '#EXTM3U',
    '#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://key",KEYFORMAT="com.apple.streamingkeydelivery"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720',
    'v.m3u8',
  ].join('\n');
  assert.equal(hls.parsePlaylist(drm, BASE).drm, true);

  const widevine = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000',
    'v.m3u8',
    '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"',
  ].join('\n');
  assert.equal(hls.parsePlaylist(widevine, BASE).drm, true);
});

test('media playlist: segments, keys, IVs, duration and endlist', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:10',
    '#EXT-X-MEDIA-SEQUENCE:7',
    '#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.key",IV=0x0000000000000000000000000000002A',
    '#EXTINF:9.5,',
    'seg-7.ts',
    '#EXTINF:10.0,',
    'https://cdn2.example.com/seg-8.ts',
    '#EXT-X-KEY:METHOD=AES-128,URI="keys/k2.key"',
    '#EXTINF:4.25,',
    '/abs/seg-9.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const pl = hls.parsePlaylist(text, BASE);
  assert.equal(pl.master, false);
  assert.equal(pl.live, false);
  assert.equal(pl.encrypted, true);
  assert.equal(pl.drm, false);
  assert.equal(pl.fmp4, false);
  assert.equal(pl.totalDuration, 23.75);
  assert.equal(pl.segments.length, 3);

  const s0 = pl.segments[0];
  assert.equal(s0.url, 'https://cdn.example.com/videos/seg-7.ts');
  assert.equal(s0.seq, 7);
  assert.equal(s0.key.method, 'AES-128');
  assert.equal(s0.key.uri, 'https://cdn.example.com/videos/keys/k1.key');
  assert.equal(s0.key.iv, '0000000000000000000000000000002a');
  assert.equal(hls.ivForSegment(s0.key, s0.seq).at(-1), 0x2a);

  const s1 = pl.segments[1];
  assert.equal(s1.url, 'https://cdn2.example.com/seg-8.ts');
  assert.equal(s1.seq, 8);
  assert.equal(s1.key.uri, 'https://cdn.example.com/videos/keys/k1.key');

  const s2 = pl.segments[2];
  assert.equal(s2.url, 'https://cdn.example.com/abs/seg-9.ts');
  assert.equal(s2.seq, 9);
  assert.equal(s2.key.uri, 'https://cdn.example.com/videos/keys/k2.key');
  assert.equal(s2.key.iv, null);
  // No explicit IV: sequence number 9, big-endian in the last byte
  const iv = hls.ivForSegment(s2.key, s2.seq);
  assert.equal(iv.length, 16);
  assert.equal(iv.at(-1), 9);
});

test('media playlist: live stream without ENDLIST and byte ranges', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXTINF:6.0,',
    '#EXT-X-BYTERANGE:1000@0',
    'chunk.m4s',
    '#EXTINF:6.0,',
    '#EXT-X-BYTERANGE:1500',
    'chunk.m4s',
    '#EXTINF:6.0,',
    'plain.m4s',
  ].join('\n');

  const pl = hls.parsePlaylist(text, BASE);
  assert.equal(pl.live, true);
  assert.equal(pl.fmp4, true);
  assert.equal(pl.segments.length, 3);
  assert.deepEqual(pl.segments[0].byteRange, { offset: 0, length: 1000 });
  assert.deepEqual(pl.segments[1].byteRange, { offset: 1000, length: 1500 });
  assert.equal(pl.segments[2].byteRange, null);
  assert.equal(pl.segments[0].map.uri, 'https://cdn.example.com/videos/init.mp4');
  assert.equal(pl.segments[2].map.uri, 'https://cdn.example.com/videos/init.mp4');
});

test('media playlist with unsupported encryption method is flagged as DRM', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"',
    '#EXTINF:5,',
    'a.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');
  const pl = hls.parsePlaylist(text, BASE);
  assert.equal(pl.drm, true);
});

test('non-playlist input throws', () => {
  assert.throws(() => hls.parsePlaylist('<html>not found</html>', BASE));
  assert.throws(() => hls.parsePlaylist('', BASE));
});

test('parseByteRange and normalizeIv edge cases', () => {
  assert.deepEqual(hls.parseByteRange('500@100', null), { offset: 100, length: 500, end: 600 });
  assert.deepEqual(hls.parseByteRange('500', { end: 600 }), { offset: 600, length: 500, end: 1100 });
  assert.equal(hls.parseByteRange('abc', null), null);
  assert.equal(hls.normalizeIv('0x2A'), '0000000000000000000000000000002a');
  assert.equal(hls.normalizeIv('zz'), null);
});

test('master playlist: separate audio renditions (EXT-X-MEDIA:TYPE=AUDIO) are parsed', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_closedual",NAME="Turkish",LANGUAGE="tr",DEFAULT=YES,AUTOSELECT=YES,CHANNELS="2",URI="sublist_aud1.txt?x=1"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="group_closedual",NAME="Original Audio",LANGUAGE="en",DEFAULT=NO,AUTOSELECT=NO,URI="aud/en.txt"',
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",URI="subs/en.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=2806512,RESOLUTION=1920x804,CODECS="avc1.640028,mp4a.40.2",AUDIO="group_closedual"',
    'sublist_2.txt',
    '#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720',
    'sublist_1.txt',
  ].join('\n');

  const pl = hls.parsePlaylist(text, 'https://cdn.example.com/hls/movie.mp4/txt/master.txt?token=abc');
  assert.equal(pl.master, true);
  assert.equal(pl.drm, false);
  assert.equal(pl.variants.length, 2);
  assert.equal(pl.variants[0].audioGroup, 'group_closedual');
  assert.equal(pl.variants[0].url, 'https://cdn.example.com/hls/movie.mp4/txt/sublist_2.txt');
  assert.equal(pl.variants[1].audioGroup, '', 'variants without AUDIO attribute have no group');

  // Only TYPE=AUDIO entries are collected (subtitle renditions are ignored).
  assert.equal(pl.audio.length, 2);
  assert.deepEqual(pl.audio[0], {
    groupId: 'group_closedual',
    name: 'Turkish',
    language: 'tr',
    isDefault: true,
    autoselect: true,
    channels: '2',
    uri: 'https://cdn.example.com/hls/movie.mp4/txt/sublist_aud1.txt?x=1',
  });
  assert.equal(pl.audio[1].name, 'Original Audio');
  assert.equal(pl.audio[1].isDefault, false);
  assert.equal(pl.audio[1].autoselect, false);
  assert.equal(pl.audio[1].uri, 'https://cdn.example.com/hls/movie.mp4/txt/aud/en.txt');

  // Renditions without a URI (muxed into the variant) are allowed but ignored by the picker.
  const noUri = hls.parsePlaylist(
    ['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Muxed",DEFAULT=YES', '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"', 'v.m3u8'].join('\n'),
    BASE
  );
  assert.equal(noUri.audio.length, 1);
  assert.equal(noUri.audio[0].uri, '');
  assert.equal(hls.pickAudioRendition(noUri.audio, 'a'), null);
});

test('pickAudioRendition prefers DEFAULT, then AUTOSELECT, then first with a URI and matching group', () => {
  const renditions = [
    { groupId: 'g1', name: 'Commentary', isDefault: false, autoselect: false, uri: 'c.m3u8' },
    { groupId: 'g1', name: 'Auto', isDefault: false, autoselect: true, uri: 'auto.m3u8' },
    { groupId: 'g1', name: 'Main', isDefault: true, autoselect: true, uri: 'main.m3u8' },
    { groupId: 'g2', name: 'Other', isDefault: true, autoselect: true, uri: 'other.m3u8' },
    { groupId: 'g3', name: 'No URI', isDefault: true, autoselect: true, uri: '' },
  ];
  assert.equal(hls.pickAudioRendition(renditions, 'g1').name, 'Main');
  assert.equal(hls.pickAudioRendition(renditions, 'g2').name, 'Other');
  assert.equal(hls.pickAudioRendition(renditions, 'missing'), null, 'an unknown group must not borrow another group’s audio');
  assert.equal(hls.pickAudioRendition(renditions, '').name, 'Main', 'no group prefers the default rendition');
  assert.equal(hls.pickAudioRendition(renditions.slice(0, 2), 'g1').name, 'Auto');
  assert.equal(hls.pickAudioRendition(renditions.slice(2, 3), 'g1').name, 'Main', 'single group entry without DEFAULT is still used');
  assert.equal(hls.pickAudioRendition([], 'g1'), null);
  assert.equal(hls.pickAudioRendition(null, 'g1'), null);
  assert.equal(hls.pickAudioRendition(renditions, 'g3'), null, 'renditions without URI (muxed audio) are skipped');
});
