/**
 * PodCut AI v1.2.1 — 100% Free Offline Neural/Spectral Speech AI Engine
 * with VAD Auto-Bypass Guard, +2.5dB Noise-Floor-Adjusted Studio Bleed Margin,
 * Auto-Gain Normalization, Breath-Pause Cut Snapping & Premiere 25/26+ Razor Engine.
 */

(function (global) {
    'use strict';

    var isNode = (typeof require === 'function' && typeof process !== 'undefined');
    var fs = isNode ? require('fs') : null;
    var path = isNode ? require('path') : null;
    var https = isNode ? require('https') : null;
    var childProcess = isNode ? require('child_process') : null;

    var BIN_SEC = 0.1; // 100ms analysis resolution
    var SILENCE_DB = -96.0;
    var MIN_SPEECH_PROB = 0.55; // Offline AI VAD rejection threshold
    var MAX_CAMERAS = 8;
    var FREE_EDITION = true;
    var STORAGE_KEY = 'podcut_ai_settings_v2';

    // Optional Silero Neural VAD module detection (zero hard dependency; built-in Spectral AI fallback always active)
    var sileroVadModule = null;
    if (isNode) {
        try { sileroVadModule = require('avr-vad'); } catch (e1) {
            try { sileroVadModule = require('@ericedouard/vad-node-realtime'); } catch (e2) {
                sileroVadModule = null;
            }
        }
    }

    /**
     * 100% Offline Spectral Speech-Formant & ZCR AI Classifier (0.0 to 1.0).
     * Evaluates 300Hz-3400Hz voice-band energy ratio, normalized zero-crossing rate,
     * and crest factor to reject AC hum (50/60Hz), paper rustling, white noise, and chair squeaks.
     */
    function computeFrameSpeechProbability(samples, count, sampleRate) {
        if (!samples || count < 16) return 0.0;

        // First pass: find peak amplitude & normalize frame buffer to [-1.0, 1.0]
        var maxAbs = 0.0;
        for (var p = 0; p < count; p++) {
            var a = samples[p] < 0 ? -samples[p] : samples[p];
            if (a > maxAbs) maxAbs = a;
        }
        if (maxAbs < 0.0001) return 0.0;
        var invScale = 1.0 / maxAbs;

        var dt = 1.0 / Math.max(8000, sampleRate || 16000);
        var rcHp = 1.0 / (2.0 * Math.PI * 300.0);
        var alphaHp = rcHp / (rcHp + dt);
        var rcLp = 1.0 / (2.0 * Math.PI * 3400.0);
        var alphaLp = dt / (rcLp + dt);

        var totalEnergy = 0.0;
        var voiceEnergy = 0.0;
        var zeroCrossings = 0;

        var prevRaw = samples[0] * invScale;
        var prevHp = 0.0;
        var prevLp = 0.0;

        for (var i = 0; i < count; i++) {
            var x = samples[i] * invScale;
            totalEnergy += x * x;

            if (i > 0 && ((x >= 0 && prevRaw < 0) || (x < 0 && prevRaw >= 0))) {
                zeroCrossings++;
            }

            // Cascade 300Hz high-pass -> 3400Hz low-pass voice-band filter
            var hp = alphaHp * (prevHp + x - prevRaw);
            var bp = prevLp + alphaLp * (hp - prevLp);
            voiceEnergy += bp * bp;

            prevRaw = x;
            prevHp = hp;
            prevLp = bp;
        }

        var rmsNorm = Math.sqrt(totalEnergy / count);
        if (rmsNorm < 0.0001) return 0.0;

        var voiceBandRatio = voiceEnergy / (totalEnergy + 1e-12);
        var zcr16k = (zeroCrossings / count) * ((sampleRate || 16000) / 16000.0);
        var crestFactor = 1.0 / (rmsNorm + 1e-9);

        // Score voice-band concentration (300-3400Hz)
        var bandScore = (voiceBandRatio - 0.32) * 5.2;

        // Score human speech ZCR window (0.016 to 0.28 at 16kHz; rejects 60Hz hum <0.015 & rustling/noise >0.30)
        var zcrScore = 0.0;
        if (zcr16k < 0.015) {
            zcrScore = -3.6;
        } else if (zcr16k > 0.29) {
            zcrScore = -3.8 * Math.min(2.0, (zcr16k - 0.29) / 0.12 + 0.6);
        } else {
            zcrScore = 1.6;
        }

        var crestPenalty = (crestFactor > 10.5) ? -2.0 : 0.4;

        var logit = bandScore + zcrScore + crestPenalty;
        var prob = 1.0 / (1.0 + Math.exp(-logit));
        return Math.max(0.0, Math.min(1.0, Math.round(prob * 1000) / 1000));
    }
    var GITHUB_RAW_BASE = 'https://raw.githubusercontent.com/mpsjayathilaka/podcut-ai/main/';
    var DEFAULT_MANIFEST_URL = GITHUB_RAW_BASE + 'version.json';

    var SPEAKER_COLORS = [
        '#3B82F6', // Blue (Speaker 1)
        '#10B981', // Emerald (Speaker 2)
        '#8B5CF6', // Violet (Speaker 3)
        '#EC4899', // Pink (Speaker 4)
        '#06B6D4', // Cyan (Speaker 5)
        '#F97316', // Orange (Speaker 6)
        '#84CC16'  // Lime (Speaker 7)
    ];
    var WIDE_COLOR = '#F59E0B'; // Amber (Wide Shot)

    /* ========================================================================
     * 1. Audio Waveform RMS/dB Analyzer (WAV streaming + ffmpeg + Web Audio)
     * ======================================================================== */

    function rmsToDb(rms) {
        if (!rms || rms <= 0.0000158) {
            return SILENCE_DB;
        }
        var db = 20.0 * Math.log10(rms);
        if (db < SILENCE_DB) return SILENCE_DB;
        if (db > 0) return 0;
        return db;
    }

    function parseWavHeader(fd) {
        var headerBuf = Buffer.alloc(65536);
        var bytesRead = fs.readSync(fd, headerBuf, 0, headerBuf.length, 0);
        if (bytesRead < 44) return null;

        if (headerBuf.toString('ascii', 0, 4) !== 'RIFF' ||
            headerBuf.toString('ascii', 8, 12) !== 'WAVE') {
            return null;
        }

        var offset = 12;
        var fmt = null;
        var dataOffset = -1;
        var dataSize = 0;

        while (offset + 8 <= bytesRead) {
            var chunkId = headerBuf.toString('ascii', offset, offset + 4);
            var chunkSize = headerBuf.readUInt32LE(offset + 4);
            var payloadStart = offset + 8;

            if (chunkId === 'fmt ' && payloadStart + 16 <= bytesRead) {
                fmt = {
                    audioFormat: headerBuf.readUInt16LE(payloadStart),
                    numChannels: headerBuf.readUInt16LE(payloadStart + 2),
                    sampleRate: headerBuf.readUInt32LE(payloadStart + 4),
                    byteRate: headerBuf.readUInt32LE(payloadStart + 8),
                    blockAlign: headerBuf.readUInt16LE(payloadStart + 12),
                    bitsPerSample: headerBuf.readUInt16LE(payloadStart + 14)
                };
            } else if (chunkId === 'data') {
                dataOffset = payloadStart;
                dataSize = chunkSize;
                break;
            }

            offset = payloadStart + chunkSize + (chunkSize % 2);
            if (offset >= bytesRead) break;
        }

        if (!fmt || dataOffset < 0) return null;
        if (fmt.audioFormat !== 1 && fmt.audioFormat !== 3 && fmt.audioFormat !== 65534) {
            return null;
        }

        return {
            audioFormat: fmt.audioFormat,
            numChannels: fmt.numChannels,
            sampleRate: fmt.sampleRate,
            blockAlign: fmt.blockAlign,
            bitsPerSample: fmt.bitsPerSample,
            dataOffset: dataOffset,
            dataSize: dataSize
        };
    }

    function analyzeWavClipStreaming(filePath, clip, timelineBins, speechProbBins) {
        var fd = fs.openSync(filePath, 'r');
        try {
            var wav = parseWavHeader(fd);
            if (!wav) return false;

            var bytesPerSample = wav.bitsPerSample / 8;
            var blockAlign = wav.blockAlign || (wav.numChannels * bytesPerSample);
            var framesPerBin = Math.max(1, Math.round(wav.sampleRate * BIN_SEC));
            var bytesPerBin = framesPerBin * blockAlign;

            var clipDurSec = Math.max(0, clip.endSec - clip.startSec);
            var startFrame = Math.max(0, Math.floor(clip.inPointSec * wav.sampleRate));
            var totalFramesToRead = Math.floor(clipDurSec * wav.sampleRate);

            var startByte = wav.dataOffset + (startFrame * blockAlign);
            var maxDataEnd = wav.dataOffset + wav.dataSize;
            if (startByte >= maxDataEnd) return true;

            var binsPerChunk = 100;
            var chunkBuf = Buffer.alloc(bytesPerBin * binsPerChunk);
            var monoFrameBuf = new Float32Array(framesPerBin);
            var framesReadSoFar = 0;
            var localBinIdx = 0;

            while (framesReadSoFar < totalFramesToRead) {
                var remainingFrames = totalFramesToRead - framesReadSoFar;
                var framesToRead = Math.min(remainingFrames, framesPerBin * binsPerChunk);
                var bytesToRead = framesToRead * blockAlign;
                var filePos = startByte + (framesReadSoFar * blockAlign);

                if (filePos >= maxDataEnd) break;
                if (filePos + bytesToRead > maxDataEnd) {
                    bytesToRead = maxDataEnd - filePos;
                }

                var actualBytes = fs.readSync(fd, chunkBuf, 0, bytesToRead, filePos);
                if (actualBytes <= 0) break;

                var actualFrames = Math.floor(actualBytes / blockAlign);
                var offsetFrame = 0;

                while (offsetFrame < actualFrames) {
                    var binFrames = Math.min(framesPerBin, actualFrames - offsetFrame);
                    var sumSq = 0;
                    var sampleCount = 0;

                    for (var f = 0; f < binFrames; f++) {
                        var frameBytePos = (offsetFrame + f) * blockAlign;
                        var chSum = 0;
                        for (var ch = 0; ch < wav.numChannels; ch++) {
                            var sPos = frameBytePos + (ch * bytesPerSample);
                            var sample = 0;
                            if (wav.bitsPerSample === 16) {
                                sample = chunkBuf.readInt16LE(sPos) / 32768.0;
                            } else if (wav.bitsPerSample === 24) {
                                var b0 = chunkBuf[sPos];
                                var b1 = chunkBuf[sPos + 1];
                                var b2 = chunkBuf[sPos + 2];
                                var val24 = (b2 << 16) | (b1 << 8) | b0;
                                if (val24 & 0x800000) val24 |= 0xFF000000;
                                sample = val24 / 8388608.0;
                            } else if (wav.bitsPerSample === 32 && wav.audioFormat === 3) {
                                sample = chunkBuf.readFloatLE(sPos);
                            } else if (wav.bitsPerSample === 32) {
                                sample = chunkBuf.readInt32LE(sPos) / 2147483648.0;
                            } else if (wav.bitsPerSample === 8) {
                                sample = (chunkBuf[sPos] - 128) / 128.0;
                            }
                            chSum += sample;
                        }
                        var mono = chSum / wav.numChannels;
                        monoFrameBuf[f] = mono;
                        sumSq += mono * mono;
                        sampleCount++;
                    }

                    var db = rmsToDb(Math.sqrt(sumSq / Math.max(1, sampleCount)));
                    var spProb = computeFrameSpeechProbability(monoFrameBuf, sampleCount, wav.sampleRate);
                    var timelineSec = clip.startSec + (localBinIdx * BIN_SEC);
                    var targetBin = Math.floor(timelineSec / BIN_SEC);
                    if (targetBin >= 0 && targetBin < timelineBins.length) {
                        if (db > timelineBins[targetBin]) {
                            timelineBins[targetBin] = db;
                            if (speechProbBins) speechProbBins[targetBin] = spProb;
                        }
                    }

                    offsetFrame += binFrames;
                    localBinIdx++;
                }

                framesReadSoFar += actualFrames;
            }

            return true;
        } finally {
            fs.closeSync(fd);
        }
    }

    var resolvedFfmpegBinary = null;
    var ffmpegSearchAttempted = false;

    function resolveFfmpegPath(hostAppPath) {
        if (ffmpegSearchAttempted && resolvedFfmpegBinary) {
            return resolvedFfmpegBinary;
        }
        ffmpegSearchAttempted = true;
        if (!isNode || !fs || !path) return 'ffmpeg';

        var candidates = [];

        // 1. Check system PATH via where/which
        if (childProcess) {
            try {
                var finder = process.platform === 'win32' ? 'where' : 'which';
                var res = childProcess.spawnSync(finder, ['ffmpeg'], { encoding: 'utf8', windowsHide: true, timeout: 3000 });
                if (res && res.status === 0 && res.stdout) {
                    var lines = res.stdout.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
                    if (lines.length > 0 && fs.existsSync(lines[0])) {
                        resolvedFfmpegBinary = lines[0];
                        return resolvedFfmpegBinary;
                    }
                }
            } catch (e) {}
        }

        // 2. Common Windows & macOS installation locations
        if (process.platform === 'win32') {
            var localAppData = process.env.LOCALAPPDATA || '';
            var userProfile = process.env.USERPROFILE || '';
            candidates.push(
                'C:\\ffmpeg\\bin\\ffmpeg.exe',
                path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'),
                path.join(userProfile, 'scoop', 'shims', 'ffmpeg.exe'),
                'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
                'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
                'C:\\Program Files (x86)\\ffmpeg\\bin\\ffmpeg.exe'
            );
            if (hostAppPath) {
                var hostDir = fs.existsSync(hostAppPath) && fs.statSync(hostAppPath).isDirectory()
                    ? hostAppPath
                    : path.dirname(hostAppPath);
                candidates.push(
                    path.join(hostDir, 'ffmpeg.exe'),
                    path.join(path.dirname(hostDir), 'ffmpeg.exe')
                );
            }
        } else {
            candidates.push(
                '/opt/homebrew/bin/ffmpeg',
                '/usr/local/bin/ffmpeg',
                '/usr/bin/ffmpeg'
            );
        }

        for (var i = 0; i < candidates.length; i++) {
            try {
                if (candidates[i] && fs.existsSync(candidates[i])) {
                    resolvedFfmpegBinary = candidates[i];
                    return resolvedFfmpegBinary;
                }
            } catch (err) {}
        }

        resolvedFfmpegBinary = 'ffmpeg';
        return resolvedFfmpegBinary;
    }

    function analyzeClipWithFfmpeg(filePath, clip, timelineBins, speechProbBins, ffmpegBin) {
        return new Promise(function (resolve, reject) {
            if (!childProcess) {
                reject(new Error('Node child_process unavailable'));
                return;
            }

            var binPath = ffmpegBin || resolveFfmpegPath();
            var sampleRate = 16000;
            var samplesPerBin = Math.round(sampleRate * BIN_SEC); // 1600 float32 samples per 100ms
            var bytesPerBin = samplesPerBin * 4; // 32-bit float LE
            var clipDurSec = Math.max(0.1, clip.endSec - clip.startSec);
            var frameSamples = new Float32Array(samplesPerBin);

            var args = [
                '-v', 'error',
                '-ss', String(Math.max(0, clip.inPointSec)),
                '-t', String(clipDurSec),
                '-i', filePath,
                '-vn',
                '-ac', '1',
                '-ar', String(sampleRate),
                '-f', 'f32le',
                'pipe:1'
            ];

            var proc = childProcess.spawn(binPath, args, { windowsHide: true });
            var leftover = Buffer.alloc(0);
            var localBinIdx = 0;
            var stderrText = '';

            proc.stdout.on('data', function (chunk) {
                var buf = leftover.length > 0 ? Buffer.concat([leftover, chunk]) : chunk;
                var pos = 0;

                while (pos + bytesPerBin <= buf.length) {
                    var sumSq = 0;
                    for (var s = 0; s < samplesPerBin; s++) {
                        var sample = buf.readFloatLE(pos + (s * 4));
                        frameSamples[s] = sample;
                        sumSq += sample * sample;
                    }
                    var db = rmsToDb(Math.sqrt(sumSq / samplesPerBin));
                    var spProb = computeFrameSpeechProbability(frameSamples, samplesPerBin, sampleRate);
                    var timelineSec = clip.startSec + (localBinIdx * BIN_SEC);
                    var targetBin = Math.floor(timelineSec / BIN_SEC);
                    if (targetBin >= 0 && targetBin < timelineBins.length) {
                        if (db > timelineBins[targetBin]) {
                            timelineBins[targetBin] = db;
                            if (speechProbBins) speechProbBins[targetBin] = spProb;
                        }
                    }
                    pos += bytesPerBin;
                    localBinIdx++;
                }

                leftover = (pos < buf.length) ? Buffer.from(buf.slice(pos)) : Buffer.alloc(0);
            });

            proc.stderr.on('data', function (d) { stderrText += d.toString(); });
            proc.on('error', function (err) {
                reject(new Error('FFmpeg spawn failed (' + binPath + '): ' + err.message));
            });
            proc.on('close', function (code) {
                if (code === 0 && localBinIdx > 0) resolve(true);
                else if (localBinIdx > 0) resolve(true);
                else reject(new Error('FFmpeg (' + binPath + ') exit ' + code + ': ' + (stderrText.trim() || 'no audio samples decoded')));
            });
        });
    }

    async function analyzeClipWithWebAudio(filePath, clip, timelineBins, speechProbBins) {
        var AudioCtx = global.AudioContext || global.webkitAudioContext;
        if (!AudioCtx || !fs) {
            throw new Error('Web Audio API unavailable');
        }

        var fileBuf = await fs.promises.readFile(filePath);
        var arrayBuf = fileBuf.buffer.slice(fileBuf.byteOffset, fileBuf.byteOffset + fileBuf.byteLength);

        var ctx = new AudioCtx();
        try {
            var audioBuffer = await ctx.decodeAudioData(arrayBuf);
            var sr = audioBuffer.sampleRate;
            var numCh = audioBuffer.numberOfChannels;
            var channels = [];
            for (var c = 0; c < numCh; c++) {
                channels.push(audioBuffer.getChannelData(c));
            }

            var startSample = Math.max(0, Math.floor(clip.inPointSec * sr));
            var clipDurSec = Math.max(0, clip.endSec - clip.startSec);
            var endSample = Math.min(audioBuffer.length, startSample + Math.floor(clipDurSec * sr));
            var samplesPerBin = Math.max(1, Math.round(sr * BIN_SEC));
            var frameSamples = new Float32Array(samplesPerBin);

            var localBinIdx = 0;
            for (var pos = startSample; pos < endSample; pos += samplesPerBin) {
                var limit = Math.min(endSample, pos + samplesPerBin);
                var sumSq = 0;
                var count = limit - pos;
                for (var i = pos; i < limit; i++) {
                    var sumCh = 0;
                    for (var ch = 0; ch < numCh; ch++) {
                        sumCh += channels[ch][i];
                    }
                    var mono = sumCh / numCh;
                    frameSamples[i - pos] = mono;
                    sumSq += mono * mono;
                }

                var db = rmsToDb(Math.sqrt(sumSq / Math.max(1, count)));
                var spProb = computeFrameSpeechProbability(frameSamples, count, sr);
                var timelineSec = clip.startSec + (localBinIdx * BIN_SEC);
                var targetBin = Math.floor(timelineSec / BIN_SEC);
                if (targetBin >= 0 && targetBin < timelineBins.length) {
                    if (db > timelineBins[targetBin]) {
                        timelineBins[targetBin] = db;
                        if (speechProbBins) speechProbBins[targetBin] = spProb;
                    }
                }
                localBinIdx++;
            }
        } finally {
            if (typeof ctx.close === 'function') {
                await ctx.close();
            }
        }
    }

    /**
     * Peak-Relative Auto-Gain Normalization:
     * Computes 95th-percentile peak dB; if quieter than -18 dB, boosts track envelope
     * by up to +38 dB toward -16 dB so quiet MP4/MOV camera mics trigger cleanly.
     */
    function normalizeTrackAutoGain(bins) {
        var activeVals = [];
        for (var i = 0; i < bins.length; i++) {
            if (bins[i] > -90.0) {
                activeVals.push(bins[i]);
            }
        }
        if (activeVals.length === 0) {
            return { bins: bins, peak95Db: SILENCE_DB, gainBoostDb: 0.0, hasAudio: false };
        }

        activeVals.sort(function (a, b) { return a - b; });
        var idx95 = Math.min(activeVals.length - 1, Math.floor(activeVals.length * 0.95));
        var peak95Db = activeVals[idx95];
        var gainBoostDb = 0.0;

        if (peak95Db < -18.0) {
            gainBoostDb = Math.min(38.0, -16.0 - peak95Db);
            for (var j = 0; j < bins.length; j++) {
                if (bins[j] > SILENCE_DB + 0.5) {
                    bins[j] = Math.min(0.0, bins[j] + gainBoostDb);
                }
            }
        }

        return {
            bins: bins,
            peak95Db: Math.round(peak95Db * 10) / 10,
            gainBoostDb: Math.round(gainBoostDb * 10) / 10,
            hasAudio: true
        };
    }

    async function analyzeAudioTrack(trackInfo, durationSec, onProgress, ffmpegBin) {
        var numBins = Math.max(1, Math.ceil(durationSec / BIN_SEC));
        var timelineBins = new Float32Array(numBins);
        var speechProbBins = new Float32Array(numBins);
        timelineBins.fill(SILENCE_DB);
        speechProbBins.fill(0.0);

        if (!trackInfo || !trackInfo.clips || trackInfo.clips.length === 0) {
            return {
                bins: timelineBins,
                speechProbBins: speechProbBins,
                clipsAnalyzed: 0,
                warnings: ['Track has no audio clips.'],
                peak95Db: SILENCE_DB,
                gainBoostDb: 0,
                hasAudio: false,
                avgSpeechProb: 0
            };
        }

        var warnings = [];
        var clipsAnalyzed = 0;
        var clips = trackInfo.clips;

        for (var i = 0; i < clips.length; i++) {
            var clip = clips[i];
            if (clip.disabled) continue;

            if (onProgress) {
                onProgress(i / clips.length, 'AI-analyzing ' + (clip.name || ('clip ' + (i + 1))) + '...');
            }

            if (!clip.mediaPath || !fs || !fs.existsSync(clip.mediaPath)) {
                warnings.push('Media file missing on disk: "' + (clip.mediaPath || clip.name) + '"');
                continue;
            }

            var ext = path.extname(clip.mediaPath).toLowerCase();
            var handled = false;
            var lastErrMsg = '';

            if (ext === '.wav' || ext === '.wave') {
                try {
                    handled = analyzeWavClipStreaming(clip.mediaPath, clip, timelineBins, speechProbBins);
                } catch (wavErr) {
                    lastErrMsg = wavErr.message;
                    handled = false;
                }
            }

            if (!handled) {
                try {
                    await analyzeClipWithFfmpeg(clip.mediaPath, clip, timelineBins, speechProbBins, ffmpegBin);
                    handled = true;
                } catch (ffErr) {
                    lastErrMsg = ffErr.message;
                    try {
                        await analyzeClipWithWebAudio(clip.mediaPath, clip, timelineBins, speechProbBins);
                        handled = true;
                    } catch (waErr) {
                        warnings.push(
                            'Decode failed for "' + clip.mediaPath + '": ' +
                            lastErrMsg + ' | WebAudio: ' + waErr.message
                        );
                    }
                }
            }

            if (handled) {
                clipsAnalyzed++;
            }
        }

        var norm = normalizeTrackAutoGain(timelineBins);
        var probSum = 0;
        var probCount = 0;
        for (var p = 0; p < numBins; p++) {
            if (norm.bins[p] > -40.0) {
                probSum += speechProbBins[p];
                probCount++;
            }
        }

        return {
            bins: norm.bins,
            speechProbBins: speechProbBins,
            clipsAnalyzed: clipsAnalyzed,
            warnings: warnings,
            peak95Db: norm.peak95Db,
            gainBoostDb: norm.gainBoostDb,
            hasAudio: norm.hasAudio,
            avgSpeechProb: probCount > 0 ? Math.round((probSum / probCount) * 100) / 100 : 0
        };
    }

    /* ========================================================================
     * 2. Multi-Speaker Broadcast Interview Pacing Engine (2 to 8+ Cameras)
     * ======================================================================== */

    var PACING_PRESETS = {
        broadcast: { minHoldSec: '7.0', maxMonologueSec: '16', wideBreatherSec: '3.8', reactionDelayFrames: '14' },
        relaxed:   { minHoldSec: '10.0', maxMonologueSec: '22', wideBreatherSec: '4.5', reactionDelayFrames: '18' },
        debate:    { minHoldSec: '4.0', maxMonologueSec: '10', wideBreatherSec: '2.8', reactionDelayFrames: '10' }
    };

    function snapToFrame(timeSec, fps) {
        var safeFps = (fps && fps > 0) ? fps : 29.97;
        return Math.round(timeSec * safeFps) / safeFps;
    }

    /**
     * Breath-Pause / Sentence-End Cut Snapping:
     * Scans a +/-300ms window (+/-3 bins of 100ms) around cutTimeSec in combinedDb
     * to find the local minimum energy dip so cuts never chop mid-word.
     */
    function snapCutToBreathPause(cutTimeSec, combinedDb, minAllowedSec, maxAllowedSec) {
        if (!combinedDb || combinedDb.length === 0) return cutTimeSec;
        var centerBin = Math.round(cutTimeSec / BIN_SEC);
        var startBin = Math.max(0, centerBin - 3);
        var endBin = Math.min(combinedDb.length - 1, centerBin + 3);

        var bestBin = centerBin;
        var minDb = Infinity;

        for (var b = startBin; b <= endBin; b++) {
            var candidateSec = b * BIN_SEC;
            if (candidateSec < minAllowedSec || candidateSec > maxAllowedSec) continue;
            if (combinedDb[b] < minDb) {
                minDb = combinedDb[b];
                bestBin = b;
            }
        }

        return Math.max(minAllowedSec, Math.min(maxAllowedSec, bestBin * BIN_SEC));
    }

    /**
     * Viral / Highlight Moment Detection:
     * Finds top 3 to 5 highest-energy 30-60s conversational peaks across the sequence.
     */
    function detectHighlightMoments(speakers, durationSec, thresholdDb) {
        if (!speakers || speakers.length === 0 || durationSec < 30) {
            return [];
        }
        var numBins = speakers[0].bins.length;
        var winSec = (durationSec >= 180) ? 45 : 30;
        var winBins = Math.max(10, Math.round(winSec / BIN_SEC));
        var stepBins = Math.max(10, Math.round(10 / BIN_SEC));
        var minGapSec = (durationSec >= 240) ? 60 : Math.max(30, winSec);
        var targetCount = (durationSec >= 600) ? 5 : (durationSec >= 180 ? 4 : 3);
        var thr = (thresholdDb !== undefined) ? thresholdDb : -32.0;

        var candidates = [];
        for (var start = 0; start + winBins <= numBins; start += stepBins) {
            var energySum = 0;
            var probSum = 0;
            var contourVarSum = 0;
            var activeBins = 0;
            var turns = 0;
            var prevLoudest = -1;
            var prevBestDb = SILENCE_DB;

            for (var i = start; i < start + winBins; i++) {
                var bestDb = SILENCE_DB;
                var bestProb = 0.0;
                var loudest = -1;
                var activeHere = 0;
                for (var s = 0; s < speakers.length; s++) {
                    var d = speakers[s].bins[i];
                    var spP = speakers[s].speechProbBins ? speakers[s].speechProbBins[i] : 0.85;
                    if (d >= thr && spP >= MIN_SPEECH_PROB) {
                        activeHere++;
                        if (d > bestDb) {
                            bestDb = d;
                            bestProb = spP;
                            loudest = s;
                        }
                    }
                }
                if (activeHere > 0) {
                    activeBins++;
                    energySum += Math.max(0, bestDb - thr) + (activeHere >= 2 ? 6.0 : 0.0);
                    probSum += bestProb;
                    if (prevBestDb > SILENCE_DB + 5) {
                        contourVarSum += Math.abs(bestDb - prevBestDb);
                    }
                    prevBestDb = bestDb;
                    if (prevLoudest >= 0 && loudest !== prevLoudest) {
                        turns++;
                    }
                    prevLoudest = loudest;
                }
            }

            if (activeBins < winBins * 0.25) continue;
            var meanContourVar = contourVarSum / Math.max(1, activeBins);
            var meanProb = probSum / Math.max(1, activeBins);
            var score = (energySum / winBins) + (meanProb * 4.0) + (meanContourVar * 0.35) + (turns * 0.45);
            candidates.push({
                startSec: Math.round(start * BIN_SEC * 10) / 10,
                endSec: Math.round((start + winBins) * BIN_SEC * 10) / 10,
                score: Math.round(score * 100) / 100
            });
        }

        candidates.sort(function (a, b) { return b.score - a.score; });

        var picked = [];
        for (var c = 0; c < candidates.length && picked.length < targetCount; c++) {
            var cand = candidates[c];
            var tooClose = false;
            for (var p = 0; p < picked.length; p++) {
                if (Math.abs(picked[p].startSec - cand.startSec) < minGapSec) {
                    tooClose = true;
                    break;
                }
            }
            if (!tooClose) {
                picked.push(cand);
            }
        }

        picked.sort(function (a, b) { return a.startSec - b.startSec; });

        return picked.map(function (item, idx) {
            return {
                startSec: item.startSec,
                endSec: item.endSec,
                name: 'PodCut Highlight #' + (idx + 1),
                comments: 'High-energy conversational peak (score ' + item.score + ') — ideal for Shorts/Reels.',
                colorIndex: (idx % 2 === 0) ? 0 : 3
            };
        });
    }

    /**
     * Multi-speaker broadcast pacing engine (v1.1.0).
     * Includes +7.0 dB mic bleed rejection, +/-300ms breath-pause snapping,
     * 2.5s reaction shot cutaways, and highlight moment detection.
     */
    function computeMultiSpeakerCuts(speakers, wideCamera, userConfig) {
        var cfg = Object.assign({
            fps: 29.97,
            thresholdDb: -32.0,
            minHoldSec: 7.0,
            switchConfirmSec: 1.3,
            reactionDelayFrames: 14,
            maxMonologueSec: 16.0,
            wideBreatherDuration: 3.8,
            openingWideSec: 4.0,
            overlapWideSec: 1.5,
            pauseWideSec: 2.2,
            dominanceMarginDb: 2.5,
            minSpeechProb: MIN_SPEECH_PROB,
            enableReactionCutaways: true,
            reactionCutawayDuration: 2.5,
            enableHighlightMarkers: true
        }, userConfig || {});

        var numSpeakers = speakers.length;
        var numBins = 0;
        for (var s = 0; s < numSpeakers; s++) {
            var len = speakers[s].bins ? speakers[s].bins.length : 0;
            if (numBins === 0 || (len > 0 && len < numBins)) {
                numBins = len;
            }
        }
        if (numBins === 0) {
            return {
                cuts: [],
                segments: [],
                highlights: [],
                stats: { durationSec: 0, totalCuts: 0, totalSegments: 0, avgShotSec: 0, widePct: 0, reactionCutaways: 0, rejectedNoiseFrames: 0, vadBypassed: false }
            };
        }

        // Compute per-speaker median noise floor & VAD auto-bypass safety guard
        var noiseFloors = new Float32Array(numSpeakers);
        var totalAboveThr = 0;
        var totalVadPass = 0;
        var diagnostics = [];

        for (var sf = 0; sf < numSpeakers; sf++) {
            var vals = [];
            var spkAbove = 0;
            var spkPass = 0;
            var spkPeak = SILENCE_DB;
            var spkBins = speakers[sf].bins;
            var spkProbs = speakers[sf].speechProbBins;

            for (var bi = 0; bi < numBins; bi++) {
                var dbVal = spkBins[bi];
                if (dbVal > spkPeak) spkPeak = dbVal;
                if (dbVal > -90.0) vals.push(dbVal);
                if (dbVal >= cfg.thresholdDb) {
                    spkAbove++;
                    var pr = spkProbs ? spkProbs[bi] : 0.85;
                    if (pr >= cfg.minSpeechProb) spkPass++;
                }
            }
            totalAboveThr += spkAbove;
            totalVadPass += spkPass;

            // Median/lower-quartile noise floor clamped to [-65, -34] dB
            if (vals.length > 0) {
                vals.sort(function (a, b) { return a - b; });
                var floorVal = vals[Math.floor(vals.length * 0.25)];
                noiseFloors[sf] = Math.max(-65.0, Math.min(-34.0, floorVal));
            } else {
                noiseFloors[sf] = -60.0;
            }

            diagnostics.push({
                name: speakers[sf].name,
                peakDb: Math.round(spkPeak * 10) / 10,
                activePct: Math.round((spkAbove / Math.max(1, numBins)) * 100),
                speechPassPct: spkAbove > 0 ? Math.round((spkPass / spkAbove) * 100) : 0,
                noiseFloorDb: Math.round(noiseFloors[sf] * 10) / 10
            });
        }

        // VAD Auto-Bypass Guard: if VAD rejects > 85% of above-threshold frames, bypass VAD gate
        var vadBypassed = (totalAboveThr > 0 && (totalVadPass / totalAboveThr) < 0.15);

        // Precompute combined max-dB energy envelope for +/-300ms breath-pause cut snapping
        var combinedDb = new Float32Array(numBins);
        for (var b = 0; b < numBins; b++) {
            var mDb = SILENCE_DB;
            for (var sp = 0; sp < numSpeakers; sp++) {
                if (speakers[sp].bins[b] > mDb) mDb = speakers[sp].bins[b];
            }
            combinedDb[b] = mDb;
        }

        var durationSec = numBins * BIN_SEC;
        var reactionDelaySec = cfg.reactionDelayFrames / Math.max(1, cfg.fps);

        // currentRole: -1 = Wide Shot, 0..numSpeakers-1 = speaker index
        var currentRole = -1;
        var lastCutTime = 0.0;
        var inOpeningWide = true;
        var inWideBreather = false;
        var wideBreatherStart = 0.0;
        var wideBreatherReturnSpeaker = 0;
        var inReactionCutaway = false;
        var reactionCutawayStart = 0.0;
        var reactionReturnSpeaker = 0;
        var lastReactionCutawayTime = -999.0;
        var reactionCutawaysCount = 0;
        var monologueStartTime = 0.0;

        var hang = new Int8Array(numSpeakers);
        var streaks = new Float32Array(numSpeakers);
        var reactionBurst = new Float32Array(numSpeakers);
        var overlapStreak = 0.0;
        var pauseStreak = 0.0;
        var currentSpeakerSilentStreak = 0.0;
        var rejectedNoiseFrames = 0;

        function makeCutEntry(timeSec, roleIdx, reason) {
            var isWide = (roleIdx === -1);
            var target = isWide ? wideCamera : speakers[roleIdx];
            return {
                timeSec: timeSec,
                roleIdx: roleIdx,
                isWide: isWide,
                videoIndex: target.videoIndex,
                cameraIndex: target.videoIndex + 1,
                name: target.name,
                color: target.color,
                reason: reason
            };
        }

        var cuts = [makeCutEntry(0.0, -1, 'Opening Wide Shot')];

        function recordCut(cutTimeSec, newRole, reason, useBreathSnap) {
            if (newRole === currentRole) return;
            var minAllowed = lastCutTime + BIN_SEC;
            var maxAllowed = durationSec - BIN_SEC;
            var targetTime = Math.max(minAllowed, Math.min(maxAllowed, cutTimeSec));
            if (useBreathSnap !== false) {
                targetTime = snapCutToBreathPause(targetTime, combinedDb, minAllowed, maxAllowed);
            }
            var snapped = snapToFrame(targetTime, cfg.fps);
            if (snapped <= lastCutTime + 0.05) return;

            cuts.push(makeCutEntry(snapped, newRole, reason));
            currentRole = newRole;
            lastCutTime = snapped;
        }

        for (var i = 0; i < numBins; i++) {
            var t = i * BIN_SEC;
            var rawActiveCount = 0;
            var activeCount = 0;
            var bestSpeaker = -1;
            var bestAdjDb = -999.0;
            var secondAdjDb = -999.0;
            var rawFlags = [];

            for (var k = 0; k < numSpeakers; k++) {
                var d = speakers[k].bins[i];
                var spProb = speakers[k].speechProbBins ? speakers[k].speechProbBins[i] : 0.85;
                var aboveDb = d >= cfg.thresholdDb;
                var raw = aboveDb && (vadBypassed || (spProb >= cfg.minSpeechProb));
                if (aboveDb && !raw) {
                    rejectedNoiseFrames++;
                }
                rawFlags.push(raw);
                if (raw) {
                    rawActiveCount++;
                    hang[k] = 2;
                } else if (hang[k] > 0) {
                    hang[k]--;
                }

                var isActive = raw || hang[k] > 0;
                if (isActive) {
                    activeCount++;
                    var adjDb = d - noiseFloors[k];
                    if (adjDb > bestAdjDb) {
                        secondAdjDb = bestAdjDb;
                        bestAdjDb = adjDb;
                        bestSpeaker = k;
                    } else if (adjDb > secondAdjDb) {
                        secondAdjDb = adjDb;
                    }
                }
            }

            // Track Q&A cadence drop on current speaker for crisp question-to-answer handoffs
            if (currentRole >= 0 && !rawFlags[currentRole]) {
                currentSpeakerSilentStreak += BIN_SEC;
            } else {
                currentSpeakerSilentStreak = 0.0;
            }

            // Realistic Studio Bleed Dominance (+2.5 dB noise-floor-adjusted margin):
            // Only treat as crosstalk/laughter when 2+ mics are within 2.5 dB of each other!
            var isTrueCrosstalk = (rawActiveCount >= 2) && ((bestAdjDb - secondAdjDb) < cfg.dominanceMarginDb);
            if (isTrueCrosstalk) {
                overlapStreak += BIN_SEC;
            } else {
                overlapStreak = 0.0;
            }

            if (activeCount === 0) {
                pauseStreak += BIN_SEC;
            } else {
                pauseStreak = 0.0;
            }

            var dominantSpeaker = -1;
            if (bestSpeaker >= 0 && (activeCount === 1 || (bestAdjDb - secondAdjDb) >= cfg.dominanceMarginDb)) {
                dominantSpeaker = bestSpeaker;
            }

            for (var m = 0; m < numSpeakers; m++) {
                if (m === dominantSpeaker) {
                    streaks[m] += BIN_SEC;
                } else {
                    streaks[m] = 0.0;
                }
            }

            // Track brief vocal reactions (0.35s - 1.1s) from non-current speakers for Reaction Shot Cutaways
            var triggeredReactionSpeaker = -1;
            if (cfg.enableReactionCutaways && numSpeakers >= 2 && !inOpeningWide && !inWideBreather && !inReactionCutaway && currentRole >= 0) {
                var floorHeldSec = t - lastCutTime;
                for (var r = 0; r < numSpeakers; r++) {
                    if (r === currentRole) {
                        reactionBurst[r] = 0.0;
                        continue;
                    }
                    if (rawFlags[r]) {
                        reactionBurst[r] += BIN_SEC;
                    } else {
                        if (reactionBurst[r] >= 0.35 && reactionBurst[r] <= 1.15 &&
                            floorHeldSec >= 8.0 && (t - lastReactionCutawayTime) >= 10.0) {
                            triggeredReactionSpeaker = r;
                        }
                        reactionBurst[r] = 0.0;
                    }
                }
            }

            // Rule 6: Opening Wide Shot (first 4.0s)
            if (inOpeningWide) {
                if (t >= cfg.openingWideSec && bestSpeaker >= 0) {
                    recordCut(t, bestSpeaker, 'First Speaker (' + speakers[bestSpeaker].name + ')', true);
                    inOpeningWide = false;
                    monologueStartTime = lastCutTime;
                }
                continue;
            }

            // Reaction Shot Cutaway Return (after 2.5s video-only cutaway)
            if (inReactionCutaway) {
                if ((t - reactionCutawayStart) >= cfg.reactionCutawayDuration) {
                    var returnFromReaction = reactionReturnSpeaker;
                    if (dominantSpeaker >= 0 && dominantSpeaker !== returnFromReaction && streaks[dominantSpeaker] >= cfg.switchConfirmSec) {
                        returnFromReaction = dominantSpeaker;
                    }
                    recordCut(t, returnFromReaction, 'Return From Reaction Cutaway', true);
                    inReactionCutaway = false;
                }
                continue;
            }

            // Rule 4 (Return): Wide Shot Breather Return
            if (inWideBreather) {
                if ((t - wideBreatherStart) >= cfg.wideBreatherDuration) {
                    var returnSpeaker = wideBreatherReturnSpeaker;
                    if (dominantSpeaker >= 0 && dominantSpeaker !== returnSpeaker && streaks[dominantSpeaker] >= cfg.switchConfirmSec) {
                        returnSpeaker = dominantSpeaker;
                    }
                    recordCut(t, returnSpeaker, 'Return From Wide Breather', true);
                    inWideBreather = false;
                    monologueStartTime = lastCutTime;
                }
                continue;
            }

            // Trigger 2.5s Reaction Shot Cutaway (non-destructive video cutaway to reacting listener)
            if (triggeredReactionSpeaker >= 0) {
                reactionReturnSpeaker = currentRole;
                reactionCutawayStart = t;
                lastReactionCutawayTime = t;
                inReactionCutaway = true;
                reactionCutawaysCount++;
                recordCut(t, triggeredReactionSpeaker, 'Reaction Cutaway -> ' + speakers[triggeredReactionSpeaker].name, false);
                continue;
            }

            var timeSinceLastCut = t - lastCutTime;
            var holdSatisfied = timeSinceLastCut >= cfg.minHoldSec;
            var effectivePauseWideSec = (numSpeakers === 1) ? 1.8 : cfg.pauseWideSec;

            // Rule 5: Crosstalk / Spill / Laughter (> 1.5s) or All-Silent Pause (> 2.2s, or >= 1.8s in 1-speaker mode) -> Wide Shot
            if (currentRole !== -1 && holdSatisfied) {
                if (overlapStreak > cfg.overlapWideSec) {
                    recordCut(t, -1, 'Laughter / Spill Wide', true);
                    continue;
                }
                if (pauseStreak >= effectivePauseWideSec) {
                    recordCut(t, -1, numSpeakers === 1 ? 'Speaker Silence -> Wide' : 'Dramatic Pause Wide', true);
                    continue;
                }
            }

            // Rule 2 & 3: Sustained Dominant Speaker Switch (+7dB margin + AI VAD + Q&A Handoff) + Reaction Delay + Breath Snap
            if (holdSatisfied && dominantSpeaker >= 0 && dominantSpeaker !== currentRole) {
                var domProb = speakers[dominantSpeaker].speechProbBins ? speakers[dominantSpeaker].speechProbBins[i] : 0.85;
                var isCleanQaHandoff = (currentRole >= 0 && currentSpeakerSilentStreak >= 0.3 && domProb >= 0.65);
                var requiredConfirm = isCleanQaHandoff ? Math.min(cfg.switchConfirmSec, 1.0) : cfg.switchConfirmSec;
                if (streaks[dominantSpeaker] >= requiredConfirm) {
                    var onset = t - streaks[dominantSpeaker];
                    var cutAt = Math.max(lastCutTime + cfg.minHoldSec, onset + reactionDelaySec);
                    recordCut(cutAt, dominantSpeaker, (isCleanQaHandoff ? 'Q&A Handoff -> ' : 'Switch -> ') + speakers[dominantSpeaker].name, true);
                    monologueStartTime = lastCutTime;
                    continue;
                }
            }

            // Rule 4 (Trigger): Boredom Breaker / Wide Shot Breather
            if (currentRole >= 0 && holdSatisfied) {
                if ((t - monologueStartTime) >= cfg.maxMonologueSec) {
                    wideBreatherReturnSpeaker = currentRole;
                    wideBreatherStart = t;
                    inWideBreather = true;
                    recordCut(t, -1, 'Wide Shot Breather', true);
                    continue;
                }
            }
        }

        // Compute segment stats
        var wideDur = 0;
        var segments = [];
        for (var c = 0; c < cuts.length; c++) {
            var segStart = cuts[c].timeSec;
            var segEnd = (c + 1 < cuts.length) ? cuts[c + 1].timeSec : durationSec;
            var segDur = Math.max(0, segEnd - segStart);
            if (cuts[c].isWide) wideDur += segDur;
            segments.push({
                startSec: segStart,
                endSec: segEnd,
                durationSec: segDur,
                isWide: cuts[c].isWide,
                videoIndex: cuts[c].videoIndex,
                name: cuts[c].name,
                color: cuts[c].color,
                reason: cuts[c].reason
            });
        }

        var highlights = cfg.enableHighlightMarkers
            ? detectHighlightMoments(speakers, durationSec, cfg.thresholdDb)
            : [];

        var safeTotalDur = Math.max(0.1, durationSec);
        var totalCuts = Math.max(0, cuts.length - 1);
        var avgShotSec = safeTotalDur / Math.max(1, cuts.length);

        return {
            cuts: cuts,
            segments: segments,
            highlights: highlights,
            stats: {
                durationSec: durationSec,
                totalCuts: totalCuts,
                totalSegments: cuts.length,
                avgShotSec: Math.round(avgShotSec * 10) / 10,
                widePct: Math.round((wideDur / safeTotalDur) * 100),
                reactionCutaways: reactionCutawaysCount,
                rejectedNoiseFrames: rejectedNoiseFrames,
                vadBypassed: vadBypassed,
                diagnostics: diagnostics
            }
        };
    }

    /* ========================================================================
     * 3. Semver & GitHub OTA Helpers
     * ======================================================================== */

    function isNewerVersion(remoteVer, localVer) {
        if (!remoteVer || !localVer) return false;
        var r = String(remoteVer).replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
        var l = String(localVer).replace(/^v/i, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
        for (var i = 0; i < Math.max(r.length, l.length); i++) {
            var rv = r[i] || 0;
            var lv = l[i] || 0;
            if (rv > lv) return true;
            if (rv < lv) return false;
        }
        return false;
    }

    function httpsGetText(url, timeoutMs) {
        return new Promise(function (resolve, reject) {
            if (!https) {
                if (typeof fetch === 'function') {
                    fetch(url).then(function (resp) {
                        if (!resp.ok) throw new Error('HTTP ' + resp.status);
                        return resp.text();
                    }).then(resolve).catch(reject);
                    return;
                }
                reject(new Error('Network module unavailable'));
                return;
            }

            var req = https.get(url, { headers: { 'User-Agent': 'PodCut-AI-CEP-Updater' } }, function (res) {
                if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                    res.resume();
                    httpsGetText(res.headers.location, timeoutMs).then(resolve).catch(reject);
                    return;
                }
                if (res.statusCode !== 200) {
                    res.resume();
                    reject(new Error('HTTP ' + res.statusCode + ' for ' + url));
                    return;
                }
                var chunks = [];
                res.on('data', function (d) { chunks.push(d); });
                res.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
            });

            req.on('error', reject);
            req.setTimeout(timeoutMs || 7000, function () {
                req.destroy(new Error('Request timed out'));
            });
        });
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = {
            computeMultiSpeakerCuts: computeMultiSpeakerCuts,
            computeFrameSpeechProbability: computeFrameSpeechProbability,
            normalizeTrackAutoGain: normalizeTrackAutoGain,
            snapCutToBreathPause: snapCutToBreathPause,
            detectHighlightMoments: detectHighlightMoments,
            resolveFfmpegPath: resolveFfmpegPath,
            isNewerVersion: isNewerVersion,
            rmsToDb: rmsToDb,
            BIN_SEC: BIN_SEC
        };
    }

    /* ========================================================================
     * 4. CEP Panel UI Controller (Compact 2-Column Grid + V1-V8 Mapping)
     * ======================================================================== */

    if (typeof document === 'undefined') {
        return;
    }

    var csInterface = (typeof CSInterface === 'function') ? new CSInterface() : null;
    var activeSeqInfo = null;
    var cachedAudioBins = {}; // { audioTrackIndex: Float32Array }
    var cachedSeqId = '';
    var lastPlan = null;
    var isBusy = false;
    var localVersionMeta = { version: '1.2.1', manifestUrl: DEFAULT_MANIFEST_URL };
    var pendingRemoteUpdate = null;

    var DEFAULT_SETTINGS = {
        workflowMode: 'nested_multicam',
        nestedVideoTrack: '0',
        activePreset: 'broadcast',
        speakers: [
            { id: 'spk_1', name: 'Presenter', audioIndex: 0, videoIndex: 0 },
            { id: 'spk_2', name: 'Guest', audioIndex: 1, videoIndex: 1 }
        ],
        wideCamera: { id: 'wide', name: 'Wide Shot', audioIndex: -1, videoIndex: 2 },
        thresholdDb: '-32',
        minHoldSec: '7.0',
        maxMonologueSec: '16',
        wideBreatherSec: '3.8',
        reactionDelayFrames: '14',
        enableReactionCutaways: true,
        enableHighlightMarkers: true
    };

    var settings = loadSettings();

    function $(id) {
        return document.getElementById(id);
    }

    function loadSettings() {
        try {
            var raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
            var parsed = JSON.parse(raw);
            var merged = Object.assign(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)), parsed);
            if (!Array.isArray(merged.speakers) || merged.speakers.length < 1) {
                merged.speakers = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.speakers));
            }
            if (!merged.wideCamera || typeof merged.wideCamera !== 'object') {
                merged.wideCamera = JSON.parse(JSON.stringify(DEFAULT_SETTINGS.wideCamera));
            }
            // Always default Wide Shot audio to None (-1) so room audio never causes 0 cuts
            if (merged.wideCamera.audioIndex === undefined || merged.wideCamera.audioIndex === null || isNaN(merged.wideCamera.audioIndex)) {
                merged.wideCamera.audioIndex = -1;
            }
            return merged;
        } catch (e) {
            return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
        }
    }

    function saveSettings() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
            var badge = $('savedBadge');
            if (badge) {
                badge.textContent = 'Saved';
                setTimeout(function () { badge.textContent = 'Auto-Saved'; }, 1000);
            }
        } catch (e) {}
    }

    function getExtensionRootDir() {
        if (csInterface) {
            var p = csInterface.getSystemPath(SystemPath.EXTENSION);
            if (p) return p;
        }
        if (typeof __dirname !== 'undefined' && path) {
            return path.resolve(__dirname, '..');
        }
        return '';
    }

    function readLocalVersionMeta() {
        if (!fs || !path) return;
        try {
            var root = getExtensionRootDir();
            var vPath = path.join(root, 'version.json');
            if (fs.existsSync(vPath)) {
                localVersionMeta = JSON.parse(fs.readFileSync(vPath, 'utf8'));
                var btn = $('btnCheckUpdate');
                if (btn && localVersionMeta.version) {
                    btn.textContent = 'v' + localVersionMeta.version;
                }
            }
        } catch (e) {}
    }

    function formatDuration(sec) {
        var s = Math.max(0, Math.floor(sec));
        var m = Math.floor(s / 60);
        var h = Math.floor(m / 60);
        var remM = m % 60;
        var remS = s % 60;
        if (h > 0) {
            return h + ':' + String(remM).padStart(2, '0') + ':' + String(remS).padStart(2, '0');
        }
        return remM + ':' + String(remS).padStart(2, '0');
    }

    function logStatus(message, level) {
        var logEl = $('statusLog');
        if (!logEl) return;
        var entry = document.createElement('div');
        entry.className = 'log-line ' + (level || 'info');
        var now = new Date();
        var ts = String(now.getHours()).padStart(2, '0') + ':' +
                 String(now.getMinutes()).padStart(2, '0') + ':' +
                 String(now.getSeconds()).padStart(2, '0');
        entry.textContent = '[' + ts + '] ' + message;
        logEl.appendChild(entry);
        logEl.scrollTop = logEl.scrollHeight;
    }

    function setProgress(pct, label) {
        var bar = $('progressFill');
        var text = $('progressLabel');
        if (bar) bar.style.width = Math.max(0, Math.min(100, pct)) + '%';
        if (text && label !== undefined) text.textContent = label;
    }

    function setBusy(busy) {
        isBusy = busy;
        ['btnAnalyzeCut', 'btnPreviewOnly', 'btnRefresh', 'btnAddCamera'].forEach(function (id) {
            var el = $(id);
            if (el) el.disabled = busy;
        });
    }

    function reloadHostScript() {
        return new Promise(function (resolve) {
            if (!csInterface) {
                resolve(false);
                return;
            }
            var extRoot = getExtensionRootDir();
            if (!extRoot) {
                resolve(false);
                return;
            }
            var jsxPath = extRoot.replace(/\\/g, '/') + '/jsx/hostscript.jsx';
            csInterface.evalScript('try { $.evalFile(' + JSON.stringify(jsxPath) + '); "OK"; } catch(e) { "ERR:" + e; }', function () {
                resolve(true);
            });
        });
    }

    function evalHost(script) {
        return new Promise(function (resolve, reject) {
            if (!csInterface) {
                reject(new Error('CSInterface not available outside Premiere.'));
                return;
            }
            csInterface.evalScript(script, function (res) {
                if (res === 'EvalScript error.' || res === undefined || res === null) {
                    reject(new Error('ExtendScript evaluation failed.'));
                    return;
                }
                try {
                    resolve(JSON.parse(res));
                } catch (e) {
                    reject(new Error('Invalid JSON from Premiere host: ' + res));
                }
            });
        });
    }

    function getWorkflowMode() {
        var stackedRadio = $('modeStacked');
        return (stackedRadio && stackedRadio.checked) ? 'stacked_tracks' : 'nested_multicam';
    }

    function getUiConfig() {
        var fps = (activeSeqInfo && activeSeqInfo.fps) ? activeSeqInfo.fps : 29.97;
        var chkReact = $('chkReactionCutaways');
        var chkHi = $('chkHighlightMarkers');
        return {
            fps: fps,
            thresholdDb: parseFloat($('sliderThreshold').value),
            minHoldSec: parseFloat($('sliderMinHold').value),
            maxMonologueSec: parseFloat($('sliderMaxMonologue').value),
            wideBreatherDuration: parseFloat($('sliderWideBreather').value),
            reactionDelayFrames: parseInt($('sliderReactionDelay').value, 10),
            switchConfirmSec: 1.3,
            openingWideSec: 4.0,
            overlapWideSec: 1.5,
            pauseWideSec: 2.2,
            dominanceMarginDb: 2.5,
            enableReactionCutaways: chkReact ? chkReact.checked : true,
            enableHighlightMarkers: chkHi ? chkHi.checked : true
        };
    }

    /* ---------------- Dynamic V1-V8 Camera Cards Grid ---------------- */

    function getAudioOptions(includeNone) {
        var opts = [];
        if (includeNone) {
            opts.push({ value: -1, label: 'None' });
        }
        var count = (activeSeqInfo && activeSeqInfo.audioTracks && activeSeqInfo.audioTracks.length > 0)
            ? Math.max(activeSeqInfo.audioTracks.length, 4)
            : 8;
        for (var i = 0; i < count; i++) {
            var clipHint = '';
            if (activeSeqInfo && activeSeqInfo.audioTracks && activeSeqInfo.audioTracks[i]) {
                clipHint = ' (' + activeSeqInfo.audioTracks[i].clipCount + ')';
            }
            opts.push({ value: i, label: 'A' + (i + 1) + clipHint });
        }
        return opts;
    }

    function getVideoOptions() {
        var mode = getWorkflowMode();
        var opts = [];

        if (mode === 'nested_multicam') {
            // Ordered highest-to-lowest (Angle N down to Angle 1) to match nested V[N]..V1 stack
            var angleCount = Math.min(MAX_CAMERAS, Math.max(4, settings.speakers.length + 1));
            for (var a = angleCount - 1; a >= 0; a--) {
                opts.push({ value: a, label: 'Angle ' + (a + 1) + ' (V' + (a + 1) + ')' });
            }
            return opts;
        }

        // Stacked Tracks: ordered highest-to-lowest (V[N] down to V1) matching Premiere timeline stack
        var trackCount = MAX_CAMERAS;
        if (activeSeqInfo && activeSeqInfo.videoTracks && activeSeqInfo.videoTracks.length > 0) {
            trackCount = Math.max(activeSeqInfo.videoTracks.length, Math.min(MAX_CAMERAS, settings.speakers.length + 1));
        }
        for (var v = trackCount - 1; v >= 0; v--) {
            opts.push({ value: v, label: 'V' + (v + 1) });
        }
        return opts;
    }

    function populateNestedTrackDropdown() {
        var sel = $('selectNestedVideoTrack');
        var wrap = $('nestedTrackWrap');
        var mode = getWorkflowMode();
        if (wrap) wrap.classList.toggle('hidden', mode !== 'nested_multicam');
        if (!sel) return;

        var count = (activeSeqInfo && activeSeqInfo.videoTracks && activeSeqInfo.videoTracks.length > 0)
            ? activeSeqInfo.videoTracks.length
            : 4;
        sel.innerHTML = '';
        // Ordered highest-to-lowest (V[N] down to V1) matching Premiere timeline stack
        for (var i = count - 1; i >= 0; i--) {
            var opt = document.createElement('option');
            opt.value = String(i);
            var tag = (activeSeqInfo && activeSeqInfo.videoTracks[i] && activeSeqInfo.videoTracks[i].hasMulticam) ? ' ★' : '';
            opt.textContent = 'V' + (i + 1) + tag;
            sel.appendChild(opt);
        }
        if (sel.querySelector('option[value="' + settings.nestedVideoTrack + '"]')) {
            sel.value = String(settings.nestedVideoTrack);
        } else {
            sel.value = '0';
        }
    }

    function createSelectEl(options, selectedVal, onChange) {
        var sel = document.createElement('select');
        sel.className = 'select-input';
        for (var i = 0; i < options.length; i++) {
            var opt = document.createElement('option');
            opt.value = String(options[i].value);
            opt.textContent = options[i].label;
            sel.appendChild(opt);
        }
        if (sel.querySelector('option[value="' + selectedVal + '"]')) {
            sel.value = String(selectedVal);
        }
        sel.addEventListener('change', function () {
            onChange(parseInt(sel.value, 10));
        });
        return sel;
    }

    function renderCameraCards() {
        var grid = $('cameraCardsGrid');
        if (!grid) return;
        grid.innerHTML = '';

        var speakerAudioOpts = getAudioOptions(false);
        var wideAudioOpts = getAudioOptions(true);
        var videoOpts = getVideoOptions();

        // Render Speaker cards
        settings.speakers.forEach(function (spk, idx) {
            var color = SPEAKER_COLORS[idx % SPEAKER_COLORS.length];
            var card = document.createElement('div');
            card.className = 'cam-card';

            var top = document.createElement('div');
            top.className = 'cam-card-top';

            var dot = document.createElement('span');
            dot.className = 'role-dot';
            dot.style.background = color;
            top.appendChild(dot);

            var titleInput = document.createElement('input');
            titleInput.type = 'text';
            titleInput.className = 'role-title-input';
            titleInput.value = spk.name;
            titleInput.maxLength = 22;
            titleInput.title = 'Click to rename speaker';
            titleInput.addEventListener('input', function () {
                spk.name = titleInput.value.trim() || ('Speaker ' + (idx + 1));
                saveSettings();
                renderLegend();
            });
            top.appendChild(titleInput);

            if (settings.speakers.length > 1) {
                var rmBtn = document.createElement('button');
                rmBtn.className = 'btn-remove-cam';
                rmBtn.innerHTML = '&times;';
                rmBtn.title = 'Remove speaker camera';
                rmBtn.addEventListener('click', function () {
                    settings.speakers.splice(idx, 1);
                    saveSettings();
                    renderCameraCards();
                });
                top.appendChild(rmBtn);
            }

            card.appendChild(top);

            var selectsRow = document.createElement('div');
            selectsRow.className = 'cam-selects-row';

            var audioCol = document.createElement('div');
            audioCol.className = 'select-col';
            var aLbl = document.createElement('span');
            aLbl.className = 'mini-label';
            aLbl.textContent = 'Audio';
            audioCol.appendChild(aLbl);
            audioCol.appendChild(createSelectEl(speakerAudioOpts, spk.audioIndex, function (val) {
                spk.audioIndex = val;
                saveSettings();
                validateMappingConflicts();
            }));

            var videoCol = document.createElement('div');
            videoCol.className = 'select-col';
            var vLbl = document.createElement('span');
            vLbl.className = 'mini-label';
            vLbl.textContent = (getWorkflowMode() === 'nested_multicam') ? 'Angle' : 'Video';
            videoCol.appendChild(vLbl);
            videoCol.appendChild(createSelectEl(videoOpts, spk.videoIndex, function (val) {
                spk.videoIndex = val;
                saveSettings();
                validateMappingConflicts();
                renderLegend();
            }));

            selectsRow.appendChild(audioCol);
            selectsRow.appendChild(videoCol);
            card.appendChild(selectsRow);
            grid.appendChild(card);
        });

        // Render Wide Shot (Master / Auto) card
        var wide = settings.wideCamera;
        var wideCard = document.createElement('div');
        wideCard.className = 'cam-card wide-card';

        var wTop = document.createElement('div');
        wTop.className = 'cam-card-top';

        var wDot = document.createElement('span');
        wDot.className = 'role-dot';
        wDot.style.background = WIDE_COLOR;
        wTop.appendChild(wDot);

        var wTitle = document.createElement('input');
        wTitle.type = 'text';
        wTitle.className = 'role-title-input';
        wTitle.value = wide.name;
        wTitle.maxLength = 22;
        wTitle.addEventListener('input', function () {
            wide.name = wTitle.value.trim() || 'Wide Shot';
            saveSettings();
            renderLegend();
        });
        wTop.appendChild(wTitle);

        var autoPill = document.createElement('span');
        autoPill.className = 'auto-pill';
        autoPill.textContent = 'Auto';
        wTop.appendChild(autoPill);
        wideCard.appendChild(wTop);

        var wSelects = document.createElement('div');
        wSelects.className = 'cam-selects-row';

        var wAudioCol = document.createElement('div');
        wAudioCol.className = 'select-col';
        var waLbl = document.createElement('span');
        waLbl.className = 'mini-label';
        waLbl.textContent = 'Audio';
        wAudioCol.appendChild(waLbl);
        wAudioCol.appendChild(createSelectEl(wideAudioOpts, wide.audioIndex, function (val) {
            wide.audioIndex = val;
            saveSettings();
        }));

        var wVideoCol = document.createElement('div');
        wVideoCol.className = 'select-col';
        var wvLbl = document.createElement('span');
        wvLbl.className = 'mini-label';
        wvLbl.textContent = (getWorkflowMode() === 'nested_multicam') ? 'Angle' : 'Video';
        wVideoCol.appendChild(wvLbl);
        wVideoCol.appendChild(createSelectEl(videoOpts, wide.videoIndex, function (val) {
            wide.videoIndex = val;
            saveSettings();
            validateMappingConflicts();
            renderLegend();
        }));

        wSelects.appendChild(wAudioCol);
        wSelects.appendChild(wVideoCol);
        wideCard.appendChild(wSelects);
        grid.appendChild(wideCard);

        // Update + Add Camera button state
        var addBtn = $('btnAddCamera');
        if (addBtn) {
            var totalCams = settings.speakers.length + 1;
            addBtn.disabled = (totalCams >= MAX_CAMERAS);
            addBtn.textContent = (totalCams >= MAX_CAMERAS) ? 'Max 8 Cams' : '+ Add Camera';
        }

        validateMappingConflicts();
        renderLegend();
    }

    function handleAddCamera() {
        var totalCams = settings.speakers.length + 1;
        if (totalCams >= MAX_CAMERAS) return;

        var usedVideo = {};
        var usedAudio = {};
        settings.speakers.forEach(function (s) {
            usedVideo[s.videoIndex] = true;
            usedAudio[s.audioIndex] = true;
        });
        usedVideo[settings.wideCamera.videoIndex] = true;

        var nextVideo = 0;
        while (usedVideo[nextVideo] && nextVideo < MAX_CAMERAS - 1) nextVideo++;
        var nextAudio = 0;
        while (usedAudio[nextAudio] && nextAudio < MAX_CAMERAS - 1) nextAudio++;

        var spkNum = settings.speakers.length + 1;
        settings.speakers.push({
            id: 'spk_' + Date.now(),
            name: 'Speaker ' + spkNum,
            audioIndex: nextAudio,
            videoIndex: nextVideo
        });

        saveSettings();
        renderCameraCards();
    }

    function validateMappingConflicts() {
        var warnEl = $('mappingWarning');
        if (!warnEl) return true;

        var byVideo = {};
        var allCards = settings.speakers.concat([settings.wideCamera]);
        allCards.forEach(function (c) {
            var key = 'V' + (c.videoIndex + 1);
            if (!byVideo[key]) byVideo[key] = [];
            byVideo[key].push(c.name);
        });

        var conflicts = [];
        Object.keys(byVideo).forEach(function (vKey) {
            if (byVideo[vKey].length > 1) {
                conflicts.push(vKey + ' (' + byVideo[vKey].join(' & ') + ')');
            }
        });

        if (conflicts.length > 0) {
            warnEl.textContent = 'Duplicate video assignment: ' + conflicts.join(', ') + '. Assign a unique V1–V8 to each card.';
            warnEl.classList.remove('hidden');
            return false;
        }

        warnEl.classList.add('hidden');
        return true;
    }

    function renderLegend() {
        var leg = $('timelineLegend');
        if (!leg) return;
        leg.innerHTML = '';

        settings.speakers.forEach(function (spk, idx) {
            var color = SPEAKER_COLORS[idx % SPEAKER_COLORS.length];
            var item = document.createElement('span');
            item.className = 'legend-item';
            item.innerHTML = '<i class="legend-dot" style="background:' + color + '"></i>V' + (spk.videoIndex + 1) + ' ' + spk.name;
            leg.appendChild(item);
        });

        var wItem = document.createElement('span');
        wItem.className = 'legend-item';
        wItem.innerHTML = '<i class="legend-dot" style="background:' + WIDE_COLOR + '"></i>V' + (settings.wideCamera.videoIndex + 1) + ' ' + settings.wideCamera.name;
        leg.appendChild(wItem);
    }

    /* ---------------- Stats & Timeline Preview ---------------- */

    function updateStatsDisplay(plan) {
        if (!plan || !plan.stats) {
            $('statCuts').textContent = '--';
            $('statAvgShot').textContent = '--';
            $('statWidePct').textContent = '--';
            renderTimelineBar(null);
            return;
        }
        $('statCuts').textContent = String(plan.stats.totalCuts);
        $('statAvgShot').textContent = plan.stats.avgShotSec.toFixed(1) + 's';
        $('statWidePct').textContent = plan.stats.widePct + '%';
        renderTimelineBar(plan);
    }

    function renderTimelineBar(plan) {
        var bar = $('timelinePreviewBar');
        if (!bar) return;
        bar.innerHTML = '';
        if (!plan || !plan.segments || plan.segments.length === 0) {
            bar.classList.add('empty');
            return;
        }
        bar.classList.remove('empty');
        var total = Math.max(0.1, plan.stats.durationSec);
        var frag = document.createDocumentFragment();

        for (var i = 0; i < plan.segments.length; i++) {
            var seg = plan.segments[i];
            var widthPct = (seg.durationSec / total) * 100;
            if (widthPct < 0.15) continue;
            var el = document.createElement('div');
            el.className = 'tl-seg';
            el.style.width = widthPct + '%';
            el.style.background = seg.color;
            el.title = 'V' + (seg.videoIndex + 1) + ' ' + seg.name + ' (' + formatDuration(seg.startSec) + ' - ' + formatDuration(seg.endSec) + ') • ' + seg.reason;
            frag.appendChild(el);
        }
        bar.appendChild(frag);
    }

    function buildSpeakerObjectsFromCache() {
        var speakerObjs = [];
        for (var i = 0; i < settings.speakers.length; i++) {
            var spk = settings.speakers[i];
            var entry = cachedAudioBins[spk.audioIndex];
            if (!entry || !entry.bins) return null;
            speakerObjs.push({
                id: spk.id,
                name: spk.name,
                videoIndex: spk.videoIndex,
                color: SPEAKER_COLORS[i % SPEAKER_COLORS.length],
                bins: entry.bins,
                speechProbBins: entry.speechProbBins
            });
        }
        return speakerObjs;
    }

    function recalculatePreviewIfCached() {
        if (!activeSeqInfo || cachedSeqId !== activeSeqInfo.sequenceID) return;
        var speakerObjs = buildSpeakerObjectsFromCache();
        if (!speakerObjs) return;
        var wideObj = {
            id: settings.wideCamera.id,
            name: settings.wideCamera.name,
            videoIndex: settings.wideCamera.videoIndex,
            color: WIDE_COLOR
        };
        lastPlan = computeMultiSpeakerCuts(speakerObjs, wideObj, getUiConfig());
        updateStatsDisplay(lastPlan);
    }

    /* ---------------- Sequence Refresh & Cut Execution ---------------- */

    async function refreshSequence() {
        var badge = $('seqStatusBadge');
        var nameEl = $('seqNameText');
        var metaEl = $('seqMetaText');

        try {
            var info = await evalHost('getSequenceInfo()');
            if (!info || !info.ok) {
                activeSeqInfo = null;
                badge.className = 'status-dot offline';
                nameEl.textContent = 'No Sequence';
                metaEl.textContent = '';
                populateNestedTrackDropdown();
                renderCameraCards();
                return;
            }

            activeSeqInfo = info;
            badge.className = 'status-dot online';
            nameEl.textContent = info.sequenceName;
            metaEl.textContent = formatDuration(info.durationSec) + ' • ' + info.fps + 'fps';

            populateNestedTrackDropdown();
            renderCameraCards();

            logStatus('Connected to "' + info.sequenceName + '" (' + info.videoTracks.length + 'V / ' + info.audioTracks.length + 'A).', 'success');
        } catch (err) {
            activeSeqInfo = null;
            badge.className = 'status-dot offline';
            nameEl.textContent = 'Premiere Offline';
            metaEl.textContent = '';
            populateNestedTrackDropdown();
            renderCameraCards();
            logStatus(err.message, 'warn');
        }
    }

    async function runAudioAnalysis() {
        await refreshSequence();
        if (!activeSeqInfo) {
            throw new Error('Open a sequence in Premiere first.');
        }

        cachedAudioBins = {};
        cachedSeqId = activeSeqInfo.sequenceID;

        var uniqueAudioIndices = [];
        settings.speakers.forEach(function (s) {
            if (uniqueAudioIndices.indexOf(s.audioIndex) === -1) {
                uniqueAudioIndices.push(s.audioIndex);
            }
        });

        var hostAppPath = csInterface ? csInterface.getSystemPath(SystemPath.HOST_APPLICATION) : '';
        var ffmpegBin = resolveFfmpegPath(hostAppPath);
        logStatus(
            '[Offline AI VAD] Engine: ' + (sileroVadModule ? 'Silero Neural VAD + Spectral AI' : 'Spectral Speech-Formant AI (300-3400Hz + ZCR)'),
            'info'
        );

        for (var u = 0; u < uniqueAudioIndices.length; u++) {
            var aIdx = uniqueAudioIndices[u];
            var trackInfo = activeSeqInfo.audioTracks[aIdx];
            var basePct = 10 + Math.round((u / uniqueAudioIndices.length) * 72);
            var spanPct = Math.round(72 / uniqueAudioIndices.length);

            setProgress(basePct, 'AI-analyzing Audio A' + (aIdx + 1) + '...');
            logStatus('Analyzing audio track A' + (aIdx + 1) + '...', 'info');

            var res = await analyzeAudioTrack(trackInfo, activeSeqInfo.durationSec, function (p, msg) {
                setProgress(basePct + Math.round(p * spanPct), msg);
            }, ffmpegBin);

            if (res.hasAudio) {
                if (res.gainBoostDb > 0) {
                    logStatus('[Auto-Gain] A' + (aIdx + 1) + ' raw peak ' + res.peak95Db.toFixed(1) + ' dB -> normalized +' + res.gainBoostDb.toFixed(1) + ' dB | AI speech prob: ' + res.avgSpeechProb, 'success');
                } else {
                    logStatus('[Audio AI] A' + (aIdx + 1) + ' peak ' + res.peak95Db.toFixed(1) + ' dB | AI speech prob: ' + res.avgSpeechProb, 'info');
                }
            } else {
                logStatus('[Audio] A' + (aIdx + 1) + ' decoded as silence (check clip path / ffmpeg: ' + ffmpegBin + ')', 'warn');
            }

            res.warnings.forEach(function (w) { logStatus(w, 'warn'); });
            cachedAudioBins[aIdx] = { bins: res.bins, speechProbBins: res.speechProbBins };
        }

        var speakerObjs = buildSpeakerObjectsFromCache();
        var wideObj = {
            id: settings.wideCamera.id,
            name: settings.wideCamera.name,
            videoIndex: settings.wideCamera.videoIndex,
            color: WIDE_COLOR
        };

        setProgress(86, 'Computing ' + (settings.speakers.length + 1) + '-camera Offline AI pacing...');
        lastPlan = computeMultiSpeakerCuts(speakerObjs, wideObj, getUiConfig());
        updateStatsDisplay(lastPlan);

        // Log detailed per-speaker audio diagnostics
        if (lastPlan.stats.diagnostics && lastPlan.stats.diagnostics.length > 0) {
            var diagParts = lastPlan.stats.diagnostics.map(function (d, idx) {
                var aTrackNum = settings.speakers[idx] ? (settings.speakers[idx].audioIndex + 1) : (idx + 1);
                return d.name + ' (A' + aTrackNum + '): peak ' + d.peakDb.toFixed(1) +
                    ' dB, active frames ' + d.activePct + '%, speech pass ' + d.speechPassPct + '%';
            });
            logStatus('[Audio Diag] ' + diagParts.join(' | '), 'info');
        }

        if (lastPlan.stats.vadBypassed) {
            logStatus('[AI VAD] Auto-bypassed (using normalized RMS loudness)', 'warn');
        }

        logStatus(
            'AI Analysis complete: ' + lastPlan.stats.totalCuts + ' cuts | Avg shot ' +
            lastPlan.stats.avgShotSec + 's | Wide ' + lastPlan.stats.widePct + '% | Rejected ' +
            lastPlan.stats.rejectedNoiseFrames + ' noise frames.',
            'success'
        );

        return lastPlan;
    }

    async function handlePreviewOnly() {
        if (isBusy) return;
        setBusy(true);
        try {
            await runAudioAnalysis();
            setProgress(100, 'Preview ready — adjust sliders to fine-tune.');
        } catch (err) {
            logStatus('Error: ' + err.message, 'error');
            setProgress(0, 'Idle');
        } finally {
            setBusy(false);
        }
    }

    async function handleAnalyzeAndCut() {
        if (isBusy) return;
        if (!validateMappingConflicts()) {
            logStatus('Resolve duplicate V1–V8 assignments before cutting.', 'warn');
            return;
        }

        setBusy(true);
        try {
            var plan = await runAudioAnalysis();
            var mode = getWorkflowMode();

            var mappedCuts = plan.cuts.map(function (c) {
                if (mode === 'nested_multicam') {
                    return {
                        timeSec: c.timeSec,
                        cameraIndex: c.cameraIndex, // V1->1, V2->2, ..., V8->8
                        role: c.name
                    };
                }
                return {
                    timeSec: c.timeSec,
                    videoTrackIndex: c.videoIndex, // V1->0, V2->1, ..., V8->7
                    role: c.name
                };
            });

            var managedVideoTracks = settings.speakers.map(function (s) { return s.videoIndex; });
            managedVideoTracks.push(settings.wideCamera.videoIndex);

            var hostOptions = {
                mode: mode,
                targetVideoTrackIndex: parseInt($('selectNestedVideoTrack').value, 10) || 0,
                managedVideoTracks: managedVideoTracks
            };

            setProgress(92, 'Applying ' + plan.stats.totalCuts + ' cuts in Premiere...');
            logStatus('Applying cuts (' + (mode === 'stacked_tracks' ? 'Stacked Tracks' : 'Nested Multi-Cam') + ')...', 'info');

            var scriptCall = 'applyMultiCamCuts(' +
                JSON.stringify(JSON.stringify(mappedCuts)) + ', ' +
                JSON.stringify(JSON.stringify(hostOptions)) + ')';

            var result = await evalHost(scriptCall);
            if (!result || !result.ok) {
                throw new Error((result && result.error) ? result.error : 'Premiere failed to apply cuts.');
            }

            if (result.warnings && result.warnings.length > 0) {
                result.warnings.forEach(function (w) { logStatus(w, 'warn'); });
            }

            var beforeC = (result.clipsBefore !== undefined) ? result.clipsBefore : (result.before !== undefined ? result.before : 0);
            var afterC = (result.clipsAfter !== undefined) ? result.clipsAfter : (result.after !== undefined ? result.after : 0);
            var splitM = result.splitMethod || result.method || 'QE Ticks';

            setProgress(100, 'Done! Clips: ' + beforeC + ' -> ' + afterC);
            logStatus(
                '[Cut Engine] Clips before: ' + beforeC + ' -> after: ' + afterC +
                ' (method: ' + splitM + ')',
                (afterC > beforeC) ? 'success' : 'warn'
            );

            if (mode === 'nested_multicam') {
                var methodLabel = result.switchMethod || 'markers/fallback';
                logStatus(
                    'Angles switched: ' + (result.directSwitchCount || 0) + '/' + result.segmentsUpdated +
                    ' (method: ' + methodLabel + '). Press Ctrl+Z to undo.',
                    (result.directSwitchCount > 0) ? 'success' : 'warn'
                );
            } else {
                logStatus(
                    'Stacked Tracks updated: ' + result.segmentsUpdated + ' segments. Press Ctrl+Z to undo.',
                    'success'
                );
            }

            // Create Highlight Sequence Markers if enabled
            if (plan.highlights && plan.highlights.length > 0 && $('chkHighlightMarkers') && $('chkHighlightMarkers').checked) {
                try {
                    var mkCall = 'createHighlightMarkers(' + JSON.stringify(JSON.stringify(plan.highlights)) + ')';
                    var mkRes = await evalHost(mkCall);
                    if (mkRes && mkRes.ok) {
                        logStatus('[Highlights] Created ' + mkRes.count + ' sequence markers for top conversational peaks.', 'success');
                    }
                } catch (mkErr) {
                    logStatus('[Highlights] Marker creation skipped: ' + mkErr.message, 'warn');
                }
            }
        } catch (err) {
            logStatus('Error: ' + err.message, 'error');
            setProgress(0, 'Idle');
        } finally {
            setBusy(false);
        }
    }

    /* ---------------- GitHub Over-The-Air (OTA) Auto-Updater ---------------- */

    async function checkForOtaUpdate(manual) {
        var manifestUrl = (localVersionMeta && localVersionMeta.manifestUrl) ? localVersionMeta.manifestUrl : DEFAULT_MANIFEST_URL;
        var cacheBustUrl = manifestUrl + (manifestUrl.indexOf('?') >= 0 ? '&' : '?') + 't=' + Date.now();

        try {
            if (manual) logStatus('Checking GitHub for PodCut AI updates...', 'info');
            var text = await httpsGetText(cacheBustUrl, 6000);
            var remote = JSON.parse(text);

            if (remote && remote.version && isNewerVersion(remote.version, localVersionMeta.version)) {
                pendingRemoteUpdate = remote;
                $('updateTitle').textContent = 'Update v' + remote.version + ' Available';
                $('updateNotes').textContent = remote.notes || 'New improvements ready to install.';
                $('updateBanner').classList.remove('hidden');
                logStatus('Update v' + remote.version + ' found on GitHub!', 'success');
            } else if (manual) {
                logStatus('PodCut AI v' + localVersionMeta.version + ' is up to date.', 'success');
            }
        } catch (err) {
            if (manual) {
                logStatus('Update check skipped (offline or GitHub repo not published yet).', 'warn');
            }
        }
    }

    async function installOtaUpdate() {
        if (!pendingRemoteUpdate || !fs || !path) {
            if (pendingRemoteUpdate && pendingRemoteUpdate.downloadUrl && csInterface) {
                csInterface.openURLInDefaultBrowser(pendingRemoteUpdate.downloadUrl);
            }
            return;
        }

        var btn = $('btnInstallOta');
        btn.disabled = true;
        btn.textContent = 'Updating...';

        try {
            var extRoot = getExtensionRootDir();
            if (!extRoot || !fs.existsSync(extRoot)) {
                throw new Error('Could not locate extension install directory.');
            }

            var files = Array.isArray(pendingRemoteUpdate.files) ? pendingRemoteUpdate.files.slice() : [];
            if (files.indexOf('version.json') === -1) files.push('version.json');

            var downloaded = [];
            for (var i = 0; i < files.length; i++) {
                var relPath = files[i].replace(/^\/+/, '');
                var url = GITHUB_RAW_BASE + relPath + '?t=' + Date.now();
                logStatus('Downloading ' + relPath + '...', 'info');
                var content = await httpsGetText(url, 10000);
                if (!content || content.length < 10) {
                    throw new Error('Downloaded file was empty: ' + relPath);
                }
                downloaded.push({ relPath: relPath, content: content });
            }

            for (var j = 0; j < downloaded.length; j++) {
                var targetPath = path.join(extRoot, downloaded[j].relPath);
                var targetDir = path.dirname(targetPath);
                if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
                fs.writeFileSync(targetPath, downloaded[j].content, 'utf8');
            }

            logStatus('Updated to v' + pendingRemoteUpdate.version + '! Reloading panel...', 'success');
            setTimeout(function () { window.location.reload(); }, 900);
        } catch (err) {
            logStatus('OTA update failed: ' + err.message, 'error');
            btn.disabled = false;
            btn.textContent = 'Retry';
        }
    }

    /* ---------------- Initialization ---------------- */

    function applyPacingPreset(presetKey) {
        var preset = PACING_PRESETS[presetKey];
        if (!preset) return;

        settings.activePreset = presetKey;
        settings.minHoldSec = preset.minHoldSec;
        settings.maxMonologueSec = preset.maxMonologueSec;
        settings.wideBreatherSec = preset.wideBreatherSec;
        settings.reactionDelayFrames = preset.reactionDelayFrames;

        $('sliderMinHold').value = preset.minHoldSec;
        $('valMinHold').textContent = parseFloat(preset.minHoldSec).toFixed(1) + 's';
        $('sliderMaxMonologue').value = preset.maxMonologueSec;
        $('valMaxMonologue').textContent = parseFloat(preset.maxMonologueSec).toFixed(1) + 's';
        $('sliderWideBreather').value = preset.wideBreatherSec;
        $('valWideBreather').textContent = parseFloat(preset.wideBreatherSec).toFixed(1) + 's';
        $('sliderReactionDelay').value = preset.reactionDelayFrames;
        $('valReactionDelay').textContent = preset.reactionDelayFrames + 'f';

        updatePresetPillState(presetKey);
        saveSettings();
        recalculatePreviewIfCached();
    }

    function updatePresetPillState(activeKey) {
        var pills = document.querySelectorAll('.preset-pill');
        for (var i = 0; i < pills.length; i++) {
            pills[i].classList.toggle('active', pills[i].getAttribute('data-preset') === activeKey);
        }
    }

    function bindSlider(sliderId, badgeId, settingKey, formatter) {
        var slider = $(sliderId);
        var badge = $(badgeId);
        if (!slider || !badge) return;
        if (settings[settingKey] !== undefined) {
            slider.value = String(settings[settingKey]);
        }
        var update = function () {
            badge.textContent = formatter(slider.value);
            settings[settingKey] = slider.value;
            settings.activePreset = 'custom';
            updatePresetPillState('custom');
            saveSettings();
            recalculatePreviewIfCached();
        };
        slider.addEventListener('input', update);
        badge.textContent = formatter(slider.value);
    }

    function initUI() {
        readLocalVersionMeta();

        if (settings.workflowMode === 'stacked_tracks') {
            $('modeStacked').checked = true;
        } else {
            $('modeNested').checked = true;
        }

        bindSlider('sliderThreshold', 'valThreshold', 'thresholdDb', function (v) { return v + ' dB'; });
        bindSlider('sliderMinHold', 'valMinHold', 'minHoldSec', function (v) { return parseFloat(v).toFixed(1) + 's'; });
        bindSlider('sliderMaxMonologue', 'valMaxMonologue', 'maxMonologueSec', function (v) { return parseFloat(v).toFixed(1) + 's'; });
        bindSlider('sliderWideBreather', 'valWideBreather', 'wideBreatherSec', function (v) { return parseFloat(v).toFixed(1) + 's'; });
        bindSlider('sliderReactionDelay', 'valReactionDelay', 'reactionDelayFrames', function (v) { return v + 'f'; });

        // Preset buttons
        var presetBtns = document.querySelectorAll('.preset-pill');
        for (var p = 0; p < presetBtns.length; p++) {
            (function (btn) {
                btn.addEventListener('click', function () {
                    applyPacingPreset(btn.getAttribute('data-preset'));
                });
            })(presetBtns[p]);
        }
        updatePresetPillState(settings.activePreset || 'broadcast');

        // Intelligence toggles
        var chkReact = $('chkReactionCutaways');
        var chkHi = $('chkHighlightMarkers');
        if (chkReact) {
            chkReact.checked = (settings.enableReactionCutaways !== false);
            chkReact.addEventListener('change', function () {
                settings.enableReactionCutaways = chkReact.checked;
                saveSettings();
                recalculatePreviewIfCached();
            });
        }
        if (chkHi) {
            chkHi.checked = (settings.enableHighlightMarkers !== false);
            chkHi.addEventListener('change', function () {
                settings.enableHighlightMarkers = chkHi.checked;
                saveSettings();
                recalculatePreviewIfCached();
            });
        }

        $('modeNested').addEventListener('change', function () {
            settings.workflowMode = 'nested_multicam';
            saveSettings();
            populateNestedTrackDropdown();
            renderCameraCards();
        });
        $('modeStacked').addEventListener('change', function () {
            settings.workflowMode = 'stacked_tracks';
            saveSettings();
            populateNestedTrackDropdown();
            renderCameraCards();
        });
        $('selectNestedVideoTrack').addEventListener('change', function () {
            settings.nestedVideoTrack = $('selectNestedVideoTrack').value;
            saveSettings();
        });

        $('btnAddCamera').addEventListener('click', handleAddCamera);
        $('btnRefresh').addEventListener('click', refreshSequence);
        $('btnPreviewOnly').addEventListener('click', handlePreviewOnly);
        $('btnAnalyzeCut').addEventListener('click', handleAnalyzeAndCut);
        $('btnCheckUpdate').addEventListener('click', function () { checkForOtaUpdate(true); });
        $('btnInstallOta').addEventListener('click', installOtaUpdate);
        $('btnDismissUpdate').addEventListener('click', function () {
            $('updateBanner').classList.add('hidden');
        });

        renderCameraCards();
        logStatus('PodCut AI v' + localVersionMeta.version + ' ready.', 'info');
        reloadHostScript().then(function () {
            refreshSequence();
        });

        setTimeout(function () { checkForOtaUpdate(false); }, 1500);
    }

    document.addEventListener('DOMContentLoaded', initUI);
})(typeof window !== 'undefined' ? window : global);
