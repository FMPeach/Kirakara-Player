// ==================== 走字进度计算（DOM + Canvas 共用） ====================

function wipePercent(time, startTime, endTime) {
    if (time < startTime) return 0;
    if (time >= endTime) return 100;
    return (time - startTime) / (endTime - startTime) * 100;
}

function wipeOffset(bounds, percent) {
    return bounds.left + (bounds.right - bounds.left) * percent / 100;
}

// 一个时间段共用一条匀速扫线。将扫线到达每个字左右边界的时刻写回排版副本。
function projectWipe(chars, first, end) {
    if (end - first < 2) return;
    const t0 = chars[first].startTime, t1 = chars[end - 1].endTime;
    if (t1 <= t0) return;

    let left = Infinity, right = -Infinity;
    for (let i = first; i < end; i++) {
        const c = chars[i];
        left = Math.min(left, c.wipeX + c.bounds.left);
        right = Math.max(right, c.wipeX + c.bounds.right);
    }
    if (!(right > left)) return;
    const secondsPerPixel = (t1 - t0) / (right - left);
    for (let i = first; i < end; i++) {
        const c = chars[i];
        const l = c.wipeX + c.bounds.left, r = c.wipeX + c.bounds.right;
        c.startTime = l === left ? t0 : t0 + (l - left) * secondsPerPixel;
        c.endTime = r === right ? t1 : t0 + (r - left) * secondsPerPixel;
    }
}

const lyricLayoutCache = new WeakMap();
const lyricLayoutFields = [
    'fontFamily', 'fontSize', 'fontBold', 'strokeWidth', 'letterSpacing',
    'rubySize', 'rubyBold', 'rubyLetterSpacing', 'rubyIsolateEnabled',
    'ruby2Size', 'ruby2Bold', 'ruby2LetterSpacing',
];

// DOM 预览和 Canvas 导出复用同一份排版。原始字符时间仍供字典、分页、淡入淡出使用。
function getLyricLayout(line, config) {
    const cached = lyricLayoutCache.get(line);
    if (cached && lyricLayoutFields.every((key, i) => cached.style[i] === config[key])) return cached;

    const { fontFamily, fontSize = 64, fontBold, strokeWidth = Math.round(fontSize * 0.12), letterSpacing = 9 } = config;
    const chars = line.chars.map(c => ({
        ...c, bounds: measureWipeBounds(c.text, fontSize, fontFamily, fontBold, strokeWidth),
    }));
    const groups = [];
    for (let i = 0; i < chars.length;) {
        const c = chars[i];
        const span = (c.ruby || c.ruby2) && c.rubySpan > 1 ? c.rubySpan : 1;
        const timing = c.rubyChars?.length > 1 ? c.rubyChars : c.ruby2Chars?.length > 1 ? c.ruby2Chars : null;
        groups.push({
            chars: chars.slice(i, i + span), timing,
            ruby: c.ruby, rubyChars: c.rubyChars, ruby2: c.ruby2, ruby2Chars: c.ruby2Chars,
        });
        i += span;
    }

    const { metrics, extraGaps } = computeRubyLayout(groups, config);
    // 字距、空格和注音避让占用扫线距离。角色标签只负责显示。
    let x = 0;
    groups.forEach((g, i) => {
        const { isolatePad, effectiveW } = metrics[i];
        let offset = 0;
        for (const c of g.chars) {
            c.offsetX = offset;
            c.wipeX = g.timing ? null : x + isolatePad + offset;
            offset += (c.bounds.advance || fontSize * 0.3) + letterSpacing;
        }
        g.baseWidth = offset - letterSpacing;
        g.width = isolatePad > 0 ? effectiveW : g.baseWidth;
        g.isolatePad = isolatePad;
        x += g.width + letterSpacing + (extraGaps[i] || 0);
    });
    for (const [first, end] of line.wipeSpans || []) {
        // 有独立时轴的注音组保留原时间，组前、组后的普通文字各自分配。
        let start = first;
        for (let i = first; i < end; i++) {
            if (chars[i].wipeX !== null) continue;
            projectWipe(chars, start, i);
            start = i + 1;
        }
        projectWipe(chars, start, end);
    }

    const layout = { groups, metrics, extraGaps, style: lyricLayoutFields.map(key => config[key]) };
    lyricLayoutCache.set(line, layout);
    return layout;
}

function mainWipePercent(group, index, time) {
    if (group.timing) return calcGroupedProgress(group.chars, group.timing, index, time);
    const c = group.chars[index];
    return wipePercent(time, c.startTime, c.endTime);
}

// 多音节注音分组 → 分段走字（兼容注音1/2时序）
function calcGroupedProgress(chars, rubyChars, charIndex, time) {
    const N = rubyChars.length;
    const K = chars.length;
    const gStart = chars[0].startTime;
    const gEnd = chars[K - 1].endTime;
    const gSpan = gEnd - gStart;

    let segIdx = 0;
    for (let si = 0; si < N; si++) {
        const segS = gStart + (rubyChars[si].offsetSec || 0);
        const segE = (si < N - 1)
            ? gStart + (rubyChars[si + 1].offsetSec || (gSpan * (si + 1) / N))
            : gEnd;
        if (time >= segS && time < segE) { segIdx = si; break; }
        if (si === N - 1 && time >= segE) { segIdx = N - 1; break; }
    }
    const segS = gStart + (rubyChars[segIdx].offsetSec || 0);
    const segE = (segIdx < N - 1)
        ? gStart + (rubyChars[segIdx + 1].offsetSec || (gSpan * (segIdx + 1) / N))
        : gEnd;
    let segProg = 0;
    if (time < gStart) segProg = 0;
    else if (time >= gEnd) segProg = 1;
    else segProg = Math.max(0, Math.min(1, (time - segS) / (segE - segS)));
    const G = ((segIdx + segProg) / N) * K * 100;
    return Math.max(0, Math.min(100, G - charIndex * 100));
}
