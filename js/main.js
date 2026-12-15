/**
 * PodCut AI v1.0.3 — Multi-Speaker (1-8 Cameras) Audio Analyzer with Auto-Gain,
 * Robust FFmpeg Discovery, Broadcast Pacing Engine & GitHub OTA Updater.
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
    var MAX_CAMERAS = 8;
    var FREE_EDITION = true;
    var STORAGE_KEY = 'podcut_ai_settings_v2';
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

    function analyzeWavClipStreaming(filePath, clip, timelineBins) {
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
                        sumSq += mono * mono;
                        sampleCount++;
                    }

                    var db = rmsToDb(Math.sqrt(sumSq / Math.max(1, sampleCount)));
                    var timelineSec = clip.startSec + (localBinIdx * BIN_SEC);
                    var targetBin = Math.floor(timelineSec / BIN_SEC);
                    if (targetBin >= 0 && targetBin < timelineBins.length) {
                        if (db > timelineBins[targetBin]) {
                            timelineBins[targetBin] = db;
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

    function analyzeClipWithFfmpeg(filePath, clip, timelineBins, ffmpegBin) {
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
                        sumSq += sample * sample;
                    }
                    var db = rmsToDb(Math.sqrt(sumSq / samplesPerBin));
                    var timelineSec = clip.startSec + (localBinIdx * BIN_SEC);
                    var targetBin = Math.floor(timelineSec / BIN_SEC);
                    if (targetBin >= 0 && targetBin < timelineBins.length) {
                        if (db > timelineBins[targetBin]) {
                            timelineBins[targetBin] = db;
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

    async function analyzeClipWithWebAudio(filePath, clip, timelineBins) {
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
                    sumSq += mono * mono;
                }

                var db = rmsToDb(Math.sqrt(sumSq / Math.max(1, count)));
                var timelineSec = clip.startSec + (localBinIdx * BIN_SEC);
                var targetBin = Math.floor(timelineSec / BIN_SEC);
                if (targetBin >= 0 && targetBin < timelineBins.length) {
                    if (db > timelineBins[targetBin]) {
                        timelineBins[targetBin] = db;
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
        timelineBins.fill(SILENCE_DB);

        if (!trackInfo || !trackInfo.clips || trackInfo.clips.length === 0) {
            return { bins: timelineBins, clipsAnalyzed: 0, warnings: ['Track has no audio clips.'], peak95Db: SILENCE_DB, gainBoostDb: 0 };
        }

        var warnings = [];
        var clipsAnalyzed = 0;
        var clips = trackInfo.clips;

        for (var i = 0; i < clips.length; i++) {
            var clip = clips[i];
            if (clip.disabled) continue;

            if (onProgress) {
                onProgress(i / clips.length, 'Reading ' + (clip.name || ('clip ' + (i + 1))) + '...');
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
                    handled = analyzeWavClipStreaming(clip.mediaPath, clip, timelineBins);
                } catch (wavErr) {
                    lastErrMsg = wavErr.message;
                    handled = false;
                }
            }

            if (!handled) {
                try {
                    await analyzeClipWithFfmpeg(clip.mediaPath, clip, timelineBins, ffmpegBin);
                    handled = true;
                } catch (ffErr) {
                    lastErrMsg = ffErr.message;
                    try {
                        await analyzeClipWithWebAudio(clip.mediaPath, clip, timelineBins);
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
        return {
            bins: norm.bins,
            clipsAnalyzed: clipsAnalyzed,
            warnings: warnings,
            peak95Db: norm.peak95Db,
            gainBoostDb: norm.gainBoostDb,
            hasAudio: norm.hasAudio
        };
    }

    /* ========================================================================
     * 2. Multi-Speaker Broadcast Interview Pacing Engine (2 to 8+ Cameras)
     * ======================================================================== */

    function snapToFrame(timeSec, fps) {
        var safeFps = (fps && fps > 0) ? fps : 29.97;
        return Math.round(timeSec * safeFps) / safeFps;
    }

    /**
     * Multi-speaker broadcast pacing engine.
     * @param {Array<{id:string, name:string, videoIndex:number, color:string, bins:Float32Array}>} speakers
     * @param {{id:string, name:string, videoIndex:number, color:string}} wideCamera
     * @param {Object} userConfig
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
            dominanceMarginDb: 3.5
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
                stats: { durationSec: 0, totalCuts: 0, totalSegments: 0, avgShotSec: 0, widePct: 0 }
            };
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
        var monologueStartTime = 0.0;

        var hang = new Int8Array(numSpeakers);
        var streaks = new Float32Array(numSpeakers);
        var overlapStreak = 0.0;
        var pauseStreak = 0.0;

        function makeCutEntry(timeSec, roleIdx, reason) {
            var isWide = (roleIdx === -1);
            var target = isWide ? wideCamera : speakers[roleIdx];
            return {
                timeSec: timeSec,
                roleIdx: roleIdx,
                isWide: isWide,
                videoIndex: target.videoIndex, // 0-based (0=V1, 1=V2, ..., 7=V8)
                cameraIndex: target.videoIndex + 1, // 1-based for Nested Multi-Cam Angle
                name: target.name,
                color: target.color,
                reason: reason
            };
        }

        var cuts = [makeCutEntry(0.0, -1, 'Opening Wide Shot')];

        function recordCut(cutTimeSec, newRole, reason) {
            if (newRole === currentRole) return;
            var snapped = snapToFrame(
                Math.max(lastCutTime + BIN_SEC, Math.min(durationSec - BIN_SEC, cutTimeSec)),
                cfg.fps
            );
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
            var bestDb = SILENCE_DB;
            var secondDb = SILENCE_DB;

            for (var k = 0; k < numSpeakers; k++) {
                var d = speakers[k].bins[i];
                var raw = d >= cfg.thresholdDb;
                if (raw) {
                    rawActiveCount++;
                    hang[k] = 2; // 200ms syllable hangover
                } else if (hang[k] > 0) {
                    hang[k]--;
                }

                var isActive = raw || hang[k] > 0;
                if (isActive) {
                    activeCount++;
                    if (d > bestDb) {
                        secondDb = bestDb;
                        bestDb = d;
                        bestSpeaker = k;
                    } else if (d > secondDb) {
                        secondDb = d;
                    }
                }
            }

            if (rawActiveCount >= 2) {
                overlapStreak += BIN_SEC;
            } else {
                overlapStreak = 0.0;
            }

            if (activeCount === 0) {
                pauseStreak += BIN_SEC;
            } else {
                pauseStreak = 0.0;
            }

            // Determine dominant speaker (loudest active speaker by margin or sole active speaker)
            var dominantSpeaker = -1;
            if (bestSpeaker >= 0 && (activeCount === 1 || (bestDb - secondDb) >= cfg.dominanceMarginDb)) {
                dominantSpeaker = bestSpeaker;
            }

            for (var m = 0; m < numSpeakers; m++) {
                if (m === dominantSpeaker) {
                    streaks[m] += BIN_SEC;
                } else {
                    streaks[m] = 0.0;
                }
            }

            // Rule 6: Opening Wide Shot (first 4.0s)
            if (inOpeningWide) {
                if (t >= cfg.openingWideSec && bestSpeaker >= 0) {
                    recordCut(t, bestSpeaker, 'First Speaker (' + speakers[bestSpeaker].name + ')');
                    inOpeningWide = false;
                    monologueStartTime = lastCutTime;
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
                    recordCut(t, returnSpeaker, 'Return From Wide Breather');
                    inWideBreather = false;
                    monologueStartTime = lastCutTime;
                }
                continue;
            }

            var timeSinceLastCut = t - lastCutTime;
            var holdSatisfied = timeSinceLastCut >= cfg.minHoldSec;
            var effectivePauseWideSec = (numSpeakers === 1) ? 1.8 : cfg.pauseWideSec;

            // Rule 5: Crosstalk / Laughter (2+ speakers > 1.5s) or All-Silent Pause (> 2.2s, or >= 1.8s in 1-speaker mode) -> Wide Shot
            if (currentRole !== -1 && holdSatisfied) {
                if (overlapStreak > cfg.overlapWideSec) {
                    recordCut(t, -1, 'Laughter / Crosstalk Wide');
                    continue;
                }
                if (pauseStreak >= effectivePauseWideSec) {
                    recordCut(t, -1, numSpeakers === 1 ? 'Speaker Silence -> Wide' : 'Dramatic Pause Wide');
                    continue;
                }
            }

            // Rule 2 & 3: Sustained Dominant Speaker Switch + Natural Reaction Delay
            if (holdSatisfied && dominantSpeaker >= 0 && dominantSpeaker !== currentRole) {
                if (streaks[dominantSpeaker] >= cfg.switchConfirmSec) {
                    var onset = t - streaks[dominantSpeaker];
                    var cutAt = Math.max(lastCutTime + cfg.minHoldSec, onset + reactionDelaySec);
                    recordCut(cutAt, dominantSpeaker, 'Switch -> ' + speakers[dominantSpeaker].name);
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
                    recordCut(t, -1, 'Wide Shot Breather');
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

        var safeTotalDur = Math.max(0.1, durationSec);
        var totalCuts = Math.max(0, cuts.length - 1);
        var avgShotSec = safeTotalDur / Math.max(1, cuts.length);

        return {
            cuts: cuts,
            segments: segments,
            stats: {
                durationSec: durationSec,
                totalCuts: totalCuts,
                totalSegments: cuts.length,
                avgShotSec: Math.round(avgShotSec * 10) / 10,
                widePct: Math.round((wideDur / safeTotalDur) * 100)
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
            normalizeTrackAutoGain: normalizeTrackAutoGain,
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
    var localVersionMeta = { version: '1.0.3', manifestUrl: DEFAULT_MANIFEST_URL };
    var pendingRemoteUpdate = null;

    var DEFAULT_SETTINGS = {
        workflowMode: 'nested_multicam',
        nestedVideoTrack: '0',
        speakers: [
            { id: 'spk_1', name: 'Presenter', audioIndex: 0, videoIndex: 0 },
            { id: 'spk_2', name: 'Guest', audioIndex: 1, videoIndex: 1 }
        ],
        wideCamera: { id: 'wide', name: 'Wide Shot', audioIndex: -1, videoIndex: 2 },
        thresholdDb: '-32',
        minHoldSec: '7.0',
        maxMonologueSec: '16',
        wideBreatherSec: '3.8',
        reactionDelayFrames: '14'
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
            pauseWideSec: 2.2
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
            var bins = cachedAudioBins[spk.audioIndex];
            if (!bins) return null;
            speakerObjs.push({
                id: spk.id,
                name: spk.name,
                videoIndex: spk.videoIndex,
                color: SPEAKER_COLORS[i % SPEAKER_COLORS.length],
                bins: bins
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

        for (var u = 0; u < uniqueAudioIndices.length; u++) {
            var aIdx = uniqueAudioIndices[u];
            var trackInfo = activeSeqInfo.audioTracks[aIdx];
            var basePct = 10 + Math.round((u / uniqueAudioIndices.length) * 72);
            var spanPct = Math.round(72 / uniqueAudioIndices.length);

            setProgress(basePct, 'Analyzing Audio A' + (aIdx + 1) + '...');
            logStatus('Analyzing audio track A' + (aIdx + 1) + '...', 'info');

            var res = await analyzeAudioTrack(trackInfo, activeSeqInfo.durationSec, function (p, msg) {
                setProgress(basePct + Math.round(p * spanPct), msg);
            }, ffmpegBin);

            if (res.hasAudio) {
                if (res.gainBoostDb > 0) {
                    logStatus('[Auto-Gain] A' + (aIdx + 1) + ' raw peak ' + res.peak95Db.toFixed(1) + ' dB -> normalized +' + res.gainBoostDb.toFixed(1) + ' dB', 'success');
                } else {
                    logStatus('[Audio] A' + (aIdx + 1) + ' peak ' + res.peak95Db.toFixed(1) + ' dB (no boost needed)', 'info');
                }
            } else {
                logStatus('[Audio] A' + (aIdx + 1) + ' decoded as silence (check clip path / ffmpeg: ' + ffmpegBin + ')', 'warn');
            }

            res.warnings.forEach(function (w) { logStatus(w, 'warn'); });
            cachedAudioBins[aIdx] = res.bins;
        }

        var speakerObjs = buildSpeakerObjectsFromCache();
        var wideObj = {
            id: settings.wideCamera.id,
            name: settings.wideCamera.name,
            videoIndex: settings.wideCamera.videoIndex,
            color: WIDE_COLOR
        };

        setProgress(86, 'Computing ' + (settings.speakers.length + 1) + '-camera broadcast pacing...');
        lastPlan = computeMultiSpeakerCuts(speakerObjs, wideObj, getUiConfig());
        updateStatsDisplay(lastPlan);

        logStatus(
            'Analysis complete: ' + lastPlan.stats.totalCuts + ' cuts | Avg shot ' +
            lastPlan.stats.avgShotSec + 's | Wide ' + lastPlan.stats.widePct + '%.',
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

            setProgress(100, 'Done! Applied ' + result.razorsApplied + ' cuts.');
            if (mode === 'nested_multicam') {
                var methodLabel = result.switchMethod || 'markers/fallback';
                logStatus(
                    'Angles switched: ' + (result.directSwitchCount || 0) + '/' + result.segmentsUpdated +
                    ' (method: ' + methodLabel + ') | Razors: ' + result.razorsApplied + '. Press Ctrl+Z to undo.',
                    (result.directSwitchCount > 0) ? 'success' : 'warn'
                );
            } else {
                logStatus(
                    'Success! Razors: ' + result.razorsApplied +
                    ' | Segments: ' + result.segmentsUpdated + '. Press Ctrl+Z to undo.',
                    'success'
                );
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
        refreshSequence();

        setTimeout(function () { checkForOtaUpdate(false); }, 1500);
    }

    document.addEventListener('DOMContentLoaded', initUI);
})(typeof window !== 'undefined' ? window : global);
