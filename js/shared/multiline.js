// 显式分页歌词：解析时生成换组时间表，DOM / Canvas 按同一时间表取行。
(function (root) {
    'use strict';

    const EXIT_BUF = 2;
    const WALK_PROTECT = 1;
    const PROTECT_MIN_MARGIN = 2.5;
    const EMPTY = Object.freeze([]);

    function readPages(raw) {
        const lines = raw.split('\n').map(line => line.trim()).filter(Boolean);
        const pages = [];
        const pageAtSource = [];
        let current = -1;
        let error = '';
        for (let i = 0; i < lines.length; i++) {
            const marker = /^【>([^】]*)】$/.exec(lines[i]);
            if (marker) {
                current = pages.length;
                const alignment = marker[1];
                if (!/^[LRC]{1,4}$/.test(alignment)) {
                    error = '分页标记需要包含 1～4 个 L、R 或 C';
                }
                pages.push({ alignment, sourceLine: i + 1 });
            }
            pageAtSource[i] = current;
        }
        return { lines, pages, pageAtSource, requested: pages.length > 0, error };
    }

    function metadata(lyrics, value) {
        Object.defineProperty(lyrics, 'paging', { value, configurable: true });
    }

    // 下一页为三行时，上方腾出的旧行也属于上组：4 → 3 是 3+1 退场、2+1 入场。
    function splitForCount(count) {
        return count === 1 ? 4 : count === 4 ? 2 : 3;
    }

    function pageSplit(page) {
        return page.overflow && (page.lines.length === 2 || page.singleTop) ? 3 : splitForCount(page.lines.length);
    }

    function transitionSplit(from, to) {
        if (from && to && to.lines.length === 4 && (from.lines.length === 2 || from.lines.length === 3)) return 3;
        return pageSplit(to || from);
    }

    function partition(lines, split) {
        return [lines.filter(line => line.displayRow < split),
            lines.filter(line => line.displayRow >= split)].filter(group => group.length);
    }

    function applyPages(lyrics, plan, parsedSources, entryBuf, config) {
        if (!plan.requested) return lyrics;
        const sourcePages = plan.pages.map((page, index) => ({ ...page, sourcePage: index, lines: [] }));
        let error = plan.error;
        for (let i = 0; i < lyrics.length; i++) {
            const page = sourcePages[plan.pageAtSource[parsedSources[i]]];
            if (!page) { error = '分页歌词中的每页都需要独立的【>…】标记'; break; }
            page.lines.push(lyrics[i]);
        }
        for (const page of sourcePages) {
            if (page.lines.length < page.alignment.length || !page.lines.length) {
                error = `第 ${page.sourcePage + 1} 页的歌词行数少于分页标记`;
                break;
            }
        }
        if (error) {
            metadata(lyrics, { enabled: false, error, warnings: [] });
            console.warn('[分页歌词] ' + error + '；本曲按双行显示。');
            return lyrics;
        }

        const pages = [];
        for (const source of sourcePages) {
            pages.push({ ...source, lines: source.lines.slice(0, source.alignment.length), index: pages.length });
            // 标记只管指定的行数，其余部分恢复底部 L/R 两行轮换，直到下一标记。
            for (let i = source.alignment.length; i < source.lines.length;) {
                // 时间间奏重置双槽轮换；只有显式分页边界前的落单行改为底部居中。
                let end = i + 1;
                if (end < source.lines.length && source.lines[end].paragraph === source.lines[i].paragraph) end++;
                const lines = source.lines.slice(i, end);
                const centered = lines.length === 1 && end === source.lines.length && source.sourcePage < sourcePages.length - 1;
                pages.push({ sourcePage: source.sourcePage, alignment: lines.length === 1 ? centered ? 'C' : 'L' : 'LR',
                    lines, index: pages.length, overflow: true, singleTop: lines.length === 1 && !centered });
                i = end;
            }
        }
        for (const page of pages) {
            page.lines.forEach((line, index) => {
                line.pageIndex = page.index;
                line.pageLineIndex = index;
                line.displayRow = (page.singleTop ? 2 : 4 - page.lines.length) + index;
                line.alignment = page.alignment[index];
            });
        }

        const warnings = [];
        const groups = [];
        // 先确定退场组；入场组与退场组可以不同，字符自身的时间戳保持原值。
        for (let i = 0; i < pages.length; i++) {
            const page = pages[i];
            const next = pages[i + 1];
            const split = transitionSplit(page, next);
            for (const members of partition(page.lines, split)) {
                const end = Math.max(...members.map(line => line.endTime));
                const exit = end + EXIT_BUF;
                const group = { id: groups.length, pageIndex: i, lines: members, end, exit, replaced: false };
                groups.push(group);
                for (const line of members) {
                    line.displayGroup = group.id;
                    line.displayEndTime = exit;
                    line.groupEndTime = end;
                    line.fadeOutParagraph = members.some(member => member.isLastInParagraph);
                }
            }
        }

        const available = [null, null, null, null];
        let previousPage = null;
        for (const page of pages) {
            const split = transitionSplit(previousPage, page);
            const incoming = partition(page.lines, split);
            const entries = [];
            let previousEntry = null;
            for (const members of incoming) {
                const first = members[0];
                const firstStart = Math.min(...members.map(line => line.startTime));
                const isHead = first.displayRow < split;
                // 上组也负责释放缩页时不再使用的顶行。
                const rows = isHead ? available.slice(0, split) : available.slice(split);
                const blockers = [...new Set(rows.filter(Boolean))];
                let desired = firstStart - entryBuf;
                let release = -1;
                for (const group of blockers) {
                    const sameParagraph = group.lines[group.lines.length - 1].paragraph === first.paragraph;
                    if (group.replaced || !sameParagraph) {
                        release = Math.max(release, group.exit);
                        continue;
                    }
                    // 沿用双行的提前入场与保护：慢句在尾留结束时接上，快句唱完即可换。
                    let ready = group.end;
                    if (desired > group.end + EXIT_BUF) {
                        ready = group.end + EXIT_BUF;
                        desired = ready;
                    }
                    if (config?.indicatorEnabled && firstStart >= ready + WALK_PROTECT + PROTECT_MIN_MARGIN) {
                        ready = Math.min(group.end + EXIT_BUF, ready + WALK_PROTECT);
                    }
                    release = Math.max(release, ready);
                }
                let entry = Math.max(0, desired, release);
                // 其他行位已空出来时，随本页上一组提前显示。
                if (previousEntry !== null && release < previousEntry) entry = previousEntry;
                if (entry > firstStart + 0.000001) {
                    warnings.push(`第 ${page.index + 1} 页第 ${first.pageLineIndex + 1} 行的显示晚于开唱 ${(entry - firstStart).toFixed(3)} 秒：前组尚未唱完`);
                }
                entries.push({ members, entry });
                previousEntry = entry;
                for (const group of blockers) {
                    if (group.replaced) continue;
                    // 连续演唱同帧替换；真正的间奏仍按原来的两秒尾留退场。
                    group.exit = Math.min(group.exit, entry);
                    group.replaced = true;
                    for (const line of group.lines) line.displayEndTime = group.exit;
                }
            }
            for (const { members, entry } of entries) {
                for (const line of members) {
                    line.entryTime = entry;
                }
            }
            // 必须等整页入场时间算完，再更新占位；退场按预先计算的组一次释放。
            for (const line of page.lines) available[line.displayRow] = groups[line.displayGroup];
            previousPage = page;
        }

        // 段首以整页为淡入范围，各组仍使用自身入场时间。指示灯继续只跟随实际段首句。
        const firstPageInParagraph = new Map();
        for (const line of lyrics) {
            if (line.lineInParagraph === 0) firstPageInParagraph.set(line.paragraph, line.pageIndex);
        }
        for (const line of lyrics) {
            line.fadeInParagraph = line.pageIndex === firstPageInParagraph.get(line.paragraph);
        }

        // 预编译可见行快照。播放、重唱、任意 seek 都只需二分查找，无状态递进。
        const events = [];
        for (const line of lyrics) {
            if (line.displayEndTime <= line.entryTime) continue;
            events.push({ time: line.entryTime, enter: true, line });
            events.push({ time: line.displayEndTime, enter: false, line });
        }
        events.sort((a, b) => a.time - b.time || Number(a.enter) - Number(b.enter));
        const frames = [];
        const rows = [null, null, null, null];
        for (let i = 0; i < events.length;) {
            const time = events[i].time;
            do {
                const { line, enter } = events[i++];
                if (enter) rows[line.displayRow] = line;
                else if (rows[line.displayRow] === line) rows[line.displayRow] = null;
            } while (i < events.length && events[i].time === time);
            frames.push({ time, lines: rows.filter(Boolean) });
        }
        const maxRows = Math.max(...pages.map(page => page.singleTop ? 2 : page.lines.length));
        metadata(lyrics, { enabled: true, maxRows, pages, groups, frames, warnings });
        for (const warning of warnings) console.warn('[分页歌词] ' + warning);
        return lyrics;
    }

    function visibleLines(lyrics, time, entryBuf) {
        if (lyrics.paging?.enabled) {
            const frames = lyrics.paging.frames;
            let lo = 0, hi = frames.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (frames[mid].time <= time) lo = mid + 1;
                else hi = mid;
            }
            return lo ? frames[lo - 1].lines : EMPTY;
        }
        const slots = [null, null];
        const paragraphs = [-1, -1];
        const walking = [false, false];
        for (const line of lyrics) {
            if (time < (line.entryTime ?? line.startTime - entryBuf) || time > line.endTime + 2) continue;
            const row = line.lineInParagraph % 2;
            if (line.paragraph !== paragraphs[row] || !walking[row]) {
                slots[row] = line;
                paragraphs[row] = line.paragraph;
                walking[row] = time < (line.walkDoneTime ?? line.endTime);
            }
        }
        return slots.filter(Boolean);
    }

    function rowFields(row) {
        return LINE_LAYOUT_FIELDS[row];
    }

    function rowStyle(config, row) {
        const bottom = getLine2Y(config);
        const fields = rowFields(row);
        const numeric = (value, fallback) => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))
            ? Number(value) : fallback;
        return {
            margin: numeric(config[fields.margin], row === 3 ? config.line2Right : config.line1X),
            y: numeric(config[fields.y], bottom - (3 - row) * (bottom - config.line1Y)),
        };
    }

    function configuredRows(config) {
        for (let row = 0; row < 2; row++) {
            if (Object.values(rowFields(row)).some(key => config[key] !== undefined && config[key] !== null && config[key] !== '' && Number.isFinite(Number(config[key])))) return 4 - row;
        }
        return 2;
    }

    function withoutUpperRows(config) {
        const result = { ...config };
        for (const key of UPPER_LINE_CONFIG_FIELDS) delete result[key];
        delete result.multilineRows;
        return result;
    }

    function exportLayout(config, count) {
        const base = withoutUpperRows(config);
        const upper = {};
        for (let row = Math.max(0, 4 - count); row < 2; row++) {
            const fields = rowFields(row);
            const values = rowStyle(config, row);
            upper[fields.margin] = values.margin;
            upper[fields.y] = values.y;
        }
        const result = {};
        for (const [key, value] of Object.entries(base)) {
            if (key === 'line1X') Object.assign(result, upper);
            result[key] = value;
        }
        if (!Object.hasOwn(base, 'line1X')) Object.assign(result, upper);
        return result;
    }

    function position(line, config) {
        const paged = line.displayRow !== undefined;
        const align = paged ? line.alignment : line.lineInParagraph % 2 ? 'R' : 'L';
        if (paged) {
            const { margin, y } = rowStyle(config, line.displayRow);
            return { x: align === 'L' ? margin : align === 'R' ? 1280 - margin : 640, y, align };
        }
        const bottom = getLine2Y(config);
        const y = align === 'R' ? bottom : config.line1Y;
        const right = 1280 - config.line2Right;
        const x = align === 'L' ? config.line1X : align === 'R' ? right : (config.line1X + right) / 2;
        return { x, y, align };
    }

    function opacity(line, time, config) {
        if (!line || !config.fadeEnabled) return 1;
        const paged = line.displayRow !== undefined;
        const dur = (config.fadeDurationMs || 666) / 1000;
        const entry = line.entryTime ?? line.startTime - 2;
        const exit = paged ? line.displayEndTime : line.endTime + 2;
        const fadeIn = !config.fadeParagraphOnly || (paged ? line.fadeInParagraph : line.isFirstInParagraph);
        const fadeOut = !config.fadeParagraphOnly || (paged ? line.fadeOutParagraph : line.isLastInParagraph);
        let alpha = 1;
        if (fadeIn && time < entry + dur) alpha = Math.max(0, (time - entry) / dur);
        const outDuration = paged ? Math.min(dur, exit - line.groupEndTime) : dur;
        if (fadeOut && outDuration > 0 && time > exit - outDuration) {
            alpha = Math.min(alpha, Math.max(0, (exit - time) / outDuration));
        }
        return Math.max(0, Math.min(1, alpha));
    }

    root.KiraMultiline = { readPages, applyPages, visibleLines, rowFields, rowStyle, configuredRows,
        withoutUpperRows, exportLayout, position, opacity };
})(typeof window !== 'undefined' ? window : globalThis);
