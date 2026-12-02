
(() => {
  const PAGE_SIZE = 25;
  const state = {
    meta: null,
    userSpeechEnds: {},
    modelId: null,
    track: "text",
    view: "scores",
    casesCache: {},
    filtered: [],
    page: 0,
    selectedId: null,
    tokenView: null,
    tl: {
      caseId: null,
      playing: false,
      raf: 0,
      standaloneInpRaf: 0,
      t: 0,
      baseT: 0,
      startPerf: 0,
      rawInputDur: 0,
      inputDur: 0,
      trimmedSilence: 0,
      outputStart: 0,
      outputDur: 0,
      totalDur: 1,
      unitS: 0.5,
      events: [],
      tokData: null,
      lastEventKey: null,
    },
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function fmtVal(val, fmt) {
    if (val === null || val === undefined) return "—";
    if (fmt === "pct") return `${Number(val).toFixed(2)}%`;
    if (fmt === "score5") return Number(val).toFixed(2);
    if (fmt === "sec") return `${Number(val).toFixed(2)}s`;
    return String(val);
  }

  function badgeHtml(passed, label) {
    if (passed === true) return `<span class="badge badge-pass">${esc(label || "PASS")}</span>`;
    if (passed === false) return `<span class="badge badge-fail">${esc(label || "FAIL")}</span>`;
    return `<span class="badge badge-pending">${esc(label || "待评")}</span>`;
  }

  function getDisplayTracks() {
    const dt = state.meta && Array.isArray(state.meta.display_tracks) && state.meta.display_tracks.length
      ? state.meta.display_tracks
      : ["text", "asr"];
    return dt;
  }

  function trackName(tk) {
    return tk === "asr" ? "End-to-End Audio→ASR" : "Thinker Text";
  }

  async function init() {
    try {
      const [resp, speechEnds] = await Promise.all([
        fetch("./data/models.json", { cache: "no-cache" }),
        fetch("./data/user_speech_ends.json", { cache: "no-cache" })
          .then((r) => (r.ok ? r.json() : {}))
          .catch(() => ({})),
      ]);
      if (!resp.ok) throw new Error(`加载 data/models.json 失败 (${resp.status})`);
      state.meta = await resp.json();
      state.userSpeechEnds = speechEnds && typeof speechEnds === "object" ? speechEnds : {};
      if (!state.meta.models.length) throw new Error("暂无已评测模型数据");
      const params = new URLSearchParams(location.search);
      const reqModel = params.get("model");
      state.modelId = (reqModel && state.meta.models.some((m) => m.id === reqModel))
        ? reqModel
        : defaultCaseModelId();

      const displayTracks = getDisplayTracks();
      state.track = state.meta.default_track && displayTracks.includes(state.meta.default_track)
        ? state.meta.default_track
        : displayTracks[0];

      // Populate model selector grouped by per-case availability
      populateModelSelector();

      // Populate track selector (hide when site uses a single official track)
      const trackSel = $("track");
      const trackLbl = document.querySelector('label[for="track"]');
      trackSel.innerHTML = displayTracks.map((tk) => `<option value="${esc(tk)}">${esc(trackName(tk))} 轨</option>`).join("");
      trackSel.value = state.track;
      const singleTrack = displayTracks.length <= 1;
      trackSel.hidden = singleTrack;
      if (trackLbl) trackLbl.hidden = singleTrack;

      // Populate group filter
      const grpSel = $("group");
      grpSel.innerHTML = `<option value="">全部</option>` + (state.meta.groups || []).map((g) => `<option value="${esc(g)}">${esc(g)}</option>`).join("");

      bindEvents();
      renderCoverage();
      renderScoresView();

      syncModelSelectorAvailability();
      if (params.get("view") === "cases") {
        await switchView("cases", params.get("case"));
      }
    } catch (err) {
      $("error").hidden = false;
      $("error").textContent = String(err);
    }
  }

  function bindEvents() {
    $("show-scores").addEventListener("click", () => switchView("scores"));
    $("show-cases").addEventListener("click", () => switchView("cases"));
    $("model").addEventListener("change", async (e) => {
      $("error").hidden = true;
      state.modelId = e.target.value;
      if (state.view === "cases" && !hasCases(getModel())) {
        state.modelId = defaultCaseModelId();
        $("model").value = state.modelId;
      }
      renderCoverage();
      renderScoresView();
      if (state.view === "cases") await loadAndRenderCases();
    });
    $("track").addEventListener("change", () => {
      state.track = $("track").value;
      renderScoresView();
      if (state.view === "cases") applyFilterAndRender();
    });
    $("query").addEventListener("input", () => { state.page = 0; applyFilterAndRender(); });
    $("group").addEventListener("change", () => { state.page = 0; applyFilterAndRender(); });
    $("outcome").addEventListener("change", () => { state.page = 0; applyFilterAndRender(); });
    $("prev-page").addEventListener("click", () => { if (state.page > 0) { state.page--; renderCaseList(); } });
    $("next-page").addEventListener("click", () => {
      const maxPage = Math.max(0, Math.ceil(state.filtered.length / PAGE_SIZE) - 1);
      if (state.page < maxPage) { state.page++; renderCaseList(); }
    });
    $("prev-case").addEventListener("click", () => stepCase(-1));
    $("next-case").addEventListener("click", () => stepCase(1));
    document.querySelectorAll('[data-dialogue-action="toggle"]').forEach((btn) => {
      btn.addEventListener("click", () => toggleTimelinePlayback());
    });
    document.querySelectorAll('[data-dialogue-action="restart"]').forEach((btn) => {
      btn.addEventListener("click", () => {
        seekTimeline(0, { jumpUnit: true, keepPlaying: true });
        if (!state.tl.playing) startTimelinePlayback();
      });
    });
    const rangeEl = $("timeline-range");
    if (rangeEl) {
      rangeEl.addEventListener("input", () => {
        seekTimeline(Number(rangeEl.value), { jumpUnit: true, keepPlaying: state.tl.playing });
      });
    }
    const zoomEl = $("timeline-zoom");
    if (zoomEl) {
      zoomEl.addEventListener("change", () => {
        renderTimelineChart();
        drawTimelinePos(state.tl.t, false);
      });
    }
    const locateEl = $("locate-audio");
    if (locateEl) {
      locateEl.addEventListener("click", () => {
        if (state.tokenView && state.tl.tokData) {
          const u = Math.max(0, Math.floor(state.tl.t / state.tl.unitS));
          state.tokenView.jump(u, { notify: false });
        }
      });
    }
  }

  function fmtSec(s) {
    const v = Math.max(0, Number(s) || 0);
    return `${v.toFixed(2)}s`;
  }

  function syncToggleButtons() {
    const playing = state.tl.playing;
    document.querySelectorAll('[data-dialogue-action="toggle"]').forEach((btn) => {
      btn.textContent = playing ? "⏸ 暂停播放" : "▶ 开始播放";
      btn.setAttribute("aria-pressed", String(playing));
    });
  }

  function resolveUserSpeechTiming(c, audioElDur = null) {
    const rec = c && c.id ? state.userSpeechEnds[c.id] : null;
    let rawDur = Number(c && c.input_duration_s);
    if (!Number.isFinite(rawDur) || rawDur <= 0) {
      if (Number.isFinite(audioElDur) && audioElDur > 0) rawDur = audioElDur;
      else if (rec && Number.isFinite(Number(rec.raw_duration_s)) && Number(rec.raw_duration_s) > 0) rawDur = Number(rec.raw_duration_s);
      else rawDur = 15.0;
    }
    const rawAudioDur = (rec && Number.isFinite(Number(rec.raw_duration_s)) && Number(rec.raw_duration_s) > 0)
      ? Number(rec.raw_duration_s)
      : (Number.isFinite(audioElDur) && audioElDur > 0 ? audioElDur : rawDur);
    let speechEnd = rawAudioDur;
    if (rec && Number.isFinite(Number(rec.speech_end_s)) && Number(rec.speech_end_s) > 0) {
      speechEnd = Math.min(rawAudioDur, Number(rec.speech_end_s));
    }
    const trimmedSilence = Math.max(0, rawAudioDur - speechEnd);
    return { rawDur, rawAudioDur, speechEnd, trimmedSilence };
  }

  function stopStandaloneInpWatcher() {
    const tl = state.tl;
    if (tl.standaloneInpRaf) {
      cancelAnimationFrame(tl.standaloneInpRaf);
      tl.standaloneInpRaf = 0;
    }
  }

  function stopTimelinePlayback() {
    const tl = state.tl;
    tl.playing = false;
    stopStandaloneInpWatcher();
    if (tl.raf) {
      cancelAnimationFrame(tl.raf);
      tl.raf = 0;
    }
    const inp = $("case-input-audio");
    const out = $("case-output-audio");
    if (inp && !inp.paused) inp.pause();
    if (out && !out.paused) out.pause();
    syncToggleButtons();
  }

  function syncAudioElements(t, shouldPlay) {
    const tl = state.tl;
    const inp = $("case-input-audio");
    const out = $("case-output-audio");
    if (inp) {
      const inRange = tl.inputDur > 0 && t >= 0 && t < tl.inputDur - 0.03;
      if (inRange) {
        if (Math.abs((inp.currentTime || 0) - t) > 0.25) {
          try { inp.currentTime = t; } catch (_) {}
        }
        if (shouldPlay && inp.paused) inp.play().catch(() => {});
      } else if (!inp.paused) {
        inp.pause();
      }
    }
    if (out) {
      const relOut = t - tl.outputStart;
      const inOut = tl.outputDur > 0 && relOut >= 0 && relOut < tl.outputDur - 0.03;
      if (inOut) {
        if (Math.abs((out.currentTime || 0) - relOut) > 0.25) {
          try { out.currentTime = relOut; } catch (_) {}
        }
        if (shouldPlay && out.paused) out.play().catch(() => {});
      } else if (!out.paused) {
        out.pause();
      }
    }
  }

  function startTimelinePlayback() {
    const tl = state.tl;
    stopStandaloneInpWatcher();
    if (tl.t >= tl.totalDur - 0.05) tl.t = 0;
    tl.playing = true;
    tl.baseT = tl.t;
    tl.startPerf = performance.now();
    syncToggleButtons();
    syncAudioElements(tl.t, true);
    const tick = () => {
      if (!tl.playing) return;
      const nowT = tl.baseT + (performance.now() - tl.startPerf) / 1000;
      if (nowT >= tl.totalDur) {
        tl.t = tl.totalDur;
        drawTimelinePos(tl.t, true);
        stopTimelinePlayback();
        return;
      }
      tl.t = nowT;
      syncAudioElements(tl.t, true);
      const follow = Boolean($("follow-audio") && $("follow-audio").checked);
      drawTimelinePos(tl.t, follow);
      tl.raf = requestAnimationFrame(tick);
    };
    tl.raf = requestAnimationFrame(tick);
  }

  function toggleTimelinePlayback() {
    if (state.tl.playing) stopTimelinePlayback();
    else startTimelinePlayback();
  }

  function seekTimeline(sec, { jumpUnit = false, keepPlaying = false } = {}) {
    const tl = state.tl;
    const t = Math.max(0, Math.min(tl.totalDur || 0, Number(sec) || 0));
    tl.t = t;
    tl.baseT = t;
    tl.startPerf = performance.now();
    syncAudioElements(t, keepPlaying && tl.playing);
    const follow = Boolean($("follow-audio") && $("follow-audio").checked);
    drawTimelinePos(t, follow);
    if (jumpUnit && state.tokenView && tl.tokData) {
      const u = Math.max(0, Math.floor(t / tl.unitS));
      state.tokenView.setTime(t, follow);
      if (follow) state.tokenView.jump(u, { notify: false });
    }
  }

  function buildTimelineEvents(c, tokData) {
    const tl = state.tl;
    const events = [];
    const unitS = tokData ? (Number(tokData.unit_duration_ms || 500) / 1000) : 0.5;
    tl.unitS = unitS;

    const inpAud = $("case-input-audio");
    const outAud = $("case-output-audio");
    const inpAudDur = (inpAud && Number.isFinite(inpAud.duration) && inpAud.duration > 0) ? inpAud.duration : null;
    const { rawDur, rawAudioDur, speechEnd, trimmedSilence } = resolveUserSpeechTiming(c, inpAudDur);

    let outputDur = Number(c.output_audio_s || 0);
    if ((!outputDur || !Number.isFinite(outputDur)) && outAud && Number.isFinite(outAud.duration)) outputDur = outAud.duration;

    // Keep Assistant output strictly at real inference timestamps (never shift by visual silence trimming).
    let outputStart = c.first_audio_wall_s != null
      ? Number(c.first_audio_wall_s)
      : (c.ttfa_s != null ? Math.max(0, rawDur + Number(c.ttfa_s)) : rawDur);
    if (!Number.isFinite(outputStart)) outputStart = rawDur;

    events.push({
      lane: "user",
      start: 0,
      end: speechEnd,
      label: trimmedSilence > 0.15
        ? `用户提问（语音至 ${fmtSec(speechEnd)}，已裁尾静音 ${trimmedSilence.toFixed(2)}s / 原 ${fmtSec(rawAudioDur)}）`
        : "用户提问",
      text: c.question || "用户语音提问",
      unit: 0,
    });

    let maxEnd = Math.max(speechEnd, trimmedSilence > 0.15 ? rawAudioDur : speechEnd, outputStart + outputDur, 1.0);
    if (tokData && Array.isArray(tokData.units)) {
      const posUnits = tokData.units.filter((u) => u.unit >= 0);
      if (posUnits.length) {
        const lastEnd = Math.max(...posUnits.map((u) => Number(u.input_end_s || ((u.unit + 1) * unitS))));
        maxEnd = Math.max(maxEnd, lastEnd);
      }
      const thinkSet = new Set((tokData.minecpm_thought_chunks || []).map((x) => Number(x.unit_index)));
      const thinkTextByUnit = new Map();
      if (Array.isArray(c.thinking_units)) {
        for (const tu of c.thinking_units) thinkTextByUnit.set(Number(tu.unit_index), tu.thought_text || "");
      }
      // Build thinking lane bars (coalesce contiguous thinking units only in event list; keep per-unit bars on chart)
      for (const u of posUnits) {
        const s = Number(u.input_start_s ?? (u.unit * unitS));
        const e = Number(u.input_end_s ?? ((u.unit + 1) * unitS));
        const dec = String(u.decoded || "");
        const hasThink = thinkSet.has(u.unit) || dec.includes("<think>");
        if (hasThink) {
          const m = dec.match(/<think>([\s\S]*?)(?:<\/think>|<\|chunk_eos\|>|$)/);
          const body = (thinkTextByUnit.get(u.unit) || (m ? m[1] : "")).trim();
          events.push({
            lane: "think",
            start: s,
            end: e,
            label: `u${u.unit} <think>`,
            text: body || "<think>",
            unit: u.unit,
          });
        }
        const isSpeak = u.is_listen === false || dec.includes("<|speak|>");
        if (isSpeak) {
          const clean = dec
            .replace(/<think>[\s\S]*?(?:<\/think>|$)/g, "")
            .replace(/<\|?[a-zA-Z0-9_\/]+\|?>/g, "")
            .trim();
          events.push({
            lane: "assistant",
            start: s,
            end: e,
            label: `u${u.unit} 发言`,
            text: clean || "(音频输出中)",
            unit: u.unit,
          });
        }
      }
    } else if (outputDur > 0) {
      events.push({
        lane: "assistant",
        start: outputStart,
        end: outputStart + outputDur,
        label: "模型回复",
        text: c.asr_response || "模型合成语音回复",
        unit: null,
      });
    }

    tl.rawInputDur = rawAudioDur;
    tl.inputDur = speechEnd;
    tl.trimmedSilence = trimmedSilence;
    tl.outputStart = outputStart;
    tl.outputDur = outputDur;
    tl.totalDur = Math.max(maxEnd, 1.0);
    tl.events = events;
    tl.tokData = tokData || null;
  }

  function renderTimelineChart() {
    const tl = state.tl;
    const chart = $("timeline-chart");
    const evHost = $("timeline-events");
    const rangeEl = $("timeline-range");
    if (!chart || !rangeEl) return;

    rangeEl.max = String(tl.totalDur.toFixed(2));
    rangeEl.value = String(Math.min(tl.t, tl.totalDur).toFixed(2));

    const hasThink = tl.events.some((e) => e.lane === "think");
    const legThink = $("leg-think");
    if (legThink) legThink.hidden = !hasThink;

    const hasTrim = tl.trimmedSilence > 0.15;
    const legHost = $("timeline-legend");
    if (legHost) {
      let trimPill = $("leg-user-trim");
      if (hasTrim) {
        if (!trimPill) {
          trimPill = document.createElement("span");
          trimPill.id = "leg-user-trim";
          legHost.appendChild(trimPill);
        }
        trimPill.hidden = false;
        trimPill.style.cssText = "background:#eef4f0;color:#2f5440;border:1px dashed #8eb09b;font-weight:500;";
        trimPill.textContent = `用户说话结束 ${fmtSec(tl.inputDur)}（已视觉裁剪末尾 ${tl.trimmedSilence.toFixed(2)}s 静音 · 原音频 ${fmtSec(tl.rawInputDur)}，推理输入未改）`;
      } else if (trimPill) {
        trimPill.hidden = true;
      }
    }

    const pxPerSec = Number(($("timeline-zoom") && $("timeline-zoom").value) || 22);
    const width = Math.max(520, Math.round(tl.totalDur * pxPerSec + 72));
    chart.style.width = `${width}px`;

    const tickStep = tl.totalDur > 60 ? 10 : tl.totalDur > 25 ? 5 : 2;
    let ticksHtml = "";
    for (let s = 0; s <= tl.totalDur + 0.001; s += tickStep) {
      const pct = (100 * Math.min(s, tl.totalDur)) / tl.totalDur;
      ticksHtml += `<span class="timeline-tick" style="left:${pct.toFixed(3)}%">${s.toFixed(0)}s</span>`;
    }

    const lanes = [
      ["user", "用户提问", "tl-user"],
      ...(hasThink ? [["think", "边听边想", "tl-think"]] : []),
      ["assistant", "模型回复", "tl-assistant"],
    ];
    const qEndPct = (100 * Math.min(tl.inputDur, tl.totalDur)) / tl.totalDur;
    const rawEndPct = hasTrim ? (100 * Math.min(tl.rawInputDur, tl.totalDur)) / tl.totalDur : null;
    const qEndTitle = hasTrim
      ? `用户说话结束 ${fmtSec(tl.inputDur)}（已视觉裁剪末尾 ${tl.trimmedSilence.toFixed(2)}s 静音；原音频 ${fmtSec(tl.rawInputDur)}，推理输入未改）`
      : `用户提问结束 (${fmtSec(tl.inputDur)})`;
    const rawEndMarker = (rawEndPct != null && rawEndPct > qEndPct + 0.05)
      ? `<div style="position:absolute;top:0;bottom:0;left:${rawEndPct.toFixed(3)}%;width:0;border-left:1px dotted #a9b8ae;opacity:0.75;pointer-events:none;z-index:2;" title="${esc(`原音频末尾 ${fmtSec(tl.rawInputDur)}（末尾 ${tl.trimmedSilence.toFixed(2)}s 为静音，仅可视化裁剪，推理输入保持原样）`)}"></div>`
      : "";

    let lanesHtml = `<div class="timeline-ruler" data-track="ruler">${ticksHtml}</div>`;
    for (const [laneKey, laneLabel, cls] of lanes) {
      const bars = tl.events
        .map((ev, idx) => ({ ev, idx }))
        .filter(({ ev }) => ev.lane === laneKey)
        .map(({ ev, idx }) => {
          const left = (100 * Math.max(0, ev.start)) / tl.totalDur;
          const w = (100 * Math.max(0.08, ev.end - ev.start)) / tl.totalDur;
          return `<button type="button" class="timeline-bar ${cls}" data-ev-idx="${idx}" data-tl-start="${ev.start}" data-tl-end="${ev.end}" style="left:${left.toFixed(3)}%;width:${Math.min(100 - left, w).toFixed(3)}%" title="${esc(ev.label + ' · ' + fmtSec(ev.start) + '–' + fmtSec(ev.end) + ' · ' + ev.text)}">${esc(ev.text)}</button>`;
        })
        .join("");
      lanesHtml += `<div class="timeline-lane"><div class="timeline-lane-label">${laneLabel}</div><div class="timeline-track" data-track="${laneKey}"><div class="timeline-qend" style="left:${qEndPct.toFixed(3)}%;border-left-color:#2d6c50;" title="${esc(qEndTitle)}"></div>${rawEndMarker}${bars}</div></div>`;
    }
    lanesHtml += `<div class="timeline-cursor-area"><div class="timeline-cursor" id="timeline-cursor"><span>0.00s</span></div></div>`;
    chart.innerHTML = lanesHtml;

    chart.onclick = (e) => {
      const bar = e.target.closest("[data-ev-idx]");
      if (bar) {
        const ev = tl.events[Number(bar.dataset.evIdx)];
        if (ev) seekTimeline(ev.start, { jumpUnit: true, keepPlaying: tl.playing });
        return;
      }
      const track = e.target.closest("[data-track]");
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(rect.width, 1)));
      seekTimeline(frac * tl.totalDur, { jumpUnit: true, keepPlaying: tl.playing });
    };

    // Event list: coalesce contiguous assistant speak units into readable turn blocks while keeping each think unit clickable
    if (evHost) {
      const listRows = [];
      let curSpeak = null;
      const flushSpeak = () => {
        if (!curSpeak) return;
        listRows.push(curSpeak);
        curSpeak = null;
      };
      for (const ev of tl.events) {
        if (ev.lane === "assistant" && ev.unit != null) {
          if (curSpeak && ev.start <= curSpeak.end + tl.unitS * 1.1) {
            curSpeak.end = ev.end;
            if (ev.text && ev.text !== "(音频输出中)") curSpeak.texts.push(ev.text);
          } else {
            flushSpeak();
            curSpeak = { lane: "assistant", start: ev.start, end: ev.end, unit: ev.unit, label: `模型口播 (u${ev.unit} 起)`, texts: ev.text && ev.text !== "(音频输出中)" ? [ev.text] : [] };
          }
        } else {
          flushSpeak();
          listRows.push({ lane: ev.lane, start: ev.start, end: ev.end, unit: ev.unit, label: ev.label, texts: [ev.text] });
        }
      }
      flushSpeak();
      evHost.innerHTML = listRows
        .map((r, i) => {
          const body = r.texts.join(" ").trim() || "(语音段)";
          const tag = r.lane === "user" ? "用户" : r.lane === "think" ? "思考" : "回复";
          const trimTag = (r.lane === "user" && hasTrim)
            ? ` <span style="color:var(--muted);font-size:11px;">[可视化已裁尾静音 ${tl.trimmedSilence.toFixed(2)}s / 原 ${fmtSec(tl.rawInputDur)}]</span>`
            : "";
          return `<button type="button" class="tl-event" data-lane="${r.lane}" data-ev-start="${r.start}" data-ev-end="${r.end}" data-ev-unit="${r.unit ?? ""}">
            <span class="tl-ev-time">${tag} · ${fmtSec(r.start)}–${fmtSec(r.end)}</span>
            <span>${esc(body.slice(0, 220))}${body.length > 220 ? "…" : ""}${trimTag}</span>
          </button>`;
        })
        .join("");
      evHost.onclick = (e) => {
        const btn = e.target.closest(".tl-event");
        if (!btn) return;
        seekTimeline(Number(btn.dataset.evStart), { jumpUnit: true, keepPlaying: tl.playing });
      };
    }
  }

  function drawTimelinePos(seconds, follow = false) {
    const tl = state.tl;
    const t = Math.max(0, Math.min(tl.totalDur || 1, Number(seconds) || 0));
    const pct = tl.totalDur > 0 ? (100 * t) / tl.totalDur : 0;

    const rangeEl = $("timeline-range");
    if (rangeEl && document.activeElement !== rangeEl) rangeEl.value = t.toFixed(2);
    const timeOut = $("timeline-time");
    if (timeOut) timeOut.textContent = `${t.toFixed(2)} / ${tl.totalDur.toFixed(2)} s`;

    const cursor = $("timeline-cursor");
    if (cursor) {
      cursor.style.left = `${pct.toFixed(3)}%`;
      const sp = cursor.querySelector("span");
      if (sp) sp.textContent = fmtSec(t);
    }

    const scroll = $("timeline-scroll");
    if (follow && scroll && tl.totalDur > 0) {
      const px = 72 + ((scroll.scrollWidth - 72) * t) / tl.totalDur;
      if (px < scroll.scrollLeft + 90 || px > scroll.scrollLeft + scroll.clientWidth - 90) {
        scroll.scrollLeft = Math.max(0, px - scroll.clientWidth * 0.45);
      }
    }

    const chart = $("timeline-chart");
    if (chart) {
      chart.querySelectorAll("[data-tl-start]").forEach((bar) => {
        const active = Number(bar.dataset.tlStart) <= t && t < Number(bar.dataset.tlEnd);
        bar.classList.toggle("active", active);
      });
    }
    const evHost = $("timeline-events");
    if (evHost) {
      let firstActive = null;
      evHost.querySelectorAll(".tl-event").forEach((row) => {
        const active = Number(row.dataset.evStart) <= t && t < Number(row.dataset.evEnd);
        row.classList.toggle("active", active);
        if (active && !firstActive && row.dataset.lane !== "user") firstActive = row;
      });
      if (follow && firstActive) {
        const key = `${firstActive.dataset.lane}:${firstActive.dataset.evStart}`;
        if (tl.lastEventKey !== key) {
          tl.lastEventKey = key;
          evHost.scrollTo({ top: Math.max(0, firstActive.offsetTop - 24), behavior: "smooth" });
        }
      }
    }

    const nowEl = $("timeline-now");
    if (nowEl) {
      const u = Math.max(0, Math.floor(t / tl.unitS));
      const inQ = t < tl.inputDur;
      const inTrimmedTail = !inQ && tl.trimmedSilence > 0.15 && t < tl.rawInputDur;
      const inOut = t >= tl.outputStart && t < tl.outputStart + tl.outputDur;
      const qStage = inQ ? "用户提问中" : inTrimmedTail ? "提问结束（原音频尾静音）" : "提问结束";
      const stage = [qStage, inOut ? "模型发言中" : "静音/思考"].join(" · ");
      nowEl.textContent = tl.tokData
        ? `当前位置 ${fmtSec(t)} / ${fmtSec(tl.totalDur)} · unit ${u} (${(tl.unitS * 1000).toFixed(0)}ms) · ${stage}`
        : `当前位置 ${fmtSec(t)} / ${fmtSec(tl.totalDur)} · ${stage}`;
    }

    if (state.tokenView && tl.tokData) {
      state.tokenView.setTime(t, follow);
    }
  }

  function getModel() {
    return state.meta.models.find((m) => m.id === state.modelId) || state.meta.models[0];
  }

  function hasCases(m) {
    return Boolean(m && m.has_cases !== false);
  }

  function defaultCaseModelId() {
    const found = (state.meta && state.meta.models || []).find((m) => hasCases(m));
    return found ? found.id : state.meta.models[0].id;
  }

  function populateModelSelector() {
    const modelSel = $("model");
    const withCases = state.meta.models.filter((m) => hasCases(m));
    const scoreOnly = state.meta.models.filter((m) => !hasCases(m));
    if (scoreOnly.length && withCases.length) {
      const opt = (m, suffix = "") => `<option value="${esc(m.id)}" data-has-cases="${hasCases(m) ? "1" : "0"}">${esc(m.name)}${suffix}</option>`;
      modelSel.innerHTML =
        `<optgroup label="含 100 条抽样逐案例（ON / OFF 同题对照）">${withCases.map((m) => opt(m)).join("")}</optgroup>` +
        `<optgroup label="仅总榜与分子集统计（基线模型 · 全量 1,000 题成绩）">${scoreOnly.map((m) => opt(m, " [仅总分]")).join("")}</optgroup>`;
    } else {
      modelSel.innerHTML = state.meta.models.map((m) => `<option value="${esc(m.id)}" data-has-cases="${hasCases(m) ? "1" : "0"}">${esc(m.name)}</option>`).join("");
    }
    modelSel.value = state.modelId;
  }

  function syncModelSelectorAvailability() {
    const modelSel = $("model");
    if (!modelSel) return;
    const inCases = state.view === "cases";
    modelSel.querySelectorAll("option[data-has-cases='0']").forEach((opt) => {
      opt.disabled = inCases;
    });
    if (inCases && !hasCases(getModel())) {
      state.modelId = defaultCaseModelId();
    }
    modelSel.value = state.modelId;
  }

  function formatTtfaTooltip(ts) {
    if (!ts) return "";
    const parts = [`TTFA ≥0均值 ${ts.clamped_mean_s.toFixed(2)}s`, `P90 ${ts.clamped_p90_s.toFixed(2)}s`];
    if (ts.is_signed) {
      if (ts.pos_only_mean_s != null) parts.push(`非抢话均值 ${ts.pos_only_mean_s.toFixed(2)}s (n=${ts.pos_only_n})`);
      if (ts.signed_median_s != null) parts.push(`有符号中位 ${ts.signed_median_s >= 0 ? "+" : ""}${ts.signed_median_s.toFixed(2)}s`);
      if (ts.early_pct != null) parts.push(`提前抢答占比 ${ts.early_pct}%`);
    }
    return parts.join(" · ");
  }

  function renderCoverage() {
    const m = getModel();
    const dt = getDisplayTracks();
    const trackChip = dt.length === 1 ? `评测口径：${trackName(dt[0])}` : "评测口径：Text + Audio→ASR 双轨";
    const ts = m.ttfa_summary;
    const chips = [
      `本机模型数：${state.meta.models.length}`,
      trackChip,
      `总榜样本：${m.completed_outputs} / ${m.total_items}`,
      hasCases(m) && m.sampled_case_count ? `公开逐案例：${m.sampled_case_count} 条（4 分类 × 25）` : (!hasCases(m) ? "公开逐案例：仅总榜与分子集统计" : null),
      ts ? `TTFA (≥0均值)：${ts.clamped_mean_s.toFixed(2)}s (P90 ${ts.clamped_p90_s.toFixed(2)}s)` : (m.mean_latency_s != null ? `平均耗时：${m.mean_latency_s}s` : null),
      ts && ts.is_signed && ts.pos_only_mean_s != null ? `非抢话 TTFA：${ts.pos_only_mean_s.toFixed(2)}s (有符号中位 ${ts.signed_median_s >= 0 ? "+" : ""}${ts.signed_median_s.toFixed(2)}s)` : null,
      m.mean_audio_s != null ? `平均回复时长：${m.mean_audio_s}s` : null,
      `Judge：${m.judge_family}`,
      `更新时间：${state.meta.updated_at}`,
    ].filter(Boolean);
    $("coverage").innerHTML = chips.map((c) => `<span>${esc(c)}</span>`).join("");
  }

  function renderScoresView() {
    const m = getModel();
    const ref = state.meta.reference;
    const cols = ref.columns || [];
    const displayTracks = getDisplayTracks();

    // 1. Multi-model comparison table grouped cleanly by model category
    const colSpan = cols.length + 1;
    let html = `<table class="metrics"><thead><tr><th>模型 / 口径</th>`;
    for (const c of cols) html += `<th>${esc(c.label)}</th>`;
    html += `</tr></thead><tbody>`;

    // Group 0: Local evaluated models
    const localTrackDesc = displayTracks.length === 1
      ? `官方 ${displayTracks[0] === "asr" ? "Audio→ASR" : "Thinker Text"} 口径`
      : "双轨";
    html += `<tr class="metric-group-row is-local"><td colspan="${colSpan}">本机实测模型<span class="group-count">${state.meta.models.length} 个模型 · ${localTrackDesc}</span></td></tr>`;
    for (const lm of state.meta.models) {
      for (const tk of displayTracks) {
        const td = lm.tracks[tk];
        const tlabel = tk === "text" ? "Thinker Text" : "Audio→ASR";
        const statusTag = td.status === "complete" ? tlabel : `${tlabel} · 待补`;
        const ttfaTip = formatTtfaTooltip(lm.ttfa_summary);
        const casePill = hasCases(lm) && lm.sampled_case_count
          ? `<span class="tag-pill" style="background:#dff2e8;color:#155d3b;">含 ${lm.sampled_case_count} 逐案例</span>`
          : "";
        html += `<tr class="metric-local"><td>${esc(lm.name)}<span class="tag-pill">${esc(statusTag)}</span>${casePill}</td>`;
        for (const c of cols) {
          const tipAttr = (c.key === "ttfa_s" && ttfaTip) ? ` title="${esc(ttfaTip)}" style="cursor:help; text-decoration:underline dotted #8aa0c8;"` : "";
          html += `<td${tipAttr}><strong>${esc(fmtVal(td.values[c.key], c.fmt))}</strong></td>`;
        }
        html += `</tr>`;
      }
    }

    // Grouped reference rows preserving group order
    const refGroups = [];
    const byGroup = new Map();
    for (const r of ref.rows || []) {
      const g = r.group || "官方参考模型";
      if (!byGroup.has(g)) {
        byGroup.set(g, []);
        refGroups.push(g);
      }
      byGroup.get(g).push(r);
    }
    for (const g of refGroups) {
      const items = byGroup.get(g);
      html += `<tr class="metric-group-row"><td colspan="${colSpan}">${esc(g)}<span class="group-count">${items.length}</span></td></tr>`;
      for (const r of items) {
        html += `<tr class="metric-reference"><td>${esc(r.name)}<span class="tag-pill">${esc(r.tag)}</span></td>`;
        for (const c of cols) {
          html += `<td>${esc(fmtVal(r.values[c.key], c.fmt))}</td>`;
        }
        html += `</tr>`;
      }
    }
    html += `</tbody></table>`;
    $("model-summary").innerHTML = html;
    const noteParts = [ref.note || "", state.meta.sampled_cases_note || ""].filter(Boolean);
    $("comparison-note").textContent = noteParts.join(" ");

    // 2. Per-split table for currently selected model & track
    const tdata = m.tracks[state.track];
    $("score-model").textContent = `${m.name} · ${state.track === "text" ? "Thinker Text 轨" : "End-to-End Audio→ASR 轨"} · ${m.protocol}`;
    let shtml = `<table class="metrics"><thead><tr><th>分类 / 子集</th><th>样本数</th><th>指标</th><th>分数</th><th>补充统计</th></tr></thead><tbody>`;
    for (const row of tdata.details || []) {
      const valStr = row.value == null ? "待评判" : (row.metric_label.includes("%") ? `${Number(row.value).toFixed(2)}%` : Number(row.value).toFixed(2));
      shtml += `<tr><td>${esc(row.split)}</td><td>${esc(row.n ?? "—")}</td><td>${esc(row.metric_label)}</td><td><strong>${esc(valStr)}</strong></td><td>${esc(row.extra ?? "—")}</td></tr>`;
    }
    shtml += `</tbody></table>`;
    $("split-scores").innerHTML = shtml;

    const gloss = (state.meta.glossary || []).map(([k, v]) => `<strong>${esc(k)}：</strong>${esc(v)}`).join(" &nbsp;|&nbsp; ");
    $("glossary").innerHTML = gloss;

    // 3. Featured cases
    const fgrid = $("featured-grid");
    const fsub = $("featured-sub");
    const fcases = m.featured_cases || [];
    const modelHasCases = hasCases(m);
    if (fsub) {
      fsub.textContent = modelHasCases
        ? "按分类精选典型错例与通过案例，点击卡片直达对应逐案例（含音频、裁剪后用户静音时间轴与 Token 序列）"
        : "该基线模型在公开页仅展示全量 1,000 题总榜、分子集成绩与下方代表性回复摘录；完整音频与逐 Unit Token 序列请查看 MineCPM V1.8.6（ON / OFF）100 抽样案例。";
    }
    if (!fcases.length) {
      fgrid.innerHTML = `<p class="notice">暂无代表案例（等待推理或评判完成后自动生成）。</p>`;
    } else if (modelHasCases) {
      fgrid.innerHTML = fcases.map((fc) => `
        <button type="button" class="featured-card" data-case-id="${esc(fc.id)}">
          <div class="featured-card-head">
            <span>${esc(fc.id)} · ${esc(fc.group)}</span>
            ${badgeHtml(fc.passed, fc.passed === true ? "通过" : fc.passed === false ? "错例" : "参考")}
          </div>
          <p class="muted"><strong>标准答案 / 约束：</strong>${esc(fc.reference)}</p>
          <p><strong>输入：</strong>${esc(fc.question_preview)}</p>
          <p><strong>回复：</strong>${esc(fc.response_preview)}</p>
        </button>
      `).join("");
      fgrid.querySelectorAll(".featured-card").forEach((btn) => {
        btn.addEventListener("click", () => switchView("cases", btn.dataset.caseId));
      });
    } else {
      fgrid.innerHTML =
        `<div style="grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;padding:.55rem .8rem;border:1px dashed #c7d4ee;border-radius:8px;background:#f5f8ff;font-size:.86rem;color:#334a78;">` +
        `<span>当前选中的基线模型仅含总分与摘录，未打包其 1,000 题逐案例音频。</span>` +
        `<button type="button" id="jump-v186-cases" style="min-height:2rem;padding:.25rem .7rem;font-size:.84rem;background:#2c54a4;color:#fff;border-color:#2c54a4;">查看 MineCPM V1.8.6（ON / OFF）100 抽样逐案例 →</button>` +
        `</div>` +
        fcases.map((fc) => `
          <div class="featured-card" style="cursor:default;">
            <div class="featured-card-head">
              <span>${esc(fc.id)} · ${esc(fc.group)}</span>
              ${badgeHtml(fc.passed, fc.passed === true ? "通过" : fc.passed === false ? "错例" : "参考")}
            </div>
            <p class="muted"><strong>标准答案 / 约束：</strong>${esc(fc.reference)}</p>
            <p><strong>输入：</strong>${esc(fc.question_preview)}</p>
            <p><strong>回复：</strong>${esc(fc.response_preview)}</p>
          </div>
        `).join("");
      const jumpBtn = $("jump-v186-cases");
      if (jumpBtn) {
        jumpBtn.addEventListener("click", () => {
          state.modelId = defaultCaseModelId();
          $("model").value = state.modelId;
          renderCoverage();
          renderScoresView();
          switchView("cases");
        });
      }
    }
  }

  async function switchView(view, targetCaseId = null) {
    $("error").hidden = true;
    if (view !== "cases") stopTimelinePlayback();
    state.view = view;
    if (view === "cases" && !hasCases(getModel())) {
      state.modelId = defaultCaseModelId();
      renderCoverage();
      renderScoresView();
    }
    syncModelSelectorAvailability();
    $("show-scores").setAttribute("aria-pressed", String(view === "scores"));
    $("show-cases").setAttribute("aria-pressed", String(view === "cases"));
    $("score-view").hidden = view !== "scores";
    $("cases-section").hidden = view !== "cases";
    if (view === "cases") {
      await loadAndRenderCases(targetCaseId);
    }
  }

  async function loadAndRenderCases(targetCaseId = null) {
    if (!hasCases(getModel())) {
      state.modelId = defaultCaseModelId();
      syncModelSelectorAvailability();
      renderCoverage();
    }
    const mid = state.modelId;
    if (!state.casesCache[mid]) {
      $("status").hidden = false;
      $("status").textContent = "正在读取案例列表…";
      $("case-detail").hidden = true;
      const resp = await fetch(`./models/${encodeURIComponent(mid)}/cases.json`, { cache: "no-cache" });
      if (!resp.ok) throw new Error(`加载案例失败 (${resp.status})`);
      const data = await resp.json();
      state.casesCache[mid] = data.cases || [];
    }
    if (targetCaseId) {
      $("query").value = "";
      $("group").value = "";
      $("outcome").value = "";
      state.selectedId = targetCaseId;
    }
    applyFilterAndRender(targetCaseId);
  }

  function applyFilterAndRender(targetCaseId = null) {
    const all = state.casesCache[state.modelId] || [];
    const q = $("query").value.trim().toLowerCase();
    const grp = $("group").value;
    const out = $("outcome").value;

    state.filtered = all.filter((c) => {
      if (grp && c.group !== grp) return false;
      const tr = (c.tracks || {})[state.track] || {};
      if (out === "pass" && tr.passed !== true) return false;
      if (out === "fail" && tr.passed !== false) return false;
      if (q) {
        const hay = `${c.id} ${c.group} ${c.question} ${c.reference} ${c.text_response || ""} ${c.asr_response || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const curM = getModel();
    const sampleNote = (curM && curM.total_items && all.length < curM.total_items)
      ? `（4 分类均匀抽样各 25 题，同题支持 ON / OFF 切换对比；总榜基于全量 ${curM.total_items} 题）`
      : "";
    $("case-count").textContent = `筛选命中 ${state.filtered.length} / ${all.length} 条案例${sampleNote}`;
    if (!state.filtered.length) {
      $("case-list").innerHTML = "";
      $("page-number").textContent = "0 / 0";
      $("status").hidden = false;
      $("status").textContent = "没有符合当前筛选条件的案例。";
      $("case-detail").hidden = true;
      return;
    }

    let idx = targetCaseId ? state.filtered.findIndex((c) => c.id === targetCaseId) : state.filtered.findIndex((c) => c.id === state.selectedId);
    if (idx < 0) idx = 0;
    state.selectedId = state.filtered[idx].id;
    state.page = Math.floor(idx / PAGE_SIZE);
    renderCaseList();
    renderCaseDetail(state.filtered[idx]);
  }

  function renderCaseList() {
    const start = state.page * PAGE_SIZE;
    const slice = state.filtered.slice(start, start + PAGE_SIZE);
    const totalPages = Math.max(1, Math.ceil(state.filtered.length / PAGE_SIZE));
    $("page-number").textContent = `${state.page + 1} / ${totalPages}`;
    $("prev-page").disabled = state.page <= 0;
    $("next-page").disabled = state.page >= totalPages - 1;

    $("case-list").innerHTML = slice.map((c) => {
      const tr = (c.tracks || {})[state.track] || {};
      const cur = c.id === state.selectedId ? ' aria-current="true"' : "";
      const tag = tr.passed === true ? "✓" : tr.passed === false ? "✗" : "·";
      return `<li><button type="button" data-id="${esc(c.id)}"${cur}>
        <span class="case-option-title">${tag} ${esc(c.id)}</span>
        <span class="case-option-meta">${esc(c.group)} · ${esc(tr.score_label || "—")}</span>
      </button></li>`;
    }).join("");

    $("case-list").querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const found = state.filtered.find((c) => c.id === btn.dataset.id);
        if (found) {
          state.selectedId = found.id;
          renderCaseList();
          renderCaseDetail(found);
        }
      });
    });
  }

  function stepCase(delta) {
    const idx = state.filtered.findIndex((c) => c.id === state.selectedId);
    if (idx < 0) return;
    const nxt = idx + delta;
    if (nxt < 0 || nxt >= state.filtered.length) return;
    state.selectedId = state.filtered[nxt].id;
    state.page = Math.floor(nxt / PAGE_SIZE);
    renderCaseList();
    renderCaseDetail(state.filtered[nxt]);
  }

  function renderCaseDetail(c) {
    $("status").hidden = true;
    $("case-detail").hidden = false;
    const idx = state.filtered.findIndex((x) => x.id === c.id);
    $("prev-case").disabled = idx <= 0;
    $("next-case").disabled = idx >= state.filtered.length - 1;

    const displayTracks = getDisplayTracks();
    const trText = (c.tracks || {}).text || {};
    const trAsr = (c.tracks || {}).asr || {};
    $("case-title").textContent = c.title;
    const metaParts = [];
    if (displayTracks.includes("text")) metaParts.push(`Thinker Text 轨：${badgeHtml(trText.passed, trText.score_label)}`);
    if (displayTracks.includes("asr")) metaParts.push(`Audio→ASR 轨：${badgeHtml(trAsr.passed, trAsr.score_label)}`);
    if (c.ttfa_s != null) {
      const sign = c.ttfa_s >= 0 ? "+" : "";
      const earlyNote = c.ttfa_s < 0 ? "（尾提示期间提前开口，计 0.00s）" : "";
      metaParts.push(`TTFA ${sign}${Number(c.ttfa_s).toFixed(2)}s${earlyNote}`);
    } else if (c.latency_s != null) {
      metaParts.push(`推理耗时 ${c.latency_s}s`);
    }
    if (c.output_audio_s != null) metaParts.push(`回复音频 ${c.output_audio_s}s`);
    metaParts.push(`回复词数 ${c.word_count}`);
    $("case-meta").innerHTML = metaParts.join(" &nbsp;·&nbsp; ");

    stopTimelinePlayback();
    state.tl.caseId = c.id;
    state.tl.t = 0;
    state.tl.baseT = 0;
    state.tl.lastEventKey = null;

    // Audio playback
    const userTiming = resolveUserSpeechTiming(c);
    const userAudioMeta = userTiming.trimmedSilence > 0.15
      ? ` <span style="font-weight:400;font-size:.82em;color:var(--muted);">（语音 0–${fmtSec(userTiming.speechEnd)} · 可视化已裁尾静音 ${userTiming.trimmedSilence.toFixed(2)}s / 原 ${fmtSec(userTiming.rawAudioDur)}）</span>`
      : ` <span style="font-weight:400;font-size:.82em;color:var(--muted);">（${fmtSec(userTiming.rawAudioDur)}）</span>`;
    let audioHtml = `<div class="audio-dual">`;
    if (c.input_audio) {
      audioHtml += `<div class="audio-box"><h4>用户提问音频（输入）${userAudioMeta}</h4><audio id="case-input-audio" controls preload="metadata" src="./${esc(c.input_audio)}"></audio></div>`;
    }
    if (c.output_audio) {
      const outFmt = String(c.output_audio).toLowerCase().endsWith(".mp3") ? "24 kHz · 64 kbps MP3" : "24 kHz WAV";
      audioHtml += `<div class="audio-box"><h4>模型合成语音（输出 ${outFmt}）</h4><audio id="case-output-audio" controls preload="metadata" src="./${esc(c.output_audio)}"></audio></div>`;
    }
    audioHtml += `</div>`;
    $("audio-area").innerHTML = audioHtml;

    const inpAud = $("case-input-audio");
    const outAud = $("case-output-audio");
    if (inpAud) {
      const clampStandaloneInput = () => {
        if (state.tl.caseId !== c.id || state.tl.playing || inpAud.paused) return false;
        const follow = Boolean($("follow-audio") && $("follow-audio").checked);
        if (state.tl.trimmedSilence > 0.05 && inpAud.currentTime >= state.tl.inputDur) {
          inpAud.pause();
          try { inpAud.currentTime = state.tl.inputDur; } catch (_) {}
          state.tl.t = state.tl.inputDur;
          drawTimelinePos(state.tl.inputDur, follow);
          stopStandaloneInpWatcher();
          return true;
        }
        state.tl.t = inpAud.currentTime;
        drawTimelinePos(inpAud.currentTime, follow);
        return false;
      };
      inpAud.addEventListener("loadedmetadata", () => {
        if (state.tl.caseId === c.id && Number.isFinite(inpAud.duration) && inpAud.duration > 0 && !c.input_duration_s) {
          buildTimelineEvents(c, state.tl.tokData);
          renderTimelineChart();
          drawTimelinePos(state.tl.t, false);
        }
      });
      inpAud.addEventListener("play", () => {
        if (state.tl.caseId !== c.id || state.tl.playing) return;
        if (state.tl.trimmedSilence > 0.05 && inpAud.currentTime >= state.tl.inputDur - 0.04) {
          try { inpAud.currentTime = 0; } catch (_) {}
        }
        stopStandaloneInpWatcher();
        const tickStandalone = () => {
          if (state.tl.caseId !== c.id || state.tl.playing || inpAud.paused) {
            state.tl.standaloneInpRaf = 0;
            return;
          }
          if (clampStandaloneInput()) return;
          state.tl.standaloneInpRaf = requestAnimationFrame(tickStandalone);
        };
        state.tl.standaloneInpRaf = requestAnimationFrame(tickStandalone);
      });
      inpAud.addEventListener("pause", () => stopStandaloneInpWatcher());
      inpAud.addEventListener("ended", () => stopStandaloneInpWatcher());
      inpAud.addEventListener("timeupdate", () => {
        clampStandaloneInput();
      });
    }
    if (outAud) {
      outAud.addEventListener("loadedmetadata", () => {
        if (state.tl.caseId === c.id && Number.isFinite(outAud.duration) && outAud.duration > 0 && !c.output_audio_s) {
          buildTimelineEvents(c, state.tl.tokData);
          renderTimelineChart();
          drawTimelinePos(state.tl.t, false);
        }
      });
      outAud.addEventListener("timeupdate", () => {
        if (state.tl.caseId === c.id && !state.tl.playing && !outAud.paused) {
          const t = state.tl.outputStart + outAud.currentTime;
          state.tl.t = t;
          const follow = Boolean($("follow-audio") && $("follow-audio").checked);
          drawTimelinePos(t, follow);
        }
      });
    }

    // Visual timeline + side-by-side Native MiniCPM-o / MineCPM unit-by-unit token sequence viewer
    const wsEl = $("duplex-workspace");
    const tokSec = $("token-sequence-section");
    const tokHost = $("token-sequence-host");
    buildTimelineEvents(c, null);
    renderTimelineChart();
    drawTimelinePos(0, false);

    if (tokSec && tokHost) {
      if (c.token_sequence_url && typeof window.TrainingTokenView === "function") {
        tokSec.hidden = false;
        if (wsEl) wsEl.classList.remove("is-single");
        if (!state.tokenView) {
          state.tokenView = new window.TrainingTokenView(tokHost, {
            seek: (sec) => {
              seekTimeline(sec, { jumpUnit: false, keepPlaying: true });
              if (!state.tl.playing) startTimelinePlayback();
            },
            onUnitSelect: (unit) => {
              if (unit >= 0) seekTimeline(unit * state.tl.unitS, { jumpUnit: false, keepPlaying: state.tl.playing });
            },
          });
          if (typeof state.tokenView.setLiveProgress === "function") state.tokenView.setLiveProgress(false);
        }
        const loadingCaseId = c.id;
        state.tokenView.load("./" + c.token_sequence_url).then(() => {
          if (state.tl.caseId !== loadingCaseId) return;
          buildTimelineEvents(c, state.tokenView.data || null);
          renderTimelineChart();
          drawTimelinePos(state.tl.t, false);
        });
      } else {
        tokSec.hidden = true;
        if (wsEl) wsEl.classList.add("is-single");
      }
    }

    // Multi-turn history for AudioMC, or Listen-while-Thinking trace for Thinking-ON duplex models
    if (Array.isArray(c.turns) && c.turns.length) {
      $("turns-area").innerHTML = `
        <section class="case-section">
          <h4>多轮对话上下文（共 ${c.turns.length} 轮）</h4>
          <div class="turns-box">
            ${c.turns.map((t, i) => `
              <div class="turn-card" data-role="${esc(t.role)}">
                <div class="turn-card-head"><span>Turn ${i + 1} · ${t.role === "user" ? "用户（真人语音）" : "助手（历史文本）"}</span></div>
                <div>${esc(t.text || "（仅音频输入）")}</div>
                ${t.audio ? `<audio controls preload="none" src="./${esc(t.audio)}"></audio>` : ""}
              </div>
            `).join("")}
          </div>
        </section>`;
    } else if (Array.isArray(c.thinking_units) && c.thinking_units.length) {
      const inner = `
          <div class="turns-box">
            ${c.thinking_units.map((u) => `
              <div class="turn-card" data-role="assistant">
                <div class="turn-card-head">
                  <span>Unit #${esc(u.unit_index)} · t=${u.capture_end_s != null ? esc(u.capture_end_s) + "s" : "—"} · ${esc(u.kind)}${u.post_input_silence ? " (尾静音)" : " (听题中)"}</span>
                </div>
                <div style="font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.92em;">${esc(u.thought_text || "（空闭合）")}</div>
              </div>
            `).join("")}
          </div>`;
      $("turns-area").innerHTML = c.token_sequence_url
        ? `<details class="case-section" style="margin-bottom:.8rem;"><summary style="cursor:pointer;font-weight:650;">&lt;think&gt; 边听边想摘要（共 ${c.thinking_units.length} 个 500ms unit · 点击展开）</summary>${inner}</details>`
        : `<section class="case-section"><h4>&lt;think&gt; 边听边想轨迹（Listen-while-Thinking · 共 ${c.thinking_units.length} 个 500ms unit）</h4>${inner}</section>`;
    } else {
      $("turns-area").innerHTML = "";
    }

    // Side-by-side text cards tailored to the benchmark's official evaluation track
    if (displayTracks.length === 1 && displayTracks[0] === "asr") {
      $("response-grid").innerHTML = `
        <div class="text-card">
          <header><span>输入问题 / 题干转写</span><span>标准答案 / 约束</span></header>
          <div class="body">${esc(c.question || "—")}\n\n【标准答案 / 参考约束】\n${esc(c.reference || "—")}</div>
        </div>
        <div class="text-card">
          <header><span>模型输出语音 Whisper ASR 转写（官方评判输入）</span><span>faster-whisper-large-v3-turbo</span></header>
          <div class="body">${esc(c.asr_response || "（暂无转写）")}</div>
        </div>
      `;
    } else if (displayTracks.length === 1 && displayTracks[0] === "text") {
      $("response-grid").innerHTML = `
        <div class="text-card">
          <header><span>输入问题 / 题干转写</span><span>标准答案 / 约束</span></header>
          <div class="body">${esc(c.question || "—")}\n\n【标准答案 / 参考约束】\n${esc(c.reference || "—")}</div>
        </div>
        <div class="text-card">
          <header><span>模型 Thinker 文本回复（官方评判输入）</span><span>${c.word_count} words</span></header>
          <div class="body">${esc(c.text_response || "（暂无输出）")}</div>
        </div>
      `;
    } else {
      $("response-grid").innerHTML = `
        <div class="text-card">
          <header><span>输入问题 / 题干转写</span><span>标准答案 / 约束</span></header>
          <div class="body">${esc(c.question || "—")}\n\n【标准答案 / 参考约束】\n${esc(c.reference || "—")}</div>
        </div>
        <div class="text-card">
          <header><span>模型 Thinker 文本回复</span><span>${c.word_count} words</span></header>
          <div class="body">${esc(c.text_response || "（暂无输出）")}</div>
        </div>
        <div class="text-card" style="grid-column: 1 / -1;">
          <header><span>模型输出语音 Whisper ASR 转写（End-to-End S2S）</span><span>faster-whisper-large-v3-turbo</span></header>
          <div class="body">${esc(c.asr_response || "（暂无转写）")}</div>
        </div>
      `;
    }

    // Judge detail
    const curTr = c.tracks[state.track] || {};
    if (Array.isArray(curTr.rubric_results) && curTr.rubric_results.length) {
      $("judge-body").innerHTML = `<ul class="rubric-list">${curTr.rubric_results.map((r, i) => `
        <li class="rubric-item" data-met="${r.criteria_met ? "true" : "false"}">
          <div><strong>Rubric ${i + 1} · ${r.criteria_met ? "PASS" : "FAIL"}</strong>：${esc(r.rubric)}</div>
          <div class="exp">${esc(r.explanation || "")}</div>
        </li>
      `).join("")}</ul>`;
    } else {
      $("judge-body").innerHTML = `
        <div class="text-card">
          <header><span>${state.track === "text" ? "Thinker Text 轨" : "Audio→ASR 轨"} 判定结果</span>${badgeHtml(curTr.passed, curTr.score_label)}</header>
          <div class="body">${esc(curTr.raw_judge || "（程序化评测或等待该轨道评判完成）")}</div>
        </div>
      `;
    }
  }

  init();
})();
