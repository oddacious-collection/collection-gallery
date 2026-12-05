/**
 * Makes the seeded test video silent (2026-12-01): its synthetic audio was a
 * tone, and the player tests loop it with sound on, so local test runs beeped.
 * Setting the volume to 0 didn't help in Playwright's WebKit on Windows.
 *
 * The picture is copied packet for packet; every AAC audio packet is replaced
 * by a silent AAC-LC frame (the standard silent frames used by streaming
 * players, e.g. hls.js). The file keeps an audio track, which the tests
 * need: a video "with sound", so "Sound on" appears. No re-encoding, so no
 * WebCodecs; runs in Node. Mediabunny is the uploader's own library (D-60),
 * and the output is written the way the uploader writes it (no creation
 * time, no metadata).
 *
 *   node tests/e2e/fixtures/make-silent-video.ts tests/e2e/fixtures/seed-video.mp4
 */
import { readFileSync, writeFileSync } from 'node:fs';
import {
  ALL_FORMATS,
  BufferSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacket,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
} from 'mediabunny';

/** Raw AAC-LC frames that decode to silence, by channel count. */
const SILENT_AAC: Record<number, Uint8Array> = {
  1: new Uint8Array([0x00, 0xc8, 0x00, 0x80, 0x23, 0x80]),
  2: new Uint8Array([0x21, 0x00, 0x49, 0x90, 0x02, 0x19, 0x00, 0x23, 0x80]),
};

const file = process.argv[2];
if (!file) throw new Error('usage: make-silent-video.ts <file.mp4>');
const input = new Input({ source: new BufferSource(readFileSync(file)), formats: ALL_FORMATS });
const video = await input.getPrimaryVideoTrack();
const audio = await input.getPrimaryAudioTrack();
if (!video || video.codec !== 'avc') throw new Error('expected an H.264 video track');
if (!audio || audio.codec !== 'aac') throw new Error('expected an AAC audio track');
const silent = SILENT_AAC[audio.numberOfChannels];
if (!silent) throw new Error(`no silent frame for ${audio.numberOfChannels} channels`);

const target = new BufferTarget();
const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
const videoOut = new EncodedVideoPacketSource('avc');
const audioOut = new EncodedAudioPacketSource('aac');
output.addVideoTrack(videoOut);
output.addAudioTrack(audioOut);
output.setMetadataTags({ creationTime: null });
await output.start();

const videoConfig = await video.getDecoderConfig();
const audioConfig = await audio.getDecoderConfig();
if (!videoConfig || !audioConfig) throw new Error('missing decoder config');
let first = true;
for await (const p of new EncodedPacketSink(video).packets()) {
  await videoOut.add(p, first ? { decoderConfig: videoConfig } : undefined);
  first = false;
}
first = true;
for await (const p of new EncodedPacketSink(audio).packets()) {
  const quiet = new EncodedPacket(silent, p.type, p.timestamp, p.duration);
  await audioOut.add(quiet, first ? { decoderConfig: audioConfig } : undefined);
  first = false;
}
await output.finalize();
if (!target.buffer) throw new Error('no output');
writeFileSync(file, new Uint8Array(target.buffer));
console.log(`silent: ${file} (${target.buffer.byteLength} bytes)`);
