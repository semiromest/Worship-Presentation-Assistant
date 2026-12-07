import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIVE_PLATFORM_INFO, defaultVertical, isLivePlatform, normalizeLiveSettings, publishUrl, validKey, validServer, videoKbpsOf } from './liveStream';

test('server addresses: rtmp/rtmps only, RTMPS for Facebook and Instagram', () => {
  assert.equal(validServer('youtube', ' rtmps://a.rtmps.youtube.com:443/live2 '), 'rtmps://a.rtmps.youtube.com:443/live2');
  assert.equal(validServer('youtube', 'rtmp://a.rtmp.youtube.com/live2'), 'rtmp://a.rtmp.youtube.com/live2');
  assert.equal(validServer('facebook', 'rtmp://live-api-s.facebook.com/rtmp/'), null);
  assert.equal(validServer('instagram', 'rtmps://live-upload.instagram.com:443/rtmp/'), 'rtmps://live-upload.instagram.com:443/rtmp/');
  assert.equal(validServer('custom', 'https://example.com/live'), null);
  assert.equal(validServer('custom', 'rtmp://bad host/live'), null);
});

test('keys: printable tokens without spaces', () => {
  assert.equal(validKey(' abcd-efgh-ijkl-mnop '), 'abcd-efgh-ijkl-mnop');
  assert.equal(validKey('FB-123?s_bl=1&s_sw=0'), 'FB-123?s_bl=1&s_sw=0');
  assert.equal(validKey('a b c d'), null);
  assert.equal(validKey('abc'), null);
});

test('publish URL joins server and key with one slash', () => {
  assert.equal(publishUrl('rtmps://a.rtmps.youtube.com:443/live2', 'k'), 'rtmps://a.rtmps.youtube.com:443/live2/k');
  assert.equal(publishUrl('rtmps://live-api-s.facebook.com:443/rtmp/', 'k'), 'rtmps://live-api-s.facebook.com:443/rtmp/k');
});

test('settings are normalized; bitrate defaults to the quality', () => {
  const s = normalizeLiveSettings({ source: 'virtual:lyrics', quality: '4k', encoder: 'h264_qsv', videoKbps: 500, destinations: [{ id: 'bad id!' }, { id: 'a', platform: 'custom', server: 'rtmp://x/live', name: 'X' }] });
  assert.equal(s.source, 'virtual:program');
  assert.equal(s.quality, '1080p30');
  assert.equal(s.encoder, 'h264_qsv');
  assert.equal(s.videoKbps, 1000);
  assert.deepEqual(s.destinations.map((d) => d.id), ['a']);
  assert.equal(videoKbpsOf({ quality: '720p30', videoKbps: 0 }), 4000);
});

test('new platforms: Twitch and Vimeo come with a server, Kick gets its /app path, TikTok goes vertical', () => {
  assert.equal(validServer('twitch', LIVE_PLATFORM_INFO.twitch.server), 'rtmp://live.twitch.tv/app');
  assert.equal(validServer('vimeo', LIVE_PLATFORM_INFO.vimeo.server), 'rtmps://rtmp-global.cloud.vimeo.com:443/live');
  assert.equal(publishUrl('rtmps://fa723fc1b171.global-contribute.live-video.net', 'sk_x'), 'rtmps://fa723fc1b171.global-contribute.live-video.net/app/sk_x');
  assert.equal(publishUrl('rtmps://fa723fc1b171.global-contribute.live-video.net:443/app/', 'sk_x'), 'rtmps://fa723fc1b171.global-contribute.live-video.net:443/app/sk_x');
  assert.equal(publishUrl('rtmp://live.twitch.tv/app', 'live_1'), 'rtmp://live.twitch.tv/app/live_1');
  assert.equal(defaultVertical('tiktok'), true);
  assert.equal(defaultVertical('kick'), false);
  assert.ok(isLivePlatform('kick') && !isLivePlatform('myspace'));
});
