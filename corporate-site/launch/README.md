# Sales launch website

The new public website for sales.zodo.ca: 32 English pages, and 16 of them in French, in the look of the live site. The menu, the home page's hero and the footer are the live ones, apart from two changes the owner asked for in the hero: a new AI banner, and "Proudly Canadian" moved to a readable line below it.

## Warning: merging publishes it

Any push to `main` that changes `corporate-site/**`, `deploy/install-public-site.mjs` or `deploy/publish-public-site.sh` publishes the public website by itself. Keep this on a branch until [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) is cleared.

## What it changes

| Address | What happens |
| --- | --- |
| `/`, `/product`, `/pricing`, `/book-demo`, `/contact`, `/about`, `/blog`, `/whats-new` | New page. Demo booking and the contact form use the same server calls as before |
| `/features`, 8 pages under `/features/`, `/security`, 5 articles under `/blog/`, `/tutorials` and 8 tutorials | New |
| 16 pages under `/fr/` | New, in French. Each English page links to its French one just above the footer, and back |
| `/solutions`, `/demo` and the 5 older `/product/...` pages | Permanent redirect to the matching new page |
| `/privacy-policy`, `/terms-of-service` | Same text |
| `/login`, `/signup` | New look in `frontend/`, same fields and steps. They go live with the next CRM release, not with the website |
| Every other CRM screen and customer link | Not touched |

The older pages are still in `corporate-site/reference/`, so going back means reverting one merge.

## Where things are

- `home.mjs`: the middle of the home page, and the two hero changes
- `pages.mjs`: features, pricing and security, with titles and descriptions
- `library.mjs`: product tour, blog, tutorials, What's New and About. `articles.mjs` holds the articles; add one there and it gets its own page
- `demos.mjs`: the interactive examples
- `screen.mjs` and `screens.json`: the CRM screens that play. `screens.json` says where the parts of each picture are and what happens on it
- `theme.css`: the look. The header and footer styles are copied from the site's own stylesheet during the build
- `fr.json`: the French text, English on the left. The build stops and lists any sentence without a French line, so add one when you change the English. `fr-live.json` and `fr.js` cover the words that scripts write while the page is open. `french-routes.mjs` lists the pages
- `site.js`: the animations, with no libraries. Each plays once. People who switch off motion on their device see the finished picture
- `img/`: real CRM screens filled with made-up customers. A name ending in `-after` is the same screen once the change is made
- `icons/`: Phosphor Icons, MIT licence

## Build and check

From the main folder of the repo, with Node 22:

```
node corporate-site/build.mjs
node corporate-site/test-build.mjs
node corporate-site/test-routing.mjs
```

The finished pages are in `corporate-site/dist`. To look at them, run `npm run dev` in `frontend` and open the address it shows.
