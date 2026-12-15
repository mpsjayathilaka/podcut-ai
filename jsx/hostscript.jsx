/**
 * PodCut AI - Adobe Premiere ExtendScript Host (Strict ES3)
 * Compatible with Premiere 13.0+ through 2026+
 */

var PODCUT_TICKS_PER_SECOND = 254016000000;

/* ============================================================================
 * Minimal ES3 JSON Serializer & Parser (ExtendScript has no native JSON)
 * ============================================================================ */

function podcut_escapeString(str) {
    var s = String(str);
    var out = '"';
    var i, c, code;
    for (i = 0; i < s.length; i++) {
        c = s.charAt(i);
        code = s.charCodeAt(i);
        if (c === '"') {
            out += '\\"';
        } else if (c === '\\') {
            out += '\\\\';
        } else if (c === '\b') {
            out += '\\b';
        } else if (c === '\f') {
            out += '\\f';
        } else if (c === '\n') {
            out += '\\n';
        } else if (c === '\r') {
            out += '\\r';
        } else if (c === '\t') {
            out += '\\t';
        } else if (code < 32) {
            var hex = code.toString(16);
            while (hex.length < 4) {
                hex = '0' + hex;
            }
            out += '\\u' + hex;
        } else {
            out += c;
        }
    }
    return out + '"';
}

function podcut_stringify(val) {
    if (val === null || val === undefined) {
        return 'null';
    }
    var t = typeof val;
    if (t === 'number') {
        return isFinite(val) ? String(val) : 'null';
    }
    if (t === 'boolean') {
        return val ? 'true' : 'false';
    }
    if (t === 'string') {
        return podcut_escapeString(val);
    }
    if (val instanceof Array) {
        var arrParts = [];
        var i;
        for (i = 0; i < val.length; i++) {
            arrParts.push(podcut_stringify(val[i]));
        }
        return '[' + arrParts.join(',') + ']';
    }
    if (t === 'object') {
        var objParts = [];
        var k;
        for (k in val) {
            if (val.hasOwnProperty(k) && typeof val[k] !== 'function' && val[k] !== undefined) {
                objParts.push(podcut_escapeString(k) + ':' + podcut_stringify(val[k]));
            }
        }
        return '{' + objParts.join(',') + '}';
    }
    return 'null';
}

function podcut_parseJSON(text) {
    if (typeof text !== 'string' || text.length === 0) {
        return null;
    }
    return eval('(' + text + ')');
}

/* ============================================================================
 * Time & Sequence Helpers
 * ============================================================================ */

function podcut_pad2(n) {
    var num = Math.floor(Math.abs(n));
    return (num < 10 ? '0' : '') + num;
}

function podcut_secondsToTimecode(seq, seconds, fps) {
    try {
        var t = new Time();
        t.seconds = seconds;
        var settings = seq.getSettings();
        if (settings && settings.videoFrameRate !== undefined && settings.videoDisplayFormat !== undefined) {
            var formatted = t.getFormatted(settings.videoFrameRate, settings.videoDisplayFormat);
            if (formatted && formatted.length > 0) {
                return formatted;
            }
        }
    } catch (e) {
        // Fall through to manual calculation
    }

    var safeFps = (fps && fps > 0) ? fps : 29.97;
    var roundedFps = Math.round(safeFps);
    var totalFrames = Math.round(seconds * safeFps);
    var frames = totalFrames % roundedFps;
    var totalSec = Math.floor(totalFrames / roundedFps);
    var secs = totalSec % 60;
    var totalMin = Math.floor(totalSec / 60);
    var mins = totalMin % 60;
    var hours = Math.floor(totalMin / 60);

    return podcut_pad2(hours) + ':' + podcut_pad2(mins) + ':' + podcut_pad2(secs) + ':' + podcut_pad2(frames);
}

function podcut_findActiveCut(cutList, timeSec) {
    if (!cutList || cutList.length === 0) {
        return null;
    }
    var active = cutList[0];
    var i;
    for (i = 0; i < cutList.length; i++) {
        if (cutList[i].timeSec <= timeSec + 0.005) {
            active = cutList[i];
        } else {
            break;
        }
    }
    return active;
}

function podcut_sortCutList(cutList) {
    var i, j, key;
    for (i = 1; i < cutList.length; i++) {
        key = cutList[i];
        j = i - 1;
        while (j >= 0 && cutList[j].timeSec > key.timeSec) {
            cutList[j + 1] = cutList[j];
            j = j - 1;
        }
        cutList[j + 1] = key;
    }
    return cutList;
}

function podcut_uniqueIntArray(arr) {
    var out = [];
    var i, j, val, exists;
    for (i = 0; i < arr.length; i++) {
        val = parseInt(arr[i], 10);
        if (isNaN(val) || val < 0) {
            continue;
        }
        exists = false;
        for (j = 0; j < out.length; j++) {
            if (out[j] === val) {
                exists = true;
                break;
            }
        }
        if (!exists) {
            out.push(val);
        }
    }
    return out;
}

/* ============================================================================
 * Public API: ping()
 * ============================================================================ */

function ping() {
    return podcut_stringify({
        ok: true,
        host: 'Premiere',
        version: app && app.version ? String(app.version) : 'unknown'
    });
}

/* ============================================================================
 * Public API: getSequenceInfo()
 * ============================================================================ */

function getSequenceInfo() {
    try {
        if (!app || !app.project) {
            return podcut_stringify({ ok: false, error: 'No active Premiere project.' });
        }

        var seq = app.project.activeSequence;
        if (!seq) {
            return podcut_stringify({ ok: false, error: 'No active sequence open in Premiere.' });
        }

        var ticksPerFrame = Number(seq.timebase);
        if (!ticksPerFrame || ticksPerFrame <= 0) {
            ticksPerFrame = 8475667200; // Fallback 29.97fps
        }
        var fps = PODCUT_TICKS_PER_SECOND / ticksPerFrame;
        var durationSec = Number(seq.end) / PODCUT_TICKS_PER_SECOND;
        if (!isFinite(durationSec) || durationSec < 0) {
            durationSec = 0;
        }

        var videoTracks = [];
        var vIdx, cIdx, vTrack, vClip, maxEndSec;
        maxEndSec = durationSec;

        for (vIdx = 0; vIdx < seq.videoTracks.numTracks; vIdx++) {
            vTrack = seq.videoTracks[vIdx];
            var vClipCount = vTrack.clips.numItems;
            var hasMulticam = false;

            for (cIdx = 0; cIdx < vClipCount; cIdx++) {
                vClip = vTrack.clips[cIdx];
                if (vClip.end && vClip.end.seconds > maxEndSec) {
                    maxEndSec = vClip.end.seconds;
                }
                try {
                    if (vClip.projectItem && typeof vClip.projectItem.isMulticamClip === 'function') {
                        if (vClip.projectItem.isMulticamClip()) {
                            hasMulticam = true;
                        }
                    }
                } catch (mcErr) {
                    // Ignore
                }
            }

            videoTracks.push({
                index: vIdx,
                name: vTrack.name ? String(vTrack.name) : ('V' + (vIdx + 1)),
                clipCount: vClipCount,
                hasMulticam: hasMulticam
            });
        }

        var audioTracks = [];
        var aIdx, aTrack, aClip, mediaPath, clipsArr;

        for (aIdx = 0; aIdx < seq.audioTracks.numTracks; aIdx++) {
            aTrack = seq.audioTracks[aIdx];
            clipsArr = [];

            for (cIdx = 0; cIdx < aTrack.clips.numItems; cIdx++) {
                aClip = aTrack.clips[cIdx];
                mediaPath = '';
                try {
                    if (aClip.projectItem && typeof aClip.projectItem.getMediaPath === 'function') {
                        mediaPath = String(aClip.projectItem.getMediaPath() || '');
                    }
                } catch (pathErr) {
                    mediaPath = '';
                }

                var startSec = aClip.start ? Number(aClip.start.seconds) : 0;
                var endSec = aClip.end ? Number(aClip.end.seconds) : 0;
                var inSec = aClip.inPoint ? Number(aClip.inPoint.seconds) : 0;
                var outSec = aClip.outPoint ? Number(aClip.outPoint.seconds) : (inSec + (endSec - startSec));

                if (endSec > maxEndSec) {
                    maxEndSec = endSec;
                }

                clipsArr.push({
                    name: aClip.name ? String(aClip.name) : ('Clip ' + (cIdx + 1)),
                    mediaPath: mediaPath,
                    startSec: startSec,
                    endSec: endSec,
                    inPointSec: inSec,
                    outPointSec: outSec,
                    durationSec: endSec - startSec,
                    disabled: Boolean(aClip.disabled)
                });
            }

            audioTracks.push({
                index: aIdx,
                name: aTrack.name ? String(aTrack.name) : ('A' + (aIdx + 1)),
                clipCount: aTrack.clips.numItems,
                isMuted: Boolean(aTrack.isMuted && aTrack.isMuted()),
                clips: clipsArr
            });
        }

        return podcut_stringify({
            ok: true,
            sequenceName: String(seq.name),
            sequenceID: seq.sequenceID ? String(seq.sequenceID) : '',
            ticksPerFrame: ticksPerFrame,
            fps: Math.round(fps * 1000) / 1000,
            durationSec: maxEndSec,
            videoTracks: videoTracks,
            audioTracks: audioTracks
        });
    } catch (err) {
        return podcut_stringify({
            ok: false,
            error: 'getSequenceInfo error: ' + String(err)
        });
    }
}

/* ============================================================================
 * Public API: applyMultiCamCuts(cutListJSON, optionsOrMode)
 * ============================================================================ */

function podcut_containsInt(arr, val) {
    var i;
    for (i = 0; i < arr.length; i++) {
        if (arr[i] === val) {
            return true;
        }
    }
    return false;
}

function splitTrackAtCutPoints(seq, qeSeq, targetTrackIndices, cutPointsSec, durationSec, fps) {
    var firstIdx = targetTrackIndices[0];
    var beforeCount = 0;
    try {
        beforeCount = Number(seq.videoTracks[firstIdx].clips.numItems) || 0;
    } catch (bcErr) {
        beforeCount = 0;
    }

    // Collect valid interior cut timestamps
    var validCuts = [];
    var i, tSec;
    for (i = 0; i < cutPointsSec.length; i++) {
        tSec = Number(cutPointsSec[i]);
        if (tSec > 0.05 && tSec < durationSec - 0.05) {
            validCuts.push(tSec);
        }
    }

    if (validCuts.length === 0) {
        return {
            before: beforeCount,
            after: beforeCount,
            clipsBefore: beforeCount,
            clipsAfter: beforeCount,
            razorsApplied: 0,
            method: 'None (0 cuts)',
            splitMethod: 'None (0 cuts)'
        };
    }

    // Method A: QE Ticks Razor (exact ticks string per target track)
    var tPos, trkIdx, qeTrack, ticksStr;
    var razorsA = 0;
    for (tPos = 0; tPos < targetTrackIndices.length; tPos++) {
        trkIdx = targetTrackIndices[tPos];
        qeTrack = qeSeq.getVideoTrackAt(trkIdx);
        if (!qeTrack) continue;
        for (i = 0; i < validCuts.length; i++) {
            ticksStr = String(Math.round(validCuts[i] * PODCUT_TICKS_PER_SECOND));
            try {
                qeTrack.razor(ticksStr);
                razorsA++;
            } catch (eA) {}
        }
    }

    var afterCountA = Number(seq.videoTracks[firstIdx].clips.numItems) || 0;
    if (afterCountA > beforeCount) {
        return {
            before: beforeCount,
            after: afterCountA,
            clipsBefore: beforeCount,
            clipsAfter: afterCountA,
            razorsApplied: razorsA,
            method: 'QE Ticks',
            splitMethod: 'QE Ticks'
        };
    }

    // Method B: Native Premiere "Add Edit" Command Fallback (targets ONLY selected video tracks, never audio)
    var savedVideoTargets = [];
    var savedAudioTargets = [];
    var vIdx, aIdx;

    for (vIdx = 0; vIdx < seq.videoTracks.numTracks; vIdx++) {
        try {
            savedVideoTargets.push(Boolean(seq.videoTracks[vIdx].isTargeted()));
        } catch (svErr) {
            savedVideoTargets.push(false);
        }
        try {
            seq.videoTracks[vIdx].setTargeted(podcut_containsInt(targetTrackIndices, vIdx), true);
        } catch (tvErr) {}
    }

    for (aIdx = 0; aIdx < seq.audioTracks.numTracks; aIdx++) {
        try {
            savedAudioTargets.push(Boolean(seq.audioTracks[aIdx].isTargeted()));
        } catch (saErr) {
            savedAudioTargets.push(false);
        }
        try {
            seq.audioTracks[aIdx].setTargeted(false, true);
        } catch (taErr) {}
    }

    podcut_deselectAllClips(seq);

    var addEditCmdId = 24628;
    try {
        if (app && typeof app.findMenuCommandId === 'function') {
            var foundId = app.findMenuCommandId('Add Edit');
            if (foundId && foundId > 0) {
                addEditCmdId = foundId;
            }
        }
    } catch (cmdErr) {}

    var methodUsed = 'Add Edit';
    var razorsB = 0;
    var tcStr;

    for (i = 0; i < validCuts.length; i++) {
        ticksStr = String(Math.round(validCuts[i] * PODCUT_TICKS_PER_SECOND));
        try {
            if (typeof seq.setPlayerPosition === 'function') {
                seq.setPlayerPosition(ticksStr);
            }
        } catch (posErr) {}

        var didCut = false;
        try {
            if (app && typeof app.executeCommand === 'function') {
                app.executeCommand(addEditCmdId);
                didCut = true;
                razorsB++;
            }
        } catch (execErr) {}

        if (!didCut) {
            try {
                if (qeSeq && typeof qeSeq.razor === 'function') {
                    qeSeq.razor(ticksStr);
                    didCut = true;
                    methodUsed = 'QE Seq Razor';
                    razorsB++;
                }
            } catch (qsrErr) {}
        }

        if (!didCut) {
            tcStr = podcut_secondsToTimecode(seq, validCuts[i], fps);
            for (tPos = 0; tPos < targetTrackIndices.length; tPos++) {
                qeTrack = qeSeq.getVideoTrackAt(targetTrackIndices[tPos]);
                if (qeTrack) {
                    try {
                        qeTrack.razor(tcStr);
                        methodUsed = 'QE Timecode';
                        razorsB++;
                    } catch (tcErr) {}
                }
            }
        }
    }

    // Restore original video & audio track targeting and CTI
    for (vIdx = 0; vIdx < seq.videoTracks.numTracks; vIdx++) {
        try {
            seq.videoTracks[vIdx].setTargeted(savedVideoTargets[vIdx], true);
        } catch (rvErr) {}
    }
    for (aIdx = 0; aIdx < seq.audioTracks.numTracks; aIdx++) {
        try {
            seq.audioTracks[aIdx].setTargeted(savedAudioTargets[aIdx], true);
        } catch (raErr) {}
    }
    try {
        if (typeof seq.setPlayerPosition === 'function') {
            seq.setPlayerPosition('0');
        }
    } catch (rposErr) {}

    var afterCountB = Number(seq.videoTracks[firstIdx].clips.numItems) || 0;
    return {
        before: beforeCount,
        after: afterCountB,
        clipsBefore: beforeCount,
        clipsAfter: afterCountB,
        razorsApplied: razorsB,
        method: methodUsed,
        splitMethod: methodUsed
    };
}

function createHighlightMarkers(markersJSON) {
    try {
        if (!app || !app.project || !app.project.activeSequence) {
            return podcut_stringify({ ok: false, error: 'No active sequence open in Premiere.' });
        }
        var items = podcut_parseJSON(markersJSON);
        if (!items || !(items instanceof Array)) {
            return podcut_stringify({ ok: false, error: 'Invalid markers payload.' });
        }

        var seq = app.project.activeSequence;
        var markers = seq.markers;
        if (!markers || typeof markers.createMarker !== 'function') {
            return podcut_stringify({ ok: false, error: 'Sequence markers API unavailable.' });
        }

        var created = 0;
        var i, item, m;
        for (i = 0; i < items.length; i++) {
            item = items[i];
            if (!item || item.startSec === undefined) continue;
            try {
                m = markers.createMarker(Number(item.startSec));
                if (m) {
                    m.name = item.name ? String(item.name) : ('PodCut Highlight #' + (i + 1));
                    m.comments = item.comments ? String(item.comments) : 'High-energy highlight moment';
                    if (item.endSec !== undefined && Number(item.endSec) > Number(item.startSec)) {
                        try {
                            m.end = Number(item.endSec);
                        } catch (endErr) {}
                    }
                    if (typeof m.setColorByIndex === 'function') {
                        // 0=Green, 3=Orange
                        m.setColorByIndex(item.colorIndex !== undefined ? parseInt(item.colorIndex, 10) : (i % 2 === 0 ? 0 : 3));
                    }
                    created++;
                }
            } catch (mErr) {}
        }

        return podcut_stringify({ ok: true, count: created });
    } catch (err) {
        return podcut_stringify({ ok: false, error: 'createHighlightMarkers error: ' + String(err) });
    }
}

function podcut_deselectAllClips(seq) {
    var t, c, track;
    try {
        for (t = 0; t < seq.videoTracks.numTracks; t++) {
            track = seq.videoTracks[t];
            for (c = 0; c < track.clips.numItems; c++) {
                try {
                    track.clips[c].setSelected(false, true);
                } catch (e) {}
            }
        }
        for (t = 0; t < seq.audioTracks.numTracks; t++) {
            track = seq.audioTracks[t];
            for (c = 0; c < track.clips.numItems; c++) {
                try {
                    track.clips[c].setSelected(false, true);
                } catch (eA) {}
            }
        }
    } catch (e2) {}
}

function podcut_setMultiCamAngleOnItem(seq, qeSeq, domClip, qeItem, cameraIndex) {
    // 1. Deselect all clips and select ONLY this target cut segment
    try {
        podcut_deselectAllClips(seq);
        if (typeof domClip.setSelected === 'function') {
            domClip.setSelected(true, true);
        }
    } catch (selErr) {}

    // 2. Move CTI to exact midpoint of this segment
    try {
        var midSec = (domClip.start.seconds + domClip.end.seconds) / 2.0;
        var midTicks = String(Math.round(midSec * PODCUT_TICKS_PER_SECOND));
        if (typeof seq.setPlayerPosition === 'function') {
            seq.setPlayerPosition(midTicks);
        }
    } catch (posErr) {}

    // 3. Switch Multi-Cam angle (1-based) in priority order
    try {
        if (qeSeq && qeSeq.player && typeof qeSeq.player.setMultiCamCamera === 'function') {
            qeSeq.player.setMultiCamCamera(cameraIndex);
            return 'qeSeq.player.setMultiCamCamera';
        }
    } catch (e0) {}

    try {
        if (qeSeq && typeof qeSeq.setMultiCamCamera === 'function') {
            qeSeq.setMultiCamCamera(cameraIndex);
            return 'qeSeq.setMultiCamCamera';
        }
    } catch (e0c) {}

    try {
        if (qeSeq && qeSeq.player && typeof qeSeq.player.setCamera === 'function') {
            qeSeq.player.setCamera(cameraIndex);
            return 'qeSeq.player.setCamera';
        }
    } catch (e0b) {}

    try {
        if (qeSeq && typeof qeSeq.changeMultiCamCamera === 'function') {
            qeSeq.changeMultiCamCamera(cameraIndex);
            return 'qeSeq.changeMultiCamCamera';
        }
    } catch (e0d) {}

    try {
        if (qeItem && typeof qeItem.setCamera === 'function') {
            qeItem.setCamera(cameraIndex);
            return 'qeItem.setCamera';
        }
    } catch (e1) {}

    try {
        if (qeItem && typeof qeItem.selectCamera === 'function') {
            qeItem.selectCamera(cameraIndex);
            return 'qeItem.selectCamera';
        }
    } catch (e2) {}

    try {
        if (qeItem && typeof qeItem.changeMultiCamCamera === 'function') {
            qeItem.changeMultiCamCamera(cameraIndex);
            return 'qeItem.changeMultiCamCamera';
        }
    } catch (e4) {}

    try {
        if (domClip && typeof domClip.setCamera === 'function') {
            domClip.setCamera(cameraIndex);
            return 'domClip.setCamera';
        }
    } catch (e3) {}

    try {
        if (domClip && typeof domClip.setMultiCamCamera === 'function') {
            domClip.setMultiCamCamera(cameraIndex);
            return 'domClip.setMultiCamCamera';
        }
    } catch (e5) {}

    // 4. Fallback: Premiere Multi-Cam Select Camera command IDs (findMenuCommandId or 41561 + angle - 1)
    try {
        if (app && typeof app.executeCommand === 'function' && cameraIndex >= 1 && cameraIndex <= 9) {
            var camCmdId = 0;
            if (typeof app.findMenuCommandId === 'function') {
                camCmdId = app.findMenuCommandId('Select Camera ' + cameraIndex) || 0;
                if (!camCmdId) {
                    camCmdId = app.findMenuCommandId('Cut to Camera ' + cameraIndex) || 0;
                }
            }
            if (!camCmdId) {
                camCmdId = 41561 + (cameraIndex - 1);
            }
            app.executeCommand(camCmdId);
            return 'app.executeCommand(' + camCmdId + ')';
        }
    } catch (e6) {}

    return null;
}

function podcut_addAngleMarker(seq, timeSec, cameraIndex, roleName) {
    try {
        var markers = seq.markers;
        if (markers && typeof markers.createMarker === 'function') {
            var m = markers.createMarker(timeSec);
            if (m) {
                var label = roleName ? ('V' + cameraIndex + ' (' + roleName + ')') : ('V' + cameraIndex);
                m.name = 'PodCut: ' + label;
                m.comments = 'Angle V' + cameraIndex;
                if (typeof m.setColorByIndex === 'function') {
                    var palette = [6, 0, 3, 2, 4, 7, 1, 5];
                    var colorIdx = palette[(cameraIndex - 1) % palette.length];
                    m.setColorByIndex(colorIdx);
                }
            }
        }
    } catch (mErr) {}
}

function applyMultiCamCuts(cutListJSON, optionsOrMode) {
    try {
        if (!app || !app.project || !app.project.activeSequence) {
            return podcut_stringify({ ok: false, error: 'No active sequence open in Premiere.' });
        }

        var cutList = podcut_parseJSON(cutListJSON);
        if (!cutList || !(cutList instanceof Array) || cutList.length === 0) {
            return podcut_stringify({ ok: false, error: 'Cut list is empty or invalid.' });
        }

        var opts = {
            mode: 'nested_multicam',
            targetVideoTrackIndex: 0,
            managedVideoTracks: [0, 1, 2]
        };

        if (typeof optionsOrMode === 'string') {
            if (optionsOrMode === 'stacked_tracks' || optionsOrMode === 'nested_multicam') {
                opts.mode = optionsOrMode;
            } else {
                var parsedOpts = podcut_parseJSON(optionsOrMode);
                if (parsedOpts && typeof parsedOpts === 'object') {
                    if (parsedOpts.mode) opts.mode = String(parsedOpts.mode);
                    if (parsedOpts.targetVideoTrackIndex !== undefined) {
                        opts.targetVideoTrackIndex = parseInt(parsedOpts.targetVideoTrackIndex, 10) || 0;
                    }
                    if (parsedOpts.managedVideoTracks instanceof Array) {
                        opts.managedVideoTracks = parsedOpts.managedVideoTracks;
                    }
                }
            }
        }

        cutList = podcut_sortCutList(cutList);
        var mode = (opts.mode === 'stacked_tracks') ? 'stacked_tracks' : 'nested_multicam';

        var seq = app.project.activeSequence;
        var ticksPerFrame = Number(seq.timebase) || 8475667200;
        var fps = PODCUT_TICKS_PER_SECOND / ticksPerFrame;
        var durationSec = Number(seq.end) / PODCUT_TICKS_PER_SECOND;

        app.enableQE();
        var qeSeq = qe.project.getActiveSequence();
        if (!qeSeq) {
            return podcut_stringify({ ok: false, error: 'Unable to access QE active sequence.' });
        }

        var warnings = [];
        var razorsApplied = 0;
        var segmentsUpdated = 0;
        var cutPointsSec = [];
        var cpIdx;
        for (cpIdx = 0; cpIdx < cutList.length; cpIdx++) {
            cutPointsSec.push(Number(cutList[cpIdx].timeSec));
        }

        if (mode === 'nested_multicam') {
            var vIdx = opts.targetVideoTrackIndex;
            if (vIdx < 0 || vIdx >= seq.videoTracks.numTracks) {
                return podcut_stringify({
                    ok: false,
                    error: 'Selected Multi-Cam video track V' + (vIdx + 1) + ' does not exist in this sequence.'
                });
            }
            if (seq.videoTracks[vIdx].clips.numItems < 1) {
                return podcut_stringify({
                    ok: false,
                    error: 'Track V' + (vIdx + 1) + ' has no video clips. Place your Multi-Cam clip on V' + (vIdx + 1) + '.'
                });
            }

            // Check whether track item is a nested sequence / multi-cam clip
            try {
                var firstItem = seq.videoTracks[vIdx].clips[0].projectItem;
                var isNestedOrMc = false;
                if (firstItem) {
                    if (typeof firstItem.isMulticamClip === 'function' && firstItem.isMulticamClip()) {
                        isNestedOrMc = true;
                    }
                    if (typeof firstItem.isSequence === 'function' && firstItem.isSequence()) {
                        isNestedOrMc = true;
                    }
                }
                if (!isNestedOrMc) {
                    warnings.push(
                        'Clip on V' + (vIdx + 1) + ' does not appear to be a Nested Multi-Cam sequence. ' +
                        'Right-click the nested clip > Multi-Camera > Enable, or use Stacked Tracks mode.'
                    );
                }
            } catch (chkErr) {}

            var splitResA = splitTrackAtCutPoints(seq, qeSeq, [vIdx], cutPointsSec, durationSec, fps);
            razorsApplied = splitResA.razorsApplied;

            var domTrack = seq.videoTracks[vIdx];
            var qeTrackFresh = qeSeq.getVideoTrackAt(vIdx);
            var numDomClips = domTrack.clips.numItems;
            var numQeItems = qeTrackFresh.numItems;

            var qeClips = [];
            var qIdx, qItem;
            for (qIdx = 0; qIdx < numQeItems; qIdx++) {
                qItem = qeTrackFresh.getItemAt(qIdx);
                if (qItem && qItem.type === 'Clip') {
                    qeClips.push(qItem);
                }
            }

            var directSwitchCount = 0;
            var fallbackCount = 0;
            var switchMethod = '';
            var cIdx, clip, midSec, activeCut, targetCam, methodUsed;

            for (cIdx = 0; cIdx < numDomClips; cIdx++) {
                clip = domTrack.clips[cIdx];
                midSec = (clip.start.seconds + clip.end.seconds) / 2.0;
                activeCut = podcut_findActiveCut(cutList, midSec);
                targetCam = activeCut ? (parseInt(activeCut.cameraIndex, 10) || 1) : 1;
                var matchedQe = (cIdx < qeClips.length) ? qeClips[cIdx] : null;

                methodUsed = podcut_setMultiCamAngleOnItem(seq, qeSeq, clip, matchedQe, targetCam);
                if (methodUsed) {
                    directSwitchCount++;
                    switchMethod = methodUsed;
                } else {
                    fallbackCount++;
                    try {
                        if (typeof clip.setColorLabel === 'function') {
                            clip.setColorLabel(targetCam);
                        }
                    } catch (lblErr) {}
                }
                segmentsUpdated++;
            }

            // Restore CTI and clear selection cleanly
            try {
                podcut_deselectAllClips(seq);
                if (typeof seq.setPlayerPosition === 'function') {
                    seq.setPlayerPosition('0');
                }
            } catch (rstErr) {}

            if (fallbackCount > 0 && directSwitchCount === 0) {
                var mIdx;
                for (mIdx = 0; mIdx < cutList.length; mIdx++) {
                    podcut_addAngleMarker(seq, cutList[mIdx].timeSec, cutList[mIdx].cameraIndex, cutList[mIdx].role);
                }
                warnings.push(
                    'All ' + razorsApplied + ' cuts were applied on V' + (vIdx + 1) + ' with angle markers. ' +
                    'If angles did not switch automatically in this Premiere build, verify V' + (vIdx + 1) +
                    ' is Multi-Camera Enabled or switch to Stacked Tracks mode.'
                );
            }

            return podcut_stringify({
                ok: true,
                mode: mode,
                targetVideoTrack: 'V' + (vIdx + 1),
                cutsRequested: cutList.length,
                clipsBefore: splitResA.clipsBefore,
                clipsAfter: splitResA.clipsAfter,
                splitMethod: splitResA.splitMethod,
                razorsApplied: razorsApplied,
                segmentsUpdated: segmentsUpdated,
                directSwitchCount: directSwitchCount,
                switchMethod: switchMethod,
                warnings: warnings
            });
        } else {
            // Mode B: Stacked Video Tracks (arbitrary user-mapped V tracks)
            var trackCount = seq.videoTracks.numTracks;
            var managed = podcut_uniqueIntArray(opts.managedVideoTracks);
            var validTracks = [];
            var m, trkIdx;

            for (m = 0; m < managed.length; m++) {
                trkIdx = managed[m];
                if (trkIdx >= 0 && trkIdx < trackCount) {
                    validTracks.push(trkIdx);
                } else {
                    warnings.push('Mapped video track V' + (trkIdx + 1) + ' does not exist in sequence; skipped.');
                }
            }

            if (validTracks.length < 2) {
                return podcut_stringify({
                    ok: false,
                    error: 'Stacked Tracks mode requires at least 2 valid mapped video tracks.'
                });
            }

            var splitResB = splitTrackAtCutPoints(seq, qeSeq, validTracks, cutPointsSec, durationSec, fps);
            razorsApplied = splitResB.razorsApplied;

            var tPos, vTrack, clipCount, iClip, segClip, mid, actCut, activeTrackIdx;
            for (tPos = 0; tPos < validTracks.length; tPos++) {
                trkIdx = validTracks[tPos];
                vTrack = seq.videoTracks[trkIdx];
                clipCount = vTrack.clips.numItems;
                for (iClip = 0; iClip < clipCount; iClip++) {
                    segClip = vTrack.clips[iClip];
                    mid = (segClip.start.seconds + segClip.end.seconds) / 2.0;
                    actCut = podcut_findActiveCut(cutList, mid);
                    activeTrackIdx = (actCut && actCut.videoTrackIndex !== undefined)
                        ? parseInt(actCut.videoTrackIndex, 10)
                        : validTracks[0];

                    try {
                        segClip.disabled = (trkIdx !== activeTrackIdx);
                        segmentsUpdated++;
                    } catch (disErr) {
                        warnings.push('Could not toggle clip on V' + (trkIdx + 1) + ': ' + String(disErr));
                    }
                }
            }

            return podcut_stringify({
                ok: true,
                mode: mode,
                cutsRequested: cutList.length,
                clipsBefore: splitResB.clipsBefore,
                clipsAfter: splitResB.clipsAfter,
                splitMethod: splitResB.splitMethod,
                razorsApplied: razorsApplied,
                segmentsUpdated: segmentsUpdated,
                tracksProcessed: validTracks.length,
                warnings: warnings
            });
        }
    } catch (err) {
        return podcut_stringify({
            ok: false,
            error: 'applyMultiCamCuts error: ' + String(err)
        });
    }
}
