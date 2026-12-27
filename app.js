const KEY = 'plushhunt.v1';
const STARTERS = ['Bashful Beige Bunny','Bashful Black & Cream Puppy','Bartholomew Bear','Fuddlewuddle Lion',
  'Smudge Elephant','Amuseables Avocado','Amuseables Croissant','Amuseables Toast'];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const fresh = () => ({ items: STARTERS.map(name => ({ id: uid(), name, photo: '', hunting: false, owned: false, checked: '' })), stores: [], sightings: [] });
let db;
try { db = JSON.parse(localStorage.getItem(KEY)) || fresh(); } catch { db = fresh(); }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); return true; }
  catch { alert('Could not save: storage is full. Remove some photos.'); return false; }
}
save();

// Adds catalog names the phone doesn't have yet. Ids come from the name, so they stay the same.
const nameKey = n => n.toLowerCase().replace('amuseables', 'amuseable').replace(/[^a-z0-9]/g, '');
const retiredYears = {}; // filled from the catalog
async function loadCatalog() {
  let names;
  try {
    const data = await (await fetch('catalog.json')).json();
    names = data.names;
    for (const [n, year] of Object.entries(data.retired || {})) retiredYears[nameKey(n)] = year;
    render();
  } catch { return; }
  const have = new Set([...db.items.map(i => nameKey(i.name)), ...(db.removed || [])]);
  const added = names.filter(n => !have.has(nameKey(n)))
    .map(name => ({ id: 'w_' + nameKey(name), name, photo: '', hunting: false, owned: false, checked: '' }));
  if (!added.length) return;
  db.items.push(...added);
  if (save()) render();
}

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const day = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const item = id => db.items.find(i => i.id === id);
const store = id => db.stores.find(s => s.id === id);
// Shared pictures live in the repository's images folder, one file per plush, named after it.
// A photo you added on this phone wins over the shared one.
const IMAGE_LIST = 'https://api.github.com/repos/adamtguminiak-lang/plush-hunt/contents/images';
let images = []; // file names, remembered for when GitHub can't be reached
try { images = JSON.parse(localStorage.getItem(KEY + '.images')) || []; } catch {}
let imageByKey = {};
const fileKey = f => nameKey(f.replace(/\.[^.]+$/, ''));
const indexImages = () => { imageByKey = Object.fromEntries(images.map(f => [fileKey(f), 'images/' + encodeURIComponent(f)])); };
async function loadImages() {
  try {
    const res = await fetch(IMAGE_LIST);
    if (!res.ok) return;
    const next = (await res.json()).map(f => f.name).filter(f => /\.(jpe?g|png|webp|gif)$/i.test(f));
    if (String(next) === String(images)) return;
    images = next; indexImages();
    localStorage.setItem(KEY + '.images', JSON.stringify(images));
    if (!['#found', '#pictures'].some(h => location.hash.startsWith(h))) render();
  } catch {}
}
const picture = i => i.photo || imageByKey[nameKey(i.name)] || '';
const pic = i => picture(i) ? `<img class="pic" loading="lazy" src="${esc(picture(i))}" alt="">` : '<div class="pic">🧸</div>';
const meters = (a, b) => {
  const r = x => x * Math.PI / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(h));
};
const miles = m => (m / 1609.34).toFixed(1) + ' mi';

// Only https links are opened, including ones restored from a backup.
const safeLink = s => { try { const u = new URL(String(s).trim()); return u.protocol === 'https:' ? u.href : ''; } catch { return ''; } };

const getPosition = () => new Promise((ok, no) => {
  if (!navigator.geolocation) return no(new Error('no location'));
  navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lon: p.coords.longitude }), no,
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
});

// Shops within 150 m, from OpenStreetMap. Stores you have saved before are always included.
async function nearbyStores(here) {
  const q = `[out:json][timeout:15];nwr(around:150,${here.lat},${here.lon})[shop][name];out center 30;`;
  let found = [], failed = false;
  try {
    const res = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', body: new URLSearchParams({ data: q }) });
    if (!res.ok) throw new Error(res.status);
    found = (await res.json()).elements.map(e => ({
      id: 'osm' + e.type[0] + e.id, name: e.tags.name,
      lat: e.lat ?? e.center.lat, lon: e.lon ?? e.center.lon,
      phone: e.tags.phone || e.tags['contact:phone'] || ''
    }));
  } catch { failed = true; }
  const saved = db.stores.filter(s => s.lat != null && meters(here, s) < 250);
  const all = [...saved, ...found.filter(f => !saved.some(s => s.id === f.id))];
  all.sort((a, b) => meters(here, a) - meters(here, b));
  return { list: all, failed };
}

async function shrink(file) {
  const bmp = await createImageBitmap(file), k = Math.min(1, 360 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = bmp.width * k; c.height = bmp.height * k;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .7);
}

// Shrinks a picture, keeps it on the phone, and uploads it if an access key is set.
async function setPhoto(i, file) {
  try {
    const data = await shrink(file), old = i.photo; i.photo = data;
    if (!save()) i.photo = old;
    render();
    if (token() && i.photo === data) upload(i).catch(e => alert(`Saved on this phone, but not uploaded: ${e.message}`));
  } catch { alert('That could not be read as a picture.'); }
}

// Uploading to the repository. The key is stored apart from db so backups never include it.
const TOKEN_KEY = KEY + '.token';
const token = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } };
const WHO = { name: 'Plush Hunt', email: 'adamtguminiak-lang@users.noreply.github.com' }; // keeps a real email out of the history
function toast(text) {
  let t = $('#toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.append(t); }
  t.textContent = text; clearTimeout(t.timer); t.timer = setTimeout(() => t.remove(), 4000);
}
async function github(file, options = {}) {
  return fetch(`${IMAGE_LIST}/${encodeURIComponent(file)}`, { ...options, cache: 'no-store',
    headers: { Authorization: `Bearer ${token()}`, Accept: 'application/vnd.github+json' } });
}
async function send(i) {
  let data = i.photo;
  if (data.startsWith('https:')) { // pasted as an address: only works if that site lets the app read it
    try { data = await shrink(await (await fetch(data)).blob()); } catch { throw new Error('that website does not allow copying its picture'); }
  }
  const content = data.split(',')[1];
  const file = images.find(f => fileKey(f) === nameKey(i.name)) || i.name.replace(/[\\/:*?"<>|#%]/g, '').trim() + '.jpg';
  let res;
  for (let attempt = 0; attempt < 2; attempt++) {
    const old = await github(file);
    const sha = old.ok ? (await old.json()).sha : undefined;
    res = await github(file, { method: 'PUT', body: JSON.stringify({ message: `Add picture for ${i.name}`, content, sha, author: WHO, committer: WHO }) });
    if (res.status !== 409) break;
  }
  if (!res.ok) throw new Error(res.status === 401 ? 'the access key is wrong or expired'
    : [403, 404].includes(res.status) ? 'the access key is not allowed to change this repository' : `GitHub said ${res.status}`);
  if (!images.includes(file)) images.push(file);
  indexImages();
  try { localStorage.setItem(KEY + '.images', JSON.stringify(images)); } catch {}
  i.uploaded = file; i.uploadedSize = atob(content).length; save();
}
let queue = Promise.resolve(); // one upload at a time, or GitHub rejects them
function upload(i) {
  const job = queue.then(() => send(i)).then(() => toast(`Uploaded ${i.name}`));
  queue = job.catch(() => {});
  return job;
}
// Once the website serves an uploaded picture, the phone's own copy is no longer needed.
async function freeSpace() {
  for (const i of db.items.filter(x => x.uploaded && x.photo)) {
    try {
      const res = await fetch('images/' + encodeURIComponent(i.uploaded), { cache: 'no-store' });
      if (res.ok && (await res.blob()).size === i.uploadedSize) { i.photo = ''; save(); }
    } catch {}
  }
}

// Phones put different things on the clipboard for "Copy": the picture itself, its address, or a bit of web page.
function addressIn(text, html) {
  const fromHtml = html && new DOMParser().parseFromString(html, 'text/html').querySelector('img')?.getAttribute('src');
  return [fromHtml, text].map(t => (t || '').trim()).find(t => /^(https:\/\/|data:image\/)\S+$/i.test(t)) || '';
}
async function usePasted(i, blob, text, html, kinds) {
  if (blob) return setPhoto(i, blob);
  const url = addressIn(text, html);
  if (!url) return alert(`No picture was found in what you copied (${kinds.join(', ') || 'nothing'}). Save the picture and use “Choose File” instead.`);
  if (url.startsWith('data:')) return setPhoto(i, await (await fetch(url)).blob());
  const test = new Image();
  test.onload = () => { const old = i.photo; i.photo = url; i.uploaded = ''; if (!save()) i.photo = old; render();
    if (token()) upload(i).catch(e => alert(`Saved on this phone, but not uploaded: ${e.message}`)); };
  test.onerror = () => alert('You copied a web address, but it does not show a picture. Save the picture and use “Choose File” instead.');
  test.src = url;
}
async function pastePhoto(i) {
  let blob, text = '', html = ''; const kinds = [];
  try {
    for (const entry of await navigator.clipboard.read()) {
      for (const type of entry.types) {
        kinds.push(type);
        const data = await entry.getType(type);
        if (type.startsWith('image/')) blob ||= data;
        else if (type === 'text/html') html ||= await data.text();
        else if (type.startsWith('text/')) text ||= await data.text();
      }
    }
  } catch { return alert('The phone did not allow pasting. Try the box under the button, or save the picture and use “Choose File”.'); }
  return usePasted(i, blob, text, html, kinds);
}
// A box you can press and hold to paste, for phones where the button finds nothing.
const pasteBox = '<div id="box" class="pastebox" contenteditable="true" inputmode="none">Or press and hold here, then tap Paste</div>';
function watchBox(i) {
  $('#box').onpaste = e => {
    e.preventDefault();
    const data = e.clipboardData;
    const file = [...data.files].find(f => f.type.startsWith('image/'));
    usePasted(i, file, data.getData('text/plain'), data.getData('text/html'), [...data.types]);
  };
  $('#box').onbeforeinput = e => e.preventDefault();
}

const pictureSearch = name => `https://www.google.com/search?tbm=isch&q=${encodeURIComponent('jellycat ' + name)}`;
const skipped = new Set(); // plushies passed over until the app is reopened

const NEAR_METERS = 25 * 1609.34, RECENT_MS = 30 * 86400000;

// What we know about a plush. "Near you" comes only from your own recent sightings.
function status(i) {
  const near = db.here && db.sightings
    .filter(x => x.item === i.id && Date.now() - x.at < RECENT_MS && x.at > (i.status === 'soldout' ? i.statusAt : 0))
    .filter(x => { const s = store(x.store); return s && s.lat != null && meters(db.here, s) < NEAR_METERS; })
    .sort((a, b) => b.at - a.at)[0];
  const year = retiredYears[nameKey(i.name)];
  return { near, retired: !!year || i.status === 'retired', year, soldout: !near && i.status === 'soldout' };
}
function badges(i) {
  const s = status(i), tag = (cls, text) => `<span class="tag ${cls}">${text}</span>`;
  return [s.near && tag('good', 'Seen near you ' + day(s.near.at)), s.retired && tag('gone', 'Retired' + (s.year ? ' ' + s.year : '')),
    s.soldout && tag('gone', 'Sold out')].filter(Boolean).join(' ') || tag('', 'Status unknown');
}
async function updateHere() {
  try { db.here = await getPosition(); save(); return true; } catch { return false; }
}

// What sort of item this is, judged from its name. Order matters: a bag charm is not a bag.
const kind = i => /bag charm|key ?(ring|chain)/i.test(i.name) ? 'charm' : /\b(bag|backpack|purse|pouch)\b/i.test(i.name) ? 'bag'
  : /\b(book|decoration)\b/i.test(i.name) ? 'other' : 'plush';
let showKind = 'plush'; // remembered while the app is open

// A store is confirmed once a Jellycat has been logged there.
const confirmedStores = () => db.stores.filter(s => db.sightings.some(x => x.store === s.id));

const views = {
  stores() {
    const draw = () => {
      const far = s => db.here && s.lat != null ? meters(db.here, s) : Infinity;
      const list = confirmedStores().sort((a, b) => far(a) - far(b));
      $('#list').innerHTML = list.map(s => {
        const seen = db.sightings.filter(x => x.store === s.id && item(x.item)).sort((a, b) => b.at - a.at);
        return `<div class="card"><strong>${esc(s.name)}</strong>${far(s) < Infinity ? ` <span class="mute">${miles(far(s))}</span>` : ''}
          <div>${[...new Set(seen.map(x => item(x.item).name))].slice(0, 5).map(esc).join(', ')}</div>
          <div class="mute">Last seen ${seen[0] ? day(seen[0].at) : ''}</div>${storeLinks(s)}</div>`;
      }).join('') || '<p class="mute">No confirmed stores yet. Log a plush with “+ Found” and its store appears here.</p>';
    };
    $('#view').innerHTML = `<h2>Confirmed Jellycat stores</h2><p class="mute">Only places where you have logged one.</p>
      <button id="near" class="plain">Sort by distance</button><div id="list"></div>`;
    draw();
    $('#near').onclick = async () => {
      if (!await updateHere()) return alert('Location is unavailable.');
      if ($('#list')) draw();
    };
  },

  pictures() {
    const rank = i => i.hunting ? 0 : i.owned ? 1 : 2;
    const missing = db.items.filter(i => !picture(i) && (kind(i) === 'plush' || i.hunting || i.owned));
    const queue = missing.filter(i => !skipped.has(i.id)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    const i = queue[0];
    if (!i) {
      $('#view').innerHTML = missing.length
        ? `<p>You skipped the last ${missing.length}.</p><button id="again">Go through skipped ones</button>`
        : '<p>Every plush has a picture.</p>';
      if (missing.length) $('#again').onclick = () => { skipped.clear(); render(); };
      return;
    }
    $('#view').innerHTML = `<p class="mute">${missing.length} still need a picture</p><h2>${esc(i.name)}</h2>
      ${i.hunting ? '<span class="tag">Hunting</span>' : i.owned ? '<span class="tag">Owned</span>' : ''}
      <a class="btn" target="_blank" rel="noopener" href="${pictureSearch(i.name)}">1. See pictures</a>
      <button id="paste">2. Paste copied picture</button>${pasteBox}
      <label>Or choose a saved photo<input id="photo" type="file" accept="image/*"></label>
      <button id="skip" class="plain">Skip</button>`;
    $('#paste').onclick = () => pastePhoto(i);
    watchBox(i);
    $('#photo').onchange = e => e.target.files[0] && setPhoto(i, e.target.files[0]);
    $('#skip').onclick = () => { skipped.add(i.id); render(); };
  },

  browse() {
    $('#view').innerHTML = `<a class="btn plain" href="#pictures">Add pictures</a><input id="q" type="search" placeholder="Search your plushies">
      <select id="kind"><option value="plush">Plushies only</option><option value="charm">Bag charms and keychains</option><option value="bag">Bags and backpacks</option><option value="other">Books and decorations</option><option value="">Everything</option></select>
      <select id="show"><option value="">All statuses</option><option value="near">Seen near me</option><option value="soldout">Sold out</option><option value="retired">Retired</option></select>
      <button id="near" class="plain">Update my location</button>
      <p class="mute" id="count"></p><div class="grid" id="list"></div>
      <h2>Add a plush</h2><input id="new" placeholder="Name"><button id="add">Add</button>
      <h2>Add many at once</h2><textarea id="many" rows="5" placeholder="One name per line"></textarea><button id="addmany" class="plain">Add all</button>`;
    const draw = () => {
      const q = $('#q').value.toLowerCase();
      const want = $('#show').value;
      const hits = db.items.filter(i => i.name.toLowerCase().includes(q) && (!want || status(i)[want]) && (!showKind || kind(i) === showKind)).sort((a, b) => a.name.localeCompare(b.name));
      $('#count').textContent = `${hits.length} items`;
      $('#list').innerHTML = hits.map(i => `<a class="card" href="#item/${i.id}">${pic(i)}<div>${esc(i.name)}</div>
        ${badges(i)} ${i.owned ? '<span class="tag">Owned</span>' : i.hunting ? '<span class="tag">Hunting</span>' : ''}</a>`).join('') || '<p class="mute">No match. Add it below.</p>';
    };
    $('#kind').value = showKind;
    $('#kind').onchange = () => { showKind = $('#kind').value; draw(); };
    $('#q').oninput = draw; $('#show').onchange = draw; draw();
    $('#near').onclick = async () => {
      if (!await updateHere()) return alert('Location is unavailable.');
      if ($('#q')) draw();
    };
    $('#add').onclick = () => {
      const name = $('#new').value.trim(); if (!name) return;
      const i = { id: uid(), name, photo: '', hunting: false, owned: false, checked: '' };
      db.items.push(i); if (save()) location.hash = 'item/' + i.id;
    };
    $('#addmany').onclick = () => {
      const have = new Set(db.items.map(i => nameKey(i.name)));
      let added = 0, known = 0;
      for (const line of $('#many').value.split('\n')) {
        const name = line.trim(), key = nameKey(name); if (!key) continue;
        if (have.has(key)) { known++; continue; }
        have.add(key); added++;
        db.removed = (db.removed || []).filter(k => k !== key);
        db.items.push({ id: uid(), name, photo: '', hunting: false, owned: false, checked: '' });
      }
      if (!save()) return;
      alert(`Added ${added}. Already in your list: ${known}.`);
      render();
    };
  },

  item(id) {
    const i = item(id); if (!i) return location.hash = 'browse';
    const seen = db.sightings.filter(s => s.item === id).sort((a, b) => b.at - a.at);
    const web = (site, label) => `<a class="btn plain" target="_blank" rel="noopener" href="https://www.google.com/search?q=${encodeURIComponent(`site:${site} jellycat ${i.name}`)}">${label}</a>`;
    $('#view').innerHTML = `${pic(i)}<h2>${esc(i.name)}</h2>
      <p>${badges(i)}</p>
      <label>Set status<select id="status"><option value="">Not marked</option><option value="soldout">Sold out</option><option value="retired">Retired</option></select></label>
      <a class="btn" target="_blank" rel="noopener" href="${pictureSearch(i.name)}">See pictures</a>
      <button id="paste" class="plain">Paste copied picture</button>${pasteBox}
      <label>Or choose a saved photo<input id="photo" type="file" accept="image/*"></label>
      <button id="hunt" class="${i.hunting ? 'plain' : ''}">${i.hunting ? 'Stop hunting' : 'Hunt for this'}</button>
      <button id="own" class="plain">${i.owned ? 'Not in my collection' : 'I own this'}</button>
      <a class="btn" href="#found/${i.id}">I see it in a store</a>
      <h2>Restock alert</h2>
      <p class="mute">${i.alertSet ? 'Alert set. Jellycat will email you.' : 'No alert yet. On the Jellycat page, tap “Notify me” and enter your email. Not every plush offers it.'}</p>
      ${safeLink(i.link) ? `<a class="btn" target="_blank" rel="noopener" href="${esc(safeLink(i.link))}">Open its Jellycat page</a>` : web('us.jellycat.com', 'Find its Jellycat page')}
      <label>Product page link<input id="link" type="url" inputmode="url" placeholder="Paste the https:// address" value="${esc(i.link)}"></label>
      <button id="savelink" class="plain">Save link</button>
      <button id="alerted" class="plain">${i.alertSet ? 'Remove “Alert set”' : 'I signed up for the alert'}</button>
      <h2>Where you've seen it</h2>${seen.map(sightingCard).join('') || '<p class="mute">Nowhere yet.</p>'}
      <h2>Check online</h2>${web('us.jellycat.com', 'Jellycat')}${web('nordstrom.com', 'Nordstrom')}${web('barnesandnoble.com', 'Barnes & Noble')}
      <button id="del" class="plain">Delete this plush</button>`;
    $('#hunt').onclick = () => { i.hunting = !i.hunting; if (i.hunting) i.owned = false; save(); render(); };
    $('#own').onclick = () => { i.owned = !i.owned; if (i.owned) i.hunting = false; save(); render(); };
    $('#savelink').onclick = () => {
      const typed = $('#link').value.trim();
      if (typed && !safeLink(typed)) return alert('Paste the whole address, starting with https://');
      i.link = safeLink(typed); save(); render();
    };
    $('#alerted').onclick = () => { i.alertSet = !i.alertSet; save(); render(); };
    $('#photo').onchange = e => e.target.files[0] && setPhoto(i, e.target.files[0]);
    $('#paste').onclick = () => pastePhoto(i);
    watchBox(i);
    $('#status').value = i.status || '';
    $('#status').onchange = () => { i.status = $('#status').value; i.statusAt = Date.now(); save(); render(); };
    $('#del').onclick = () => {
      if (!confirm(`Delete ${i.name} and its sightings?`)) return;
      db.removed = [...(db.removed || []), nameKey(i.name)]; db.items = db.items.filter(x => x !== i); db.sightings = db.sightings.filter(s => s.item !== id); save(); location.hash = 'browse';
    };
  },

  hunt() {
    const list = db.items.filter(i => i.hunting).sort((a, b) => (a.checked || 0) - (b.checked || 0));
    $('#view').innerHTML = `<a class="btn plain" href="#stores">Confirmed stores near me</a>` + (list.map(i => `<div class="card"><a class="card" href="#item/${i.id}">${esc(i.name)}
      <div class="mute">${i.checked ? 'Last checked ' + day(i.checked) : 'Not checked yet'}</div>
      <span class="tag">${i.alertSet ? 'Alert set' : 'No alert yet'}</span></a>
      <button class="plain" data-check="${i.id}">I checked today</button></div>`).join('')
      || '<p class="mute">Nothing on your hunt list. Open a plush in Browse and tap “Hunt for this”.</p>');
    document.querySelectorAll('[data-check]').forEach(b => b.onclick = () => { item(b.dataset.check).checked = Date.now(); save(); render(); });
  },

  found(preset) {
    let choices = [], here = null;
    const opts = [...db.items].sort((a, b) => a.name.localeCompare(b.name))
      .map(i => `<option value="${i.id}" ${i.id === preset ? 'selected' : ''}>${esc(i.name)}</option>`).join('');
    $('#view').innerHTML = `<label>Plush<input id="find" type="search" placeholder="Type to narrow the list"><select id="what">${opts}</select></label>
      <p class="mute" id="status">Finding your location…</p>
      <label>Store<select id="where"><option value="">Type the name below</option></select></label>
      <input id="typed" placeholder="Store name">
      <label>Note<textarea id="note" placeholder="Price, how many, which shelf"></textarea></label>
      <button id="others" class="plain" hidden>I’m at a new store: show nearby shops</button><button id="ok">Save sighting</button><button id="retry" class="plain">Find my location again</button>`;
    const where = $('#where'), status = $('#status');
    function fill(list) {
      choices = list;
      where.innerHTML = list.map((s, n) => `<option value="${n}">${esc(s.name)} (${Math.round(meters(here, s))} m)</option>`).join('')
        + '<option value="">Somewhere else (type it)</option>';
    }
    async function locate() {
      status.textContent = 'Finding your location…';
      try { here = await getPosition(); db.here = here; save(); }
      catch { if (status.isConnected) status.textContent = 'Location is unavailable. Type the store name.'; return; }
      if (!status.isConnected) return;
      const known = confirmedStores().filter(s => s.lat != null && meters(here, s) < 250).sort((a, b) => meters(here, a) - meters(here, b));
      fill(known);
      $('#others').hidden = false;
      status.textContent = known.length ? 'Check that the store below is right.'
        : 'No confirmed Jellycat store here yet. Type its name, or pick from nearby shops.';
    }
    $('#others').onclick = async () => {
      status.textContent = 'Looking up nearby shops…';
      const { list, failed } = await nearbyStores(here);
      if (!status.isConnected) return;
      fill(list);
      status.textContent = failed ? 'Store lookup failed. Type the store name.'
        : list.length ? 'These are all nearby shops, not only Jellycat sellers. Pick the one you are in.' : 'No mapped shop here. Type its name.';
    };
    const all = [...$('#what').options];
    $('#find').oninput = () => {
      const q = $('#find').value.toLowerCase();
      $('#what').replaceChildren(...all.filter(o => o.text.toLowerCase().includes(q)));
    };
    $('#retry').onclick = locate; locate();
    $('#ok').onclick = () => {
      const typed = $('#typed').value.trim();
      let s = typed ? db.stores.find(x => x.name.toLowerCase() === typed.toLowerCase() && (!here || x.lat == null || meters(here, x) < 250))
        : choices[where.value === '' ? -1 : where.value];
      if (!s && typed) s = { id: uid(), name: typed, lat: here?.lat ?? null, lon: here?.lon ?? null, phone: '' };
      if (!s) return alert('Pick a store or type its name.');
      if (!$('#what').value) return alert('Add a plush in Browse first.');
      if (!store(s.id)) db.stores.push(s);
      const i = item($('#what').value); i.checked = Date.now();
      db.sightings.push({ id: uid(), item: i.id, store: s.id, at: Date.now(), note: $('#note').value.trim() });
      if (save()) location.hash = 'item/' + i.id;
    };
  },

  log() {
    const list = [...db.sightings].sort((a, b) => b.at - a.at);
    $('#view').innerHTML = `<h2>Sightings</h2>${list.map(sightingCard).join('') || '<p class="mute">No sightings yet. Tap “+ Found” in a store.</p>'}
      <h2>Your stores</h2>${db.stores.map(s => `<div class="card">${esc(s.name)}${storeLinks(s)}</div>`).join('') || '<p class="mute">Stores are saved when you log a find.</p>'}`;
    document.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
      if (confirm('Delete this sighting?')) { db.sightings = db.sightings.filter(s => s.id !== b.dataset.del); save(); render(); }
    });
  },

  more() {
    const names = new Set(db.items.map(i => nameKey(i.name)));
    const unmatched = images.filter(f => !names.has(fileKey(f)));
    const link = (url, label) => `<a class="btn plain" target="_blank" rel="noopener" href="${url}">${label}</a>`;
    $('#view').innerHTML = `<h2>Online restock alerts</h2>
      ${link('https://jellyrestock.app/', 'Plushy')}${link('https://www.typa.app/brands/jellycat', 'TYPA')}
      <h2>Jellycat</h2>${link('https://us.jellycat.com/', 'Official US shop')}
      ${link('https://www.google.com/search?q=site%3Aus.jellycat.com+stockists', 'Find official stockists')}
      ${link('https://www.google.com/search?q=jellycat+official+care+instructions', 'Cleaning and care')}
      <a class="btn" href="#stores">Confirmed stores near me</a>
      <h2>Shared pictures</h2><p class="mute">${images.length} in the images folder, ${db.items.filter(i => imageByKey[nameKey(i.name)]).length} plushies matched.${unmatched.length ? ' No plush matches: ' + esc(unmatched.join(', ')) : ''}</p>
      ${link('https://github.com/adamtguminiak-lang/plush-hunt/upload/main/images', 'Upload pictures to GitHub')}
      <h2>Upload my pictures</h2>
      <p class="mute">${token() ? 'On. New pictures upload to your public repository.' : 'Off. Pictures stay on this phone.'} Only upload pictures you’re allowed to share.</p>
      <label>GitHub access key<input id="token" type="password" autocomplete="off" placeholder="${token() ? 'A key is saved' : 'github_pat_…'}"></label>
      <button id="savetoken" class="plain">Save key</button>
      ${token() ? `<button id="sendall">Upload ${db.items.filter(i => i.photo && !i.uploaded).length} pictures on this phone</button><button id="forget" class="plain">Remove key</button>` : ''}
      <h2>Plush list</h2><p class="mute">Names come from the ${link('https://jellycat-crew.fandom.com/wiki/Master_List', 'Jellycat Crew Wiki master list')} (fan-made, incomplete), shared under ${link('https://creativecommons.org/licenses/by-sa/3.0/', 'CC BY-SA')}. Duplicates and formatting removed.</p>
      <h2>Backup</h2><p class="mute">Your list is stored only on this phone. Save a backup now and then.</p>
      <button id="out">Save backup file</button><label>Restore from backup<input id="in" type="file" accept=".json"></label>
      <p class="mute">Unofficial personal app, not connected to Jellycat. Store data © OpenStreetMap contributors. Showing nearby shops sends your location to OpenStreetMap's Overpass service.</p>`;
    $('#savetoken').onclick = () => {
      const key = $('#token').value.trim(); if (!key) return alert('Paste the access key first.');
      try { localStorage.setItem(TOKEN_KEY, key); } catch { return alert('Could not save the key.'); }
      render();
    };
    if (token()) {
      $('#forget').onclick = () => { localStorage.removeItem(TOKEN_KEY); render(); };
      $('#sendall').onclick = async () => {
        const button = $('#sendall'), list = db.items.filter(i => i.photo && !i.uploaded);
        button.disabled = true;
        let done = 0; const failed = []; let reason = '';
        for (const i of list) {
          button.textContent = `Uploading ${done + failed.length + 1} of ${list.length}…`;
          try { await upload(i); done++; } catch (e) { failed.push(i.name); reason = e.message; if (/access key/.test(reason)) break; }
        }
        alert(`Uploaded ${done}.` + (failed.length ? ` Not uploaded: ${failed.slice(0, 5).join(', ')} (${reason}).` : ''));
        if (location.hash === '#more') render();
      };
    }
    $('#out').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify(db)], { type: 'application/json' }));
      a.download = 'plush-hunt-backup.json'; a.click();
    };
    $('#in').onchange = async e => {
      try {
        const data = JSON.parse(await e.target.files[0].text());
        const ok = [data.items, data.stores, data.sightings].every(Array.isArray)
          && [...data.items, ...data.stores, ...data.sightings].every(x => /^\w+$/.test(x.id));
        if (!ok) throw new Error('bad file');
        if (confirm('Replace everything on this phone with the backup?')) { db = data; save(); location.hash = 'browse'; loadCatalog(); }
      } catch { alert('That is not a Plush Hunt backup.'); }
    };
  }
};

function storeLinks(s) {
  const map = s.lat != null ? `${s.lat},${s.lon}` : s.name;
  return `<div class="mute"><a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(map)}">Map</a>
    ${s.phone ? ` · <a href="tel:${esc(s.phone)}">${esc(s.phone)}</a>` : ''}</div>`;
}
function sightingCard(x) {
  const s = store(x.store), i = item(x.item);
  if (!s || !i) return '';
  const del = location.hash === '#log' ? `<button class="plain" data-del="${x.id}">Delete</button>` : '';
  return `<div class="card"><strong>${esc(i.name)}</strong><div>${esc(s.name)}, ${day(x.at)}</div>
    ${x.note ? `<div class="mute">${esc(x.note)}</div>` : ''}${storeLinks(s)}${del}</div>`;
}

function render() {
  const [name, arg] = location.hash.slice(1).split('/');
  const view = views[name] ? name : 'browse';
  document.querySelectorAll('nav a').forEach(a => a.classList.toggle('on', a.hash === '#' + (view === 'pictures' ? 'browse' : view)));
  views[view](arg);
}
addEventListener('hashchange', () => { render(); scrollTo(0, 0); });
indexImages();
render();
loadCatalog();
loadImages();
freeSpace();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
