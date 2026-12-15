// ==================== 走字进度计算（DOM + Canvas 共用） ====================

function wipePercent(time, startTime, endTime) {
    if (time < startTime) return 0;
    if (time >= endTime) return 100;
    return (time - startTime) / (endTime - startTime) * 100;
}

function wipeOffset(bounds, percent) {
    return bounds.left + (bounds.right - bounds.left) * percent / 100;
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
