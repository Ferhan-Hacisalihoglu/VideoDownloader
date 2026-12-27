'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const yt = require('../lib/youtube.js');

function samplePlayer(overrides = {}) {
  return {
    playabilityStatus: { status: 'OK' },
    videoDetails: {
      videoId: 'dQw4w9WgXcQ',
      title: '  Test Video  ',
      author: 'Test Channel',
      lengthSeconds: '120',
    },
    streamingData: {
      formats: [
        {
          itag: 18,
          mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"',
          qualityLabel: '360p',
          height: 360,
          fps: 30,
          bitrate: 500000,
          approxDurationMs: '120000',
          url: 'https://media.test/itag18',
        },
      ],
      adaptiveFormats: [
        {
          itag: 137,
          mimeType: 'video/mp4; codecs="avc1.640028"',
          height: 1080,
          fps: 30,
          bitrate: 4000000,
          contentLength: '80000000',
          url: 'https://media.test/itag137',
        },
        {
          itag: 136,
          mimeType: 'video/mp4; codecs="avc1.64001f"',
          height: 720,
          fps: 30,
          bitrate: 2000000,
          contentLength: '40000000',
          url: 'https://media.test/itag136',
        },
        {
          itag: 299,
          mimeType: 'video/mp4; codecs="av01.0.08M.08"',
          height: 1080,
          fps: 60,
          bitrate: 9000000,
          contentLength: '90000000',
          url: 'https://media.test/itag299',
        },
        {
          itag: 134,
          mimeType: 'video/mp4; codecs="avc1.4d401e"',
          height: 360,
          fps: 30,
          bitrate: 600000,
          contentLength: '9000000',
          url: 'https://media.test/itag134',
        },
        {
          itag: 140,
          mimeType: 'audio/mp4; codecs="mp4a.40.2"',
          bitrate: 128000,
          contentLength: '3000000',
          url: 'https://media.test/itag140',
        },
        {
          itag: 139,
          mimeType: 'audio/mp4; codecs="mp4a.40.5"',
          bitrate: 48000,
          contentLength: '1000000',
          url: 'https://media.test/itag139',
        },
        {
          itag: 251,
          mimeType: 'audio/webm; codecs="opus"',
          bitrate: 160000,
          contentLength: '3500000',
          url: 'https://media.test/itag251',
        },
      ],
    },
    ...overrides,
  };
}

test('parseYouTubeUrl recognises watch, short, embed, live and mobile URLs', () => {
  const expected = { videoId: 'dQw4w9WgXcQ', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
  for (const url of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ&t=42s',
    'https://youtu.be/dQw4w9WgXcQ?si=abc',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.youtube.com/embed/dQw4w9WgXcQ?autoplay=1',
    'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtube.com/live/dQw4w9WgXcQ',
  ]) {
    assert.deepEqual(yt.parseYouTubeUrl(url), expected, url);
  }
  assert.equal(yt.parseYouTubeUrl('https://www.youtube.com/'), null);
  assert.equal(yt.parseYouTubeUrl('https://www.youtube.com/watch?v=too-short'), null);
  assert.equal(yt.parseYouTubeUrl('https://www.youtube.com/playlist?list=PL123'), null);
  assert.equal(yt.parseYouTubeUrl('https://example.com/watch?v=dQw4w9WgXcQ'), null);
  assert.equal(yt.parseYouTubeUrl('blob:https://www.youtube.com/abc'), null);
  assert.equal(yt.parseYouTubeUrl('not a url'), null);
  assert.equal(yt.isYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
  assert.equal(yt.isYouTubeUrl('https://example.com/'), false);
});

test('isYouTubeChunkUrl flags googlevideo and player API traffic only', () => {
  assert.equal(yt.isYouTubeChunkUrl('https://rr3---sn-abc.googlevideo.com/videoplayback?id=1'), true);
  assert.equal(yt.isYouTubeChunkUrl('https://googlevideo.com/videoplayback'), true);
  assert.equal(yt.isYouTubeChunkUrl('https://www.youtube.com/videoplayback?expire=1'), true);
  assert.equal(yt.isYouTubeChunkUrl('https://www.youtube.com/api/manifest/dash/id/1'), true);
  assert.equal(yt.isYouTubeChunkUrl('https://www.youtube.com/youtubei/v1/player'), true);
  assert.equal(yt.isYouTubeChunkUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);
  assert.equal(yt.isYouTubeChunkUrl('https://media.test/itag18'), false);
});

test('buildPlayerRequest creates an unauthenticated InnerTube player request', () => {
  const req = yt.buildPlayerRequest('dQw4w9WgXcQ');
  assert.match(req.url, /^https:\/\/www\.youtube\.com\/youtubei\/v1\/player/);
  assert.equal(req.method, 'POST');
  assert.equal(req.headers['Content-Type'], 'application/json');
  const body = JSON.parse(req.body);
  assert.equal(body.videoId, 'dQw4w9WgXcQ');
  assert.equal(body.context.client.clientName, 'IOS_PRODUCER');
  assert.equal(body.contentCheckOk, true);
  assert.ok(Array.isArray(yt.CLIENTS) && yt.CLIENTS.length >= 3);
  assert.equal(yt.CLIENTS[0].clientName, 'IOS_PRODUCER');
  assert.equal(yt.CLIENTS[1].clientName, 'ANDROID_VR');
  assert.equal(yt.CLIENTS[2].clientName, 'IOS');

  const vr = yt.buildPlayerRequest('dQw4w9WgXcQ', yt.CLIENTS[1]);
  assert.equal(JSON.parse(vr.body).context.client.clientName, 'ANDROID_VR');
  const fallback = yt.buildPlayerRequest('dQw4w9WgXcQ', yt.CLIENTS[2]);
  assert.equal(JSON.parse(fallback.body).context.client.clientName, 'IOS');
});

test('parseYouTubePlayerResponse builds sorted direct and muxed MP4 formats', () => {
  const res = yt.parseYouTubePlayerResponse(samplePlayer(), 'fallbackId');
  assert.equal(res.ok, true);
  const v = res.video;
  assert.equal(v.videoId, 'dQw4w9WgXcQ');
  assert.equal(v.title, 'Test Video');
  assert.equal(v.author, 'Test Channel');
  assert.equal(v.duration, 120);
  assert.equal(v.live, false);
  assert.deepEqual(
    v.formats.map((f) => ({ id: f.id, kind: f.kind, height: f.height })),
    [
      { id: 'mux-137-140', kind: 'mux', height: 1080 },
      { id: 'mux-136-140', kind: 'mux', height: 720 },
      { id: 'direct-18', kind: 'direct', height: 360 },
    ]
  );
  const f1080 = v.formats[0];
  assert.equal(f1080.videoUrl, 'https://media.test/itag137');
  assert.equal(f1080.audioUrl, 'https://media.test/itag140');
  assert.equal(f1080.videoSize, 80000000);
  assert.equal(f1080.audioSize, 3000000);
  assert.equal(f1080.size, 83000000);
  assert.equal(f1080.container, 'mp4');
  assert.match(f1080.label, /^1080p/);
  assert.equal(v.formats[2].url, 'https://media.test/itag18');
  assert.equal(v.formats[2].size, 7500000, 'progressive size is estimated when contentLength is absent');
  assert.equal(v.formats[2].videoUrl, undefined);
});

test('parseYouTubePlayerResponse adds WebM VP9/Opus formats for 1440p and 4K', () => {
  const data = samplePlayer();
  data.streamingData.adaptiveFormats.push(
    {
      itag: 315,
      mimeType: 'video/webm; codecs="vp09.00.51.08"',
      height: 2160,
      fps: 60,
      bitrate: 26000000,
      contentLength: '900000000',
      url: 'https://media.test/itag315',
    },
    {
      itag: 308,
      mimeType: 'video/webm; codecs="vp09.00.50.08"',
      height: 1440,
      fps: 60,
      bitrate: 13000000,
      contentLength: '360000000',
      url: 'https://media.test/itag308',
    },
    {
      itag: 303,
      mimeType: 'video/webm; codecs="vp09.00.41.08"',
      height: 1080,
      fps: 60,
      bitrate: 7000000,
      contentLength: '120000000',
      url: 'https://media.test/itag303',
    },
    {
      itag: 400,
      mimeType: 'video/webm; codecs="av01.0.12M.08"',
      height: 2160,
      fps: 60,
      bitrate: 30000000,
      contentLength: '950000000',
      url: 'https://media.test/itag400',
    }
  );
  const res = yt.parseYouTubePlayerResponse(data, 'dQw4w9WgXcQ');
  assert.equal(res.ok, true);
  const v = res.video;
  assert.deepEqual(
    v.formats.map((f) => ({ id: f.id, kind: f.kind, height: f.height, container: f.container })),
    [
      { id: 'webm-315-251', kind: 'mux', height: 2160, container: 'webm' },
      { id: 'webm-308-251', kind: 'mux', height: 1440, container: 'webm' },
      { id: 'mux-137-140', kind: 'mux', height: 1080, container: 'mp4' },
      { id: 'mux-136-140', kind: 'mux', height: 720, container: 'mp4' },
      { id: 'direct-18', kind: 'direct', height: 360, container: 'mp4' },
    ],
    'WebM adds resolutions above 1080p and prefers VP9 over AV1; MP4 wins when both exist'
  );
  const top = v.formats[0];
  assert.equal(top.label, '2160p60 · WebM');
  assert.equal(top.videoUrl, 'https://media.test/itag315');
  assert.equal(top.audioUrl, 'https://media.test/itag251');
  assert.equal(top.videoSize, 900000000);
  assert.equal(top.audioSize, 3500000);
  assert.equal(top.size, 903500000);
  const mid = v.formats[1];
  assert.equal(mid.label, '1440p60 · WebM');
  assert.equal(v.formats[2].label, '1080p · MP4');
});

test('mergeYouTubeWebmFormats keeps reliable MP4 formats and adds higher WebM qualities only', () => {
  const base = yt.parseYouTubePlayerResponse(samplePlayer(), 'dQw4w9WgXcQ').video;
  const extraData = samplePlayer();
  extraData.streamingData.formats = [];
  extraData.streamingData.adaptiveFormats.push(
    {
      itag: 315,
      mimeType: 'video/webm; codecs="vp09.00.51.08"',
      height: 2160,
      fps: 60,
      bitrate: 26000000,
      contentLength: '900000000',
      url: 'https://media.test/itag315',
    },
    {
      itag: 308,
      mimeType: 'video/webm; codecs="vp09.00.50.08"',
      height: 1440,
      fps: 60,
      bitrate: 13000000,
      contentLength: '360000000',
      url: 'https://media.test/itag308',
    },
    {
      itag: 303,
      mimeType: 'video/webm; codecs="vp09.00.41.08"',
      height: 1080,
      fps: 60,
      bitrate: 7000000,
      contentLength: '120000000',
      url: 'https://media.test/itag303',
    }
  );
  const extra = yt.parseYouTubePlayerResponse(extraData, 'dQw4w9WgXcQ').video;
  const merged = yt.mergeYouTubeWebmFormats(base, extra);
  assert.notEqual(merged, base);
  assert.deepEqual(
    merged.formats.map((f) => ({ id: f.id, height: f.height, container: f.container })),
    [
      { id: 'webm-315-251', height: 2160, container: 'webm' },
      { id: 'webm-308-251', height: 1440, container: 'webm' },
      { id: 'mux-137-140', height: 1080, container: 'mp4' },
      { id: 'mux-136-140', height: 720, container: 'mp4' },
      { id: 'direct-18', height: 360, container: 'mp4' },
    ],
    'WebM is only added above the MP4 resolutions already covered'
  );
  assert.deepEqual(
    base.formats.map((f) => f.id),
    ['mux-137-140', 'mux-136-140', 'direct-18'],
    'the original primary format list is not mutated'
  );
  assert.equal(yt.mergeYouTubeWebmFormats(base, base), base);
});

test('parseYouTubePlayerResponse uses WebM even at 1080p when no AAC/MP4 pairing exists', () => {
  const data = samplePlayer();
  data.streamingData.formats = [];
  data.streamingData.adaptiveFormats = [
    {
      itag: 303,
      mimeType: 'video/webm; codecs="vp09.00.41.08"',
      height: 1080,
      fps: 60,
      bitrate: 7000000,
      contentLength: '120000000',
      url: 'https://media.test/itag303',
    },
    {
      itag: 251,
      mimeType: 'audio/webm; codecs="opus"',
      bitrate: 160000,
      contentLength: '3500000',
      url: 'https://media.test/itag251',
    },
  ];
  const res = yt.parseYouTubePlayerResponse(data, 'dQw4w9WgXcQ');
  assert.equal(res.ok, true);
  assert.deepEqual(res.video.formats.map((f) => f.id), ['webm-303-251']);
  assert.equal(res.video.formats[0].container, 'webm');
});

test('parseYouTubePlayerResponse accepts live broadcasts with an HLS manifest', () => {
  const data = samplePlayer();
  data.playabilityStatus = { status: 'OK' };
  data.videoDetails = { videoId: 'dQw4w9WgXcQ', title: 'Live News', author: 'News', isLive: true, lengthSeconds: '0' };
  data.streamingData = { hlsManifestUrl: 'https://manifest.test/live/index.m3u8' };
  const res = yt.parseYouTubePlayerResponse(data, 'dQw4w9WgXcQ');
  assert.equal(res.ok, true);
  assert.equal(res.video.live, true);
  assert.equal(res.video.hlsUrl, 'https://manifest.test/live/index.m3u8');
  assert.equal(res.video.title, 'Live News');
  assert.deepEqual(res.video.formats, []);

  const noManifest = samplePlayer();
  noManifest.videoDetails.isLive = true;
  assert.equal(yt.parseYouTubePlayerResponse(noManifest).error, 'live');
});

test('parseYouTubePlayerResponse keeps progressive format when only webm/opus audio exists', () => {
  const data = samplePlayer();
  data.streamingData.adaptiveFormats = data.streamingData.adaptiveFormats.filter((f) => f.itag !== 140 && f.itag !== 139);
  const res = yt.parseYouTubePlayerResponse(data, 'dQw4w9WgXcQ');
  assert.equal(res.ok, true);
  assert.deepEqual(res.video.formats.map((f) => f.id), ['direct-18']);
});

test('parseYouTubePlayerResponse reports live, DRM and unavailable videos', () => {
  const live = samplePlayer();
  live.playabilityStatus = { status: 'LIVE_STREAM' };
  assert.equal(yt.parseYouTubePlayerResponse(live).error, 'live');

  const liveFlag = samplePlayer();
  liveFlag.videoDetails.isLive = true;
  assert.equal(yt.parseYouTubePlayerResponse(liveFlag).error, 'live');

  const finishedLive = samplePlayer();
  finishedLive.videoDetails.isLiveContent = true;
  finishedLive.videoDetails.isLive = false;
  const finished = yt.parseYouTubePlayerResponse(finishedLive);
  assert.equal(finished.ok, true, 'completed livestreams remain downloadable');

  const drm = samplePlayer();
  drm.playabilityStatus = { status: 'UNPLAYABLE', reason: 'This video is protected by Widevine DRM' };
  assert.equal(yt.parseYouTubePlayerResponse(drm).error, 'drm');

  const login = samplePlayer();
  login.playabilityStatus = { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you are not a bot' };
  assert.equal(yt.parseYouTubePlayerResponse(login).error, 'unavailable');

  const missing = samplePlayer();
  missing.playabilityStatus = { status: 'ERROR', reason: 'Video unavailable' };
  assert.equal(yt.parseYouTubePlayerResponse(missing).error, 'unavailable');

  const empty = samplePlayer();
  delete empty.streamingData;
  assert.equal(yt.parseYouTubePlayerResponse(empty).error, 'unsupported');

  const noAvc = samplePlayer();
  noAvc.streamingData.formats = [];
  noAvc.streamingData.adaptiveFormats = noAvc.streamingData.adaptiveFormats.filter((f) => f.itag === 299);
  assert.equal(yt.parseYouTubePlayerResponse(noAvc).error, 'unsupported');

  assert.equal(yt.parseYouTubePlayerResponse(null).error, 'unavailable');
});
