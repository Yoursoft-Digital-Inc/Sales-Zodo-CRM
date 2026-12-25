# Sales launch website

The new public website for sales.zodo.ca: 14 pages in the look of the live site, with the same header and footer.

## Warning: merging publishes it

Any push to `main` that changes `corporate-site/**`, `deploy/install-public-site.mjs` or `deploy/publish-public-site.sh` publishes the public website by itself. Keep this on a branch until [LAUNCH-CHECKLIST.md](LAUNCH-CHECKLIST.md) is cleared.

## What it changes

| Address | What happens |
| --- | --- |
| `/`, `/pricing`, `/book-demo`, `/contact` | New page. Demo booking and the contact form use the same server calls as before |
| `/features`, 8 pages under `/features/`, `/security` | New |
| `/product`, `/solutions`, `/demo` and the 5 `/product/...` pages | Permanent redirect to the matching new page |
| `/about`, `/blog`, `/whats-new`, `/privacy-policy`, `/terms-of-service` | Same pages. Links go to the new addresses, and the old drawn dashboard on About and Blog is now a real screen |
| `/login`, `/signup`, every CRM screen and customer link | Not touched |

The older pages are still in `corporate-site/reference/`, so going back means reverting one merge.

## Where things are

- `pages.mjs`: all the text, titles and descriptions
- `demos.mjs`: the interactive examples
- `screen.mjs` and `screens.json`: the CRM screens that play. `screens.json` says where the parts of each picture are and what happens on it
- `theme.css`: the look. The header and footer styles are copied from the site's own stylesheet during the build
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
