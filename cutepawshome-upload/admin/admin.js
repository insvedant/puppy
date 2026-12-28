/*
 * Cute Paws Home — admin panel.
 * Puppies (add, edit, delete, prices, photos), WhatsApp number, email, and the text of the
 * Delivery, Health Guarantee and legal pages.
 * Saves through _worker.js (/api/admin/...), which stores everything in Cloudflare KV.
 */
(function () {
  "use strict";

  var MAX_PHOTOS = 12;
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  };

  var defaults = null; // from /data/content.json
  var saved = {};      // from KV
  var pups = [];       // the puppy list as saved
  var draft = null;    // the puppy open in the editor
  var isNew = false;
  var uploading = 0;
  var tab = "puppies";
  var dirty = { edit: false, contact: false, pages: false };

  window.addEventListener("beforeunload", function (e) {
    if ((dirty.edit || dirty.contact || dirty.pages) && !$("#app").hidden) { e.preventDefault(); e.returnValue = ""; }
  });

  function api(path, opts) {
    opts = opts || {};
    var init = { method: opts.method || "GET", credentials: "same-origin", headers: {} };
    if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers["Content-Type"] = "application/json"; }
    return fetch("/api/admin/" + path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401 && data.loggedOut) { showLogin("Your session ended. Please log in again."); throw new Error("logged out"); }
        if (!res.ok) throw new Error(data.error || "Something went wrong (" + res.status + ").");
        return data;
      });
    });
  }

  function flash(type, msg) {
    $("#flash").innerHTML = msg ? '<div class="flash ' + type + '" role="' + (type === "err" ? "alert" : "status") + '">' + esc(msg) + "</div>" : "";
    if (msg) window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /** Converts the original policy HTML into the simple text format used in the editor. */
  function htmlToText(html) {
    var box = document.createElement("div");
    box.innerHTML = String(html || "").replace(/\\n/g, "\n");
    var out = [];
    Array.prototype.forEach.call(box.childNodes, function (n) {
      if (n.nodeType === 3) { if (n.textContent.trim()) out.push(n.textContent.trim()); return; }
      if (n.nodeType !== 1) return;
      var tag = n.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) out.push("## " + n.textContent.trim());
      else if (tag === "ul" || tag === "ol") out.push(Array.prototype.map.call(n.querySelectorAll("li"), function (li) { return "- " + li.textContent.trim(); }).join("\n"));
      else out.push(n.innerText !== undefined ? n.innerText.trim() : n.textContent.trim());
    });
    return out.filter(Boolean).join("\n\n");
  }

  /* ---------------- saving ---------------- */
  /** Sends everything that's saved, plus the given changes. */
  function save(changes, btn, okMessage) {
    var site = defaults.site || {};
    var body = Object.assign({ whatsappNumber: site.whatsappNumber, whatsappDisplay: site.whatsappDisplay }, saved, changes);
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = "Saving…";
    return api("settings", { method: "POST", body: body })
      .then(function (res) { saved = res.settings || body; showSavedAt(); flash("ok", okMessage); return true; })
      .catch(function (err) { if (err.message !== "logged out") flash("err", err.message); return false; })
      .finally(function () { btn.disabled = false; btn.textContent = label; });
  }
  function showSavedAt() { $("#saved-at").textContent = saved.updatedAt ? "Last saved " + new Date(saved.updatedAt).toLocaleString() : ""; }

  function fillAll() {
    pups = currentPuppies();
    var opts = (defaults.breeds || []).map(function (b) { return '<option value="' + esc(b.slug) + '">' + esc(b.name) + "</option>"; }).join("");
    $("#pup-breed").innerHTML = '<option value="">All breeds</option>' + opts;
    $("#e-breed").innerHTML = '<option value="">Choose a breed</option>' + opts;
    fillContact();
    fillPages();
    showSavedAt();
    renderList();
    showTab(draft ? "edit" : tab);
  }

  /* ---------------- tabs ---------------- */
  function showTab(name) {
    ["puppies", "edit", "contact", "pages"].forEach(function (t) { $("#tab-" + t).hidden = t !== name; });
    document.querySelectorAll("[data-tab]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.dataset.tab === (name === "edit" ? "puppies" : name))); });
    if (name !== "edit") tab = name;
  }
  function leaveEditor() {
    if (uploading) { flash("err", "Please wait for the photos to finish uploading."); return false; }
    if (dirty.edit && !window.confirm("Leave without saving this puppy? Your changes will be lost.")) return false;
    dirty.edit = false; draft = null;
    return true;
  }
  document.querySelector(".jump").addEventListener("click", function (e) {
    var b = e.target.closest("[data-tab]");
    if (!b || (draft && !leaveEditor())) return;
    flash("", "");
    showTab(b.dataset.tab);
  });

  /* ---------------- puppies: list ---------------- */
  /** The saved list, or the website's original list plus any older photo/status changes. */
  function currentPuppies() {
    if (Array.isArray(saved.puppyList)) return saved.puppyList.map(function (p) { return Object.assign({}, p, { images: (p.images || []).slice() }); });
    var old = saved.puppiesCatalog && saved.puppiesCatalog === defaults.catalog ? saved.puppies || {} : {};
    return (defaults.puppies || []).map(function (p) {
      var o = old[p.slug] || {};
      return Object.assign({}, p, { status: o.status || p.status || "available", images: (Array.isArray(o.images) ? o.images : p.images || []).slice() });
    });
  }
  var BREED_PHOTOS = {
    pomeranian: "/images/breeds/pomeranian.webp", maltipoo: "/images/breeds/maltipoo.webp", maltese: "/images/breeds/maltese.webp",
    "toy-poodle": "/images/breeds/toy-poodle.webp", yorkie: "/images/breeds/yorkie.webp", chihuahua: "/images/breeds/chihuahua.webp",
    "french-bulldog": "/images/breeds/french-bulldog.webp", pomsky: "/images/breeds/pomsky.webp", "bichon-frise": "/images/breeds/bichon-frise.webp",
  };
  function breedOf(slug) { return (defaults.breeds || []).find(function (b) { return b.slug === slug; }) || {}; }

  function mainPhoto(p) { return p.images[0] || breedOf(p.breed).image || BREED_PHOTOS[p.breed] || ""; }
  function money(n) { return Number(n) > 0 ? "$" + Number(n).toLocaleString("en-US") : "No price"; }
  var STATUS = { available: "Available", reserved: "Reserved", sold: "Sold" };

  function renderList() {
    var q = $("#pup-q").value.trim().toLowerCase(), br = $("#pup-breed").value, st = $("#pup-status").value;
    var order = { available: 0, reserved: 1, sold: 2 };
    var list = pups.filter(function (p) {
      return (!q || p.name.toLowerCase().indexOf(q) > -1) && (!br || p.breed === br) && (!st || p.status === st);
    }).sort(function (a, b) { return order[a.status] - order[b.status] || (a.sort || 0) - (b.sort || 0); });
    $("#pup-count").textContent = list.length + (list.length === 1 ? " puppy" : " puppies");
    $("#pup-list").innerHTML = list.map(function (p) {
      var src = mainPhoto(p);
      return '<div class="pup-item">' + (src ? '<img src="' + esc(src) + '" alt="" loading="lazy">' : '<span class="no-img">No photo</span>') +
        '<div class="pup-name">' + esc(p.name) + "<small>" + esc(breedOf(p.breed).name || p.breed) + " · " + esc(p.sex) + "</small></div>" +
        '<div class="pup-price">' + (p.status === "sold" ? "" : money(p.price)) + "</div>" +
        '<span class="st ' + esc(p.status) + '">' + STATUS[p.status] + "</span>" +
        '<div class="pup-act"><button class="btn small" type="button" data-edit="' + esc(p.slug) + '" aria-label="Edit ' + esc(p.name) + '">Edit</button>' +
        '<button class="btn small danger" type="button" data-del="' + esc(p.slug) + '" aria-label="Delete ' + esc(p.name) + '">Delete</button></div></div>';
    }).join("") || '<p class="muted">No puppies match.</p>';
  }
  $("#pup-q").addEventListener("input", renderList);
  $("#pup-breed").addEventListener("change", renderList);
  $("#pup-status").addEventListener("change", renderList);
  $("#pup-list").addEventListener("click", function (e) {
    var b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.edit) openEditor(pups.find(function (p) { return p.slug === b.dataset.edit; }));
    if (b.dataset.del) removePuppy(b.dataset.del, b);
  });
  $("#pup-add").addEventListener("click", function () { openEditor(null); });

  function removePuppy(slug, btn) {
    var p = pups.find(function (x) { return x.slug === slug; });
    if (!p || !window.confirm("Delete " + p.name + " from the website? This can't be undone.\n\nIf " + p.name + " was sold, you can set the status to Sold instead.")) return;
    save({ puppyList: pups.filter(function (x) { return x.slug !== slug; }) }, btn, p.name + " was deleted.").then(function (ok) {
      if (!ok) return;
      pups = currentPuppies(); draft = null; dirty.edit = false;
      renderList(); showTab("puppies");
    });
  }

  /* ---------------- puppies: editor ---------------- */
  function openEditor(p) {
    isNew = !p;
    draft = p ? Object.assign({}, p, { images: p.images.slice() }) : { slug: "", name: "", breed: "", sex: "Female", price: "", status: "available", color: "", age: "", adultWeight: "", vaccinations: "", about: "", featured: false, images: [] };
    $("#edit-title").textContent = isNew ? "Add a puppy" : "Edit puppy: " + p.name;
    $("#e-name").value = draft.name;
    $("#e-breed").value = draft.breed;
    $("#e-sex").value = draft.sex;
    $("#e-price").value = Number(draft.price) > 0 ? draft.price : "";
    $("#e-status").value = draft.status;
    $("#e-color").value = draft.color || "";
    $("#e-age").value = draft.age || "";
    $("#e-size").value = draft.adultWeight || "";
    $("#e-vac").value = draft.vaccinations || "";
    $("#e-about").value = draft.about || "";
    $("#e-feat").checked = !!draft.featured;
    $("#edit-delete").hidden = isNew;
    photoMsg("");
    renderPhotos();
    dirty.edit = false;
    flash("", "");
    showTab("edit");
    window.scrollTo(0, 0);
  }
  function closeEditor() { if (leaveEditor()) { flash("", ""); showTab("puppies"); } }
  $("#edit-back").addEventListener("click", closeEditor);
  $("#edit-cancel").addEventListener("click", closeEditor);
  $("#edit-delete").addEventListener("click", function () { if (uploading) { flash("err", "Please wait for the photos to finish uploading."); return; } removePuppy(draft.slug, this); });
  $("#edit-form").addEventListener("input", function () { dirty.edit = true; });

  function photoMsg(t, err) { $("#e-msg").textContent = t; $("#e-msg").classList.toggle("err", !!err); }
  function renderPhotos() {
    var n = draft.images.length;
    $("#e-photos").innerHTML = draft.images.map(function (src, i) {
      return '<div class="ph-item' + (i === 0 ? " is-main" : "") + '"><img src="' + esc(src) + '" alt="Photo ' + (i + 1) + '">' + (i === 0 ? '<span class="ph-tag">Main</span>' : "") +
        '<div class="ph-tools"><button type="button" data-act="left" data-i="' + i + '" aria-label="Move photo left"' + (i === 0 ? " disabled" : "") + ">◀</button>" +
        '<button type="button" data-act="right" data-i="' + i + '" aria-label="Move photo right"' + (i === n - 1 ? " disabled" : "") + ">▶</button>" +
        '<button type="button" class="del" data-act="del" data-i="' + i + '" aria-label="Remove photo">✕</button></div></div>';
    }).join("") + (n < MAX_PHOTOS ? '<label class="ph-add">+ Add photos<input type="file" class="sr-only" accept="image/*" multiple id="e-files"' + (uploading ? " disabled" : "") + "></label>" : "");
  }
  $("#e-photos").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-act]");
    if (!b) return;
    if (uploading) return;
    var imgs = draft.images, i = Number(b.dataset.i);
    if (b.dataset.act === "del") imgs.splice(i, 1);
    if (b.dataset.act === "left" && i > 0) imgs.splice(i - 1, 0, imgs.splice(i, 1)[0]);
    if (b.dataset.act === "right" && i < imgs.length - 1) imgs.splice(i + 1, 0, imgs.splice(i, 1)[0]);
    dirty.edit = true;
    renderPhotos();
  });
  $("#e-photos").addEventListener("change", function (e) { if (e.target.id === "e-files") uploadPhotos(Array.prototype.slice.call(e.target.files)); });

  /** Shrinks a photo to max 1400px and re-encodes it (WebP, or JPEG where WebP isn't supported). */
  function resizePhoto(file) {
    var MAX = 1400;
    var load = window.createImageBitmap
      ? createImageBitmap(file, { imageOrientation: "from-image" }).catch(function () { return loadViaImg(file); })
      : loadViaImg(file);
    return load.then(function (img) {
      var w = img.width, h = img.height;
      var scale = Math.min(1, MAX / Math.max(w, h));
      var canvas = document.createElement("canvas");
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      return new Promise(function (resolve) { canvas.toBlob(resolve, "image/webp", 0.82); }).then(function (blob) {
        if (blob && blob.type === "image/webp") return blob;
        return new Promise(function (resolve) { canvas.toBlob(resolve, "image/jpeg", 0.85); });
      });
    });
  }
  function loadViaImg(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error("This file couldn't be opened as a photo.")); };
      img.src = url;
    });
  }

  function uploadPhotos(files) {
    if (!files.length) return;
    var target = draft, room = MAX_PHOTOS - target.images.length;
    var skipped = Math.max(0, files.length - room);
    files = files.slice(0, room);
    dirty.edit = true;
    uploading++;
    var i = 0;
    (function next() {
      if (i >= files.length) {
        uploading--;
        renderPhotos();
        photoMsg("Uploaded. Click Save puppy to publish." + (skipped ? " " + skipped + " not added: 12 photos is the limit." : ""));
        return;
      }
      photoMsg("Uploading photo " + (i + 1) + " of " + files.length + "…");
      resizePhoto(files[i])
        .then(function (blob) {
          if (!blob) throw new Error("This file couldn't be opened as a photo.");
          return fetch("/api/admin/photo", { method: "POST", credentials: "same-origin", headers: { "Content-Type": blob.type }, body: blob });
        })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) {
            if (res.status === 401) { showLogin("Your session ended. Please log in again."); throw new Error("logged out"); }
            if (!res.ok) throw new Error(d.error || "Upload failed.");
            target.images.push(d.url);
            i++;
            renderPhotos();
            next();
          });
        })
        .catch(function (err) {
          uploading--;
          renderPhotos();
          photoMsg(err.message === "logged out" ? "Please log in again, then add the photo." : err.message || "Upload failed. Please try again.", true);
        });
    })();
  }

  /** Web address for a new puppy, e.g. "Bella" -> bella, or bella-maltipoo / bella-maltipoo-2 if taken. */
  function newSlug(name, breed) {
    var base = name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "puppy";
    var taken = {};
    pups.concat(defaults.puppies || []).forEach(function (p) { taken[p.slug] = 1; });
    var s = base + "-" + breed, n = 2, out = s;
    while (taken[out]) out = s + "-" + n++;
    return out;
  }

  $("#edit-form").addEventListener("submit", function (e) {
    e.preventDefault();
    if (uploading) { flash("err", "Please wait for the photos to finish uploading, then click Save puppy."); return; }
    var name = $("#e-name").value.trim(), breed = $("#e-breed").value;
    var priceText = $("#e-price").value.replace(/[$,\s]/g, "");
    if (!name) { flash("err", "Give the puppy a name."); $("#e-name").focus(); return; }
    if (!breed) { flash("err", "Choose a breed."); $("#e-breed").focus(); return; }
    if (priceText && !/^\d+(\.\d{1,2})?$/.test(priceText)) { flash("err", "Enter the price as a number, for example 3200."); $("#e-price").focus(); return; }
    var p = Object.assign({}, draft, {
      name: name, breed: breed, sex: $("#e-sex").value, price: Number(priceText) || 0, status: $("#e-status").value,
      color: $("#e-color").value.trim(), age: $("#e-age").value.trim(), adultWeight: $("#e-size").value.trim(),
      vaccinations: $("#e-vac").value.trim(), about: $("#e-about").value.trim(), featured: $("#e-feat").checked,
    });
    var list;
    if (isNew) {
      p.slug = newSlug(name, breed);
      p.sort = Math.min.apply(null, [1].concat(pups.map(function (x) { return x.sort || 0; }))) - 1; // newest first
      list = [p].concat(pups);
    } else {
      list = pups.map(function (x) { return x.slug === p.slug ? p : x; });
    }
    save({ puppyList: list }, $("#edit-save"), name + (isNew ? " was added." : " was saved.") + " The website updates within a minute.").then(function (ok) {
      if (!ok) return;
      pups = currentPuppies(); draft = null; dirty.edit = false;
      renderList(); showTab("puppies");
    });
  });

  /* ---------------- WhatsApp & email ---------------- */
  function fillContact() {
    var site = defaults.site || {};
    $("#wa-number").value = saved.whatsappNumber || site.whatsappNumber || "";
    $("#wa-display").value = saved.whatsappDisplay || site.whatsappDisplay || "";
    $("#email").value = typeof saved.email === "string" ? saved.email : site.email || "";
    updateWaPreview();
    dirty.contact = false;
  }
  function updateWaPreview() {
    var digits = $("#wa-number").value.replace(/\D/g, "");
    var link = $("#wa-test");
    if (digits.length >= 8) {
      link.href = "https://wa.me/" + digits;
      link.removeAttribute("aria-disabled");
      link.style.opacity = "";
      $("#wa-preview").textContent = "Opens wa.me/" + digits;
    } else {
      link.href = "#";
      link.setAttribute("aria-disabled", "true");
      link.style.opacity = ".5";
      $("#wa-preview").textContent = "Enter at least 8 digits";
    }
  }

  $("#wa-number").addEventListener("input", function () {
    // A new number makes the old "as shown" text wrong, so clear it when they no longer match.
    var shown = $("#wa-display");
    if (shown.value && shown.value.replace(/\D/g, "") !== this.value.replace(/\D/g, "")) shown.value = "";
    updateWaPreview();
  });
  $("#wa-test").addEventListener("click", function (e) { if (this.getAttribute("aria-disabled")) e.preventDefault(); });
  $("#contact-form").addEventListener("input", function () { dirty.contact = true; });
  $("#contact-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var digits = $("#wa-number").value.replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 15) { flash("err", "Enter the full WhatsApp number with country code, digits only (8 to 15 digits)."); $("#wa-number").focus(); return; }
    save({ whatsappNumber: digits, whatsappDisplay: $("#wa-display").value.trim(), email: $("#email").value.trim() }, this.querySelector("[type=submit]"), "Saved. The website updates within a minute.")
      .then(function (ok) { if (ok) fillContact(); });
  });

  /* ---------------- pages ---------------- */
  function pageList() {
    return (defaults.process || []).filter(function (p) { return typeof p.text === "string"; }).map(function (p) { return { p: p, url: "/" + p.slug }; })
      .concat((defaults.legal || []).map(function (p) { return { p: p, url: "/legal?id=" + encodeURIComponent(p.slug) }; }));
  }
  function originalText(p) { return typeof p.text === "string" ? p.text : htmlToText(p.body); }
  function fillPages() {
    var old = saved.legal || {};
    $("#policies").innerHTML = pageList().map(function (x) {
      var p = x.p, s = old[p.slug] || {}, id = "pol-" + p.slug;
      var title = s.title || p.title;
      var own = typeof s.text === "string" && s.text.trim();
      var text = own ? s.text.replace(/one-year health guarantee/gi, "health guarantee") : originalText(p);
      return '<section class="card" data-policy="' + esc(p.slug) + '">' +
        '<div class="policy-head"><h2 class="card-title">' + esc(p.nav || title) + '</h2><a class="small" href="' + esc(x.url) + '" target="_blank" rel="noopener">View page ↗</a></div>' +
        (p.incomplete && !own ? '<div class="flash err">Some sections of this policy are missing. Replace the text below with your complete policy.</div>' : "") +
        '<div class="field"><label for="' + id + '-title">Page title</label><input id="' + id + '-title" data-field="title" value="' + esc(title) + '" maxlength="100"></div>' +
        '<div class="field"><label for="' + id + '-text">Page text</label><textarea id="' + id + '-text" data-field="text" class="policy-text" rows="14" maxlength="30000">' + esc(text) + "</textarea></div></section>";
    }).join("");
    dirty.pages = false;
  }
  $("#pages-form").addEventListener("input", function () { dirty.pages = true; });
  $("#pages-form").addEventListener("submit", function (e) {
    e.preventDefault();
    // Only pages that differ from the original are stored, so later updates to the others still show.
    var legal = {};
    pageList().forEach(function (x) {
      var sec = document.querySelector('[data-policy="' + x.p.slug + '"]');
      var title = sec.querySelector('[data-field="title"]').value.trim(), text = sec.querySelector('[data-field="text"]').value;
      if (text.trim() !== originalText(x.p).trim() || (title && title !== x.p.title)) legal[x.p.slug] = { title: title, text: text };
    });
    save({ legal: legal }, this.querySelector("[type=submit]"), "Saved. The website updates within a minute.").then(function (ok) { if (ok) fillPages(); });
  });

  /* ---------------- login ---------------- */
  function showLogin(message) {
    $("#app").hidden = true;
    $("#offline").hidden = true;
    $("#login-screen").hidden = false;
    var e = $("#login-error");
    e.hidden = !message; e.textContent = message || "";
    $("#p").focus();
  }

  function showApp() {
    $("#login-screen").hidden = true;
    $("#offline").hidden = true;
    $("#app").hidden = false;
    Promise.all([
      defaults ? Promise.resolve(defaults) : fetch("/data/content.json", { cache: "no-store" }).then(function (r) { return r.json(); }),
      api("settings"),
    ]).then(function (res) {
      defaults = res[0];
      saved = res[1].settings || {};
      fillAll();
    }).catch(function (err) { if (err.message !== "logged out") flash("err", err.message); });
  }

  $("#login-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = e.target.querySelector("button");
    btn.disabled = true; btn.textContent = "Logging in…";
    api("login", { method: "POST", body: { username: $("#u").value, password: $("#p").value } })
      .then(function () { $("#p").value = ""; showApp(); })
      .catch(function (err) { showLogin(err.message); })
      .finally(function () { btn.disabled = false; btn.textContent = "Log in"; });
  });

  $("#logout").addEventListener("click", function () {
    api("logout", { method: "POST" }).finally(function () { flash("", ""); showLogin(); });
  });

  fetch("/api/admin/me", { credentials: "same-origin", cache: "no-store" })
    .then(function (r) {
      if (!r.ok) {
        $("#offline-detail").textContent = "Checked " + location.host + "/api/admin/me and got error " + r.status + (r.status === 404 ? " (the server file isn't running here)." : ".");
        throw new Error("offline");
      }
      return r.json();
    })
    .then(function (me) {
      if (!me.configured) showLogin("The admin password isn't set yet. In Cloudflare, add a secret named ADMIN_PASSWORD (your Pages project → Settings → Variables and Secrets), then reload this page.");
      else if (me.loggedIn) showApp();
      else showLogin();
    })
    .catch(function () {
      if (!$("#offline-detail").textContent) $("#offline-detail").textContent = "Couldn't reach " + location.host + "/api/admin/me.";
      $("#offline").hidden = false;
    });
})();
