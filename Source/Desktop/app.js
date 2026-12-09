'use strict';
// SonaDesk window. Plain DOM: each part is built once and updated in place, so CSS transitions keep running.
(() => {
  // ---------------------------------------------------------------- Bridge to the program
  const webview = window.chrome.webview;
  const pending = new Map();
  const listeners = { audio: new Set(), update: new Set(), hidden: new Set() };
  let nextId = 0;
  let current = { inputs: [], effects: [], level: 0, rate: 0, kind: 'idle' };

  webview.addEventListener('message', ({ data }) => {
    if (!data || typeof data !== 'object') return;
    if (data.audio) { receiveAudio(data.audio); return; }
    if (data.event === 'update-state') { for (const listener of listeners.update) listener(data.state); return; }
    if (data.event === 'window-hidden') { for (const listener of listeners.hidden) listener(); return; }
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (Object.hasOwn(data, 'error')) request.reject(new Error(data.error));
    else request.resolve(data.value);
  });

  function receiveAudio(message) {
    if (message.state) publish(message.state);
    else if (typeof message.level === 'number') publish(message);
    const request = message.id && pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(Object.hasOwn(message, 'data') ? { data: message.data } : current);
  }

  function publish(state) {
    current = { ...current, ...state };
    for (const listener of listeners.audio) listener(state);
  }

  function request(op, ...args) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      webview.postMessage({ id, op, args });
    });
  }

  function audio(Op, Value, Enabled, Bands, Volume) {
    const Id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(Id, { resolve, reject });
      webview.postMessage({ op: 'audio', args: [JSON.stringify({ Id, Op, Value, Enabled, Bands, Volume })] });
    });
  }

  // Every command answers with a value or { error }, never by throwing.
  const guard = action => async (...args) => {
    try { return await action(...args); } catch (cause) { return { error: cause.message }; }
  };
  const deviceId = value => {
    if (typeof value !== 'string' || !/^[a-f0-9-]{32,36}$/i.test(value)) throw new Error('invalidId');
    return value;
  };
  const volume = level => {
    if (!Number.isInteger(level) || level < 0 || level > 100) throw new Error('volumeChangeFailed');
    return level;
  };
  const subscribe = set => callback => { set.add(callback); return () => set.delete(callback); };

  const mic = {
    state: guard(async () => { current = { ...current, ...(await request('get-state')) }; return current; }),
    updateState: guard(() => request('get-update-state')),
    installUpdate: guard(() => request('install-update')),
    onUpdateState: subscribe(listeners.update),
    setAppearance: guard((key, value) => request('set-appearance', key, value)),
    listen: subscribe(listeners.audio),
    onWindowHidden: subscribe(listeners.hidden),
    select: guard(id => audio('select', deviceId(id))),
    selectPlayback: guard(id => audio('select-playback', deviceId(id))),
    setInputVolume: guard((id, level) => audio('set-input-volume', deviceId(id), undefined, undefined, volume(level))),
    setPlaybackVolume: guard((id, level) => audio('set-playback-volume', deviceId(id), undefined, undefined, volume(level))),
    toggleEqualizer: guard((id, enabled) => audio('toggle-equalizer', deviceId(id), enabled === true)),
    setEqualizer: guard((id, bands) => {
      if (!Array.isArray(bands) || bands.length !== 10) throw new Error('invalidBands');
      return audio('set-equalizer', deviceId(id), undefined, bands.map(({ Frequency, Gain, Q }) => ({ Frequency, Gain, Q })));
    }),
    enablePlaybackEnhancements: guard(id => audio('enable-playback-enhancements', deviceId(id))),
    enableEnhancements: guard(id => audio('enable-enhancements', deviceId(id))),
    getStartup: guard(() => request('get-startup')),
    setStartup: guard(enabled => request('set-startup', enabled)),
    monitor: guard(enabled => audio('monitor', undefined, enabled === true)),
    recordIsolation: guard(() => audio('record-isolation')),
    cancelIsolation: guard(() => audio('cancel-isolation')),
    saveIsolation: guard(() => audio('save-isolation')),
    toggleIsolation: guard(enabled => audio('toggle-isolation', undefined, enabled === true)),
    resetIsolation: guard(microphone => audio('reset-isolation', deviceId(microphone))),
    isolationPreview: guard(after => audio('isolation-preview', undefined, after === true)),
    toggle: guard((id, enabled) => audio('toggle', deviceId(id), enabled === true)),
    edit: guard(id => audio('edit', deviceId(id))),
    remove: guard(id => audio('remove', deviceId(id))),
    add: guard(async bundle => {
      const plugin = await request('pick-effect', bundle === true);
      return plugin ? audio('add', plugin) : undefined;
    }),
    minimize: guard(() => request('minimize')),
    close: guard(() => request('close'))
  };

  // ---------------------------------------------------------------- DOM helpers
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const svgTags = new Set(['svg', 'path', 'line', 'circle', 'rect', 'defs', 'linearGradient', 'stop']);
  const properties = new Set(['value', 'checked', 'inert', 'readOnly']);

  function set(element, name, value) {
    if (properties.has(name)) {
      if (element[name] !== value) element[name] = value;
      return;
    }
    const keeps = name.startsWith('aria-') || name.startsWith('data-');
    if (value == null || (value === false && !keeps)) {
      if (element.hasAttribute(name)) element.removeAttribute(name);
      return;
    }
    const text = value === true && !keeps ? '' : String(value);
    if (element.getAttribute(name) !== text) element.setAttribute(name, text);
  }

  function h(tag, props, ...children) {
    const element = svgTags.has(tag) ? document.createElementNS(svgNamespace, tag) : document.createElement(tag);
    for (const [name, value] of Object.entries(props || {})) {
      if (name === 'ref') value(element);
      else if (name === 'style') for (const [key, part] of Object.entries(value)) element.style.setProperty(key, part);
      else if (name.startsWith('on') && typeof value === 'function') element.addEventListener(name.slice(2), value);
      else set(element, name, value);
    }
    for (const child of children.flat()) if (child != null && child !== false) element.append(child);
    return element;
  }

  function markup(html) {
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    return template.content.firstChild;
  }

  function text(element, value) {
    const next = value ?? '';
    if (element.textContent !== next) element.textContent = next;
  }

  function style(element, name, value) {
    if (element.style.getPropertyValue(name) !== value) element.style.setProperty(name, value);
  }

  // Inserts and removes only what differs, so elements that stay keep focus and transitions.
  function setChildren(parent, nodes) {
    const list = nodes.filter(Boolean);
    list.forEach((node, index) => {
      const present = parent.childNodes[index];
      if (present !== node) parent.insertBefore(node, present || null);
    });
    while (parent.childNodes.length > list.length) parent.lastChild.remove();
  }

  let uniqueId = 0;
  const unique = prefix => `${prefix}-${++uniqueId}`;

  function decodeBase64(value) {
    if (Uint8Array.fromBase64) return Uint8Array.fromBase64(value);
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // ---------------------------------------------------------------- Shared parts
  const closeIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8"/></svg>';

  function DialogHeader({ id, title, closeLabel, onClose, icon, autoFocus }) {
    const close = h('button', { type: 'button', class: 'settings-close', 'aria-label': closeLabel, title: closeLabel,
      autofocus: !!autoFocus, onclick: () => onClose() }, markup(closeIcon));
    const heading = h('h2', { id }, title);
    const el = h('header', { class: 'dialog-header' }, h('div', { class: 'dialog-heading' }, icon, heading), close);
    return { el, close, setTitle: value => text(heading, value) };
  }

  function Picker({ label, listLabel, placeholder, empty, onChange }) {
    const id = unique('picker');
    let props = { inputs: [], selected: null, disabled: false, busy: false };
    let open = false, active = 0, optionsKey = null, scrolled = null;
    const caption = h('span');
    const field = h('button', { type: 'button', class: 'picker-field', role: 'combobox', 'aria-label': label,
      'aria-controls': id, popovertarget: id }, caption, h('i', { class: 'chevron', 'aria-hidden': 'true' }));
    const list = h('div', { id, class: 'picker-popover popover-surface', popover: 'auto', role: 'listbox', 'aria-label': listLabel });
    const el = h('div', { class: 'picker', style: { '--picker-anchor': '--' + id } }, field, list);
    const selectedIndex = () => props.inputs.findIndex(input => input.id === props.selected);
    const shown = () => open && !props.disabled && !props.busy && props.inputs.length > 0;

    list.addEventListener('toggle', event => { open = event.newState === 'open'; paint(); });
    field.addEventListener('click', event => {
      if (props.busy) event.preventDefault();
      else if (!list.matches(':popover-open')) { active = Math.max(0, selectedIndex()); paint(); }
    });
    field.addEventListener('keydown', event => {
      if (props.busy) return;
      const visible = shown();
      if (event.key === 'Escape' && visible) {
        event.preventDefault();
        list.hidePopover();
      } else if (event.key === 'Tab') {
        list.hidePopover();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!visible) reveal(selectedIndex() < 0 && event.key === 'ArrowUp' ? props.inputs.length - 1 : selectedIndex());
        else { active = Math.min(props.inputs.length - 1, Math.max(0, active + (event.key === 'ArrowDown' ? 1 : -1))); paint(); }
      } else if (visible && (event.key === 'Home' || event.key === 'End')) {
        event.preventDefault();
        active = event.key === 'Home' ? 0 : props.inputs.length - 1;
        paint();
      } else if (visible && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        select(active);
      }
    });

    function reveal(index) {
      active = Math.max(0, index);
      list.showPopover({ source: field });
      paint();
    }

    function select(index) {
      list.hidePopover();
      const input = props.inputs[index];
      if (input && input.id !== props.selected) onChange(input.id);
    }

    function buildOptions() {
      const key = JSON.stringify(props.inputs.map(input => [input.id, input.name]));
      if (key === optionsKey) return;
      optionsKey = key;
      list.replaceChildren(...props.inputs.map((input, index) => h('button', {
        id: id + '-' + index, role: 'option', tabindex: '-1', type: 'button', title: input.name,
        onpointerenter: () => { active = index; paint(); },
        onmousedown: event => event.preventDefault(),
        onclick: () => select(index)
      }, h('span', { class: 'option-check', 'aria-hidden': 'true' }), h('span', { class: 'option-name' }, input.name))));
    }

    function paint() {
      const index = selectedIndex();
      const visible = shown();
      set(field, 'aria-expanded', visible);
      set(field, 'aria-activedescendant', visible ? id + '-' + active : undefined);
      set(field, 'disabled', props.disabled || props.inputs.length === 0);
      set(field, 'aria-disabled', props.busy || undefined);
      set(field, 'title', props.inputs[index]?.name);
      text(caption, props.inputs[index]?.name || (props.inputs.length ? placeholder : empty));
      Array.prototype.forEach.call(list.children, (option, i) => {
        const chosen = props.selected === props.inputs[i]?.id;
        set(option, 'aria-selected', chosen);
        set(option, 'class', active === i ? 'highlighted' : '');
        text(option.firstChild, chosen ? '✓' : '');
      });
      const scroll = visible ? active : null;
      if (scroll !== scrolled) {
        scrolled = scroll;
        const item = scroll == null ? null : list.children[scroll];
        if (item) {
          const start = item.offsetTop - list.clientTop;
          const end = start + item.offsetHeight;
          if (start < list.scrollTop) list.scrollTop = start;
          else if (end > list.scrollTop + list.clientHeight) list.scrollTop = end - list.clientHeight;
        }
      }
    }

    return {
      el,
      update(next) {
        props = { ...props, ...next };
        buildOptions();
        if (props.disabled || props.busy || props.inputs.length === 0) list.hidePopover();
        paint();
      }
    };
  }

  function VolumeSlider({ label, accessibleLabel }) {
    let props = { unavailable: true, value: null, apply: null }, key, draft = null, queued = null, sending = false, wasDisabled;
    const input = h('input', { type: 'range', min: '0', max: '100', step: '1', 'aria-label': accessibleLabel });
    const output = h('span', { class: 'device-volume-value', 'aria-hidden': 'true' });
    const el = h('label', { class: 'device-volume' }, h('span', null, label), input, output);
    const disabled = () => props.unavailable || props.value == null;

    input.addEventListener('input', async () => {
      if (disabled()) return;
      queued = input.valueAsNumber;
      draft = queued;
      paint();
      if (sending) return;
      sending = true;
      const owner = key, apply = props.apply;
      try {
        while (queued != null && owner === key) {
          const next = queued;
          queued = null;
          await apply(next);
        }
      } finally {
        if (owner === key) { sending = false; draft = null; paint(); }
      }
    });

    function paint() {
      const off = disabled();
      const level = off ? props.value : draft ?? props.value;
      set(input, 'value', String(level ?? 0));
      set(input, 'disabled', off);
      set(input, 'aria-valuetext', level == null ? undefined : level + '%');
      style(input, '--volume-value', `${level ?? 0}%`);
      text(output, level == null ? '—' : level + '%');
    }

    return {
      el,
      update(next) {
        if (next.key !== key) { key = next.key; draft = null; queued = null; sending = false; }
        props = next;
        const off = disabled();
        if (wasDisabled !== undefined && off !== wasDisabled) queued = null;
        wasDisabled = off;
        paint();
      }
    };
  }

  function Segments({ label, options, onChange }) {
    const buttons = options.map(option => h('button', { type: 'button', 'aria-label': option.label, title: option.label,
      lang: option.lang, onclick: () => onChange(option.value) }, option.content()));
    const el = h('div', { class: 'segments', role: 'group', 'aria-label': label }, buttons);
    return {
      el,
      update(value, labels) {
        set(el, 'data-second', value === options[1].value);
        buttons.forEach((button, index) => {
          set(button, 'aria-pressed', value === options[index].value);
          if (labels) { set(button, 'aria-label', labels[index]); set(button, 'title', labels[index]); }
        });
      },
      relabel(group) { set(el, 'aria-label', group); }
    };
  }

  // ---------------------------------------------------------------- Equalizer
  const frequencies = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  const bandOptions = frequencies.map((_, id) => ({ id, name: String(id + 1) }));
  const defaults = () => frequencies.map(Frequency => ({ Frequency, Gain: 0, Q: 1 }));
  const flat = defaults();
  const ticks = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const position = frequency => Math.log10(frequency / 20) / 3;
  const pointFrequency = value => Math.round(20 * 10 ** (3 * value));
  const plotTop = 10, plotBottom = 140, plotWidth = 600;
  const pointY = (gain, range) => plotTop + (range - gain) / (2 * range) * (plotBottom - plotTop);

  function response(bands, rate) {
    // RBJ peaking filters, matching the audio worker. Evaluate the complete cascade.
    const filters = bands.filter(band => band.Gain !== 0 && band.Frequency < rate / 2).map(band => {
      const omega = 2 * Math.PI * band.Frequency / rate;
      const alpha = Math.sin(omega) / (2 * band.Q);
      const amplitude = 10 ** (band.Gain / 40);
      return { cosine: Math.cos(omega), numerator: alpha * amplitude, denominator: alpha / amplitude };
    });
    return Array.from({ length: 181 }, (_, index) => {
      const omega = 2 * Math.PI * Math.min(rate / 2, 20 * 10 ** (index / 60)) / rate;
      const sine = Math.sin(omega);
      const cosine = Math.cos(omega);
      let gain = 0;
      for (const filter of filters) {
        const real = (cosine - filter.cosine) ** 2;
        gain += 10 * Math.log10((real + (filter.numerator * sine) ** 2) / (real + (filter.denominator * sine) ** 2));
      }
      return gain;
    });
  }

  function NumberField({ label, unit, min, max, step, onChange }) {
    let props = {}, shownKey = null;
    const input = h('input', { type: 'number', 'aria-label': label, min, max, step });
    const el = h('div', { class: 'eq-field' }, h('span', null, label),
      h('label', { class: 'eq-input' }, input, unit && h('span', { 'aria-hidden': 'true' }, unit)));
    input.addEventListener('blur', () => {
      const next = input.valueAsNumber;
      const bounded = props.busy || !Number.isFinite(next) ? props.value : clamp(next, min, max);
      input.value = bounded;
      if (bounded !== props.value) onChange(bounded);
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') input.value = props.value;
      if (event.key === 'Enter' || event.key === 'Escape') input.blur();
    });
    return {
      el,
      update(next) {
        props = next;
        set(input, 'readOnly', !!next.busy);
        const key = next.value + '|' + next.editingContext;
        if (key !== shownKey) { shownKey = key; input.value = next.value; }
      }
    };
  }

  // Only the selected band survives a rebuild of the window for another language.
  let selectedBand = 4;

  function Equalizer({ t, run, headerAction }) {
    let props = {}, draft = null, preview = null, switching = false, setupPending = false, saving = null, drag = null;
    let lastReset = null, chartKey = null, statusKey = null;

    const toggle = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-label': t.eqSwitch, title: t.eqSwitch,
      'aria-controls': 'eq-details', onclick: () => configure(() => mic.toggleEqualizer(props.device, !props.enabled)) }, h('span'));
    const yAxis = h('div', { class: 'eq-y-axis', 'aria-hidden': 'true' }, [0, 1, 2, 3, 4].map(() => h('span')));
    const gridLines = [0, 1, 2, 3, 4].map(index => h('line', { x1: '0', x2: String(plotWidth),
      y1: String(plotTop + index * (plotBottom - plotTop) / 4), y2: String(plotTop + index * (plotBottom - plotTop) / 4),
      class: index === 2 ? 'eq-zero' : undefined }));
    const fill = h('path', { class: 'eq-fill' });
    const curve = h('path', { class: 'eq-curve' });
    const graph = h('svg', { viewBox: `0 ${plotTop} ${plotWidth} ${plotBottom - plotTop}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      ticks.map(tick => h('line', { x1: String(position(tick) * plotWidth), x2: String(position(tick) * plotWidth), y1: String(plotTop), y2: String(plotBottom) })),
      gridLines, fill, curve);
    const points = frequencies.map((_, index) => {
      const point = h('button', { type: 'button', class: 'eq-point' });
      point.addEventListener('click', () => { if (canEdit()) { selectedBand = index; paint(); } });
      point.addEventListener('pointerdown', event => {
        if (!canEdit() || event.button !== 0 || drag) return;
        point.setPointerCapture(event.pointerId);
        selectedBand = index;
        drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, range: currentRange, index, source: bands() };
        paint();
      });
      point.addEventListener('pointermove', move);
      point.addEventListener('pointerup', event => finish(event));
      point.addEventListener('pointercancel', event => finish(event, true));
      point.addEventListener('lostpointercapture', event => finish(event, true));
      return point;
    });
    const plot = h('div', { class: 'eq-plot' }, graph, points);
    const xAxis = h('div', { class: 'eq-x-axis', 'aria-hidden': 'true' },
      ticks.map(tick => h('span', { style: { left: `${position(tick) * 100}%` } }, tick < 1000 ? String(tick) : `${tick / 1000}k`)));
    const chart = h('div', { class: 'eq-chart', role: 'group', 'aria-label': t.eqGraph },
      yAxis, plot, xAxis, h('span', { class: 'eq-unit', 'aria-hidden': 'true' }, t.db));

    const bandPicker = Picker({ label: t.band, listLabel: t.bands, onChange: index => { selectedBand = index; paint(); } });
    const frequency = NumberField({ label: t.frequency, unit: t.hz, min: 20, max: 20000, step: 1, onChange: value => change('Frequency', value) });
    const gain = NumberField({ label: t.gain, unit: t.db, min: -12, max: 12, step: 0.1, onChange: value => change('Gain', value) });
    const q = NumberField({ label: 'Q', min: 0.1, max: 10, step: 0.05, onChange: value => change('Q', value) });
    const reset = h('button', { type: 'button', class: 'quiet eq-reset', onclick: () => save(defaults()) }, t.reset);
    const fields = h('div', { class: 'eq-fields' },
      h('div', { class: 'eq-field eq-band' }, h('span', null, t.band), bandPicker.el), frequency.el, gain.el, q.el, reset);
    let status = null;
    const content = h('div', { class: 'eq-content' }, chart, fields);
    const details = h('div', { id: 'eq-details', class: 'eq-details' }, content);
    const el = h('section', { class: 'equalizer', 'aria-labelledby': 'equalizer-title' },
      h('div', { class: 'eq-header' }, h('div', { class: 'eq-title' }, h('h2', { id: 'equalizer-title' }, t.equalizer), toggle), headerAction),
      details);

    let currentRange = 12;
    const busy = () => props.selecting || switching || !!props.playback?.configuring;
    const canEdit = () => props.enabled && !busy();
    function bands() {
      const device = props.device;
      return (preview?.device === device && preview?.bands) || (draft?.device === device && draft?.bands) || props.playback?.bands || flat;
    }

    async function configure(action) {
      if (busy() || props.unavailable || setupPending) return;
      setupPending = true;
      switching = true;
      paint();
      try { await run(action); }
      finally { setupPending = false; switching = false; paint(); }
    }

    async function save(next) {
      if (!canEdit()) return;
      const edit = { device: props.device, bands: next };
      saving = edit;
      draft = edit;
      paint();
      try { await run(() => mic.setEqualizer(edit.device, next)); }
      finally {
        if (saving === edit) { saving = null; draft = null; paint(); }
      }
    }

    function change(key, value) {
      if (!canEdit() || drag) return;
      const source = saving?.device === props.device ? saving.bands : bands();
      save(source.map((previous, index) => index === selectedBand ? { ...previous, [key]: value } : previous));
    }

    function move(event) {
      if (!canEdit() || drag?.pointer !== event.pointerId) return;
      const { left, top, width, height } = plot.getBoundingClientRect();
      const Frequency = pointFrequency(clamp((event.clientX - left) / width, 0, 1));
      const value = drag.range * (1 - 2 * (event.clientY - top) / height);
      const Gain = clamp(Math.round(value * 10) / 10, -12, 12);
      const distance = Math.hypot(event.clientX - drag.x, event.clientY - drag.y);
      if (!drag.next && distance < 3) return;
      drag.next = drag.source.map((previous, i) => i === drag.index ? { ...previous, Frequency, Gain } : previous);
      preview = { device: props.device, bands: drag.next };
      paint();
    }

    function finish(event, cancel = false) {
      if (drag?.pointer !== event.pointerId) return;
      const { next } = drag;
      drag = null;
      if (next && !cancel) save(next);
      preview = null;
      paint();
    }

    function paintStatus() {
      const playback = props.playback;
      const error = localizeMessage(playback?.error, props.language);
      const kind = playback?.configuring ? 'configuring' : playback?.enabled && playback.enhancementsDisabled ? 'enhancements' : error ? 'error' : '';
      const key = kind + '|' + error;
      if (key !== statusKey) {
        statusKey = key;
        const action = (label, handler) => h('button', { type: 'button', class: 'quiet', onclick: handler }, label);
        status = kind === 'configuring' ? h('p', { class: 'eq-status', role: 'status' }, t.outputConfiguring)
          : kind === 'enhancements' ? h('div', { class: 'eq-status eq-warning' }, h('span', null, t.outputEnhancements),
            action(t.enable, () => configure(() => mic.enablePlaybackEnhancements(props.device))))
          : kind === 'error' ? h('div', { class: 'eq-status eq-error', role: 'alert' }, h('span', null, error),
            action(t.outputRetry, () => configure(() => mic.toggleEqualizer(props.device, true)))) : null;
        setChildren(content, [chart, fields, status]);
      }
      if (status) for (const button of status.querySelectorAll('button')) set(button, 'aria-disabled', busy() || undefined);
    }

    function paint() {
      const device = props.device;
      const editable = canEdit();
      const resetKey = device + '|' + editable;
      if (resetKey !== lastReset) {
        if (lastReset !== null) { drag = null; preview = null; }
        lastReset = resetKey;
      }
      const values = bands();
      const band = values[selectedBand];
      const rate = props.playback?.rate || 48000;
      set(el, 'data-enabled', props.enabled);
      set(toggle, 'aria-checked', props.enabled);
      set(toggle, 'disabled', props.unavailable);
      set(toggle, 'aria-disabled', busy() || undefined);
      set(details, 'inert', !props.enabled);

      const key = JSON.stringify(values) + rate + '|' + (drag?.range ?? '');
      if (key !== chartKey) {
        chartKey = key;
        const curveValues = response(values, rate);
        currentRange = drag?.range ?? Math.max(12, Math.ceil(Math.max(...curveValues.map(Math.abs)) / 6) * 6);
        const line = curveValues.map((value, index) =>
          `${index ? 'L' : 'M'}${index * plotWidth / (curveValues.length - 1)} ${pointY(clamp(value, -currentRange, currentRange), currentRange)}`).join(' ');
        set(curve, 'd', line);
        set(fill, 'd', `${line} L${plotWidth} ${pointY(0, currentRange)} H0 Z`);
        [currentRange, currentRange / 2, 0, -currentRange / 2, -currentRange].forEach((value, index) =>
          text(yAxis.children[index], `${value > 0 ? '+' : ''}${value}`));
      }
      values.forEach(({ Frequency, Gain }, index) => {
        const point = points[index];
        set(point, 'aria-label', `${t.band} ${index + 1}, ${Frequency} ${t.hz}, ${Gain} ${t.db}`);
        set(point, 'title', `${Frequency} ${t.hz} · ${Gain} ${t.db}`);
        set(point, 'aria-pressed', selectedBand === index);
        set(point, 'aria-disabled', !editable || undefined);
        style(point, 'left', `${position(Frequency) * 100}%`);
        style(point, 'top', `${(currentRange - Gain) / (2 * currentRange) * 100}%`);
      });
      const context = `${device}:${selectedBand}`;
      bandPicker.update({ inputs: bandOptions, selected: selectedBand, busy: !editable });
      frequency.update({ value: band.Frequency, busy: !editable, editingContext: context });
      gain.update({ value: band.Gain, busy: !editable, editingContext: context });
      q.update({ value: band.Q, busy: !editable, editingContext: context });
      const flatResponse = values.every(({ Frequency, Gain, Q }, index) => Frequency === frequencies[index] && Gain === 0 && Q === 1);
      set(reset, 'disabled', flatResponse);
      set(reset, 'aria-disabled', busy() || undefined);
      paintStatus();
    }

    return {
      el,
      update({ playback, selecting, offline, language }) {
        const device = playback?.selected;
        props = { playback, selecting, offline, language, device, enabled: !!device && !!playback.enabled && !offline, unavailable: !device || offline };
        paint();
      }
    };
  }

  // ---------------------------------------------------------------- Voice isolation
  const waveIcon = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" aria-hidden="true"><path d="M2.5 9v2m3.75-4.25v6.5M10 4v12m3.75-9.25v6.5M17.5 9v2"/></svg>';
  const emptyWave = [0, 0];
  const easeOut = time => 1 - (1 - time) ** 2;
  const toPercent = value => `${Math.max(0, Math.min(1, value)) * 100}%`;

  function wavePath(values) {
    const step = 480 / values.length;
    const points = values.map(value => Math.round(56 * Math.sqrt(Math.min(100, value) / 100)) / 2);
    let path = `M0 ${32 - points[0]}`;
    for (let i = 0; i < points.length; i++) {
      const next = points[i + 1] ?? points[i];
      path += `Q${(i + .5) * step} ${32 - points[i]} ${(i + 1) * step} ${32 - (points[i] + next) / 2}`;
    }
    path += `V${32 + points[points.length - 1]}`;
    for (let i = points.length - 1; i >= 0; i--) {
      const next = points[i - 1] ?? points[i];
      path += `Q${(i + .5) * step} ${32 + points[i]} ${i * step} ${32 + (points[i] + next) / 2}`;
    }
    return path + 'Z';
  }

  // A live waveform eases from what it shows to each new frame of the recording.
  function Waveform(live, initial) {
    const gradient = unique('wave');
    const shape = h('path', { class: 'isolation-wave-signal', fill: `url(#${gradient})`,
      d: wavePath(!live && initial?.length ? initial : emptyWave) });
    const marker = live ? h('span', { class: 'isolation-cursor' }) : null;
    const el = h('span', { class: 'isolation-wave-window', 'aria-hidden': 'true' },
      h('svg', { class: 'isolation-wave', viewBox: '0 0 480 64', preserveAspectRatio: 'none' },
        h('defs', null, h('linearGradient', { id: gradient, x1: '0', x2: '0', y1: '0', y2: '1', gradientUnits: 'objectBoundingBox' },
          h('stop', { 'stop-color': 'var(--level)', 'stop-opacity': '.95' }),
          h('stop', { offset: '.5', 'stop-color': 'var(--level)', 'stop-opacity': '.55' }),
          h('stop', { offset: '1', 'stop-color': 'var(--level)', 'stop-opacity': '.95' }))),
        h('path', { class: 'isolation-wave-grid', d: 'M0 16H480M0 32H480M0 48H480M96 0V64M192 0V64M288 0V64M384 0V64' }),
        shape),
      marker);
    let rendered = { values: emptyWave, progress: 0 }, frame = 0, lastValues, lastProgress;
    return {
      el,
      update(values, progress) {
        if (!live || (values === lastValues && progress === lastProgress)) return;
        lastValues = values;
        lastProgress = progress;
        cancelAnimationFrame(frame);
        const target = values?.length ? values : emptyWave;
        const from = rendered;
        const started = performance.now();
        const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 105;
        const draw = now => {
          const time = duration ? Math.max(0, Math.min(1, (now - started) / duration)) : 1;
          const mix = easeOut(time);
          const points = target.map((value, index) => {
            const start = from.values[index] ?? 0;
            return start + (value - start) * mix;
          });
          const cursor = from.progress + (progress / 100 - from.progress) * time;
          shape.setAttribute('d', wavePath(points));
          marker.style.transform = `translateX(${toPercent(cursor)})`;
          rendered = { values: points, progress: cursor };
          if (time < 1) frame = requestAnimationFrame(draw);
        };
        if (duration) frame = requestAnimationFrame(draw);
        else draw(started);
      },
      stop() { cancelAnimationFrame(frame); }
    };
  }

  const playIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><path d="M5 3.6a.6.6 0 0 1 .92-.51l7 4.4a.6.6 0 0 1 0 1.02l-7 4.4a.6.6 0 0 1-.92-.51Z"/></svg>';
  const pauseIcon = '<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="3" width="2.5" height="10" rx=".65"/><rect x="9.5" y="3" width="2.5" height="10" rx=".65"/></svg>';

  function AudioComparison({ recording, t, onError }) {
    let preview = null, clip = null;
    const tracks = [['before', t.recordingBefore], ['after', t.recordingAfter]].map(([key, label]) => {
      const icon = h('span', { class: 'isolation-track-icon', 'aria-hidden': 'true' }, markup(playIcon));
      const cursor = h('span', { class: 'isolation-cursor', 'aria-hidden': 'true' });
      const button = h('button', { type: 'button', class: 'isolation-track', onclick: () => play(key === 'after') },
        icon, h('span', { class: 'isolation-track-label' }, label),
        h('span', { class: 'isolation-track-wave' }, Waveform(false, recording[key]).el, cursor));
      return { key, button, icon, cursor };
    });
    const el = h('div', { class: 'isolation-comparison' }, tracks.map(track => track.button));

    function paint() {
      for (const track of tracks) {
        const playing = preview === track.key;
        set(track.button, 'aria-pressed', playing);
        if (track.icon.dataset.playing !== String(playing)) {
          track.icon.dataset.playing = String(playing);
          track.icon.replaceChildren(markup(playing ? pauseIcon : playIcon));
        }
      }
    }

    function release() {
      const active = clip;
      clip = null;
      if (!active) return;
      cancelAnimationFrame(active.frame);
      active.cursor.style.transform = 'translateX(0)';
      if (active.player) {
        active.player.pause();
        URL.revokeObjectURL(active.url);
      }
    }

    function stop() { release(); preview = null; paint(); }

    async function play(after) {
      const same = clip?.after === after;
      stop();
      if (same) return;
      const track = tracks[after ? 1 : 0];
      const request = { after, cursor: track.cursor };
      clip = request;
      onError('');
      preview = track.key;
      paint();
      try {
        const result = await mic.isolationPreview(after);
        if (clip !== request) return;
        if (result.error || !result.data) throw Error(result.error || 'recordingPreviewUnavailable');
        request.url = URL.createObjectURL(new Blob([decodeBase64(result.data)], { type: 'audio/wav' }));
        request.player = new Audio(request.url);
        request.player.onended = () => { if (clip === request) stop(); };
        request.player.onerror = () => {
          if (clip !== request) return;
          stop();
          onError('recordingPreviewUnavailable');
        };
        await request.player.play();
        if (clip !== request) return;
        const draw = () => {
          if (clip !== request) return;
          const player = request.player;
          request.cursor.style.transform = `translateX(${toPercent(player.currentTime / player.duration || 0)})`;
          request.frame = requestAnimationFrame(draw);
        };
        request.frame = requestAnimationFrame(draw);
      } catch (cause) {
        if (clip !== request) return;
        stop();
        onError(cause.message);
      }
    }

    return { el, stop };
  }

  function IsolationWizard({ t, onClose }) {
    let props = { audio: {}, opened: false, language: 'ru' }, busy = false, error = '', closingView = null;
    let live = null, comparison = null, wasOpened = false;
    const panel = h('dialog', { class: 'settings-panel isolation-panel', 'aria-labelledby': 'isolation-title', closedby: 'any' });
    const header = DialogHeader({ id: 'isolation-title', title: t.isolationTitle, closeLabel: t.close,
      icon: h('span', { class: 'isolation-mark' }, markup(waveIcon)), onClose: () => panel.close() });
    const title = h('h3', { 'aria-live': 'polite' });
    const description = h('p');
    const recordingBox = h('div', { class: 'isolation-recording', role: 'progressbar' });
    const body = h('div', { class: 'isolation-body' });
    const message = h('p', { class: 'isolation-error', role: 'alert' });
    const cancel = h('button', { type: 'button', class: 'quiet', onclick: () => panel.close() }, t.cancel);
    const retake = h('button', { type: 'button', class: 'quiet', onclick: () => act(mic.recordIsolation) }, t.isolationRetake);
    const saveButton = h('button', { type: 'button', class: 'primary', onclick: () => act(mic.saveIsolation, true) }, t.isolationSave);
    const record = h('button', { type: 'button', class: 'primary', onclick: () => act(mic.recordIsolation) }, t.isolationRecord);
    const footer = h('footer', { class: 'dialog-actions' });
    const content = h('div', { class: 'dialog-content' }, header.el, body, footer);
    panel.append(content);
    panel.addEventListener('close', () => { closingView = view(); paint(); onClose(); });

    const view = () => closingView ?? props.audio.isolation ?? {};

    async function act(action, close = false) {
      if (busy) return;
      busy = true;
      error = '';
      if (close) closingView = view();
      paint();
      try {
        const result = await action();
        if (result?.error) throw new Error(result.error);
        if (close) panel.close();
      } catch (cause) { closingView = null; error = cause.message; }
      finally { busy = false; paint(); }
    }

    function paint() {
      const test = view();
      const stage = test.stage;
      const reviewing = stage === 'review', recording = stage === 'recording', processing = stage === 'processing';
      const ready = props.audio.isolationReady && !props.audio.offline;
      const heading = reviewing ? t.isolationCompare : processing ? t.isolationProcessing : recording ? t.isolationRecording : t.isolationTest;
      text(title, heading);
      text(description, reviewing || processing ? '' : t.isolationTestBody);

      if (recording && !live) {
        live = Waveform(true);
        recordingBox.replaceChildren(live.el);
      } else if (!recording && live) { live.stop(); live = null; }
      if (live) {
        set(recordingBox, 'aria-valuenow', test.progress || 0);
        set(recordingBox, 'aria-label', heading);
        live.update(test.wave, test.progress || 0);
      }
      if (reviewing && !comparison) comparison = AudioComparison({ recording: test, t, onError: value => { error = value; paint(); } });
      else if (!reviewing && comparison) { comparison.stop(); comparison = null; }
      setChildren(body, [title, (reviewing || processing) ? null : description, recording ? recordingBox : null, comparison?.el]);

      const note = localizeMessage(error || test.error || (!ready ? 'isolationNeedsMicrophone' : ''), props.language);
      text(message, note);
      setChildren(content, [header.el, body, note ? message : null, footer]);
      set(retake, 'disabled', busy || !ready);
      set(saveButton, 'disabled', busy || !ready);
      set(record, 'disabled', busy || !ready);
      setChildren(footer, [!reviewing && cancel, reviewing && retake, reviewing ? saveButton : !recording && !processing && record]);
    }

    return {
      el: panel,
      open() { panel.showModal(); },
      update(next) {
        props = next;
        if (next.opened && !wasOpened) { error = ''; closingView = null; }
        if (!next.opened && wasOpened && comparison) comparison.stop();
        wasOpened = next.opened;
        paint();
      }
    };
  }

  // ---------------------------------------------------------------- Dialogs
  function SettingsPanel({ t, onClose }) {
    let startup = false, busy = true, error = '', language = 'ru', generation = 0;
    const panel = h('dialog', { class: 'settings-panel', 'aria-labelledby': 'settings-title', closedby: 'any', onclose: () => onClose() });
    const checkbox = h('input', { type: 'checkbox' });
    const message = h('p', { class: 'settings-error', role: 'alert' });
    const header = DialogHeader({ id: 'settings-title', title: t.settings, closeLabel: t.closeSettings, autoFocus: true, onClose: () => panel.close() }).el;
    const option = h('label', { class: 'check-option' }, checkbox, h('span', null, t.startup));
    const content = h('div', { class: 'dialog-content' }, header, option);
    panel.append(content);
    checkbox.addEventListener('change', () => change(checkbox.checked));

    function paint() {
      set(checkbox, 'checked', startup);
      set(checkbox, 'aria-disabled', busy);
      text(message, localizeMessage(error, language));
      setChildren(content, [header, option, error ? message : null]);
    }

    async function change(enabled) {
      if (busy) { paint(); return; }
      const previous = startup;
      startup = enabled;
      busy = true;
      error = '';
      paint();
      try {
        const result = await mic.setStartup(enabled);
        startup = typeof result.enabled === 'boolean' ? result.enabled : previous;
        if (result.error) error = result.error;
      } catch (cause) {
        startup = previous;
        error = cause.message;
      } finally { busy = false; paint(); }
    }

    return {
      el: panel,
      open() {
        panel.showModal();
        const request = ++generation;
        busy = true;
        error = '';
        paint();
        mic.getStartup().then(result => {
          if (request !== generation || !panel.open) return;
          if (result.error) throw new Error(result.error);
          startup = result.enabled;
        }).catch(cause => { if (request === generation) error = cause.message; })
          .finally(() => { if (request === generation) { busy = false; paint(); } });
      },
      close() { generation++; panel.close(); },
      update(next) { language = next.language; paint(); }
    };
  }

  // The update offer survives a rebuild of the window for another language.
  let updateState = { phase: 'idle' }, updateDismissed = false, updateSubscribed = false;
  const updateViews = new Set();

  function UpdateDialog({ t, language }) {
    const panel = h('dialog', { class: 'settings-panel update-panel', 'aria-labelledby': 'update-title',
      onclose: () => { updateDismissed = true; } });
    const header = DialogHeader({ id: 'update-title', title: t.updateAvailable, closeLabel: t.close, onClose: () => panel.close() });
    const details = h('p', { class: 'update-details' });
    const status = h('p', { class: 'update-status' });
    const progress = h('progress', { max: '100', 'aria-label': t.updateDownloading });
    const later = h('button', { type: 'button', autofocus: true, class: 'quiet', onclick: () => panel.close() });
    const install = h('button', { type: 'button', class: 'primary', onclick: async () => {
      try {
        const reply = await mic.installUpdate();
        if (reply?.error) throw new Error(reply.error);
      } catch { updateState = { ...updateState, phase: 'error', error: 'updateDownloadFailed' }; paintAll(); }
    } }, t.updateInstall);
    const footer = h('footer', { class: 'dialog-actions' });
    const content = h('div', { class: 'dialog-content' });
    panel.append(content);

    function paint() {
      const update = updateState;
      const busy = ['downloading', 'preparing', 'installing'].includes(update.phase);
      const restored = update.phase === 'restored';
      const size = update.size && new Intl.NumberFormat(language, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(update.size / 1000000);
      const message = restored ? t.updateRestored : {
        downloading: t.updateDownloading, preparing: t.updatePreparing, installing: t.updateInstalling,
        error: localizeMessage(update.error, language)
      }[update.phase];
      set(panel, 'closedby', busy ? 'none' : 'any');
      header.setTitle(restored ? t.updateFailed : t.updateAvailable);
      set(header.close, 'disabled', busy);
      text(details, t.updateVersion(update.version, size));
      text(status, message);
      set(status, 'role', update.phase === 'error' ? 'alert' : 'status');
      if (update.phase === 'downloading') set(progress, 'value', String(update.progress ?? 0));
      text(later, restored ? t.close : t.updateLater);
      set(later, 'disabled', busy);
      set(install, 'disabled', busy);
      setChildren(footer, [later, !restored && install]);
      setChildren(content, [header.el, !restored && details, message && status, update.phase === 'downloading' && progress, footer]);
      if (!updateDismissed && update.phase !== 'idle' && !panel.open && panel.isConnected) panel.showModal();
    }

    function paintAll() { for (const view of updateViews) view.paint(); }
    const view = { paint };
    updateViews.add(view);
    if (!updateSubscribed) {
      updateSubscribed = true;
      let received = false;
      mic.onUpdateState(next => { received = true; updateState = next; paintAll(); });
      mic.updateState().then(next => { if (!received && next && !next.error) { updateState = next; paintAll(); } });
    }
    return { el: panel, paint, dispose() { updateViews.delete(view); } };
  }

  // ---------------------------------------------------------------- Window
  const sun = () => markup('<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.5"/><path d="M8 1.5v1.25m0 10.5v1.25m6.5-6.5h-1.25m-10.5 0H1.5m11.1-4.6-.88.88m-7.44 7.44-.88.88m9.2 0-.88-.88M4.28 4.28l-.88-.88"/></svg>');
  const moon = () => markup('<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.85 10a5.8 5.8 0 0 1-7.86-7.85A6 6 0 1 0 13.85 10Z"/></svg>');
  const gear = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 2-.6 2.8-2 .9-2.4-1.5-2.8 2.8 1.5 2.4-.9 2L0 12v3.8l2.8.6.9 2-1.5 2.4L5 23.6l2.4-1.5 2 .9.6 2.8h3.8l.6-2.8 2-.9 2.4 1.5 2.8-2.8-1.5-2.4.9-2 2.8-.6V12l-2.8-.6-.9-2 1.5-2.4-2.8-2.8-2.4 1.5-2-.9-.6-2.8Z" transform="translate(2.4 .9) scale(.8)"/><circle cx="12" cy="12" r="2.8"/></svg>';
  const resetIcon = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.25 2.75v4h4M2.6 6.4a5.25 5.25 0 1 1 .9 4.8"/></svg>';

  const app = {
    appearance: { theme: document.documentElement.dataset.theme || 'light', language: document.documentElement.lang },
    audio: { inputs: [], outputs: [], effects: [], level: 0, playbackLevel: 0, rate: 0, kind: 'idle' },
    starting: true, microphoneChange: null, selectingPlayback: false, playbackCommandError: '',
    monitorPending: null, settingsOpened: false, isolationOpened: false, isolationChanging: false, error: ''
  };
  let ui = null;
  let painting = false;

  function render() {
    if (!ui || painting) return;
    painting = true;
    try { ui.paint(); } finally { painting = false; }
  }

  function sync(update) {
    const next = { ...app.audio, ...update };
    if (!next.offline && next.playback?.configuring) next.monitoring = app.audio.monitoring;
    app.audio = next;
    render();
  }

  async function run(action, showError = value => { app.error = value; render(); }) {
    try {
      const result = await action();
      showError(result?.error || '');
    } catch (cause) { showError(cause.message); }
  }
  const runPlayback = action => run(action, value => { app.playbackCommandError = value; render(); });

  async function select(id) {
    if (app.microphoneChange) return;
    app.microphoneChange = { monitoring: !!app.audio.monitoring };
    render();
    try { await run(() => mic.select(id)); } finally { app.microphoneChange = null; render(); }
  }

  async function selectPlayback(id) {
    if (app.selectingPlayback) return;
    app.selectingPlayback = true;
    render();
    try { await runPlayback(() => mic.selectPlayback(id)); } finally { app.selectingPlayback = false; render(); }
  }

  async function listen(enabled) {
    if (app.monitorPending !== null || app.microphoneChange || app.audio.playback?.configuring) { render(); return; }
    app.monitorPending = enabled;
    render();
    try { await run(() => mic.monitor(enabled)); }
    finally { app.monitorPending = null; render(); }
  }

  async function enableEnhancements() {
    if (app.microphoneChange) return;
    app.microphoneChange = { monitoring: !!app.audio.monitoring };
    render();
    try { await run(() => mic.enableEnhancements(app.audio.selected)); }
    finally { app.microphoneChange = null; render(); }
  }

  async function updateIsolation(action) {
    if (app.isolationChanging) return;
    app.isolationChanging = true;
    render();
    try { await run(action); }
    finally { app.isolationChanging = false; render(); }
  }

  function changeIsolation() {
    if (app.isolationChanging) return;
    if (!app.audio.isolation?.configured) {
      ui.wizard.open();
      app.isolationOpened = true;
      render();
      return;
    }
    updateIsolation(() => mic.toggleIsolation(!app.audio.isolation.requested));
  }

  async function changeAppearance(key, value) {
    await run(async () => {
      const next = await mic.setAppearance(key, value);
      if (!next.error) {
        const relanguage = next.language !== app.appearance.language;
        document.documentElement.dataset.theme = next.theme;
        document.documentElement.lang = next.language;
        app.appearance = next;
        if (relanguage) build();
        else render();
      }
      return next;
    });
  }

  // The title bar stays across language changes so its switches animate; the rest is rebuilt.
  function Titlebar() {
    const theme = Segments({ options: [
      { value: 'light', content: sun }, { value: 'dark', content: moon }
    ], onChange: value => changeAppearance('theme', value) });
    const language = Segments({ options: [
      { value: 'ru', label: 'Русский', lang: 'ru', content: () => 'RU' }, { value: 'en', label: 'English', lang: 'en', content: () => 'EN' }
    ], onChange: value => changeAppearance('language', value) });
    const settings = h('button', { type: 'button', 'aria-haspopup': 'dialog', onclick: () => {
      ui.settings.open();
      app.settingsOpened = true;
      render();
    } }, markup(gear));
    const minimize = h('button', { type: 'button', onclick: () => mic.minimize() }, h('i', { class: 'minimize' }));
    const close = h('button', { class: 'close', type: 'button', onclick: () => mic.close() }, h('i', { class: 'cross' }));
    const el = h('header', { class: 'titlebar' },
      h('div', { class: 'brand' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('i')), h('span', null, 'SonaDesk')),
      h('div', { class: 'appearance-controls' }, theme.el, language.el),
      h('div', { class: 'caption-actions' }, settings, minimize, close));
    // The empty part of the bar moves the window, like a title bar.
    el.addEventListener('pointerdown', event => {
      if (event.button !== 0 || event.target.closest('button, .appearance-controls')) return;
      event.preventDefault();
      webview.postMessage({ op: 'drag' });
    });
    return {
      el,
      paint(t) {
        theme.relabel(t.theme);
        language.relabel(t.language);
        theme.update(app.appearance.theme, [t.light, t.dark]);
        language.update(app.appearance.language);
        for (const [button, label] of [[settings, t.settings], [minimize, t.minimize], [close, t.close]]) {
          set(button, 'aria-label', label);
          set(button, 'title', label);
        }
      }
    };
  }

  function Effects({ t }) {
    let props = { effects: [], offline: false, language: 'ru' }, working = false;
    const menuId = unique('add-menu');
    const rows = new Map();
    const toggle = h('button', { class: 'primary', type: 'button', 'aria-controls': menuId, popovertarget: menuId },
      h('span', { 'aria-hidden': 'true', class: 'plus' }), t.addVst);
    const menu = h('div', { id: menuId, class: 'add-menu popover-surface', popover: 'auto', role: 'group', 'aria-label': t.addVst },
      h('button', { type: 'button', onclick: () => add(false) }, t.pickFile),
      h('button', { type: 'button', onclick: () => add(true) }, t.pickFolder));
    menu.addEventListener('toggle', event => set(toggle, 'aria-expanded', event.newState === 'open'));
    set(toggle, 'aria-expanded', false);
    const control = h('div', { class: 'add-control' }, toggle, menu);
    control.addEventListener('focusout', event => { if (!control.contains(event.relatedTarget)) menu.hidePopover(); });
    const list = h('div', { class: 'effect-list' });
    const emptyNote = h('div', { class: 'empty' }, h('strong', null, t.noEffects), h('span', null, t.addFirstEffect));
    const el = h('section', { class: 'effects', 'aria-labelledby': 'effects-title' },
      h('div', { class: 'section-header' },
        h('div', { class: 'effects-title' }, h('h2', { id: 'effects-title' }, t.effects), h('span', { class: 'format' }, 'VST2 / VST3')),
        control),
      list);

    async function add(bundle) {
      menu.hidePopover();
      working = true;
      paint();
      try { await run(() => mic.add(bundle)); } finally { working = false; paint(); }
    }

    function row(effect) {
      const view = { effect };
      view.toggle = h('button', { class: 'switch', type: 'button', role: 'switch',
        onclick: () => run(() => mic.toggle(view.effect.id, !view.effect.enabled)) }, h('span'));
      view.name = h('strong');
      view.note = h('small');
      view.copy = h('div', { class: 'effect-copy' }, view.name);
      view.configure = h('button', { type: 'button', class: 'quiet settings', onclick: () => run(() => mic.edit(view.effect.id)) }, t.configure);
      view.remove = h('button', { type: 'button', class: 'quiet remove', title: t.remove,
        onclick: () => run(() => mic.remove(view.effect.id)) }, '×');
      view.el = h('div', { class: 'effect' });
      return view;
    }

    function paint() {
      set(toggle, 'disabled', working || props.offline);
      const seen = new Set();
      const nodes = props.effects.map(effect => {
        seen.add(effect.id);
        let view = rows.get(effect.id);
        if (!view) rows.set(effect.id, view = row(effect));
        view.effect = effect;
        const message = localizeMessage(effect.error, props.language);
        set(view.toggle, 'aria-checked', effect.enabled);
        set(view.toggle, 'aria-label', t.effectSwitch(effect.name));
        set(view.toggle, 'disabled', props.offline || !!effect.error);
        set(view.copy, 'title', message || effect.name);
        text(view.name, effect.name);
        text(view.note, message);
        setChildren(view.copy, [view.name, message && view.note]);
        set(view.configure, 'disabled', props.offline);
        set(view.remove, 'aria-label', t.removeNamed(effect.name));
        set(view.remove, 'disabled', props.offline);
        setChildren(view.el, [view.toggle, view.copy, effect.editor && view.configure, view.remove]);
        return view.el;
      });
      for (const id of rows.keys()) if (!seen.has(id)) rows.delete(id);
      setChildren(list, [props.effects.length === 0 && emptyNote, ...nodes]);
    }

    return { el, update(next) { props = next; paint(); } };
  }

  function build() {
    const t = strings[app.appearance.language];
    const language = app.appearance.language;
    for (const popover of document.querySelectorAll('.popover-surface:popover-open')) popover.hidePopover();
    ui?.dispose();
    const titlebar = ui?.titlebar ?? Titlebar();

    const outputPicker = Picker({ label: t.output, listLabel: t.speakers, placeholder: t.chooseOutput, empty: t.noOutputs, onChange: selectPlayback });
    const playbackMeter = h('meter', { 'aria-label': t.playbackLevel, min: '0', max: '100' });
    const playbackVolume = VolumeSlider({ label: t.volume, accessibleLabel: t.speakerVolume });
    const playbackError = h('div', { class: 'error-notice', role: 'alert' });
    const speakersTitle = h('h2', { id: 'speakers-title' }, t.speakers);
    const speakersMonitor = h('section', { class: 'monitor', 'aria-labelledby': 'playback-meter-title' },
      h('div', { class: 'monitor-head' }, h('h2', { id: 'playback-meter-title' }, t.signal)), playbackMeter, playbackVolume.el);
    const speakers = h('section', { class: 'speakers', 'aria-labelledby': 'speakers-title' });

    const inputPicker = Picker({ label: t.input, listLabel: t.microphones, placeholder: t.chooseInput, empty: t.noInputs, onChange: select });
    const enhanceButton = h('button', { type: 'button', class: 'quiet', onclick: enableEnhancements }, t.enable);
    const enhancements = h('div', { class: 'enhancements-notice' }, h('p', null, t.enhancements), enhanceButton);
    const inputMeter = h('meter', { 'aria-label': t.microphoneLevel, min: '0', max: '100' });
    const inputVolume = VolumeSlider({ label: t.gainLabel, accessibleLabel: t.microphoneGain });
    const listenBox = h('input', { type: 'checkbox', onchange: event => listen(event.target.checked) });
    const monitor = h('section', { class: 'monitor', 'aria-labelledby': 'meter-title' },
      h('div', { class: 'monitor-head' }, h('h2', { id: 'meter-title' }, t.signal)), inputMeter, inputVolume.el,
      h('label', { class: 'check-option listen' }, listenBox, h('span', null, t.listen)));
    const inputError = h('div', { class: 'error-notice', role: 'alert' });
    const microphone = h('section', { class: 'microphone', 'aria-labelledby': 'microphone-title' });
    const microphoneTitle = h('h1', { id: 'microphone-title' }, t.microphone);

    const isolationSwitch = h('button', { type: 'button', class: 'switch', role: 'switch', 'aria-labelledby': 'isolation-heading',
      onclick: changeIsolation }, h('span'));
    const isolationReset = h('button', { type: 'button', class: 'isolation-reset', title: t.isolationReset, 'aria-label': t.isolationReset,
      'aria-haspopup': 'dialog', onclick: openIsolationReset }, markup(resetIcon));
    const resetSlot = h('span', { class: 'isolation-reset-slot' });
    const isolationControls = h('div', { class: 'eq-title isolation-controls' },
      h('h2', { id: 'isolation-heading' }, t.isolationTitle), isolationSwitch, resetSlot);
    const equalizer = Equalizer({ t, run: runPlayback, headerAction: isolationControls });
    const isolationError = h('p', { class: 'isolation-error', role: 'status' }, t.isolationUnavailable);
    const effects = Effects({ t });
    const processing = h('div', { class: 'processing' });
    const main = h('main', null, h('div', { class: 'devices' }, speakers, microphone), processing);

    const settings = SettingsPanel({ t, onClose: () => { app.settingsOpened = false; render(); } });
    const update = UpdateDialog({ t, language });
    const wizard = IsolationWizard({ t, onClose: () => {
      app.isolationOpened = false;
      render();
      mic.cancelIsolation().catch(() => {});
    } });

    let resetMicrophone = null;
    const resetPanel = h('dialog', { class: 'settings-panel isolation-reset-panel', 'aria-labelledby': 'isolation-reset-title',
      'aria-describedby': 'isolation-reset-description', closedby: 'any' });
    const resetForm = h('form', { method: 'dialog', class: 'dialog-content' },
      DialogHeader({ id: 'isolation-reset-title', title: t.isolationResetTitle, closeLabel: t.close, onClose: () => resetPanel.close('cancel') }).el,
      h('p', { id: 'isolation-reset-description' }, t.isolationResetDescription),
      h('div', { class: 'dialog-actions' },
        h('button', { type: 'submit', class: 'quiet', value: 'cancel', autofocus: true }, t.cancel),
        h('button', { type: 'submit', class: 'primary danger', value: 'reset' }, t.reset)));
    resetPanel.append(resetForm);
    resetPanel.addEventListener('close', () => {
      const chosen = resetMicrophone;
      resetMicrophone = null;
      if (resetPanel.returnValue !== 'reset' || !chosen) return;
      isolationSwitch.focus();
      updateIsolation(() => mic.resetIsolation(chosen));
    });

    function openIsolationReset() {
      if (app.isolationChanging || !app.audio.selected) return;
      resetMicrophone = app.audio.selected;
      resetPanel.returnValue = '';
      resetPanel.showModal();
    }

    const unsubscribeHidden = mic.onWindowHidden(() => {
      settings.close();
      if (wizard.el.open) wizard.el.close();
      if (resetPanel.open) resetPanel.close('cancel');
      for (const popover of document.querySelectorAll('.popover-surface:popover-open')) popover.hidePopover();
    });

    ui = {
      titlebar, settings, wizard,
      dispose() { unsubscribeHidden(); update.dispose(); },
      paint() {
        const audio = app.audio;
        const offline = app.starting || audio.offline;
        const playback = audio.playback;
        titlebar.paint(t);

        outputPicker.update({ inputs: audio.outputs || [], selected: playback?.selected, disabled: offline,
          busy: app.selectingPlayback || playback?.configuring });
        set(playbackMeter, 'value', audio.playbackLevel ?? 0);
        playbackVolume.update({ key: playback?.selected, value: audio.playbackVolume,
          unavailable: offline || app.selectingPlayback || playback?.configuring || !playback?.selected,
          apply: value => runPlayback(() => mic.setPlaybackVolume(playback.selected, value)) });
        text(playbackError, localizeMessage(app.playbackCommandError, language));
        setChildren(speakers, [speakersTitle, outputPicker.el, speakersMonitor, app.playbackCommandError && playbackError]);

        inputPicker.update({ inputs: audio.inputs || [], selected: audio.selected, disabled: offline, busy: !!app.microphoneChange });
        set(enhanceButton, 'disabled', offline);
        set(enhanceButton, 'aria-disabled', !!app.microphoneChange);
        set(inputMeter, 'value', audio.level ?? 0);
        const selected = audio.selected;
        inputVolume.update({ key: selected, value: audio.inputVolume, unavailable: offline || !!app.microphoneChange || !selected,
          apply: value => run(() => mic.setInputVolume(selected, value)) });
        set(listenBox, 'checked', app.monitorPending ?? app.microphoneChange?.monitoring ?? !!audio.monitoring);
        set(listenBox, 'aria-disabled', app.monitorPending !== null || !!app.microphoneChange || !!playback?.configuring);
        set(listenBox, 'disabled', offline || (!audio.connected && !app.microphoneChange && !playback?.configuring));
        const message = localizeMessage(app.error || audio.monitorError || audio.inputRoutingError || (audio.kind === 'error' ? audio.status : ''), language);
        text(inputError, message);
        setChildren(microphone, [microphoneTitle, inputPicker.el, audio.enhancementsDisabled && enhancements, monitor, message && inputError]);

        set(isolationSwitch, 'aria-checked', !!audio.isolation?.enabled);
        set(isolationSwitch, 'disabled', offline || !audio.selected);
        set(isolationSwitch, 'aria-disabled', app.isolationChanging || undefined);
        set(isolationSwitch, 'aria-haspopup', audio.isolation?.configured ? undefined : 'dialog');
        set(isolationReset, 'disabled', offline || app.isolationChanging);
        setChildren(resetSlot, [audio.isolation?.configured && isolationReset]);
        equalizer.update({ playback, selecting: app.selectingPlayback, offline, language });
        effects.update({ effects: audio.effects || [], offline: app.starting || audio.offline, language });
        setChildren(processing, [equalizer.el, audio.isolation?.failure && isolationError, effects.el]);

        settings.update({ language });
        update.paint();
        wizard.update({ audio, opened: app.isolationOpened, language });
      }
    };
    root.replaceChildren(titlebar.el, main, settings.el, update.el, wizard.el, resetPanel);
    render();
  }

  const root = document.getElementById('root');
  build();
  mic.listen(sync);
  mic.state().then(sync).catch(cause => { app.error = cause.message; })
    .finally(() => { app.starting = false; render(); });
  // Show the window once the page is laid out. A page in a hidden window paints no frames,
  // so waiting for one there would keep the window hidden forever.
  let announced = false;
  const announce = () => { if (!announced) { announced = true; webview.postMessage({ op: 'ready' }); } };
  void document.body.offsetHeight; // finish layout before the window appears
  if (document.hidden) setTimeout(announce);
  else {
    requestAnimationFrame(() => requestAnimationFrame(announce));
    setTimeout(announce, 300);
  }
})();
