// Original API fixtures. These checks do not prove real media playback.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('upload retry reuses the key for the same file and metadata when hashing is unavailable', async () => {
  const source = fs.readFileSync('src/chaptercast/static/app.js', 'utf8');
  const keys = [];
  const context = vm.createContext({
    Blob,
    crypto: {getRandomValues: buffer => buffer.fill(keys.length + 1)},
    importHex: bytes => Buffer.from(bytes).toString('hex'),
    unsettledImports: new Map(),
    storeImportJournal() {},
    importRequest: async (path, init) => {
      assert.equal(path, '/api/import/upload');
      keys.push(init.headers['Idempotency-Key']);
      throw Object.assign(new Error('Lost connection'), {code: 'connection_lost'});
    },
  });
  vm.runInContext(source.slice(source.indexOf('function describeImport('), source.indexOf('async function clearSubmittedDraft(')), context);
  vm.runInContext(source.slice(source.indexOf('async function importFingerprint('), source.indexOf('const notionForm =')), context);
  vm.runInContext(`
    const file = Object.assign(new Blob(["Original text."]), {name: "original.txt"});
    const draft = {source: "upload", file, title: "First title", exclude_notes: false};
  `, context);
  const submit = draft => vm.runInContext(`saveChapterImport(describeImport(${draft}))`, context);
  await assert.rejects(submit('draft'), /Lost connection/);
  await assert.rejects(submit('draft'), /Lost connection/);
  await assert.rejects(submit('{...draft, title: "Second title"}'), /Lost connection/);
  await assert.rejects(submit('draft'), /Lost connection/);
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[0], keys[2]);
  assert.equal(keys[0], keys[3]);
});

function worker({failPath} = {}) {
  const handlers = {}, entries = new Map(), requests = [], opened = [];
  let online = true;
  const cache = {put: async (key, response) => entries.set(String(key), response),
    match: async key => entries.get(String(key))};
  const context = {URL, Request, Response, caches: {open: async name => { opened.push(name); return cache; },
    keys: async () => ['unrelated', 'chaptercast-shell-old', 'chaptercast-shell-v6', 'chaptercast-shell-v11'],
    delete: async name => requests.push({deleted: name})},
    fetch: async request => {
      requests.push(request);
      if (!online || new URL(request.url).pathname === failPath) throw new Error('Offline fixture');
      return new Response('Original public shell fixture');
    }, self: {location: {origin: 'https://example.test'},
      addEventListener: (name, handler) => handlers[name] = handler,
      clients: {claim: async () => {}}, skipWaiting: async () => {}}};
  vm.runInNewContext(fs.readFileSync('src/chaptercast/static/sw.js', 'utf8'), context);
  return {handlers, entries, requests, opened, offline: () => online = false};
}

test('only fixed public shell GETs enter the cache, fetched without credentials', async () => {
  const w = worker();
  let installed;
  w.handlers.install({waitUntil: promise => installed = promise});
  await installed;
  assert.equal(w.entries.size, 8);
  for (const request of w.requests) {
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.get('Authorization'), null);
  }
  for (const [path, init] of [
    ['/api/library', {}], ['/api/import/text', {method: 'POST'}],
    ['/api/jobs/1/outputs/opus', {}], ['/health', {}],
    ['/?token=private', {}], ['/static/app.js?token=private', {}],
    ['/', {headers: {Authorization: 'Bearer original-unit-fixture'}}],
    ['/', {headers: {Range: 'bytes=1-2'}}], ['/other', {}],
    ['https://other.test/static/app.js', {}], ['/', {method: 'POST'}],
  ]) {
    let intercepted = false;
    w.handlers.fetch({request: new Request(new URL(path, 'https://example.test'), init),
      respondWith: () => intercepted = true});
    assert.equal(intercepted, false, path);
  }
  w.offline();
  let response;
  w.handlers.fetch({request: new Request('https://example.test/'), respondWith: p => response = p});
  assert.equal(await (await response).text(), 'Original public shell fixture');
  assert.equal(w.entries.size, 8);
  let activation;
  w.handlers.activate({waitUntil: p => activation = p});
  await activation;
  assert.deepEqual(w.requests.filter(x => x.deleted), [{deleted: 'chaptercast-shell-old'}, {deleted: 'chaptercast-shell-v6'}, {deleted: 'chaptercast-shell-v11'}]);
});

test('Media Session actions use the active media, clamp seeks, and report actual state', async () => {
  const handlers = {}, positions = [];
  const session = {setActionHandler: (name, fn) => handlers[name] = fn,
    setPositionState: state => positions.push(state)};
  const context = {navigator: {mediaSession: session}, MediaMetadata: class {constructor(data) {Object.assign(this, data);}}};
  vm.runInNewContext(fs.readFileSync('src/chaptercast/static/media-session.js', 'utf8'), context);
  let connected = true;
  const audio = {duration: 100, currentTime: 40, playbackRate: 1.5, paused: true, ended: false,
    play: async function () { this.paused = false; }, pause: function () { this.paused = true; }};
  context.setChapterCastMediaSession(audio, 'Original chapter', () => assert.fail('unexpected failure'), () => connected);
  assert.equal(session.metadata.title, 'Original chapter');
  await handlers.play();
  context.updateChapterCastMediaSession(audio);
  assert.equal(session.playbackState, 'playing');
  assert.equal(positions.at(-1).playbackRate, 1.5);
  handlers.seekforward({seekOffset: 90}); assert.equal(audio.currentTime, 100);
  handlers.seekbackward({seekOffset: 200}); assert.equal(audio.currentTime, 0);
  handlers.seekto({seekTime: 23}); assert.equal(audio.currentTime, 23);
  handlers.seekto({seekTime: NaN}); assert.equal(audio.currentTime, 23);
  handlers.pause(); assert.equal(audio.paused, true);
  context.updateChapterCastMediaSession(audio);
  assert.equal(session.playbackState, 'paused');
  connected = false;
  await handlers.play();
  assert.equal(audio.paused, true);
  handlers.seekto({seekTime: 17});
  handlers.seekforward({});
  handlers.seekbackward({});
  assert.equal(audio.currentTime, 23);
  audio.paused = false;
  handlers.stop();
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, 23);
  connected = true;
  await handlers.play();
  handlers.seekto({seekTime: 23});
  assert.equal(audio.paused, false);
  assert.equal(audio.currentTime, 23);
  const other = {...audio, currentTime: 0, paused: true};
  context.setChapterCastMediaSession(other, 'Original preview', () => {});
  handlers.seekforward({}); assert.equal(other.currentTime, 15); assert.equal(audio.currentTime, 23);
  context.updateChapterCastMediaSession(audio);
  assert.equal(positions.at(-1).position, 15);
  let failed = false;
  other.play = async () => {throw new Error('Original rejected-play fixture');};
  context.setChapterCastMediaSession(other, 'Original preview', () => failed = true);
  await handlers.play(); assert.equal(failed, true);
  other.duration = NaN;
  context.updateChapterCastMediaSession(other);
  assert.deepEqual(Object.keys(positions.at(-1)), []);
});

test('new shell activation removes older versions while preserving unrelated caches', async () => {
  const w = worker();
  let activation;
  w.handlers.activate({waitUntil: promise => activation = promise});
  await activation;
  assert.deepEqual(w.requests.filter(x => x.deleted).map(x => x.deleted).sort(),
    ['chaptercast-shell-old', 'chaptercast-shell-v11', 'chaptercast-shell-v6']);
});

test('clearing deleted media removes actions only for that active generation', () => {
  const handlers = {};
  const session = {setActionHandler: (name, fn) => handlers[name] = fn, setPositionState: () => {}};
  const context = {navigator: {mediaSession: session}, MediaMetadata: class {constructor(data) {Object.assign(this, data);}}};
  vm.runInNewContext(fs.readFileSync('src/chaptercast/static/media-session.js', 'utf8'), context);
  const audio = {duration: 30, currentTime: 10, playbackRate: 1, paused: true, ended: false};
  context.setChapterCastMediaSession(audio, 'Original deletion fixture', () => {});
  context.clearChapterCastMediaSession({});
  assert.equal(session.metadata.title, 'Original deletion fixture');
  context.clearChapterCastMediaSession(audio);
  assert.equal(session.metadata, null);
  assert.equal(session.playbackState, 'none');
  assert.ok(Object.values(handlers).every(handler => handler === null));
});


test('incomplete shell install retains the previously controlled version and never claims clients', async () => {
  const w = worker({failPath: '/static/app.js'});
  let install;
  w.handlers.install({waitUntil: promise => install = promise});
  await assert.rejects(install, /Offline fixture/);
  const [cacheName] = w.opened;
  assert.match(cacheName, /^chaptercast-shell-v\d+$/);
  assert.deepEqual(w.requests.filter(x => x.deleted), [{deleted: cacheName}]);
});

test('a later shell update is announced in a tab that saw the first activation', () => {
  const source = fs.readFileSync('src/chaptercast/static/app.js', 'utf8');
  const start = source.indexOf('// Updates never reload a playing page');
  const end = source.indexOf('document.getElementById("reload-shell")', start);
  assert.ok(start >= 0 && end > start);

  const notice = {hidden: true};
  let controllerChange;
  const serviceWorker = {
    controller: null,
    addEventListener(name, handler) {
      assert.equal(name, 'controllerchange');
      controllerChange = handler;
    },
  };
  vm.runInNewContext(source.slice(start, end), {
    navigator: {serviceWorker},
    document: {getElementById: () => notice},
  });
  serviceWorker.controller = {};
  controllerChange();
  assert.equal(notice.hidden, true);
  serviceWorker.controller = {};
  controllerChange();
  assert.equal(notice.hidden, false);
});

test('a fresh library read supersedes a stale status at the same offset', async () => {
  const source = fs.readFileSync('src/chaptercast/static/app.js', 'utf8');
  const start = source.indexOf('function scheduleLibraryPoll(');
  const end = source.indexOf('refreshButton.addEventListener', start);
  assert.ok(start >= 0 && end > start);

  const pending = [];
  const rendered = [];
  const recoveryAttributes = new Map();
  const context = {
    URLSearchParams,
    document: {hidden: true},
    refreshButton: {
      setAttribute: (name, value) => recoveryAttributes.set(name, value),
      removeAttribute: name => recoveryAttributes.delete(name),
    },
    libraryStatus: {},
    continueRecordingKey: 'chaptercast-continue',
    readStorage: () => null,
    focusedReadyShortcut: () => null,
    clearTimeout: () => {},
    importRequest: path => new Promise(resolve => pending.push({path, resolve})),
    renderLibrary: data => rendered.push(data),
    checkRecoveredImports() {},
  };
  vm.runInNewContext(`
    let libraryOffset = 0, libraryBusy = false, libraryPending = null, libraryRevision = 0, libraryPageRequest = null;
    let pollTimer, selectionRestored = true, selected = null, libraryQuery = "";
    let notionSelection = {job: {id: 2}}, previewJob = 3, previewLoaded = 3, activitySpotlightId = 4;
    ${source.slice(start, end)}
  `, context);

  const previous = context.refreshLibrary();
  const fresh = context.refreshLibrary(true);
  assert.equal(pending.length, 1);
  assert.deepEqual(new URL(pending[0].path, 'https://example.test').searchParams.getAll('track_job'), ['2', '3', '4']);
  assert.equal(recoveryAttributes.get('aria-disabled'), 'true');
  pending[0].resolve({jobs: [{id: 1, status: 'queued'}]});
  await previous;
  assert.deepEqual(rendered, []);

  assert.equal(pending.length, 2);
  assert.equal(pending[1].path, pending[0].path);
  const completed = {jobs: [{id: 1, status: 'completed'}]};
  pending[1].resolve(completed);
  await fresh;
  assert.deepEqual(rendered, [completed]);
  assert.equal(recoveryAttributes.has('aria-disabled'), false);
});

test('retry and format switching preserve position after a mid-chapter stream error', async () => {
  const source = fs.readFileSync('src/chaptercast/static/app.js', 'utf8');
  const start = source.indexOf('const player = document.getElementById("chapter-player");');
  assert.ok(start >= 0);

  for (const action of ['retry', 'switch format', 'try alternate format']) {
    const control = () => {
      const listeners = new Map();
      return {
        addEventListener(event, handler) {
          if (!listeners.has(event)) listeners.set(event, []);
          listeners.get(event).push(handler);
        },
        async emit(event, argument) {
          for (const handler of listeners.get(event) || []) await handler(argument);
        },
        setAttribute() {},
        removeAttribute() {},
        contains: () => false,
        focus() {},
        style: {setProperty() {}},
      };
    };
    const controls = new Map();
    const get = id => {
      if (!controls.has(id)) controls.set(id, control());
      return controls.get(id);
    };
    const player = Object.assign(get('chapter-player'), {
      currentTime: 0,
      duration: 100,
      readyState: 1,
      paused: true,
      error: null,
      load() { this.error = null; this.currentTime = 0; },
      play() { this.paused = false; },
      pause() { this.paused = true; },
    });
    get('playback-format').value = 'opus';
    get('playback-rate').value = '1';
    get('workspace').parentElement = {children: []};
    const key = 'chaptercast-position-1-job-2';
    const otherTabBookmark = {job: 2, seconds: 30, rate: 1, format: 'opus', savedAt: 9000};
    const storage = new Map([[key, JSON.stringify(otherTabBookmark)]]);
    const context = vm.createContext({
      document: {
        getElementById: get, addEventListener() {},
        querySelector: () => ({offsetHeight: 70}),
        documentElement: {hasAttribute: () => false, toggleAttribute() {},
          style: {getPropertyValue() { return ''; }, setProperty() {}}},
      },
      window: {addEventListener() {}, matchMedia: () => ({addEventListener() {}})},
      innerHeight: 800,
      getComputedStyle: () => ({fontSize: '16px', paddingTop: '0px', paddingBottom: '0px', rowGap: '0px'}),
      IntersectionObserver: class { observe() {} },
      ResizeObserver: class { observe() {} },
      notionEntry: {},
      libraryList: {},
      previewAudio: Object.assign(control(), {pause() {}}),
      previewStatus: control(),
      openingLines: () => ({setChapter() {}}),
      playerReconnect: get('player-reconnect'),
      chapterCards: new Map(),
      queueCards: new Map(),
      notionSelection: null,
      bannerRecording: null,
      serverAvailable: true,
      setServerAction(control, unavailable) { control.disabled = unavailable; },
      connectionState() {},
      checkConnection() {},
      updateTransportAvailability() {},
      clearTimeout() {},
      syncNotionDisclosure() {},
      refreshLibrary() {},
      updateChapterCastMediaSession() {},
      localStorage: {getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value)},
      crypto: require('node:crypto').webcrypto,
      importHex: bytes => Buffer.from(bytes).toString('hex'),
      HTMLMediaElement: {HAVE_METADATA: 1},
      Date: {now: () => 10000},
    });
    vm.runInContext(source.slice(start), context);
    vm.runInContext(`
      selected = {chapter: {id: 1}, job: {id: 2, outputs: [
        {format: "opus", url: "/audio.opus"}, {format: "m4a", url: "/audio.m4a"}
      ]}};
      loadMedia(12);
    `, context);
    await player.emit('loadedmetadata');
    assert.equal(player.currentTime, 12);
    await player.emit('seeked');
    await player.emit('pause');
    assert.deepEqual(JSON.parse(storage.get(key)), otherTabBookmark);
    await vm.runInContext('resumeChapter()', context);
    assert.equal(player.currentTime, otherTabBookmark.seconds);
    player.pause();
    let arrowHandled = false;
    await get('seek').emit('keydown', {key: 'ArrowRight', preventDefault() { arrowHandled = true; }});
    assert.equal(arrowHandled, true);
    assert.equal(player.currentTime, otherTabBookmark.seconds + 1);
    player.currentTime = 67;
    await player.emit('timeupdate');
    player.currentTime = 68;
    await player.emit('timeupdate');
    assert.equal(JSON.parse(storage.get('chaptercast-position-1-job-2')).seconds, 67);

    // Some failed resources reset the media element before dispatching error.
    player.error = {code: 2};
    player.readyState = 0;
    player.currentTime = 0;
    await player.emit('error');
    assert.equal(get('player-toggle-label').textContent, 'Retry');
    assert.equal(get('quick-player-recovery').hidden, false);
    assert.equal(get('quick-player-status').textContent, 'Open Player to try another format.');
    assert.equal(get('quick-player-try-format').hidden, true);

    if (action === 'retry') await vm.runInContext('playChapter()', context);
    else if (action === 'switch format') {
      get('playback-format').value = 'm4a';
      await get('playback-format').emit('change');
      assert.equal(player.src, '/audio.m4a?inline=true');
    } else {
      await vm.runInContext('playChapter()', context);
      player.error = {code: 2};
      await player.emit('error');
      assert.equal(get('quick-player-try-format').textContent, 'Try M4A');
      assert.equal(get('quick-player-try-format').hidden, false);
      await get('quick-player-try-format').emit('click');
      assert.equal(player.src, '/audio.m4a?inline=true');
      assert.equal(player.paused, false);
    }
    player.readyState = 1;
    await player.emit('loadedmetadata');
    assert.equal(player.currentTime, 68, action);
    assert.equal(get('quick-player-recovery').hidden, true);
  }
});
