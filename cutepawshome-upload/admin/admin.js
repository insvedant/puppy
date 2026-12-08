/*
 * Cute Paws Home — admin panel.
 * Edits the WhatsApp number, each puppy's photos and status, and the policy pages.
 * Saves through server/worker.js (/api/admin/...), which stores them in Cloudflare KV.
 */
(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  };

  var defaults = null; // from /data/content.json
  var saved = {};      // from KV
  var pupState = {};   // slug -> { status, images[] } as currently edited
  var uploading = 0;   // photos still uploading
  var dirty = false;   // unsaved changes

  window.addEventListener("beforeunload", function (e) {
    if (dirty && !$("#app").hidden) { e.preventDefault(); e.returnValue = ""; }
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

  /* ---------------- editor ---------------- */
  function fillForm() {
    var site = defaults.site || {};
    $("#wa-number").value = saved.whatsappNumber || site.whatsappNumber || "";
    $("#wa-display").value = saved.whatsappDisplay || site.whatsappDisplay || "";
    updateWaPreview();

    var pupSaved = saved.puppiesCatalog && saved.puppiesCatalog === defaults.catalog ? saved.puppies || {} : {};
    pupState = {};
    (defaults.puppies || []).forEach(function (p) {
      var o = pupSaved[p.slug] || {};
      pupState[p.slug] = {
        status: o.status || p.status || "available",
        images: Array.isArray(o.images) ? o.images.slice() : (p.images || []).slice(),
      };
    });
    renderPuppies();

    var legalSaved = saved.legal || {};
    $("#policies").innerHTML = (defaults.legal || []).map(function (p) {
      var s = legalSaved[p.slug] || {};
      var title = s.title || p.title;
      var text = typeof s.text === "string" ? s.text : htmlToText(p.body);
      var id = "pol-" + p.slug;
      return '<section class="card" data-policy="' + esc(p.slug) + '">' +
        '<div class="policy-head"><h2 class="card-title">' + esc(title) + '</h2><a class="small" href="/legal?id=' + encodeURIComponent(p.slug) + '" target="_blank" rel="noopener">View page ↗</a></div>' +
        '<div class="field"><label for="' + id + '-title">Page title</label><input id="' + id + '-title" data-field="title" value="' + esc(title) + '" maxlength="100"></div>' +
        '<div class="field"><label for="' + id + '-text">Page text</label><textarea id="' + id + '-text" data-field="text" class="policy-text" rows="12">' + esc(text) + "</textarea></div>" +
        '<div class="format-help">Leave a blank line between paragraphs. Start a line with <code>## </code> for a heading, or <code>- </code> for a bullet point.</div>' +
        "</section>";
    }).join("");

    $("#saved-at").textContent = saved.updatedAt ? "Last saved " + new Date(saved.updatedAt).toLocaleString() : "";
  }

  /* ---------------- puppies ---------------- */
  var BREED_PHOTOS = {
    pomeranian: "/images/breeds/pomeranian.webp", maltipoo: "/images/breeds/maltipoo.webp", maltese: "/images/breeds/maltese.webp",
    "toy-poodle": "/images/breeds/toy-poodle.webp", yorkie: "/images/breeds/yorkie.webp", chihuahua: "/images/breeds/chihuahua.webp",
    "french-bulldog": "/images/breeds/french-bulldog.webp", pomsky: "/images/breeds/pomsky.webp", "bichon-frise": "/images/breeds/bichon-frise.webp",
  };
  function breedOf(slug) { return (defaults.breeds || []).find(function (b) { return b.slug === slug; }) || {}; }

  function renderPuppies() {
    var order = { available: 0, reserved: 1, sold: 2 };
    var list = (defaults.puppies || []).slice().sort(function (a, b) {
      return order[pupState[a.slug].status] - order[pupState[b.slug].status] || (a.sort || 0) - (b.sort || 0);
    });
    $("#puppies").innerHTML = '<div class="pup-list">' + list.map(function (p) {
      var st = pupState[p.slug];
      var b = breedOf(p.breed);
      var fallback = b.image || BREED_PHOTOS[p.breed] || "";
      var photos = st.images.map(function (src, i) {
        return '<div class="ph-item' + (i === 0 ? " is-main" : "") + '"><img src="' + esc(src) + '" alt="' + esc(p.name) + " photo " + (i + 1) + '" loading="lazy">' +
          (i === 0 ? '<span class="ph-tag">Main</span>' : "") +
          '<div class="ph-tools">' +
          '<button type="button" data-act="left" data-slug="' + esc(p.slug) + '" data-i="' + i + '" aria-label="Move photo left"' + (i === 0 ? " disabled" : "") + ">◀</button>" +
          '<button type="button" data-act="right" data-slug="' + esc(p.slug) + '" data-i="' + i + '" aria-label="Move photo right"' + (i === st.images.length - 1 ? " disabled" : "") + ">▶</button>" +
          '<button type="button" class="del" data-act="del" data-slug="' + esc(p.slug) + '" data-i="' + i + '" aria-label="Remove photo">✕</button>' +
          "</div></div>";
      }).join("");
      var none = st.images.length ? "" : '<div class="ph-fallback">' + (fallback ? '<img src="' + esc(fallback) + '" alt="">' : "") + "<span>Showing breed photo</span></div>";
      return '<div class="pup-row" data-pup="' + esc(p.slug) + '">' +
        '<div class="pup-top"><div class="pup-name">' + esc(p.name) + "<small>" + esc(b.name || p.breed) + " · " + esc(p.sex) + "</small></div>" +
        '<label class="sr-only" for="st-' + esc(p.slug) + '">Status of ' + esc(p.name) + "</label>" +
        '<select id="st-' + esc(p.slug) + '" data-status="' + esc(p.slug) + '">' +
        [["available", "Available"], ["reserved", "Reserved"], ["sold", "Sold (found a home)"]].map(function (o) { return '<option value="' + o[0] + '"' + (st.status === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") +
        "</select></div>" +
        '<div class="pup-photos">' + photos + none +
        (st.images.length < 12 ? '<label class="ph-add">+ Add photos<input type="file" accept="image/*" multiple hidden data-upload="' + esc(p.slug) + '"></label>' : "") +
        '</div><div class="ph-status" data-msg="' + esc(p.slug) + '"></div></div>';
    }).join("") + "</div>";
  }

  $("#puppies").addEventListener("change", function (e) {
    var t = e.target;
    if (t.dataset.status) { pupState[t.dataset.status].status = t.value; markChanged(t.dataset.status); }
    if (t.dataset.upload) uploadPhotos(t.dataset.upload, Array.prototype.slice.call(t.files));
  });

  $("#puppies").addEventListener("click", function (e) {
    var btn = e.target.closest("button[data-act]");
    if (!btn) return;
    var imgs = pupState[btn.dataset.slug].images;
    var i = Number(btn.dataset.i);
    if (btn.dataset.act === "del") imgs.splice(i, 1);
    if (btn.dataset.act === "left" && i > 0) imgs.splice(i - 1, 0, imgs.splice(i, 1)[0]);
    if (btn.dataset.act === "right" && i < imgs.length - 1) imgs.splice(i + 1, 0, imgs.splice(i, 1)[0]);
    renderPuppies();
    markChanged(btn.dataset.slug);
  });

  function markChanged(slug) {
    dirty = true;
    var row = document.querySelector('[data-pup="' + slug + '"]');
    if (row) row.classList.add("changed");
    var msg = document.querySelector('[data-msg="' + slug + '"]');
    if (msg && !msg.classList.contains("err")) msg.textContent = "Changed. Click Save changes to publish.";
  }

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

  function uploadPhotos(slug, files) {
    if (!files.length) return;
    var msg = function (t, err) { var el = document.querySelector('[data-msg="' + slug + '"]'); if (el) { el.textContent = t; el.classList.toggle("err", !!err); } };
    var room = 12 - pupState[slug].images.length;
    files = files.slice(0, room);
    var i = 0;
    uploading++;
    (function next() {
      if (i >= files.length) {
        uploading--;
        renderPuppies();
        markChanged(slug);
        msg("Uploaded. Click Save changes to publish.");
        return;
      }
      msg("Uploading photo " + (i + 1) + " of " + files.length + "…");
      resizePhoto(files[i])
        .then(function (blob) {
          if (!blob) throw new Error("This file couldn't be opened as a photo.");
          return fetch("/api/admin/photo", { method: "POST", credentials: "same-origin", headers: { "Content-Type": blob.type }, body: blob });
        })
        .then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (d) {
            if (res.status === 401) { showLogin("Your session ended. Please log in again."); throw new Error("logged out"); }
            if (!res.ok) throw new Error(d.error || "Upload failed.");
            pupState[slug].images.push(d.url);
            i++;
            renderPuppies();
            next();
          });
        })
        .catch(function (err) {
          uploading--;
          renderPuppies();
          if (err.message !== "logged out") msg(err.message || "Upload failed. Please try again.", true);
        });
    })();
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

  function collect() {
    var legal = {};
    document.querySelectorAll("[data-policy]").forEach(function (sec) {
      legal[sec.dataset.policy] = {
        title: sec.querySelector('[data-field="title"]').value.trim(),
        text: sec.querySelector('[data-field="text"]').value,
      };
    });
    return { whatsappNumber: $("#wa-number").value, whatsappDisplay: $("#wa-display").value.trim(), legal: legal, puppies: pupState, puppiesCatalog: defaults.catalog || "" };
  }

  $("#wa-number").addEventListener("input", updateWaPreview);
  $("#settings-form").addEventListener("input", function () { dirty = true; });
  $("#wa-test").addEventListener("click", function (e) { if (this.getAttribute("aria-disabled")) e.preventDefault(); });

  $("#settings-form").addEventListener("submit", function (e) {
    e.preventDefault();
    if (uploading > 0) { flash("err", "Please wait for the photos to finish uploading, then click Save changes."); return; }
    var data = collect();
    var digits = data.whatsappNumber.replace(/\D/g, "");
    if (digits.length < 8 || digits.length > 15) {
      flash("err", "Enter the full WhatsApp number with country code, digits only (8 to 15 digits).");
      $("#wa-number").focus();
      return;
    }
    var btn = $("#save");
    btn.disabled = true; btn.textContent = "Saving…";
    api("settings", { method: "POST", body: data })
      .then(function (res) {
        saved = res.settings || saved;
        dirty = false;
        fillForm();
        flash("ok", "Saved. The website now shows your changes.");
      })
      .catch(function (err) { if (err.message !== "logged out") flash("err", err.message); })
      .finally(function () { btn.disabled = false; btn.textContent = "Save changes"; });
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
    $("#policies").innerHTML = '<p class="muted">Loading…</p>';
    Promise.all([
      defaults ? Promise.resolve(defaults) : fetch("/data/content.json", { cache: "no-store" }).then(function (r) { return r.json(); }),
      api("settings"),
    ]).then(function (res) {
      defaults = res[0];
      saved = res[1].settings || {};
      fillForm();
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
      if (!me.configured) showLogin("The admin password isn't set yet. In Cloudflare, add a secret named ADMIN_PASSWORD (Worker → Settings → Variables and Secrets), then reload this page.");
      else if (me.loggedIn) showApp();
      else showLogin();
    })
    .catch(function () {
      if (!$("#offline-detail").textContent) $("#offline-detail").textContent = "Couldn't reach " + location.host + "/api/admin/me.";
      $("#offline").hidden = false;
    });
})();
