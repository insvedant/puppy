# Cute Paws Home: website + simple admin panel

The website is plain HTML, CSS and JavaScript in `public/`. The owner can log in at **`/admin`** and change:

1. **The WhatsApp number.** Every WhatsApp button on the site uses it.
2. **Puppy photos and status.** Upload, reorder and remove each puppy's photos, and mark it available, reserved or sold.
3. **The policy pages** (Privacy Policy, Terms of Service, Refund Policy): their titles and text.

There's no database. These changes and the uploaded photos are kept in **Cloudflare KV**, a simple key-value store that Cloudflare creates automatically on deploy. The free plan holds 1 GB, and photos are shrunk to about 100–300 KB each before upload. Everything else (puppy names and prices, breeds, blog, FAQ) is in `public/data/content.json` and the HTML files.

## Folder layout

```
wrangler.jsonc        Cloudflare settings (nothing to fill in)
server/worker.js      admin login, saving settings, storing puppy photos
public/               the website
  *.html              pages
  css/style.css       design
  js/site.js          fills in pages, menu, puppy filters, gallery
  data/content.json   puppies, breeds, blog posts, FAQ, default policy text
  admin/              the admin panel (index.html, admin.js, admin.css)
```

## Deploy (GitHub + Cloudflare Workers)

1. Put this `cutepawshome` folder in your GitHub repo (you can delete the old `petite-paws-site` folder), then commit and push.
   - In Cloudflare → your Worker → **Settings → Build → Root directory**, enter **`cutepawshome`**.
   - Build command: empty. Deploy command: `npx wrangler deploy`.
2. The deploy creates the KV store automatically.
3. Make sure the secret **`ADMIN_PASSWORD`** exists: Worker → Settings → Variables and Secrets. If you set it up for the previous version, it's still there.
4. Open **`https://<your-site>/admin`**, log in with username **`admin`** and that password, edit, then click **Save changes**. The website updates straight away.

## Logging in

1. Go to **https://cutepawshome.com/admin**.
2. Username: **`admin`** (or whatever you set as the `ADMIN_USERNAME` secret).
3. Password: the value of the **`ADMIN_PASSWORD`** secret in Cloudflare → Workers & Pages → your Worker → Settings → Variables and Secrets.
   Cloudflare never shows a secret's value again after it's saved. If you've forgotten it, click the secret, enter a new value, and save. It works straight away.
4. You stay logged in for 7 days on that device.

## Puppy photos

- Click **+ Add photos** on a puppy and choose photos from your phone or computer. They're resized automatically.
- The first photo is the main one (shown on cards). Use ◀ ▶ to change the order, and ✕ to remove one.
- With no photos, the puppy shows its breed photo.
- Click **Save changes** at the bottom to publish. Photos you remove are deleted from storage a day later.
- Puppy names, prices and other details are still edited in `public/data/content.json`.

## Writing policy text

- Leave a blank line between paragraphs.
- Start a line with `## ` for a heading.
- Start lines with `- ` for bullet points.

## Changing anything else

Edit `public/data/content.json` (puppies, breeds, blog, FAQ, hours, home page text) or the HTML/CSS files, then commit and push.

## Renaming the Worker (optional)

Inside Cloudflare, the Worker is still called `petite-paws` from the first setup. Visitors never see this name: the site is cutepawshome.com.
To rename it:
1. Cloudflare → your Worker → **Settings → General → Name** → change it to `cutepawshome`.
2. In `wrangler.jsonc`, change `"name": "petite-paws"` to `"name": "cutepawshome"`. Commit and push.

Do both steps together, or the next build stops with a name mismatch. Your domain, password and saved settings stay connected.

## Removing the old database (optional)

The previous version used a D1 database and R2 storage. This version doesn't. Once the new version is live and working, you can delete them in Cloudflare → Storage & Databases.
