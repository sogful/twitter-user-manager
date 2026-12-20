(function () {
  "use strict";

  window.tum = window.tum || {};
  const T = (...a) => tum.strings.t(...a);

  const ACTIONS = ["follow", "mute", "block"];
  const badgefiltertypes = new Set(["verified", "blue", "verifiedbusiness", "verifiedgovernment", "verifiedaffiliate", "protected", "affiliated", "translator", "translatorunbadged", "translatormod"]);
  // how colorful!
  const COLORS = [
    // twitter classics
    "#1d9bf0", "#00ba7c", "#f91880", "#ffd400", "#7856ff", "#f4212e",
    // rainbow
    "#ff3b30", "#ff9500", "#ffcc00", "#ffee00", "#a3e635", "#34c759", "#00c7be", "#32ade6", "#007aff", "#5856d6", "#af52de", "#ff2d92",
    // misc
    "#ff6b6b", "#ff8fab", "#c9a26b", "#8b5e3c", "#7ee2b8", "#40e0d0", "#9acd32", "#d4af37", "#b0b8c0", "#71767b", "#3a3f44", "#e7e9ea"
  ];
  let colorcursor = 0;
  let createcount = 0;

  let list = [];
  let loadversion = 0;
  const listeners = new Set();
  let resolveready;
  const ready = new Promise(res => {resolveready = res});
  let loadready = ready;

  /*//////////////////////////////////////////////////////////////////////*/

  const uid = () => "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  function folderscale(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return 1;
    return Math.min(2, Math.max(0.5, Math.round(value * 8) / 8));
  }
  function downloadedmeta(value) {
    if (!value || typeof value !== "object" || !/^[23456789abcdefghjkmnpqrstuvwxyz]{5}$/i.test(value.id || "") || !["folder", "category"].includes(value.type)) return null;
    const result = {id: value.id, type: value.type, autosync: value.autosync === true};
    if (typeof value.folderid === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(value.folderid)) result.folderid = value.folderid;
    if (Number.isFinite(value.lastsync)) result.lastsync = value.lastsync;
    return result;
  }

  let deferred = false;
  function emit(silent) {
    if (silent) {
      if (!deferred) queueMicrotask(() => {if (deferred) emit()});
      deferred = true;
      return;
    }
    deferred = false;
    for (const cb of listeners) try {cb(list.slice())} catch {}
  }
  const layoutstore = tum.storage.create("tum.folderlayout");
  const layoutkeys = ["x", "y", "scalex", "scaley", "cat", "sort", "badgefilters"];
  let positions = new Map();
  function readlayout(value) {
    positions = new Map();
    if (!Array.isArray(value)) return;
    for (const entry of value) {
      if (!entry || !entry.id) continue;
      const layout = {};
      for (const key of layoutkeys) if (entry[key] !== undefined) layout[key] = entry[key];
      positions.set(entry.id, layout);
    }
  }
  function savelayout() {
    const entries = list.map(folder => {
      const entry = {id: folder.id};
      for (const key of layoutkeys) if (folder[key] !== undefined) entry[key] = folder[key];
      return entry;
    });
    readlayout(entries);
    layoutstore.set(entries);
  }
  function applylayout() {
    let changed = false;
    for (const folder of list) {
      const layout = positions.get(folder.id);
      if (!layout) continue;
      for (const key of Object.keys(layout)) {
        if (tum.storage.equal(folder[key], layout[key])) continue;
        folder[key] = layout[key];
        changed = true;
      }
    }
    return changed;
  }
  function persist() {tum.storage.set(list)}
  function persiststructure() {
    persist();
    savelayout();
  }

  /*//////////////////////////////////////////////////////////////////////*/

  const indexes = new WeakMap();
  function indexmembers(members) {
    let index = indexes.get(members);
    if (index) return index;
    index = {handles: new Map(), ids: new Map()};
    function track(map, key, position) {
      const positions = map.get(key);
      if (positions) positions.push(position);
      else map.set(key, [position]);
    }
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      track(index.handles, member.handle.toLowerCase(), i);
      if (member.userid) track(index.ids, String(member.userid), i);
    }
    indexes.set(members, index);
    return index;
  }
  function memberships(handle, userid) {
    const key = (handle || "").toLowerCase();
    const found = [];
    for (const folder of list) {
      const members = folder.members;
      if (!members || !members.length) continue;
      const index = indexmembers(members);
      const positions = index.handles.get(key);
      if (!userid) {
        if (positions) for (const position of positions) found.push({folder, member: members[position], position});
        continue;
      }
      const byid = index.ids.get(String(userid));
      if (byid) for (const position of byid) found.push({folder, member: members[position], position});
      if (positions) for (const position of positions) {
        if (!members[position].userid) found.push({folder, member: members[position], position});
      }
    }
    return found;
  }
  function matches(handle, userid) {
    return memberships(handle, userid).map(item => item.member);
  }

  function reusemembers(before, after) {
    if (before === after || !Array.isArray(before) || !Array.isArray(after)) return after;
    let updated = before.length !== after.length;
    const next = after.map((member, position) => {
      let previous = before[position];
      if (!previous || member.handle !== previous.handle) {
        updated = true;
        const positions = indexmembers(before).handles.get(member.handle.toLowerCase());
        if (!positions || positions.length !== 1) return member;
        previous = before[positions[0]];
      }
      if (tum.storage.equal(previous, member)) return previous;
      updated = true;
      return member;
    });
    return updated ? next : before;
  }

  function makefolder(partial, ids) {
    partial = partial || {};
    createcount++;
    const folder = {
      id: partial.id && !ids.has(partial.id) ? partial.id : uid(),
      name: (partial.name || T("folder.default.name")).slice(0, 40),
      action: ACTIONS.includes(partial.action) ? partial.action : null,
      color: partial.color || nextcolor(),
      icon: (partial.icon || "").slice(0, 64),
      sort: partial.sort || "added",
      badgefilters: Array.isArray(partial.badgefilters) ? [...new Set(partial.badgefilters.filter(type => badgefiltertypes.has(type)))] : [],
      cat: partial.cat || null,
      description: (partial.description || "").slice(0, 200),
      scalex: folderscale(partial.scalex),
      scaley: folderscale(partial.scaley),
      twitterlist: (() => {
        const list = partial.twitterlist;
        const id = typeof list === "string" ? list : list && list.id;
        return /^\d+$/.test(String(id || "")) ? {id: String(id), private: !(list && list.private === false)} : null;
      })(),
      downloadedlist: downloadedmeta(partial.downloadedlist),
      sharedid: /^[23456789abcdefghjkmnpqrstuvwxyz]{5}$/i.test(partial.sharedid || "") ? partial.sharedid : "",
      sharedkey: /^[0-9a-f]{32}$/i.test(partial.sharedkey || "") ? partial.sharedkey : "",
      sharedpublished: !partial || partial.sharedpublished !== false,
      pos: "px",
      x: typeof partial.x === "number" ? partial.x : 60 + (createcount % 6) * 62,
      y: typeof partial.y === "number" ? partial.y : 80 + (createcount % 4) * 84,
      members: []
    };
    ids.add(folder.id);
    const members = Array.isArray(partial.members) ? partial.members : [];
    for (let i = members.length - 1; i >= 0; i--) {
      const member = members[i];
      if (!member || !member.handle) continue;
      folder.members.push(mergedmember(null, member));
    }
    return folder;
  }

  /*//////////////////////////////////////////////////////////////////////*/

  function migratepositions() {
    let changed = false;
    const w = window.innerWidth || 1280, h = window.innerHeight || 800;
    for (const f of list) {
      if (f && f.pos !== "px") {
        f.x = Math.round((typeof f.x === "number" ? f.x : 30) / 100 * w);
        f.y = Math.round((typeof f.y === "number" ? f.y : 30) / 100 * h);
        f.pos = "px";
        changed = true;
      }
    }
    if (changed) persist();
  }

  async function load() {
    const version = ++loadversion;
    let resolveload;
    loadready = new Promise(res => {resolveload = res});
    const [v, layout] = await Promise.all([tum.storage.get(), layoutstore.get()]);
    if (version !== loadversion) {resolveload(); return}
    list = Array.isArray(v) ? v : [];
    migratepositions();
    readlayout(layout);
    applylayout();
    resolveready();
    resolveload();
    emit();
  }
  load();

  layoutstore.subscribe(value => {
    readlayout(value);
    if (applylayout()) emit();
  });
  tum.storage.subscribe(v => {
    const previous = new Map(list.map(folder => [folder.id, folder]));
    const incoming = Array.isArray(v) ? v : [];
    const next = incoming.map(folder => {
      const old = previous.get(folder.id);
      const current = {...folder, ...positions.get(folder.id)};
      if (!old) return current;
      current.members = reusemembers(old.members, folder.members);
      return tum.storage.equal(old, current) ? old : current;
    });
    if (next.length === list.length && next.every((folder, i) => folder === list[i])) return;
    list = next;
    emit();
  });

  function nextcolor() {
    const c = COLORS[colorcursor % COLORS.length];
    colorcursor++;
    return c;
  }

  function compactavatar(value) {
    const match = /^https:\/\/pbs\.twimg\.com\/profile_images\/(.+)$/i.exec(value || "");
    return match ? match[1] : value;
  }
  function compactdate(value) {
    if (typeof value === "number") return value > 100000000000 ? Math.floor(value / 1000) : value;
    const time = Date.parse(value || "");
    return isNaN(time) ? value : Math.floor(time / 1000);
  }
  function badgeflag(value) {return value === true || value === 1 || String(value || "").toLowerCase() === "true"}
  function cleanbadges(badges) {
    const cleaned = (Array.isArray(badges) ? badges : []).flatMap(badge => {
      if (typeof badge === "string" && /^(verified|blue|verifiedbusiness|verifiedgovernment|verifiedaffiliate|translator|translatorunbadged|translatormod|protected)$/.test(badge)) return [badge];
      if (typeof badge === "string" && /<svg\b/i.test(badge)) {
        const label = badge.toLowerCase();
        if (/icon-verified|verified account/.test(label)) return [/lineargradient/.test(label) ? "verifiedbusiness" : /#829aab/.test(label) ? "verifiedgovernment" : "verified"];
        if (/icon-lock|protected account/.test(label)) return ["protected"];
        if (/translator/.test(label)) return [/moderator|\bmod\b|r-1cvl2hr/.test(label) ? "translatormod" : "translator"];
      }
      if (badge && badge.type === "affiliation" && /^[A-Za-z0-9_]+$/.test(badge.handle || "")) return [{type: "affiliation", handle: badge.handle, avatarurl: compactavatar(badge.avatarurl) || null}];
      return [];
    });
    const seen = new Set();
    return cleaned.filter(badge => {
      const key = badge && typeof badge === "object" ? "affiliation" : String(badge);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function mergedmember(existing, user) {
    const entry = {
      handle: user.handle || (existing && existing.handle),
      displayname: user.displayname !== undefined ? user.displayname : (existing && existing.displayname),
      avatarurl: compactavatar(user.avatarurl != null ? user.avatarurl : (existing && existing.avatarurl)),
      sourceurl: user.sourceurl !== undefined ? user.sourceurl : (existing && existing.sourceurl) || null,
      reason: user.reason !== undefined ? user.reason : (existing && existing.reason) || "",
      badges: cleanbadges(Array.isArray(user.badges) ? user.badges : (existing && existing.badges)),
    };
    for (const key of ["userid", "createdat", "followers", "following", "tweets", "mediatweets", "favorites", "highlights", "verifiedtype", "verificationkind", "translatortype", "blueverified", "affiliateverified", "protected", "unfindable", "avatarstale", "pending"]) {
      const value = user[key] !== undefined && user[key] !== null ? user[key] : (existing && existing[key]);
      if (value !== undefined) entry[key] = key === "blueverified" ? badgeflag(value) : value;
    }
    entry.createdat = compactdate(entry.createdat);
    if (entry.userid || entry.unfindable) delete entry.pending;
    return entry;
  }

  /*//////////////////////////////////////////////////////////////////////*/

  function prependmembers(folder, users) {
    const existing = folder.members || [];
    const additions = new Map();
    let added = 0;
    for (const user of users) {
      const key = (user && user.handle || "").toLowerCase();
      if (!key) continue;
      let previous = additions.get(key);
      if (!previous) {
        const positions = indexmembers(existing).handles.get(key);
        if (positions) previous = existing[positions[0]];
      }
      additions.delete(key);
      additions.set(key, mergedmember(previous, user));
      added++;
    }
    if (added) {
      const remaining = existing.filter(member => !additions.has(member.handle.toLowerCase()));
      folder.members = [...additions.values()].reverse().concat(remaining);
    }
    return added;
  }
  function removeentries(entries) {
    const handles = new Map();
    for (const item of entries || []) if (item && item.source && item.source.type === "folder" && item.data && item.data.handle) {
      const values = handles.get(item.source.id) || new Set();
      values.add(item.data.handle.toLowerCase());
      handles.set(item.source.id, values);
    }
    let changed = false;
    for (const folder of list) {
      const keys = handles.get(folder.id);
      if (!keys || !Array.isArray(folder.members)) continue;
      const next = folder.members.filter(member => !keys.has(member.handle.toLowerCase()));
      if (next.length !== folder.members.length) {folder.members = next; changed = true}
    }
    return changed;
  }

  /*//////////////////////////////////////////////////////////////////////*/

  window.tum.folders = {
    ACTIONS, COLORS, matches, memberships,
    ready,
    whenready: () => loadready,
    list: () => list.slice(),
    get: id => list.find(f => f.id === id),
    restore(folders) {
      const layoutonly = list.length === folders.length && list.every((old, index) => {
        const folder = folders[index];
        if (old === folder) return true;
        const keys = new Set([...Object.keys(old), ...Object.keys(folder)]);
        for (const key of keys) if (!layoutkeys.includes(key) && !tum.storage.equal(old[key], folder[key])) return false;
        return true;
      });
      list = folders.slice();
      if (layoutonly) savelayout();
      else persiststructure();
      emit();
    },
    create(partial) {
      const folder = makefolder(partial, new Set(list.map(item => item.id)));
      list.push(folder);
      persiststructure();
      emit();
      return folder;
    },
    import(items, replace) {
      const next = replace ? [] : list.slice();
      const ids = new Set(next.map(item => item.id));
      const added = [];
      for (const item of (Array.isArray(items) ? items : [])) {
        if (!item || typeof item !== "object") continue;
        const folder = makefolder(item, ids);
        next.push(folder);
        added.push(folder);
      }
      list = next;
      persiststructure();
      emit();
      return added;
    },
    update(id, patch, silent) {
      const f = list.find(x => x.id === id);
      if (!f) return null;
      if (!patch) return f;
      if (Array.isArray(patch.members)) patch = {...patch, members: reusemembers(f.members, patch.members)};
      const keys = Object.keys(patch).filter(key => f[key] !== patch[key]);
      if (!keys.length) return f;
      Object.assign(f, patch);
      if (keys.some(key => layoutkeys.includes(key))) savelayout();
      if (keys.some(key => !layoutkeys.includes(key))) persist();
      emit(silent);
      return f;
    },
    move(id, x, y) {
      const f = list.find(x2 => x2.id === id);
      if (!f) return;
      f.x = x; f.y = y;
      savelayout();
      emit();
    },
    bulkmove(moves) {
      for (const m of moves) {const f = list.find(x => x.id === m.id); if (f) {f.x = m.x; f.y = m.y}}
      savelayout();
      emit(true);
    },
    remove(id) {
      list = list.filter(f => f.id !== id);
      persiststructure();
      emit();
    },

    addmember(id, user) {
      const f = list.find(x => x.id === id);
      if (!f || !prependmembers(f, [user])) return null;
      persist();
      emit();
      if (!f.members[0].userid && tum.accountdata) tum.accountdata.enrich(f.members[0].handle);
      return f;
    },
    addmembers(id, users) {
      const f = list.find(x => x.id === id);
      if (!f || !Array.isArray(users) || !users.length) return 0;
      const added = prependmembers(f, users);
      if (!added) return 0;
      persist();
      emit();
      return added;
    },
    movegroupmembers(id, entries) {
      const target = list.find(folder => folder.id === id);
      if (!target || !Array.isArray(entries)) return 0;
      const moving = entries.filter(item => item && item.data && item.data.handle
        && !(item.source && item.source.type === "folder" && item.source.id === id));
      if (!moving.length) return 0;
      prependmembers(target, moving.map(item => item.data));
      removeentries(moving);
      persist();
      emit();
      return moving.length;
    },
    removegroupmembers(entries) {
      const changed = removeentries(entries);
      if (changed) {persist(); emit()}
      return changed;
    },
    removemember(id, handle) {
      const f = list.find(x => x.id === id);
      if (!f || !Array.isArray(f.members)) return null;
      const key = (handle || "").toLowerCase();
      f.members = f.members.filter(m => m.handle.toLowerCase() !== key);
      persist();
      emit();
      return f;
    },
    setmemberreason(id, handle, reason, sourceurl) {
      const f = list.find(x => x.id === id);
      if (!f || !Array.isArray(f.members)) return;
      const position = f.members.findIndex(m => m.handle.toLowerCase() === (handle || "").toLowerCase());
      if (position < 0) return;
      const old = f.members[position];
      if (old.reason === reason && (sourceurl === undefined || old.sourceurl === sourceurl)) return;
      const member = {...old, reason};
      if (sourceurl !== undefined) member.sourceurl = sourceurl;
      f.members = f.members.slice();
      f.members[position] = member;
      persist();
      emit();
    },
    refreshmember(handle, user) {
      const found = memberships(handle, user.userid);
      const changed = new Set();
      for (const {folder, member, position} of found) {
        const refreshed = mergedmember(member, user);
        if (tum.storage.equal(member, refreshed)) continue;
        if (!changed.has(folder)) {
          changed.add(folder);
          folder.members = folder.members.slice();
        }
        folder.members[position] = refreshed;
      }
      if (changed.size) {persist(); emit()}
      return found.length > 0;
    },
    subscribe: cb => {listeners.add(cb); return () => listeners.delete(cb)}
  };
  window.addEventListener("tumaccountchange", load);
})();
